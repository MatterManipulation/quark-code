// Since your review: the point the person last marked reviewed, kept per
// thread (the one owner of the `reviewed` table), and what changed from it
// to the latest point in each repository.
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { asIs, type Guard } from "../allowed.ts";
import { Checkpoints } from "../domain/checkpoints/checkpoints.ts";
import { sinceReview } from "../domain/diffs/review.ts";
import { Comparison } from "../domain/diffs/shapes.ts";
import { GitInputInvalid } from "../domain/thread.ts";
import type { ThreadId } from "../stored/ids.ts";
import type { Reviewed } from "../stored/review.ts";
import { Store } from "../stored/store.ts";
import type { Thread } from "../stored/threads.ts";
import { Points } from "./points.ts";
import type { Section } from "./service.ts";

const prepareStatements = (store: (typeof Store)["Service"]) => ({
  row: store.prepare<[string], Reviewed>("SELECT point, at FROM reviewed WHERE thread_id = ?"),
  drop: store.prepare<[string]>("DELETE FROM reviewed WHERE thread_id = ?"),
  keep: store.prepare<[string, number, number, string]>(
    `INSERT INTO reviewed (thread_id, point, at)
     SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM threads WHERE id = ?)
     ON CONFLICT (thread_id) DO UPDATE SET point = excluded.point, at = excluded.at`,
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

const reviewedOf = Effect.fn("reviewedOf")(function* (thread: ThreadId) {
  const store = yield* Store;
  const sql = statements(store);
  return (yield* store.read((db) => db.get(sql.row, thread))) ?? null;
});

/** Each repository's changes since the point reviewed, as sections: from
 * the thread's start when none is. */
export const sinceReviewed = Effect.fn("sinceReviewed")(function* (thread: Thread) {
  const present = yield* (yield* Points).present(thread);
  const worktrees = present.map((each) => each.worktree);
  const timeline = yield* (yield* Checkpoints).timeline(thread.id, worktrees);
  const reviewed = yield* reviewedOf(thread.id);
  const compared = sinceReview(timeline, reviewed?.point ?? 0, worktrees);
  const sections = thread.repositories.map((membership): Section => {
    const there = present.find((each) => each.membership.id === membership.id);
    if (there === undefined)
      return {
        membershipId: membership.id,
        shown: { _tag: membership.worktree._tag === "removed" ? "removed" : "planned" },
      };
    const comparison = compared.find((each) => each.repository === there.worktree.repositoryId);
    return {
      membershipId: membership.id,
      shown:
        comparison === undefined
          ? { _tag: "unchanged" }
          : { _tag: "compared", comparison: new Comparison(comparison) },
    };
  });
  return { reviewed, latest: timeline.at(-1)?.n ?? null, sections };
});

/** Refused unless the thread has `point`. */
export const pointThere = Effect.fn("pointThere")(function* (thread: Thread, point: number) {
  const worktrees = (yield* (yield* Points).present(thread)).map((each) => each.worktree);
  const timeline = yield* (yield* Checkpoints).timeline(thread.id, worktrees);
  if (!timeline.some((each) => each.n === point)) return yield* new GitInputInvalid();
});

/** Keeps `point` as the thread's last review: refused for one it doesn't have. */
export const markReviewed = Effect.fn("markReviewed")(function* (
  thread: Thread,
  point: number | null,
  guard: Guard = asIs,
) {
  if (point !== null) yield* pointThere(thread, point);
  const store = yield* Store;
  const sql = statements(store);
  if (point === null) {
    yield* guard(store.write((db) => db.run(sql.drop, thread.id)));
    return;
  }
  const at = yield* Clock.currentTimeMillis;
  yield* guard(store.write((db) => db.run(sql.keep, thread.id, point, at, thread.id)));
});
