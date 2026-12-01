// What the review panel reads, served alike to the window's methods and to
// the agents' read tools: turns, the whole thread, one turn, a commit, since
// the review, history and the Viewed marks.
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { capture } from "../domain/checkpoints/capture.ts";
import { Checkpoints } from "../domain/checkpoints/checkpoints.ts";
import type { Restores } from "../domain/checkpoints/restore.ts";
import { Diffs } from "../domain/diffs/diffs.ts";
import { pointComparisons } from "../domain/diffs/review.ts";
import { Comparison } from "../domain/diffs/shapes.ts";
import type { Git } from "../domain/git/git.ts";
import { failureAt } from "../failure.ts";
import type { RepositoryId } from "../stored/ids.ts";
import type { Paths } from "../stored/paths.ts";
import type { Store } from "../stored/store.ts";
import type { Membership } from "../stored/threads.ts";
import type { Acts } from "../threads/acts.ts";
import type { ThreadAgents } from "../threads/agents.ts";
import { Threads } from "../threads/threads.ts";
import { branchCommit, branchCommits } from "./commits.ts";
import { clonesOf, Points, type Present } from "./points.ts";
import type { reviewService, Section } from "./service.ts";
import { sinceReviewed } from "./since.ts";
import { messagesOf } from "./turn-messages.ts";
import { viewedMarks } from "./viewed.ts";

/** How many repositories of a thread are read at once. */
const REPOSITORIES_AT_ONCE = 4;

/** What a repository whose worktree isn't there shows, whatever the view. */
const notThere = (membership: Membership): Section["shown"] | undefined =>
  membership.worktree._tag === "planned"
    ? { _tag: "planned" }
    : membership.worktree._tag === "removed"
      ? { _tag: "removed" }
      : undefined;

