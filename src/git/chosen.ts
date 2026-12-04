// The one owner of `chosen_repositories`: the repository each thread's
// details card and terminal drawer act on, where it has several, as the person left
// it, and the windows' copy. Only one of the thread's own memberships is kept.
import type { QuarkState } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { ChosenRepositories, ChosenRow } from "../stored/chosen.ts";
import type { StoreFailed } from "../stored/failures.ts";
import type { MembershipId, ThreadId } from "../stored/ids.ts";
import { published, type Reading, Store } from "../stored/store.ts";
import { MembershipNotFound } from "../threads/service.ts";
import { Threads } from "../threads/threads.ts";
import { gitService } from "./service.ts";

export class Chosen extends Context.Service<
  Chosen,
  {
    readonly state: QuarkState<typeof gitService.chosen>;
    /** The membership the person chose for the thread, if any. */
    readonly of: (thread: ThreadId) => Effect.Effect<MembershipId | undefined, StoreFailed>;
    /** Keeps `membership` as the one the thread's details card has chosen. */
    readonly choose: (
      thread: ThreadId,
      membership: MembershipId,
    ) => Effect.Effect<void, MembershipNotFound | StoreFailed>;
  }
>()("@matter/code/Chosen") {
  static readonly layer = Layer.effect(
    Chosen,
    Effect.gen(function* () {
      const store = yield* Store;
      const threads = yield* Threads;
      const all = store.prepare<[], ChosenRow>("SELECT * FROM chosen_repositories");
      const one = store.prepare<[ThreadId], ChosenRow>(
        "SELECT * FROM chosen_repositories WHERE thread_id = ?",
      );
      const put = store.prepare<[ThreadId, MembershipId]>(
        `INSERT INTO chosen_repositories (thread_id, thread_repository_id) VALUES (?, ?)
         ON CONFLICT (thread_id) DO UPDATE SET thread_repository_id = excluded.thread_repository_id`,
      );
      const rows = (db: Reading): ChosenRepositories =>
        Object.fromEntries(db.all(all).map((row) => [row.thread_id, row.thread_repository_id]));
      const { state, change } = yield* published(gitService.chosen, rows);
      // A thread or membership gone takes its row (the cascade): the copy follows.
      yield* threads.state.changes.pipe(
        Stream.runForEach(() => change(() => undefined).pipe(Effect.ignore)),
        Effect.forkScoped,
      );
      return Chosen.of({
        state,
        of: (thread) =>
          Effect.map(
            store.read((db) => db.get(one, thread)),
            (row) => row?.thread_repository_id,
          ),
        choose: (thread, membership) =>
          Effect.gen(function* () {
            const of = yield* threads.membership(membership);
            if (of.thread.id !== thread) return yield* new MembershipNotFound();
            yield* change((db) => db.run(put, thread, membership));
          }),
      });
    }),
  );
}
