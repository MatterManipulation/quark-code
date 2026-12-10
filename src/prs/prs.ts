// The pull requests Code made or adopted, one a membership: the one owner of
// `pull_requests`, and the windows' copy of its rows. What a pull request
// says now is its host's (`statuses.ts`), never kept here; only that it
// merged, once the host says so.
import type { QuarkState } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { PrRef } from "../domain/prs/model.ts";
import { gitService } from "../git/service.ts";
import type { StoreFailed } from "../stored/failures.ts";
import type { MembershipId } from "../stored/ids.ts";
import { type KeptPr, type KeptPrs, keptOf, type PrRow } from "../stored/prs.ts";
import { published, type Reading, Store } from "../stored/store.ts";
import { Threads } from "../threads/threads.ts";

export class PullRequests extends Context.Service<
  PullRequests,
  {
    /** Every membership's pull request, as the windows read them. */
    readonly state: QuarkState<typeof gitService.pullRequests>;
    /** The membership's pull request, if Code has one for it. */
    readonly of: (membership: MembershipId) => Effect.Effect<KeptPr | null>;
    /** Keeps `ref` as the membership's pull request from `branch`, in place
     * of any before it: the same one keeps when it merged. */
    readonly keep: (
      membership: MembershipId,
      ref: PrRef,
      branch: string,
    ) => Effect.Effect<void, StoreFailed>;
    readonly summary: (
      membership: MembershipId,
      summary: NonNullable<KeptPr["summary"]>,
    ) => Effect.Effect<void, StoreFailed>;
    /** Its host said `ref` merged, at `at`: written once, only while `ref` is
     * still the membership's pull request. `replaced` when the row is another
     * pull request now, or gone: nothing is written then. */
    readonly merged: (
      membership: MembershipId,
      ref: PrRef,
      at: number,
    ) => Effect.Effect<"merged" | "already" | "replaced", StoreFailed>;
  }
>()("@matter/code/PullRequests") {
  static readonly layer = Layer.effect(
    PullRequests,
    Effect.gen(function* () {
      const store = yield* Store;
      const threads = yield* Threads;
      const all = store.prepare<[], PrRow>("SELECT * FROM pull_requests");
      const put = store.prepare<[MembershipId, string, string, string, number, string]>(
        `INSERT INTO pull_requests (thread_repository_id, host, owner, name, number, branch)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (thread_repository_id) DO UPDATE SET
           merged_at = CASE WHEN host = excluded.host AND owner = excluded.owner
             AND name = excluded.name AND number = excluded.number THEN merged_at END,
           summary = CASE WHEN host = excluded.host AND owner = excluded.owner AND name = excluded.name AND number = excluded.number THEN summary END,
           host = excluded.host, owner = excluded.owner, name = excluded.name,
           number = excluded.number, branch = excluded.branch`,
      );
      const summarize = store.prepare<[string, MembershipId]>(
        "UPDATE pull_requests SET summary = ? WHERE thread_repository_id = ?",
      );
      const merge = store.prepare<[number, MembershipId, string, string, string, number]>(
        `UPDATE pull_requests SET merged_at = ? WHERE thread_repository_id = ?
           AND host = ? AND owner = ? AND name = ? AND number = ? AND merged_at IS NULL`,
      );
      const one = store.prepare<[MembershipId], PrRow>(
        "SELECT * FROM pull_requests WHERE thread_repository_id = ?",
      );
      const rows = (db: Reading): KeptPrs =>
        Object.fromEntries(db.all(all).map((row) => [row.thread_repository_id, keptOf(row)]));
      const { state, change } = yield* published(gitService.pullRequests, rows);
      // A thread deleted takes its rows with it (the cascade): refresh only when a kept membership disappeared.
      let seenMemberships: Set<MembershipId> | null = null;
      yield* threads.state.changes.pipe(
        Stream.runForEach((allThreads) =>
          Effect.gen(function* () {
            const current = new Set<MembershipId>();
            for (const thread of allThreads)
              for (const member of thread.repositories) current.add(member.id);
            const previous = seenMemberships;
            seenMemberships = current;
            if (previous === null) return;
            const kept = yield* state.get;
            for (const id of previous) {
              if (!current.has(id) && kept[id] !== undefined) {
                yield* change(() => undefined).pipe(Effect.ignore);
                return;
              }
            }
          }),
        ),
        Effect.forkScoped,
      );
      return PullRequests.of({
        state,
        of: (membership) => Effect.map(state.get, (kept) => kept[membership] ?? null),
        keep: (membership, ref, branch) =>
          change((db) =>
            db.run(
              put,
              membership,
              ref.repo.host,
              ref.repo.owner,
              ref.repo.name,
              ref.number,
              branch,
            ),
          ).pipe(Effect.asVoid),
        summary: (membership, summary) =>
          change((db) => db.run(summarize, JSON.stringify(summary), membership)).pipe(
            Effect.asVoid,
          ),
        merged: (membership, ref, at) =>
          change((db) => {
            const { host, owner, name } = ref.repo;
            if (db.run(merge, at, membership, host, owner, name, ref.number) === 1)
              return "merged" as const;
            const row = db.get(one, membership);
            return row !== undefined &&
              row.host === host &&
              row.owner === owner &&
              row.name === name &&
              row.number === ref.number
              ? ("already" as const)
              : ("replaced" as const);
          }),
      });
    }),
  );
}