export const reviewReads = Effect.gen(function* () {
  const threads = yield* Threads;
  const points = yield* Points;
  const diffs = yield* Diffs;
  const checkpoints = yield* Checkpoints;
  // Whole-thread reads of every call between them, as a panel reads each
  // repository in a call of its own.
  const comparing = yield* Semaphore.make(REPOSITORIES_AT_ONCE);
  // What a restore and the history read of Code's own, beside the call's Person.
  const own = yield* Effect.context<
    ThreadAgents | Restores | Paths | Points | Diffs | Checkpoints | Threads | Acts | Store | Git
  >();

  /** Each of the thread's repositories in its order, `shown` by what is there. */
  const sections = (
    memberships: readonly Membership[],
    present: readonly Present[],
    shown: (there: Present) => Effect.Effect<Section["shown"]>,
  ) =>
    Effect.forEach(
      memberships,
      (membership) => {
        const there = present.find((each) => each.membership.id === membership.id);
        return Effect.map(
          there === undefined
            ? Effect.succeed(notThere(membership) ?? { _tag: "planned" as const })
            : shown(there),
          (section): Section => ({ membershipId: membership.id, shown: section }),
        );
      },
      { concurrency: REPOSITORIES_AT_ONCE },
    );

  return {
    readAgain: Effect.fn(function* ({ threadId }: typeof reviewService.readAgain.input.Type) {
      yield* threads.find(threadId);
      yield* points.readAgain(threadId);
    }),
    turns: Effect.fn(function* ({ threadId }: typeof reviewService.turns.input.Type) {
      return yield* points.turns(yield* threads.find(threadId));
    }),
    thread: Effect.fn(function* ({
      threadId,
      membershipId,
    }: typeof reviewService.thread.input.Type) {
      const thread = yield* threads.find(threadId);
      const memberships =
        membershipId === undefined
          ? thread.repositories
          : thread.repositories.filter((each) => each.id === membershipId);
      return yield* sections(memberships, yield* points.present(thread), ({ worktree }) =>
        Semaphore.withPermit(comparing, diffs.thread(worktree)).pipe(
          Effect.matchEffect({
            onSuccess: (comparison) =>
              Effect.succeed({ _tag: "compared" as const, comparison: new Comparison(comparison) }),
            onFailure: (failure) =>
              Effect.map(Clock.currentTimeMillis, (at) => ({
                _tag: "failed" as const,
                failure: failureAt(failure, at),
              })),
          }),
        ),
      );
    }),
    sinceReview: Effect.fn(function* ({ threadId }: typeof reviewService.sinceReview.input.Type) {
      return yield* sinceReviewed(yield* threads.find(threadId)).pipe(Effect.provide(own));
    }),
    viewed: Effect.fn(function* ({ threadId }: typeof reviewService.viewed.input.Type) {
      yield* threads.find(threadId);
      return yield* viewedMarks(threadId).pipe(Effect.provide(own));
    }),
    commits: Effect.fn(function* ({ threadId }: typeof reviewService.commits.input.Type) {
      return yield* branchCommits(yield* threads.find(threadId)).pipe(Effect.provide(own));
    }),
    commit: Effect.fn(function* ({
      threadId,
      membershipId,
      sha,
    }: typeof reviewService.commit.input.Type) {
      const thread = yield* threads.find(threadId);
      return yield* branchCommit(thread, membershipId, sha).pipe(Effect.provide(own));
    }),
    turn: Effect.fn(function* ({ threadId, point }: typeof reviewService.turn.input.Type) {
      const thread = yield* threads.find(threadId);
      const present = yield* points.present(thread);
      const worktrees = present.map((each) => each.worktree);
      const compared = pointComparisons(
        yield* checkpoints.timeline(thread.id, worktrees),
        point,
        worktrees,
      );
      return yield* sections(thread.repositories, present, ({ worktree }) => {
        const comparison = compared.find((each) => each.repository === worktree.repositoryId);
        return Effect.succeed(
          comparison === undefined
            ? { _tag: "absent" as const }
            : { _tag: "compared" as const, comparison: new Comparison(comparison) },
        );
      });
    }),
    history: Effect.fn(function* ({ threadId }: typeof reviewService.history.input.Type) {
      const thread = yield* threads.find(threadId);
      const clones = yield* clonesOf(thread).pipe(Effect.provide(own));
      const timeline = yield* checkpoints.timeline(thread.id, clones);
      const messages = yield* messagesOf(thread).pipe(Effect.provide(own));
      const present = yield* points.present(thread);
      const trees = new Map(
        yield* Effect.forEach(present, ({ worktree }) =>
          Effect.map(
            capture(worktree.path, worktree.repositoryId).pipe(Effect.provide(own)),
            (now) => [worktree.repositoryId as string, now.tree] as const,
          ),
        ),
      );
      let marked = false;
      const rows = [];
      for (const point of timeline.toReversed()) {
        const { n, at, kind, parts } = point;
        const now =
          !marked &&
          trees.size > 0 &&
          parts.length === trees.size &&
          parts.every((p) => trees.get(p.repository) === p.tree);
        if (now) marked = true;
        const previous = timeline.findLast((p) => p.n < n);
        const counts = { files: 0, additions: 0, deletions: 0 };
        for (const clone of clones) {
          const membership = thread.repositories.find((m) => m.repositoryId === clone.repositoryId);
          if (membership === undefined || membership.worktree._tag === "planned") continue;
          const to = parts.find((p) => p.repository === clone.repositoryId)?.tree;
          const from =
            previous?.parts.find((p) => p.repository === clone.repositoryId)?.tree ??
            membership.worktree.base;
          if (to === undefined) continue;
          let after: string | undefined;
          do {
            const page = yield* diffs.files(
              { repositoryId: clone.repositoryId, path: clone.clone },
              new Comparison({ repository: clone.repositoryId, from, to }),
              "shown",
              after,
            );
            for (const file of page.files) {
              counts.files++;
              counts.additions += file.additions;
              counts.deletions += file.deletions;
            }
            after = page.next ?? undefined;
          } while (after !== undefined);
        }
        rows.push({
          point: n,
          at,
          kind: kind.kind,
          ...(kind.kind === "edits" && kind.afterRestore ? { afterRestore: true } : {}),
          repositories: parts.map((p) => p.repository as RepositoryId),
          edit:
            kind.kind === "turn" &&
            kind.turn !== undefined &&
            (messages.size === 0 ? kind.agent === thread.agentKey : messages.has(kind.turn)) &&
            n !== timeline.at(-1)?.n,
          ...(kind.kind === "before restore" && kind.target !== undefined
            ? { target: kind.target }
            : {}),
          ...(kind.kind === "turn" && kind.turn !== undefined && messages.has(kind.turn)
            ? { prompt: messages.get(kind.turn) }
            : {}),
          now,
          counts,
        });
      }
      return rows.toReversed();
    }),
  };
});
