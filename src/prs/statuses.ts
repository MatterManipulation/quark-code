// What each kept pull request says now, as its host last answered: one
// shared snapshot every window reads, from the one lane every pull request
// read goes through (`domain/prs/lane.ts`: one read a minute from Code,
// backing off 30 s doubling to 15 min, paused while none of Code's windows is on screen).
// Every kept pull request that hasn't merged is held on the lane; one that
// merged is written so (`merged_at`), and a thread whose every pull request
// merged settles.
import { type QuarkState, State } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { PrLane, type PrRead } from "../domain/prs/lane.ts";
import { type PrRef, prKey } from "../domain/prs/model.ts";
import { failureAt } from "../failure.ts";
import { gitService, type PrLive } from "../git/service.ts";
import { Settling } from "../list/settling.ts";
import type { StoreFailed } from "../stored/failures.ts";
import type { MembershipId } from "../stored/ids.ts";
import type { KeptPrs } from "../stored/prs.ts";
import { Threads } from "../threads/threads.ts";
import { PullRequests } from "./prs.ts";

/** A read as the windows have it. */
export const liveOf = (read: PrRead): PrLive => ({
  status: Option.getOrNull(read.status),
  readAt: read.readAt,
  retryAt: read.retryAt,
  ...(Option.isNone(read.status) && read.badge !== undefined ? { badge: read.badge } : {}),
  failure: Option.match(read.failure, {
    onNone: () => null,
    onSome: (failure) => failureAt(failure, read.askedAt ?? 0),
  }),
});

/** Whether two reads produce identical `PrLive` snapshots. */
export const sameRead = (one: PrRead, other: PrRead): boolean =>
  one === other ||
  (one.readAt === other.readAt &&
    one.checksAt === other.checksAt &&
    one.retryAt === other.retryAt &&
    one.askedAt === other.askedAt &&
    // Beside a status `liveOf` leaves the badge out.
    (Option.isSome(one.status) ||
      (one.badge?.state === other.badge?.state && one.badge?.title === other.badge?.title)) &&
    Option.getOrUndefined(one.status) === Option.getOrUndefined(other.status) &&
    Option.getOrUndefined(one.failure) === Option.getOrUndefined(other.failure));

export class PrStatuses extends Context.Service<
  PrStatuses,
  {
    /** Each kept pull request as its host last answered, by its key (`prKey`). */
    readonly state: QuarkState<typeof gitService.prStatuses>;
    /** `ref` merged at `at`, as the membership's pull request: written once,
     * and its thread settles once every pull request it has merged. A row
     * that is another pull request now is left as it is (`replaced`). */
    readonly merged: (
      membership: MembershipId,
      ref: PrRef,
      at: number,
    ) => Effect.Effect<"merged" | "already" | "replaced", StoreFailed>;
  }
