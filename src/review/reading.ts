// What the review panel reads, served alike to the window's methods and to
// the agents' read tools: turns, the whole thread, one turn, a commit, since
// the review, history and the Viewed marks.
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { capture } from "../domain/checkpoints/capture.ts";
import { Checkpoints, type Point } from "../domain/checkpoints/checkpoints.ts";
import type { Restores } from "../domain/checkpoints/restore.ts";
import { Diffs } from "../domain/diffs/diffs.ts";
import { parseNumstat } from "../domain/diffs/parse.ts";
import { pointComparisons } from "../domain/diffs/review.ts";
import { Comparison } from "../domain/diffs/shapes.ts";
import { Git } from "../domain/git/git.ts";
import { failureAt } from "../failure.ts";
import type { RepositoryId } from "../stored/ids.ts";
import type { Paths } from "../stored/paths.ts";
import { Failure } from "../stored/repositories.ts";
import type { Edge } from "../stored/review.ts";
import { rowJson, Store } from "../stored/store.ts";
import type { Membership, Thread } from "../stored/threads.ts";
import type { Acts } from "../threads/acts.ts";
import type { ThreadAgents } from "../threads/agents.ts";
import { Threads } from "../threads/threads.ts";
import { branchCommit, branchCommits } from "./commits.ts";
import { clonesOf, Points, type Present } from "./points.ts";
import type { reviewService, Section, Turn } from "./service.ts";
import { sinceReviewed } from "./since.ts";
import { messagesOf } from "./turn-messages.ts";
import { viewedMarks } from "./viewed.ts";

/** How many repositories of a thread are read at once. */
const REPOSITORIES_AT_ONCE = 4;
/** Bounded LRU capacity for immutable `(repoId, from, to)` numstat summaries. */
const HISTORY_COUNTS_CACHE_LIMIT = 512;
const DIFF_FLAGS = ["-M", "--no-ext-diff", "--no-textconv", "--no-color"] as const;

interface DiffCounts {
  readonly files: number;
  readonly additions: number;
  readonly deletions: number;
}

