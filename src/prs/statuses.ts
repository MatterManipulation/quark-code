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
  failure: Option.match(read.failure, {
    onNone: () => null,
    onSome: (failure) => failureAt(failure, read.askedAt ?? 0),
  }),
});

/** The memberships whose pull request is `key`. */
const keeping = (kept: KeptPrs, key: string): MembershipId[] =>
  Object.entries(kept).flatMap(([membership, pr]) =>
    prKey(pr.ref) === key ? [membership as MembershipId] : [],
  );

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
      /** One hold on the lane for each kept pull request that hasn't merged. */
      const holds = yield* FiberMap.make<string>();

      const hold = (kept: KeptPrs) =>
        Effect.gen(function* () {
          const wanted = new Map(
            Object.values(kept)
              .filter((pr) => pr.mergedAt === null)
              .map((pr) => [prKey(pr.ref), pr.ref] as const),
          );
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
       * goes into the snapshot: what the snapshot shows is already kept. */
      const heard = (reads: ReadonlyMap<string, PrRead>) =>
        Effect.gen(function* () {
          const kept = yield* pulls.state.get;
          for (const [key, read] of reads) {
            if (Option.isSome(read.status))
              for (const membership of keeping(kept, key)) {
                const { title, base, head } = read.status.value;
                if (
                  kept[membership]?.summary?.title !== title ||
                  kept[membership]?.summary?.base !== base ||
                  kept[membership]?.summary?.head !== head
                )
                  yield* pulls.summary(membership, { title, base, head }).pipe(Effect.orDie);
              }
            if (Option.isSome(read.status) && read.status.value.state === "merged")
              for (const membership of keeping(kept, key))
                if (kept[membership]?.mergedAt === null)
                  yield* merged(membership, read.ref, read.readAt ?? 0).pipe(
                    Effect.catchCause((cause) =>
                      Effect.logError("A merged pull request wasn't kept", cause),
                    ),
                  );
          }
          yield* state.set(
            Object.fromEntries([...reads].map(([key, read]) => [key, liveOf(read)])),
          );
        });

      yield* pulls.state.changes.pipe(Stream.runForEach(hold), Effect.forkScoped);
      yield* lane.reads.pipe(Stream.runForEach(heard), Effect.forkScoped);

      return PrStatuses.of({
        state,
        merged,
      });
    }),
  );
}