>()("@matter/code/PrStatuses") {
  static readonly layer = Layer.effect(
    PrStatuses,
    Effect.gen(function* () {
      const lane = yield* PrLane;
      const pulls = yield* PullRequests;
      const threads = yield* Threads;
      const settling = yield* Settling;
      const state = yield* State.memory(gitService.prStatuses, {});
      /** One hold on the lane for each kept pull request that hasn't merged or closed. */
      const holds = yield* FiberMap.make<string>();
      /** Closed-unmerged pull requests no longer held on the lane, whose last
       * `"closed"` snapshot stays in `state` until removed, reopened, or access changes. */
      const closedKeys = new Set<string>();
      const publishedReads = new Map<string, PrRead>();

      let indexedKept: KeptPrs | undefined;
      let keptByKey = new Map<string, MembershipId[]>();
      const indexOf = (kept: KeptPrs): ReadonlyMap<string, readonly MembershipId[]> => {
        if (indexedKept === kept) return keptByKey;
        const next = new Map<string, MembershipId[]>();
        for (const [membership, pr] of Object.entries(kept)) {
          const key = prKey(pr.ref);
          const list = next.get(key);
          if (list === undefined) next.set(key, [membership as MembershipId]);
          else list.push(membership as MembershipId);
        }
        indexedKept = kept;
        keptByKey = next;
        return next;
      };

      const hold = (kept: KeptPrs) =>
        Effect.gen(function* () {
          const wanted = new Map<string, PrRef>();
          const openKeys = new Set<string>();
          for (const pr of Object.values(kept)) {
            if (pr.mergedAt !== null) continue;
            const key = prKey(pr.ref);
            openKeys.add(key);
            if (!closedKeys.has(key)) wanted.set(key, pr.ref);
          }
          const droppedClosed: string[] = [];
          for (const key of closedKeys) {
            if (!openKeys.has(key)) {
              closedKeys.delete(key);
              publishedReads.delete(key);
              droppedClosed.push(key);
            }
          }
          if (droppedClosed.length > 0)
            yield* state.change((draft) => {
              for (const key of droppedClosed) delete draft[key];
            });
          for (const [key] of holds) if (!wanted.has(key)) yield* FiberMap.remove(holds, key);
          for (const [key, ref] of wanted)
            yield* FiberMap.run(
              holds,
              key,
              Effect.scoped(Effect.andThen(lane.hold(ref, "kept"), Effect.never)),
              {
                onlyIfMissing: true,
              },
            );
        });

      /** Settles the membership's thread once every pull request it has merged. */
      const settleIfAllMerged = (membership: MembershipId) =>
        Effect.gen(function* () {
          const { thread } = yield* threads.membership(membership);
          const kept = yield* pulls.state.get;
          const its = thread.repositories.flatMap((each) => kept[each.id] ?? []);
          if (its.length > 0 && its.every((pr) => pr.mergedAt !== null))
            yield* settling.settleMerged(thread.id);
        });

      const merged = (membership: MembershipId, ref: PrRef, at: number) =>
        Effect.gen(function* () {
          const kept = yield* pulls.merged(membership, ref, at);
          if (kept === "merged")
            yield* settleIfAllMerged(membership).pipe(
              Effect.catchCause((cause) =>
                Effect.logError("A merged thread wasn't settled", cause),
              ),
            );
          return kept;
        });

      /** A pull request its host says merged is written so, then every read
       * goes into the snapshot as a delta: what the snapshot shows is already kept. */
      const heard = (reads: ReadonlyMap<string, PrRead>) =>
        Effect.gen(function* () {
          const kept = yield* pulls.state.get;
          const byKey = indexOf(kept);
          const newlyClosed: string[] = [];
          let reopened = false;
          for (const [key, read] of reads) {
            const memberships = byKey.get(key) ?? [];
            if (Option.isSome(read.status)) {
              const { title, base, head, state: prState } = read.status.value;
              for (const membership of memberships) {
                if (
                  kept[membership]?.summary?.title !== title ||
                  kept[membership]?.summary?.base !== base ||
                  kept[membership]?.summary?.head !== head
                )
                  yield* pulls.summary(membership, { title, base, head }).pipe(Effect.orDie);
              }
              if (prState === "merged") {
                for (const membership of memberships)
                  if (kept[membership]?.mergedAt === null)
                    yield* merged(membership, read.ref, read.readAt ?? 0).pipe(
                      Effect.catchCause((cause) =>
                        Effect.logError("A merged pull request wasn't kept", cause),
                      ),
                    );
              } else if (prState === "closed" && !closedKeys.has(key)) {
                closedKeys.add(key);
                newlyClosed.push(key);
              } else if ((prState === "open" || prState === "draft") && closedKeys.delete(key)) {
                reopened = true;
              }
            }
          }
          const changed: [string, PrRead][] = [];
          for (const [key, read] of reads) {
            const previous = publishedReads.get(key);
            if (previous === undefined || !sameRead(previous, read)) {
              publishedReads.set(key, read);
              changed.push([key, read]);
            }
          }
          const removed: string[] = [];
          for (const key of [...publishedReads.keys()]) {
            if (!reads.has(key) && !closedKeys.has(key)) {
              publishedReads.delete(key);
              removed.push(key);
            }
          }
          if (changed.length > 0 || removed.length > 0)
            yield* state.change((draft) => {
              for (const key of removed) delete draft[key];
              for (const [key, read] of changed) draft[key] = liveOf(read);
            });
          for (const key of newlyClosed) yield* FiberMap.remove(holds, key);
          if (reopened) yield* hold(kept);
        });

      const recheckClosed = (host?: string) =>
        Effect.gen(function* () {
          let cleared = false;
          for (const key of [...closedKeys]) {
            if (host === undefined || key.startsWith(`${host}/`)) {
              closedKeys.delete(key);
              cleared = true;
            }
          }
          if (cleared) yield* hold(yield* pulls.state.get);
        });

      yield* pulls.state.changes.pipe(Stream.runForEach(hold), Effect.forkScoped);
      yield* lane.reads.pipe(Stream.runForEach(heard), Effect.forkScoped);
      yield* lane.moved.pipe(
        Stream.runForEach((host) => recheckClosed(host)),
        Effect.forkScoped,
      );
      yield* lane.accessChanges.pipe(
        Stream.runForEach(({ host }) => recheckClosed(host)),
        Effect.forkScoped,
      );

      return PrStatuses.of({
        state,
        merged,
      });
    }),
  );
}
