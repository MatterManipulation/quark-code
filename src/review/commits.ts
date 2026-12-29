// One of the thread's branch commits, as the review panel shows it: the
// list each repository's branch holds since it left the default branch, and
// one chosen from it against its first parent. A commit the list doesn't
// hold is refused, so the panel shows the branch's own work and nothing else
// of the clone.

import type { CodedFailure } from "@matter/sdk";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { Diffs } from "../domain/diffs/diffs.ts";
import { Comparison } from "../domain/diffs/shapes.ts";
import { GitInputInvalid } from "../domain/thread.ts";
import { failureAt } from "../failure.ts";
import type { MembershipId } from "../stored/ids.ts";
import type { Thread } from "../stored/threads.ts";
import { Points } from "./points.ts";
import type { BranchCommits, Section } from "./service.ts";

/** A failure as a section keeps it, at the time it happened. */
export const failed = (failure: CodedFailure) =>
  Effect.map(Clock.currentTimeMillis, (at) => ({
    _tag: "failed" as const,
    failure: failureAt(failure, at),
  }));

export const branchCommits = Effect.fn("branchCommits")(function* (thread: Thread) {
  const diffs = yield* Diffs;
  const present = yield* (yield* Points).present(thread);
  return yield* Effect.forEach(
    present,
    ({ membership, worktree }) =>
      diffs.commits(worktree).pipe(
        Effect.matchEffect({
          onSuccess: (listed) => Effect.succeed({ _tag: "listed" as const, ...listed }),
          onFailure: failed,
        }),
        Effect.map((listed): BranchCommits => ({ membershipId: membership.id, listed })),
      ),
    { concurrency: 4 },
  );
});

export const branchCommit = Effect.fn("branchCommit")(function* (
  thread: Thread,
  membershipId: MembershipId,
  sha: string,
) {
  const diffs = yield* Diffs;
  const there = (yield* (yield* Points).present(thread)).find(
    (each) => each.membership.id === membershipId,
  );
  if (there === undefined) return yield* new GitInputInvalid();
  const { worktree } = there;
  const shown: Section["shown"] = yield* diffs.commits(worktree).pipe(
    Effect.flatMap(({ commits }) =>
      commits.some((each) => each.sha === sha)
        ? diffs.commit(worktree, sha)
        : Effect.fail(new GitInputInvalid()),
    ),
    Effect.matchEffect({
      onSuccess: (comparison) =>
        Effect.succeed({ _tag: "compared" as const, comparison: new Comparison(comparison) }),
      onFailure: (failure) =>
        failure._tag === "GIT_INPUT_INVALID" ? Effect.fail(failure) : failed(failure),
    }),
  );
  return { membershipId, shown } satisfies Section;
});
