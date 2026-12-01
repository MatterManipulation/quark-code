// Only Code's clone is advanced, and only forward: no checkout, reset or
// write in a thread's worktree, and nothing moved across a rewrite of the
// remote's branch, which Clone again follows instead.
import * as Effect from "effect/Effect";
import { headOf, unfinishedAt } from "../checkpoints/capture.ts";
import { type GitFailure, gitWords } from "../git/failures.ts";
import { CLONE_FAST_FORWARD, Git, RAW_HISTORY, text } from "../git/git.ts";
import { ORIGIN_HEAD, type Repository } from "../thread.ts";
import type { CloneFiles } from "./records.ts";

/** Unread, with where the clone came from kept: a read that fails tells
 * nothing new about it. */
const unread = (failure: GitFailure, fromOrigin: string | undefined): CloneFiles => ({
  defaultBranch: null,
  commit: null,
  files: { _tag: "unread", reason: gitWords(failure).slice(0, 8_000) },
  ...(fromOrigin === undefined ? {} : { fromOrigin }),
});

/** Where the clone's files stand against the remote's default branch, and
 * the commit they may fast-forward to. `former` is the record's
 * `fromOrigin`, which this writes only where the clone's branch is at or
 * inside the remote's tip, read with no replace ref or graft. */
const look = Effect.fn(function* (repository: Repository, former: string | undefined) {
  const git = yield* Git;
  const call = { cwd: repository.clone, repository: repository.id };
  const raw = { ...call, env: RAW_HISTORY };
  const remote = yield* git.run(["symbolic-ref", "--quiet", ORIGIN_HEAD], {
    ...call,
    ok: [1, 128],
  });
  const ref = text(remote.stdout).trim();
  const defaultBranch =
    remote.code === 0 && ref.startsWith("refs/remotes/origin/")
      ? ref.slice("refs/remotes/origin/".length)
      : null;
  const target =
    defaultBranch === null
      ? null
      : yield* git.run(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
          ...raw,
          ok: [1, 128],
        });
  const commit = target?.code === 0 ? text(target.stdout).trim() : null;
  const files = (state: CloneFiles["files"], fromOrigin = former): CloneFiles => ({
    defaultBranch,
    commit,
    files: state,
    ...(fromOrigin === undefined ? {} : { fromOrigin }),
  });
  const behind = (reason: string, forward: string | null = null, fromOrigin = former) => ({
    files: files({ _tag: "behind", reason }, fromOrigin),
    forward,
  });
  if (commit === null || defaultBranch === null)
    return behind("The remote names no default branch with a commit.");
  const head = yield* headOf(repository.clone, repository.id);
  if (head.branch !== defaultBranch)
    return behind(
      head.branch === null
        ? "The clone has no checked-out branch."
        : `The clone is on ${head.branch}; the remote's default branch is ${defaultBranch}.`,
    );
  if (head.head === null) return behind("The clone's branch has no commit.");
  const gitDir = (yield* git.read(["rev-parse", "--absolute-git-dir"], call)).trim();
  const unfinished = unfinishedAt(gitDir);
  if (unfinished !== null) return behind(`The clone has an unfinished ${unfinished}.`);
  const status = yield* git.read(["status", "--porcelain=v1", "--untracked-files=no"], call);
  if (status !== "") return behind("The clone has changed or staged files.");
  if (head.head === commit) return { files: files({ _tag: "current" }, commit), forward: null };
  const upstream = yield* git.run(["rev-parse", "--symbolic-full-name", "@{upstream}"], {
    ...call,
    ok: [128],
  });
  if (upstream.code !== 0 || text(upstream.stdout).trim() !== ref)
    return behind(`The clone does not track origin/${defaultBranch}.`);
  const ancestor = yield* git.run(["merge-base", "--is-ancestor", head.head, commit], {
    ...raw,
    ok: [1],
  });
  if (ancestor.code === 0)
    return behind("The default branch has newer commits.", commit, head.head);
  // Not inside the remote's branch, yet the very commit Code last saw there:
  // the remote's branch was rewritten, and the clone holds nothing of its own.
  // Code doesn't move it across; Clone again replaces it whole.
  if (head.head === former)
    return {
      files: files({
        _tag: "behind",
        reason: "The remote's branch was rewritten. Clone again follows it.",
        rewritten: true,
      }),
      forward: null,
    };
  return behind("The clone has commits of its own.");
});

/** Fresh local facts, read against the remote-tracking refs; no network request. */
export const readCloneFiles = (repository: Repository, former?: string) =>
  Effect.gen(function* () {
    const git = yield* Git;
    return yield* look(repository, former).pipe(
      git.listingOnce,
      Effect.map((looked) => looked.files),
      Effect.catch((failure) => Effect.succeed(unread(failure, former))),
    );
  });

/** A fetched clone follows only its clean default branch, forward, with no
 * commits of its own or unfinished operation (`CLONE_FAST_FORWARD`). Git
 * refuses untracked and ignored-file collisions and a commit made since the
 * look. */
export const followDefault = (repository: Repository, former: string | undefined) =>
  Effect.gen(function* () {
    const git = yield* Git;
    return yield* Effect.gen(function* () {
      const looked = yield* look(repository, former);
      if (looked.forward === null) return looked.files;
      const merged = yield* git
        .run(["-c", "submodule.recurse=false", ...CLONE_FAST_FORWARD, looked.forward], {
          cwd: repository.clone,
          repository: repository.id,
          kind: "write",
        })
        .pipe(
          Effect.as(null),
          Effect.catch((failure) => Effect.succeed(gitWords(failure).slice(0, 8_000))),
        );
      // Fast-forwarded, the branch is at the remote's tip: what a failed look after keeps.
      return merged === null
        ? yield* readCloneFiles(repository, looked.forward)
        : ({ ...looked.files, files: { _tag: "behind", reason: merged } } satisfies CloneFiles);
    }).pipe(
      git.serial(repository.clone),
      git.listingOnce,
      Effect.catch((failure) => Effect.succeed(unread(failure, former))),
    );
  });
