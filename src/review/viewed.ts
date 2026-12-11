// The files the person marked Viewed in a thread: the one owner of the
// `viewed` table. A mark holds for the file's pair of sides as they saw it,
// so the same content shows Viewed in any view, and a change clears it.
import * as Effect from "effect/Effect";
import { asIs, type Guard } from "../allowed.ts";
import { GitInputInvalid } from "../domain/thread.ts";
import type { RepositoryId, ThreadId } from "../stored/ids.ts";
import type { ViewedMark } from "../stored/review.ts";
import { Store } from "../stored/store.ts";
import type { Thread } from "../stored/threads.ts";

const prepareStatements = (store: (typeof Store)["Service"]) => ({
  rows: store.prepare<[string], { repository_id: RepositoryId; path: string; pair: string }>(
    "SELECT repository_id, path, pair FROM viewed WHERE thread_id = ? ORDER BY repository_id, path",
  ),
  keep: store.prepare<[string, string, string, string, string]>(
    `INSERT INTO viewed (thread_id, repository_id, path, pair)
     SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM threads WHERE id = ?)
     ON CONFLICT (thread_id, repository_id, path) DO UPDATE SET pair = excluded.pair`,
  ),
  drop: store.prepare<[string, string, string]>(
    "DELETE FROM viewed WHERE thread_id = ? AND repository_id = ? AND path = ?",
  ),
});

const statementsCache = new WeakMap<
  (typeof Store)["Service"],
  ReturnType<typeof prepareStatements>
>();

const statements = (store: (typeof Store)["Service"]) => {
  let cached = statementsCache.get(store);
  if (cached === undefined) {
    cached = prepareStatements(store);
    statementsCache.set(store, cached);
  }
  return cached;
};

export const viewedMarks = Effect.fn("viewedMarks")(function* (thread: ThreadId) {
  const store = yield* Store;
  const sql = statements(store);
  return yield* store.read((db) =>
    db
      .all(sql.rows, thread)
      .map(
        (row): ViewedMark => ({ repositoryId: row.repository_id, path: row.path, pair: row.pair }),
      ),
  );
});

/** Marks files Viewed for their pairs, or takes their marks away, in one
 * write: refused, with nothing kept, for a repository the thread doesn't
 * work in. A thread deleted meanwhile keeps nothing. */
export const markViewed = Effect.fn("markViewed")(function* (
  thread: Thread,
  marks: readonly ViewedMark[],
  viewed: boolean,
  guard: Guard = asIs,
) {
  if (
    !marks.every((mark) =>
      thread.repositories.some((each) => each.repositoryId === mark.repositoryId),
    )
  )
    return yield* new GitInputInvalid();
  const store = yield* Store;
  const sql = statements(store);
  yield* guard(
    store.write((db) => {
      for (const mark of marks)
        if (viewed) db.run(sql.keep, thread.id, mark.repositoryId, mark.path, mark.pair, thread.id);
        else db.run(sql.drop, thread.id, mark.repositoryId, mark.path);
    }),
  );
});
