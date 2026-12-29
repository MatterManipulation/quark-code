// The branch a thread's worktree starts from: one of origin's, or none for
// the default branch. Whatever measures a thread against "main" (its diff,
// where its branch stands, its pull request's base, the branches Code won't
// commit or push onto) reads it here. Trusted commands, `.worktreeinclude`
// and the clone's sync stay on the default branch.
import * as Effect from "effect/Effect";
import { Git } from "../git/git.ts";
import type { Worktree } from "../thread.ts";
import { defaultBranch, defaultBranchRef } from "./commands.ts";
import { BRANCHES_LISTED, BranchInvalid, StartBranchMissing } from "./failures.ts";

const ORIGIN_BRANCHES = "refs/remotes/origin/";

/** Refuses a branch name Git doesn't take, or one it would read as an option. */
export const validBranch = Effect.fnUntraced(function* (
  repository: string,
  cwd: string,
  branch: string,
) {
  const git = yield* Git;
  const valid = yield* git.run(["check-ref-format", "--branch", branch], {
    cwd,
    repository,
    ok: [1, 128],
  });
  if (valid.code !== 0 || branch.startsWith("-")) return yield* new BranchInvalid({ branch });
});

/** Origin's branches as the clone last fetched them, by name: the default
 * first, the rest in Git's order. None for a repository made here. */
export const originBranches = Effect.fn("Start.originBranches")(function* (
  repository: string,
  clone: string,
) {
  const git = yield* Git;
  return yield* git.inLook(
    Effect.gen(function* () {
      const listed = (yield* git.read(["for-each-ref", "--format=%(refname)", ORIGIN_BRANCHES], {
        cwd: clone,
        repository,
      }))
        .split("\n")
        .filter((ref) => ref.startsWith(ORIGIN_BRANCHES))
        .map((ref) => ref.slice(ORIGIN_BRANCHES.length))
        .filter((name) => name !== "HEAD");
      if (listed.length === 0) return listed;
      const main = yield* defaultBranch(repository, clone).pipe(
        Effect.catch(() => Effect.succeed(null)),
      );
      return main !== null && listed.includes(main)
        ? [main, ...listed.filter((name) => name !== main)]
        : listed;
    }),
  );
});

/** `start` when origin has it as last fetched; else `START_BRANCH_MISSING`,
 * listing origin's branches for the next pick. A name is matched exactly
 * against the listing, so nothing typed reaches Git as a ref. */
export const checkedStart = Effect.fn("Start.checked")(function* (
  repository: string,
  clone: string,
  start: string,
) {
  const branches = yield* originBranches(repository, clone);
  if (branches.includes(start)) return start;
  return yield* new StartBranchMissing({
    branch: start,
    branches: branches.slice(0, BRANCHES_LISTED),
    more: Math.max(0, branches.length - BRANCHES_LISTED),
  });
});

/** The start a call names, as kept: none when it names the default branch,
 * which a start left out follows, renamed or not; else `start` when origin
 * has it (`checkedStart`). */
export const chosenStart = Effect.fn("Start.chosen")(function* (
  repository: string,
  clone: string,
  start: string,
) {
  const git = yield* Git;
  return yield* git.inLook(
    Effect.gen(function* () {
      const name = yield* checkedStart(repository, clone, start);
      const main = yield* defaultBranch(repository, clone).pipe(
        Effect.catch(() => Effect.succeed(null)),
      );
      return name === main ? null : name;
    }),
  );
});

/** The commit a worktree starting from `start` starts at: origin's branch
 * as just fetched. */
export const startCommit = Effect.fn("Start.commit")(function* (
  repository: string,
  clone: string,
  start: string,
) {
  const git = yield* Git;
  return yield* git.inLook(
    Effect.gen(function* () {
      const name = yield* checkedStart(repository, clone, start);
      return (yield* git.read(
        ["rev-parse", "--verify", "--end-of-options", `${ORIGIN_BRANCHES}${name}^{commit}`],
        { cwd: clone, repository },
      )).trim();
    }),
  );
});

/** The name of the branch the worktree started from: its pull request's base. */
export const startBranch = (worktree: Worktree) =>
  worktree.start === null
    ? defaultBranch(worktree.repositoryId, worktree.clone)
    : Effect.succeed(worktree.start);

/** The branch the worktree started from as a ref any worktree of the clone
 * reads: what its changes and its standing are read against. One origin
 * deleted since (a merged branch, pruned at the next fetch) leaves the
 * commit the worktree started from. Pass `cwd` when already inside a worktree
 * look so shared config/ref queries reuse that folder's cached listing. */
export const startRef = Effect.fn("Start.ref")(function* (
  worktree: Worktree,
  cwd: string = worktree.clone,
) {
  const git = yield* Git;
  return yield* git.inLook(
    Effect.gen(function* () {
      if (worktree.start === null)
        return yield* defaultBranchRef(worktree.repositoryId, worktree.clone, cwd);
      const ref = `${ORIGIN_BRANCHES}${worktree.start}`;
      const there = yield* git.run(["show-ref", "--verify", "--quiet", ref], {
        cwd,
        repository: worktree.repositoryId,
        ok: [1],
      });
      return there.code === 0 ? ref : worktree.base;
    }),
  );
});

/** The branches Code won't commit or push onto from a worktree: the
 * default branch, and the one it started from. */
export const keptBranches = Effect.fn("Start.kept")(function* (worktree: Worktree) {
  const git = yield* Git;
  return yield* git.inLook(
    Effect.gen(function* () {
      const main = yield* defaultBranch(worktree.repositoryId, worktree.clone);
      return worktree.start === null || worktree.start === main ? [main] : [main, worktree.start];
    }),
  );
});