const ZERO_COUNTS: DiffCounts = { files: 0, additions: 0, deletions: 0 };
const failureJson = rowJson(Failure);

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
  const git = yield* Git;
  const store = yield* Store;
  const selectMissed = store.prepare<[string], { edge: Edge; failure: string }>(
    "SELECT edge, failure FROM missed_points WHERE thread_id = ? ORDER BY at",
  );
  // Immutable tree/commit SHA pairs: bounded LRU memoization per quark run.
  const countsCache = new Map<string, DiffCounts>();
  const getCached = (key: string): DiffCounts | undefined => {
    const hit = countsCache.get(key);
    if (hit === undefined) return undefined;
    countsCache.delete(key);
    countsCache.set(key, hit);
    return hit;
  };
  const setCached = (key: string, value: DiffCounts) => {
    countsCache.delete(key);
    countsCache.set(key, value);
    if (countsCache.size > HISTORY_COUNTS_CACHE_LIMIT) {
      const oldest = countsCache.keys().next().value;
      if (oldest !== undefined) countsCache.delete(oldest);
    }
  };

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

  const historyFrom = Effect.fn(function* (
    thread: Thread,
    clones: readonly { readonly repositoryId: RepositoryId; readonly clone: string }[],
    timeline: readonly Point[],
    messages: ReadonlyMap<string, string>,
  ) {
    const present = yield* points.present(thread);
    const trees = new Map(
      yield* Effect.forEach(
        present,
        ({ worktree }) =>
          Effect.map(
            capture(worktree.path, worktree.repositoryId).pipe(Effect.provide(own)),
            (now) => [worktree.repositoryId as string, now.tree] as const,
          ),
        { concurrency: REPOSITORIES_AT_ONCE },
      ),
    );
    const membershipsByRepo = new Map(thread.repositories.map((m) => [m.repositoryId, m]));
    const reversed = timeline.toReversed();
    const uncached = new Map<
      string,
      {
        readonly repositoryId: RepositoryId;
        readonly clone: string;
        readonly from: string;
        readonly to: string;
      }
    >();
    const requestCounts = new Map<string, DiffCounts>();
    const perPointPairs: {
      readonly point: Point;
      readonly pairs: readonly string[];
    }[] = [];
    for (let i = 0; i < reversed.length; i += 1) {
      const point = reversed[i] as Point;
      const previous = reversed[i + 1];
      const pairs: string[] = [];
      for (const clone of clones) {
        const membership = membershipsByRepo.get(clone.repositoryId);
        if (membership === undefined || membership.worktree._tag === "planned") continue;
        const to = point.parts.find((p) => p.repository === clone.repositoryId)?.tree;
        if (to === undefined) continue;
        const from =
          previous?.parts.find((p) => p.repository === clone.repositoryId)?.tree ??
          membership.worktree.base;
        if (from === to) continue;
        const key = `${clone.repositoryId}:${from}:${to}`;
        pairs.push(key);
        const hit = requestCounts.get(key) ?? getCached(key);
        if (hit !== undefined) {
          requestCounts.set(key, hit);
        } else if (!uncached.has(key)) {
          uncached.set(key, {
            repositoryId: clone.repositoryId,
            clone: clone.clone,
            from,
            to,
          });
        }
      }
      perPointPairs.push({ point, pairs });
    }
    if (uncached.size > 0) {
      const computed = yield* git.inLook(
        Effect.forEach(
          [...uncached.entries()],
          ([key, { repositoryId, clone, from, to }]) =>
            git
              .read(["diff", "--numstat", "-z", ...DIFF_FLAGS, "--end-of-options", from, to], {
                cwd: clone,
                repository: repositoryId,
              })
              .pipe(
                Effect.map((out) => {
                  const parsed = parseNumstat(out);
                  let files = 0;
                  let additions = 0;
                  let deletions = 0;
                  for (const counted of parsed.values()) {
                    files += 1;
                    additions += counted?.additions ?? 0;
                    deletions += counted?.deletions ?? 0;
                  }
                  return [key, { files, additions, deletions } satisfies DiffCounts] as const;
                }),
              ),
          { concurrency: REPOSITORIES_AT_ONCE },
        ),
      );
      for (const [key, summary] of computed) {
        requestCounts.set(key, summary);
        setCached(key, summary);
      }
    }
    let marked = false;
    const rows = [];
    for (const { point, pairs } of perPointPairs) {
      const { n, at, kind, parts } = point;
      const now =
        !marked &&
        trees.size > 0 &&
        parts.length === trees.size &&
        parts.every((p) => trees.get(p.repository) === p.tree);
      if (now) marked = true;
      let files = 0;
      let additions = 0;
      let deletions = 0;
      for (const key of pairs) {
        const part = requestCounts.get(key) ?? ZERO_COUNTS;
        files += part.files;
        additions += part.additions;
        deletions += part.deletions;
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
        counts: { files, additions, deletions },
      });
    }
    return rows.toReversed();
  });

  /** Reads turns + history for a thread sharing one `checkpoints.timeline` and `messagesOf` pass. */
  const threadHistory = Effect.fn(function* (thread: Thread) {
    const clones = yield* clonesOf(thread).pipe(Effect.provide(own));
    const [timeline, messages, missedRows] = yield* Effect.all(
      [
        checkpoints.timeline(thread.id, clones),
        messagesOf(thread).pipe(Effect.provide(own)),
        store.read((db) => db.all(selectMissed, thread.id)),
      ],
      { concurrency: 3 },
    );
    const taken = timeline.flatMap((point): Turn[] =>
      point.kind.kind === "turn" &&
      (messages.size === 0 || point.kind.turn === undefined || messages.has(point.kind.turn))
        ? [
            {
              _tag: "taken",
              point: point.n,
              at: point.at,
              ...(point.kind.turn !== undefined && messages.has(point.kind.turn)
                ? { prompt: messages.get(point.kind.turn) }
                : {}),
            },
          ]
        : [],
    );
    const missedTurns = missedRows.map(
      (row): Turn => ({
        _tag: "missed",
        edge: row.edge,
        failure: failureJson.decode(row.failure),
      }),
    );
    const atOf = (turn: Turn) =>
      turn._tag === "taken" ? turn.at : Math.floor(turn.failure.at / 1000) * 1000;
    const turns = [...missedTurns, ...taken].sort((a, b) => atOf(a) - atOf(b));
    const history = yield* historyFrom(thread, clones, timeline, messages);
    return { turns, history };
  });

  return {
    threadHistory,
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
      const [timeline, messages] = yield* Effect.all(
        [checkpoints.timeline(thread.id, clones), messagesOf(thread).pipe(Effect.provide(own))],
        { concurrency: 2 },
      );
      return yield* historyFrom(thread, clones, timeline, messages);
    }),
  };
});
