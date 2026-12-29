// A thread's worktrees: one per repository, each in its membership's folder,
// made from Code's own clone on the thread's first send, made again at the
// same path when it goes missing, and removed when the thread settles only if
// Git itself would remove it without force and it has no commits of its own.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { lstat, mkdir, readdir, rmdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { StateWriteFailed } from "@matter/sdk";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import {
  type Captured,
  capture,
  headOf,
  localGitDir,
  unfinishedAt,
} from "../checkpoints/capture.ts";
import { OperationUnfinished, type WorktreeMoved } from "../checkpoints/failures.ts";
import { Caught } from "../coded.ts";
import type { GitFailure } from "../git/failures.ts";
import { Git, RAW_HISTORY, text } from "../git/git.ts";
import type { Programs } from "../programs.ts";
import { FORK_HEADS } from "../push/push.ts";
import { type CloneNotReplaced, type RepoGone, RepoSync, type Synced } from "../sync/sync.ts";
import { type MadeHere, Worktree } from "../thread.ts";
import type { Trust } from "../trust.ts";
import {
  type CommandEvent,
  type Commands,
  defaultRef,
  readCommands,
  runCommand,
  SUBMODULE_ARGS,
  SUBMODULES_THERE,
} from "./commands.ts";
import {
  BranchExists,
  BranchGone,
  BranchInvalid,
  BranchTaken,
  type CommandNotStarted,
  DefaultBranchMissing,
  FactsChanged,
  FolderNotMade,
  FolderTaken,
  type NoLoginShell,
  PortsExhausted,
  ScriptUnavailable,
  type StartBranchMissing,
  TeardownFailed,
} from "./failures.ts";
import { copyIncluded, type Included } from "./include.ts";
import { freePort } from "./ports.ts";
import { startCommit } from "./start.ts";

/** Each step of making a worktree, as the person watches it. */
export type SetupEvent =
  | { readonly kind: "running"; readonly step: "fetch" | "worktree" | "include" | "setup" }
  /** The worktree is made and kept, on `wanted` or the next free name after it. */
  | { readonly kind: "made"; readonly worktree: Worktree; readonly wanted: string }
  | { readonly kind: "included"; readonly copied: number; readonly problem: string | null }
  | {
      readonly kind: "setup skipped";
      /** `untrusted`: a setup command not trusted yet; `held`: a commands
       * file asking for something else (its submodules, a teardown) not
       * trusted yet, so none of it is done. */
      readonly reason: "none" | "untrusted" | "held" | "invalid";
    }
  | { readonly kind: "output"; readonly text: string }
  | { readonly kind: "setup ended"; readonly code: number | null }
  /** The agent can start: before setup ends, unless the repository waits for
   * it, and then only once it ended well. */
  | { readonly kind: "ready" };

/** How a worktree being made is written down by its owner, inside the one
 * turn that makes worktrees: its port is the lowest that no worktree holds
 * as of that turn, and it is held from `keep` on, before the next is made.
 * So no two take a port, or a branch, at once. */
export interface Claim<E> {
  readonly heldPorts: Effect.Effect<ReadonlySet<number>, E>;
  readonly keep: (worktree: Worktree) => Effect.Effect<void, E>;
}

/** A worktree that was removed: what is kept of it, for making it again. */
export type Removed = Pick<
  Worktree,
  "repositoryId" | "repository" | "clone" | "path" | "branch" | "base" | "start"
>;

/** A branch there already to work on, a pull request's head: made in the
 * clone at the commit `ref` names once fetched (`fetch`, a refspec, where
 * the clone's own fetch doesn't bring it). `exact`: under its own name, so
 * a push goes back to it; else under the first free name from it. */
export interface BranchOn {
  readonly branch: string;
  readonly ref: string;
  readonly fetch: string | null;
  readonly exact: boolean;
}

/** A new branch by exactly this name, from where the worktree starts. */
export interface BranchNew {
  readonly newBranch: string;
}

/** What a worktree asks for of its branch. */
export type BranchWish = string | BranchOn | BranchNew;

/** A branch taken for a worktree not made yet. */
export interface Taken {
  readonly branch: string;
  readonly base: string;
  /** Files changed or untracked where it was taken, which it leaves there. */
  readonly uncommitted: number;
}

export interface NewWorktree<E> extends Claim<E> {
  /** Where it is made: its membership's folder, by Code's one mapping. */
  readonly path: string;
  /** A clone, fetched first, or a repository made here, which has no remote. */
  readonly repository: Synced | MadeHere;
  /** The branch it wants, such as `code/fix-login`, worked out while the
   * clone fetches; taken already, it gets `-2`, `-3`… Or a branch there
   * already (`BranchOn`), or a new one by that name alone (`BranchNew`). */
  readonly branch: Effect.Effect<BranchWish, E>;
  /** The branch on origin it starts from; none: the default branch. A
   * `BranchOn` starts at its own ref. */
  readonly start: string | null;
}

/** Who makes a repository's first commit, when a thread starts in one that
 * has none: an empty commit on its default branch, for the thread's branch
 * to start from. */
const FIRST_COMMIT = {
  GIT_AUTHOR_NAME: "Code",
  GIT_AUTHOR_EMAIL: "code@matter.invalid",
  GIT_COMMITTER_NAME: "Code",
  GIT_COMMITTER_EMAIL: "code@matter.invalid",
} as const;

/** A worktree's state as the Worktrees list shows it. */
export interface WorktreeFacts {
  readonly repository: string;
  /** The branch Git says HEAD is on now, or null when it is detached. */
  readonly branch: string | null;
  readonly path: string;
  /** Files Git tracks that differ from the branch, staged or not. */
  readonly changed: number;
  readonly untracked: number;
  /** Commits its HEAD, or a ref of its own, has and no branch, tag or remote
   * does: they go with it. */
  readonly loose: number;
  /** Ignored files and folders (a folder Git ignores whole counts once). */
  readonly ignored: number;
  /** Settling removes a worktree with nothing changed, untracked or loose;
   * ignored files go with it. One with work stays, for Delete now. */
  readonly settling: "removes" | "keeps";
  /** What Delete now is bound to: the changed and untracked files, as listed. */
  readonly revision: string;
}

/** The facts that need no snapshot: all a row shows without Delete now. */
export type WorktreeCounts = Omit<WorktreeFacts, "repository" | "branch" | "path" | "revision">;

export type Settled =
  | { readonly kind: "removed" }
  | { readonly kind: "kept"; readonly why: "changes"; readonly facts: WorktreeFacts }
  | {
      readonly kind: "kept";
      readonly why: "teardown failed" | "settle failed";
      /** The end of what the failed command printed. */
      readonly said: string;
      readonly facts: WorktreeFacts;
    };

/** Teardown, or the settle command, may take this long; past it, it is ended. */
const TEARDOWN = Duration.minutes(5);
/** What of a teardown's output its failure says, at most: its end. */
const SAID_TAIL = 2000;
/** `git worktree remove` as Code runs it: without force, Git's own check of
 * what is untracked reads this setting, which may hide those files. */
const REMOVE = ["-c", "status.showUntrackedFiles=normal", "worktree", "remove"] as const;
/** What a size walk reads at most. */
const SIZE_ENTRIES = 500_000;
const SIZE_CONCURRENCY = 32;
const SIZE_TTL_MS = 15_000;
const SIZE_CACHE_LIMIT = 256;

const commandEnv = (worktree: Worktree) => ({
  CODE_REPOSITORY: worktree.repository,
  CODE_WORKTREE: worktree.path,
  PORT: String(worktree.port),
});

/** `git status --porcelain -z` read into counts: renames carry a second path. */
export function statusCounts(out: string) {
  const fields = out.split("\0");
  let changed = 0;
  let untracked = 0;
  let ignored = 0;
  for (let at = 0; at < fields.length; at += 1) {
    const entry = fields[at];
    if (!entry) continue;
    const xy = entry.slice(0, 2);
    if (xy === "??") untracked += 1;
    else if (xy === "!!") ignored += 1;
    else {
      changed += 1;
      if (xy.includes("R") || xy.includes("C")) at += 1;
    }
  }
  return { changed, untracked, ignored };
}

/** What Delete now is bound to: every changed and untracked path as Git
 * lists it, their content (the worktree captured as Git would commit it),
 * the real index entry by entry (`ls-files --stage`: each staged object and
 * conflict stage, so staged content replaced under the same working bytes
 * and status letters is another worktree), and the commit and branch HEAD
 * is on, so the same files on another branch are another worktree. Ignored
 * files go with any removal, so a teardown that clears build output doesn't
 * make the worktree's facts stale. */
const revisionOf = (
  status: string,
  index: string,
  { head, branch, tree }: Captured,
  loose: readonly string[],
) =>
  createHash("sha256")
    .update(
      status
        .split("\0")
        .filter((entry) => !entry.startsWith("!! "))
        .join("\0"),
    )
    .update(`\0${index}`)
    .update(`\0${tree}\0${head ?? ""}\0${branch === null ? "" : `refs/heads/${branch}`}`)
    .update(`\0${loose.join(" ")}`)
    .digest("hex")
    .slice(0, 32);

/** Bytes on disk under `root`, links not followed, up to `SIZE_ENTRIES` entries. */
const sizeOf = (
  root: string,
): Effect.Effect<{ readonly bytes: number; readonly complete: boolean }> =>
  Effect.promise(async (signal) => {
    let complete = true;
    let bytes = 0;
    let seen = 0;
    const dirs = [root];
    const files: string[] = [];
    let active = 0;

    const drain = async (): Promise<void> => {
      while (!signal.aborted) {
        const file = files.pop();
        if (file !== undefined) {
          try {
            const stat = await lstat(file);
            if (stat.isDirectory()) dirs.push(file);
            else bytes += stat.size;
          } catch {
            complete = false;
          }
          continue;
        }
        const folder = dirs.pop();
        if (folder === undefined) return;
        if (seen >= SIZE_ENTRIES) {
          complete = false;
          return;
        }
        try {
          const entries = await readdir(folder, { withFileTypes: true });
          for (const entry of entries) {
            if (seen >= SIZE_ENTRIES) {
              complete = false;
              break;
            }
            seen += 1;
            const full = join(folder, entry.name);
            // Dirent.isDirectory() is false for symlinks, so links are never followed.
            if (entry.isDirectory()) dirs.push(full);
            else files.push(full);
          }
          spawn();
        } catch {
          complete = false;
        }
      }
    };

    const workers: Promise<void>[] = [];
    const spawn = () => {
      while (
        !signal.aborted &&
        active < SIZE_CONCURRENCY &&
        (dirs.length > 0 || files.length > 0)
      ) {
        active += 1;
        workers.push(
          drain().finally(() => {
            active -= 1;
            if (!signal.aborted && (dirs.length > 0 || files.length > 0)) spawn();
          }),
        );
      }
    };
    spawn();
    while (workers.length > 0) {
      const batch = workers.splice(0, workers.length);
      await Promise.all(batch);
    }
    return {
      bytes,
      complete: complete && !signal.aborted && dirs.length === 0 && files.length === 0,
    };
  });

export class Worktrees extends Context.Service<
  Worktrees,
  {
    /** Makes a thread's worktree in one repository, step by step. Setup runs
     * while the stream is read: whoever starts the thread reads it to its end
     * in the thread's scope. */
    readonly create: <E>(
      wanted: NewWorktree<E>,
    ) => Stream.Stream<
      SetupEvent,
      E | WorktreeFailure | PortsExhausted | RepoGone | StateWriteFailed
    >;
    /** Runs the repository's setup alone, in a worktree already made. */
    readonly setup: (worktree: Worktree) => Stream.Stream<SetupEvent, WorktreeFailure>;
    /** Makes a worktree that went missing again at its path, on its branch:
     * what it copied in of the clone's ignored files, or none when the
     * worktree was there. */
    readonly ensure: (
      worktree: Worktree,
    ) => Effect.Effect<Option.Option<Included>, WorktreeFailure>;
    /** Makes a removed worktree again at its path, on its branch, on a port
     * taken now. */
    readonly restore: <E>(
      removed: Removed,
      claim: Claim<E>,
    ) => Effect.Effect<
      { readonly worktree: Worktree; readonly included: Included },
      E | WorktreeFailure | PortsExhausted
    >;
    /** Takes a branch for a worktree to be made later (`restore`), at the
     * commit `from` has checked out, under the first free name from `wish`:
     * its owner holds it (`keep`) from the step that takes it. False, and
     * nothing taken, where `from`'s branch has no commit yet. */
    readonly take: (
      from: Worktree,
      wish: string,
      keep: (taken: Taken) => Effect.Effect<void>,
    ) => Effect.Effect<boolean, GitFailure | BranchInvalid>;
    /** Whether `branch` can be a new one in `repository`: a name Git takes
     * that neither its clone nor origin, as last fetched, has. */
    readonly newBranch: (
      repository: Pick<Synced | MadeHere, "id" | "name" | "clone">,
      branch: string,
    ) => Effect.Effect<void, GitFailure | BranchInvalid | BranchExists>;
    /** Takes back a branch `take` took, unless it has changed since. */
    readonly untake: (from: Worktree, taken: Taken) => Effect.Effect<void>;
    /** Whether a worktree's row is true of the disk: none when nothing is at
     * its path, else the branch its HEAD names (null when detached). What is
     * there is the clone's own registered worktree or refused
     * (`FolderTaken`), and its branch, while HEAD names it, is there
     * (`BranchGone`). It reads, and touches nothing. */
    readonly standing: (
      worktree: Removed,
    ) => Effect.Effect<
      Option.Option<{ readonly branch: string | null }>,
      GitFailure | FolderTaken | BranchGone
    >;
    /** The setup command of the repository's trusted commands, if they have
     * one, and whether they wait for it. */
    readonly setupOf: (
      worktree: Worktree,
    ) => Effect.Effect<{ readonly waits: boolean; readonly command: string | null }, GitFailure>;
    readonly facts: (
      worktree: Worktree,
    ) => Effect.Effect<WorktreeFacts, GitFailure | WorktreeMoved | OperationUnfinished>;
    /** The facts of a worktree that can't be deleted now, by the same rules. */
    readonly counts: (
      worktree: Worktree,
    ) => Effect.Effect<WorktreeCounts, GitFailure | OperationUnfinished>;
    /** Disk size is read separately, so rows appear before an ignored-file walk ends. */
    readonly size: (
      worktree: Worktree,
    ) => Effect.Effect<{ readonly bytes: number; readonly complete: boolean }>;
    /** Removes the worktree after its teardown if Git would remove it without
     * force and it has no loose commits; the branch stays. */
    readonly settle: <E>(
      worktree: Worktree,
      forget: Effect.Effect<void, E>,
      beforeRemove?: Effect.Effect<void>,
    ) => Effect.Effect<Settled, RemovalFailure | E>;
    /** Removes a kept worktree, changes and all, as long as its facts are
     * still the ones shown (`revision`); the branch stays. Its owner writes
     * the removal down (`forget`) in the step that removes it. `ready` is
     * the last look before the folder goes, after the teardown (an agent's
     * allowed action). */
    /** The scripts a worktree's repository names, as trusted now. */
    readonly scripts: (
      worktree: Worktree,
    ) => Effect.Effect<
      { readonly trusted: boolean; readonly names: readonly string[] },
      GitFailure
    >;
    /** Reads a trusted script now and gives its run in the worktree. */
    readonly script: (
      worktree: Worktree,
      name: string,
    ) => Effect.Effect<
      Stream.Stream<CommandEvent, NoLoginShell | CommandNotStarted>,
      GitFailure | ScriptUnavailable
    >;
    readonly deleteNow: <E, F = never>(
      worktree: Worktree,
      revision: string,
      forget: Effect.Effect<void, E>,
      ready?: Effect.Effect<void, F>,
      beforeRemove?: Effect.Effect<void, F>,
    ) => Effect.Effect<void, RemovalFailure | FactsChanged | TeardownFailed | E | F>;
  }
>()("@matter/code/Worktrees") {
  static readonly layer = Layer.effect(
    Worktrees,
    Effect.gen(function* () {
      const git = yield* Git;
      const sync = yield* RepoSync;
      const context = yield* Effect.context<Git | Trust | Programs>();
      /** Guards port selection so two concurrent worktree creations never pick the same port. */
      const making = yield* Semaphore.make(1);
      const reservedPorts = new Set<number>();
      const sizeCache = new Map<
        string,
        {
          readonly at: number;
          readonly result: { readonly bytes: number; readonly complete: boolean };
        }
      >();
      const clearSize = (path: string) => {
        sizeCache.delete(path);
      };

      const refThere = (repository: string, clone: string, ref: string) =>
        git
          .run(["show-ref", "--verify", "--quiet", ref], { cwd: clone, repository, ok: [1] })
          .pipe(Effect.map((ran) => ran.code === 0));

      const symbolic = (repository: string, clone: string, ref: string) =>
        git
          .run(["symbolic-ref", "--quiet", ref], { cwd: clone, repository, ok: [1, 128] })
          .pipe(Effect.map((ran) => ran.code === 0));

      /** Whether anything has the name: a ref, or a symbolic one, which
       * may point at nothing. */
      const refTaken = (repository: string, clone: string, ref: string) =>
        Effect.all([refThere(repository, clone, ref), symbolic(repository, clone, ref)], {
          concurrency: 2,
        }).pipe(Effect.map(([there, pointer]) => there || pointer));

      /** Makes a new branch at `base` under the first free name: `wish`,
       * then `wish-2`, `wish-3`. Git makes it only if no branch has the
       * name, so the name is this worktree's from here on and another's
       * branch is never taken for it. A name the remote has is passed over. */
      const takeBranch = Effect.fn("Worktrees.takeBranch")(function* (
        repository: string,
        clone: string,
        wish: string,
        base: string,
      ) {
        const valid = yield* git.run(["check-ref-format", "--branch", wish], {
          cwd: clone,
          repository,
          ok: [1, 128],
        });
        if (valid.code !== 0 || wish.startsWith("-"))
          return yield* new BranchInvalid({ branch: wish });
        for (let n = 1; n < 100; n += 1) {
          const branch = n === 1 ? wish : `${wish}-${n}`;
          const ref = `refs/heads/${branch}`;
          if (yield* refThere(repository, clone, `refs/remotes/origin/${branch}`)) continue;
          // An empty old value: only if the ref isn't there. The ref itself,
          // never one it points at: a symbolic ref under the name is taken too.
          const made = (ok: readonly number[]) =>
            git.run(["update-ref", "--no-deref", ref, base, ""], {
              cwd: clone,
              repository,
              kind: "write",
              ok,
            });
          if ((yield* made([128])).code === 0) return branch;
          // Refused for a reason other than the name being taken: in Git's own words.
          if (!(yield* refTaken(repository, clone, ref))) {
            yield* made([]);
            return branch;
          }
        }
        return yield* new BranchInvalid({ branch: wish });
      });

      /** Makes `branch` at `base` under that exact name, or refuses: a
       * pull request's head branch, pushed back to by its name. */
      const takeExact = Effect.fn("Worktrees.takeExact")(function* (
        repository: string,
        clone: string,
        branch: string,
        base: string,
      ) {
        const valid = yield* git.run(["check-ref-format", "--branch", branch], {
          cwd: clone,
          repository,
          ok: [1, 128],
        });
        if (valid.code !== 0 || branch.startsWith("-")) return yield* new BranchInvalid({ branch });
        const ref = `refs/heads/${branch}`;
        const made = (ok: readonly number[]) =>
          git.run(["update-ref", "--no-deref", ref, base, ""], {
            cwd: clone,
            repository,
            kind: "write",
            ok,
          });
        if ((yield* made([128])).code === 0) return branch;
        if (yield* refTaken(repository, clone, ref)) return yield* new BranchTaken({ branch });
        // Refused for another reason: in Git's own words.
        yield* made([]);
        return branch;
      });

      const newBranch = Effect.fn("Worktrees.newBranch")(function* (
        { id, name, clone }: Pick<Synced | MadeHere, "id" | "name" | "clone">,
        branch: string,
      ) {
        yield* git.inLook(
          Effect.gen(function* () {
            const valid = yield* git.run(["check-ref-format", "--branch", branch], {
              cwd: clone,
              repository: id,
              ok: [1, 128],
            });
            if (valid.code !== 0 || branch.startsWith("-"))
              return yield* new BranchInvalid({ branch });
            for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`])
              if (yield* refTaken(id, clone, ref))
                return yield* new BranchExists({ branch, repository: name });
          }),
        );
      });

      /** Makes the new branch of that name at `base`, or refuses: looked for
       * again, since the fetch may have brought it, and taken by Git alone. */
      const takeNew = (repository: Synced | MadeHere, branch: string, base: string) =>
        Effect.andThen(
          newBranch(repository, branch),
          takeExact(repository.id, repository.clone, branch, base),
        ).pipe(
          Effect.catchTag("BRANCH_TAKEN", () =>
            Effect.fail(new BranchExists({ branch, repository: repository.name })),
          ),
        );

      /** The commit a branch there already starts from, fetched first where it must be. */
      const startOf = Effect.fn("Worktrees.startOf")(function* (
        repository: string,
        name: string,
        clone: string,
        on: BranchOn,
      ) {
        if (on.fetch !== null)
          yield* git.run(["fetch", "--no-tags", "origin", on.fetch], {
            cwd: clone,
            repository,
            kind: "fetch",
          });
        const found = yield* git.run(
          ["rev-parse", "--verify", "--quiet", "--end-of-options", `${on.ref}^{commit}`],
          { cwd: clone, repository, ok: [1] },
        );
        if (found.code !== 0) return yield* new BranchGone({ branch: on.branch, repository: name });
        return text(found.stdout).trim();
      });

      /** Takes back a branch `takeBranch` made, unless it has changed since:
       * a commit on it is somebody's work, and so is whatever a symbolic ref
       * put in its place points at. The name itself was made for this
       * worktree a moment ago, by Git, only because nothing had it: one who
       * writes over it between the look below and the delete loses the name,
       * never a commit or the ref it pointed at. */
      const dropBranch = (repository: string, clone: string, branch: string, base: string) =>
        Effect.gen(function* () {
          const ref = `refs/heads/${branch}`;
          if (yield* symbolic(repository, clone, ref)) return;
          yield* git.run(["update-ref", "--no-deref", "-d", ref, base], {
            cwd: clone,
            repository,
            kind: "write",
          });
        }).pipe(Effect.ignore);

      /** The commit a new branch starts from when none is chosen: the default branch's. A
       * repository made here with no commit yet gets its first, an empty one. */
      const baseOf = Effect.fn("Worktrees.baseOf")(function* (repository: string, clone: string) {
        return yield* git.inLook(
          Effect.gen(function* () {
            const ref = yield* defaultRef(repository, clone);
            if (ref !== "HEAD") {
              const found = yield* git.run(
                ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`],
                { cwd: clone, repository, ok: [1] },
              );
              // Origin's HEAD names no branch the clone has: an empty repository's, or one gone.
              if (found.code !== 0) return yield* new DefaultBranchMissing();
              return text(found.stdout).trim();
            }
            return yield* git.serial(clone)(
              git.inLook(
                Effect.gen(function* () {
                  const born = yield* git.run(
                    ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
                    {
                      cwd: clone,
                      repository,
                      ok: [1],
                    },
                  );
                  if (born.code === 0) return text(born.stdout).trim();
                  // Git reads no input here, so `mktree` writes the empty tree.
                  const tree = (yield* git.read(["mktree"], {
                    cwd: clone,
                    repository,
                    kind: "write",
                  })).trim();
                  const first = (yield* git.read(["commit-tree", tree, "-m", "Initial commit"], {
                    cwd: clone,
                    repository,
                    kind: "write",
                    env: FIRST_COMMIT,
                  })).trim();
                  // Without --no-deref on purpose: HEAD of a repository made here is
                  // symbolic to its unborn default branch, and the first commit is
                  // that branch's, so the update follows HEAD to create it. The ""
                  // old value refuses if the branch was born meanwhile.
                  yield* git.run(["update-ref", "HEAD", first, ""], {
                    cwd: clone,
                    repository,
                    kind: "write",
                  });
                  return first;
                }),
              ),
            );
          }),
        );
      });

      /** Git's record of the worktree at `path`, or none: read from the
       * clone, never from inside a folder that may be someone's. */
      const recordAt = (repository: string, clone: string, path: string) =>
        Effect.map(
          git.read(["worktree", "list", "--porcelain", "-z"], {
            cwd: clone,
            repository,
            kind: "read",
          }),
          (listed) => {
            const same = new Set([path]);
            if (existsSync(path)) same.add(realpathSync(path));
            for (const record of listed.split("\0\0")) {
              const lines = record.split("\0");
              const at = lines.find((line) => line.startsWith("worktree "))?.slice(9);
              if (at === undefined || !same.has(at)) continue;
              return { branch: lines.find((line) => line.startsWith("branch "))?.slice(7) ?? null };
            }
            return null;
          },
        );

      /** The branch that record names, or none. */
      const branchAt = (repository: string, clone: string, path: string) =>
        Effect.map(recordAt(repository, clone, path), (record) => record?.branch ?? null);

      /** Whether the folder at `path` and one of the Git directories in
       * `admins`, a clone's own, name each other, as Git links a worktree:
       * files read as they are, no command run in a folder that may be
       * someone's. Anything else, or unreadable, is not it. */
      const linked = (path: string, admins: string) => {
        try {
          if (!lstatSync(path).isDirectory() || !lstatSync(join(path, ".git")).isFile())
            return false;
          const named = /^gitdir: (.+?)\r?\n?$/.exec(readFileSync(join(path, ".git"), "utf8"))?.[1];
          if (named === undefined) return false;
          const admin = realpathSync(resolve(path, named));
          const back = readFileSync(join(admin, "gitdir"), "utf8").trim();
          return (
            dirname(admin) === realpathSync(admins) &&
            realpathSync(resolve(admin, back)) === realpathSync(join(path, ".git"))
          );
        } catch {
          return false;
        }
      };

      const standing = Effect.fn("Worktrees.standing")(function* (worktree: Removed) {
        const { repositoryId, clone, path, branch } = worktree;
        if (!existsSync(path)) return Option.none();
        return yield* git.inLook(
          Effect.gen(function* () {
            const [adminsOut, record] = yield* Effect.all(
              [
                git.read(["rev-parse", "--path-format=absolute", "--git-path", "worktrees"], {
                  cwd: clone,
                  repository: repositoryId,
                }),
                recordAt(repositoryId, clone, path),
              ],
              { concurrency: 2 },
            );
            const admins = adminsOut.replace(/\r?\n$/, "");
            if (record === null || !linked(path, admins)) return yield* new FolderTaken({ path });
            const on = record.branch?.replace(/^refs\/heads\//, "") ?? null;
            if (on === branch && !(yield* refThere(repositoryId, clone, `refs/heads/${branch}`)))
              return yield* new BranchGone({ branch, repository: worktree.repository });
            return Option.some({ branch: on });
          }),
        );
      });

      const take = Effect.fn("Worktrees.take")(function* (
        from: Worktree,
        wish: string,
        keep: (taken: Taken) => Effect.Effect<void>,
      ) {
        const { repositoryId, clone } = from;
        const { changed, untracked } = statusCounts(yield* statusOf(from));
        // The clone's turn: it is never replaced under a branch being taken.
        return yield* git.serial(clone)(
          git.inLook(
            Effect.gen(function* () {
              const { head: base } = yield* headOf(from.path, repositoryId);
              if (base === null) return false;
              yield* takeBranch(repositoryId, clone, wish, base).pipe(
                Effect.flatMap((branch) =>
                  keep({ branch, base, uncommitted: changed + untracked }),
                ),
                Effect.uninterruptible,
              );
              return true;
            }),
          ),
        );
      }, Effect.provide(context));

      const untake = ({ repositoryId, clone }: Worktree, { branch, base }: Taken) =>
        git.serial(clone)(dropBranch(repositoryId, clone, branch, base));

      /** Takes back what this add made at `path`, never with force: the
       * worktree Git records there on `branch` (made for this add, so Code's),
       * removed only if Git takes it as clean, then the folder Code made, only
       * if it is empty. Anything else stays as it is: whether something did. */
      const unkept = (repository: string, clone: string, path: string, branch: string) =>
        Effect.gen(function* () {
          clearSize(path);
          const call = { cwd: clone, repository, kind: "write", ok: [128] } as const;
          if ((yield* branchAt(repository, clone, path)) === `refs/heads/${branch}`) {
            // A lock on Code's own add is that add's: Git holds it while adding.
            yield* git.run(["worktree", "unlock", "--", path], call);
            yield* git.run([...REMOVE, "--", path], call);
            yield* git.run(["worktree", "prune"], { cwd: clone, repository, kind: "write" });
          }
          // Only an empty folder goes: rmdir refuses one with anything in it.
          yield* Effect.tryPromise({
            try: () => rmdir(path),
            catch: (cause) => new Caught({ cause }),
          }).pipe(Effect.catch(() => Effect.void));
          return existsSync(path) ? ("left" as const) : ("cleared" as const);
        });

      /** `git worktree add` at a membership's own path, by whoever holds the
       * clone's turn, into a folder Code makes for it, exclusively: anything
       * already at the path is someone's, a worktree made by hand or one a
       * stopped Code left included, and is refused, named, and left as it
       * is. Git's record of a worktree whose folder is gone is cleared first,
       * which touches no file. An add that fails takes back only what is
       * provably its own (`unkept`); if anything else is at the path then, it
       * is refused the same way. */
      const addWorktree = (repository: string, clone: string, path: string, branch: string) =>
        Effect.gen(function* () {
          // Made by Code, or already someone's (EEXIST); any other refusal of
          // the disk is said with the system's code.
          const made = yield* Effect.gen(function* () {
            yield* Effect.tryPromise({
              try: () => mkdir(dirname(path), { recursive: true }),
              catch: (cause) => new Caught({ cause }),
            });
            yield* Effect.tryPromise({
              try: () => mkdir(path),
              catch: (cause) => new Caught({ cause }),
            });
            return true;
          }).pipe(
            Effect.catchIf(
              ({ cause }) => (cause as NodeJS.ErrnoException).code === "EEXIST",
              () => Effect.succeed(false),
            ),
            Effect.mapError(
              ({ cause }) =>
                new FolderNotMade({
                  path,
                  reason: (cause as NodeJS.ErrnoException).code ?? String(cause),
                }),
            ),
          );
          if (!made) return yield* new FolderTaken({ path });
          const call = { cwd: clone, repository, kind: "write", ok: [128] } as const;
          // With nothing at the path, a lock Git still holds on it is a stopped add's.
          yield* git.run(["worktree", "unlock", "--", path], call);
          yield* git.run(["worktree", "prune"], { cwd: clone, repository, kind: "write" });
          yield* git
            .run(["worktree", "add", "--", path, branch], { cwd: clone, repository, kind: "clone" })
            .pipe(
              Effect.onInterrupt(() => Effect.ignore(unkept(repository, clone, path, branch))),
              Effect.catch((failure) =>
                Effect.flatMap(
                  Effect.orElseSucceed(
                    unkept(repository, clone, path, branch),
                    () => "left" as const,
                  ),
                  (left) => Effect.fail(left === "left" ? new FolderTaken({ path }) : failure),
                ),
              ),
            );
        });

      /** Reserves the lowest port no worktree holds now and nothing listens on,
       * holding `making` only while picking and reserving the port so unrelated
       * clones can run `git worktree add` in parallel. Released after `use`
       * finishes (including `claim.keep` or cleanup on failure/interruption). */
      const withPort = <E, A, E2, R>(
        claim: Claim<E>,
        use: (port: number) => Effect.Effect<A, E2, R>,
      ) =>
        Effect.gen(function* () {
          let reserved: number | null = null;
          return yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const port = yield* restore(
                making.withPermit(
                  Effect.gen(function* () {
                    const held = yield* claim.heldPorts;
                    const unavailable =
                      reservedPorts.size === 0 ? held : new Set([...held, ...reservedPorts]);
                    const free = yield* freePort(unavailable);
                    if (free === null) return yield* new PortsExhausted();
                    reservedPorts.add(free);
                    reserved = free;
                    return free;
                  }),
                ),
              );
              return yield* restore(use(port));
            }).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  if (reserved !== null) reservedPorts.delete(reserved);
                }),
              ),
            ),
          );
        });

      /** Adds a worktree and has its owner keep it. One that can't be kept
       * is removed again, and `undo` takes back what the add made beside it,
       * so the disk never holds a worktree no record knows. Once the add has
       * ended, how keeping it ended decides alone: a stop that arrives while
       * its owner writes waits for the write, and never removes a worktree a
       * record has. */
      const addKept = <E, E2, R>(
        claim: Claim<E>,
        worktree: Worktree,
        add: Effect.Effect<void, E2, R>,
        undo: Effect.Effect<void> = Effect.void,
      ) =>
        Effect.uninterruptibleMask((stoppable) =>
          stoppable(add).pipe(
            Effect.andThen(
              claim
                .keep(worktree)
                .pipe(
                  Effect.onError(() =>
                    Effect.ignore(
                      unkept(worktree.repositoryId, worktree.clone, worktree.path, worktree.branch),
                    ),
                  ),
                ),
            ),
            Effect.onError(() => undo),
            Effect.tap(() => Effect.sync(() => clearSize(worktree.path))),
            Effect.as(worktree),
          ),
        );

      const make = <E>(wanted: NewWorktree<E>, branchWish: BranchWish) =>
        Effect.gen(function* () {
          const { repository, path } = wanted;
          const { clone } = repository;
          const on = typeof branchWish !== "string" && "ref" in branchWish ? branchWish : null;
          const base =
            on !== null
              ? yield* startOf(repository.id, repository.name, clone, on)
              : wanted.start === null
                ? yield* baseOf(repository.id, clone)
                : yield* startCommit(repository.id, clone, wanted.start);
          return yield* git.serial(clone)(
            withPort(wanted, (port) =>
              git.inLook(
                Effect.gen(function* () {
                  const branch =
                    typeof branchWish === "string"
                      ? yield* takeBranch(repository.id, clone, branchWish, base)
                      : "newBranch" in branchWish
                        ? yield* takeNew(repository, branchWish.newBranch, base)
                        : branchWish.exact
                          ? yield* takeExact(repository.id, clone, branchWish.branch, base)
                          : yield* takeBranch(repository.id, clone, branchWish.branch, base);
                  // A fork's head, fetched from its pull request, is marked never to be pushed.
                  if (on !== null && on.fetch !== null)
                    yield* git.run(["update-ref", `${FORK_HEADS}${branch}`, base], {
                      cwd: clone,
                      repository: repository.id,
                      kind: "write",
                    });
                  const worktree = new Worktree({
                    repositoryId: repository.id,
                    repository: repository.name,
                    clone,
                    path,
                    branch,
                    base,
                    start: wanted.start,
                    port,
                  });
                  // The branch made for a worktree that wasn't kept goes with it.
                  return yield* addKept(
                    wanted,
                    worktree,
                    addWorktree(repository.id, clone, path, branch),
                    dropBranch(repository.id, clone, branch, base),
                  );
                }),
              ),
            ),
          );
        });

      /** Runs the setup, if trusted: whether it ended well, or there was none. */
      const runSetup = (
        worktree: Worktree,
        commands: Commands,
        offer: (event: SetupEvent) => Effect.Effect<void>,
      ) =>
        Effect.gen(function* () {
          if (commands.kind !== "trusted" || commands.commands.setup === undefined) {
            yield* offer({
              kind: "setup skipped",
              reason:
                commands.kind === "trusted"
                  ? "none"
                  : commands.kind === "untrusted" && commands.commands.setup === undefined
                    ? "held"
                    : commands.kind,
            });
            return true;
          }
          yield* offer({ kind: "running", step: "setup" });
          const code = yield* runCommand(
            commands.commands.setup,
            worktree.path,
            commandEnv(worktree),
          ).pipe(
            Stream.runFoldEffect(
              () => null as number | null,
              (ended, event) =>
                offer(
                  event.kind === "output" ? event : { kind: "setup ended", code: event.code },
                ).pipe(Effect.as(event.kind === "ended" ? event.code : ended)),
            ),
            Effect.ensuring(Effect.sync(() => clearSize(worktree.path))),
          );
          return code === 0;
        });

      /** Whether Git has set submodules up in the worktree already: a
       * submodule's Git directory under the worktree's own, or a submodule's
       * folder holding a `.git`. An update reuses either, with the settings
       * in it, which an agent can write and `Git.run` doesn't read; where
       * neither is there, every submodule it reads is one it cloned itself. */
      const submodulesThere = (worktree: Removed) =>
        git.inLook(
          Effect.gen(function* () {
            const call = { cwd: worktree.path, repository: worktree.repositoryId };
            const modules = yield* git.read(
              ["rev-parse", "--path-format=absolute", "--git-path", "modules"],
              call,
            );
            if (existsSync(modules.replace(/\n$/, ""))) return true;
            const index = yield* git.read(["ls-files", "--stage", "-z"], call);
            // `<mode> <object> <stage>\t<path>`; a submodule's mode is 160000.
            return index
              .split("\0")
              .some(
                (entry) =>
                  entry.startsWith("160000 ") &&
                  existsSync(join(worktree.path, entry.slice(entry.indexOf("\t") + 1), ".git")),
              );
          }),
        );

      /** Its submodules, where the trusted commands ask: part of making a
       * worktree, the first time and every time again (restored, repaired),
       * and only where Git hasn't set them up yet (`submodulesThere`); else
       * `say` tells the person how to update them themselves. */
      const submodulesIn = (
        worktree: Removed,
        commands: Commands,
        say: (text: string) => Effect.Effect<void>,
      ) =>
        commands.kind === "trusted" && commands.commands.submodules === true
          ? Effect.gen(function* () {
              if (yield* submodulesThere(worktree)) return yield* say(SUBMODULES_THERE);
              yield* git.run([...SUBMODULE_ARGS, "--quiet"], {
                cwd: worktree.path,
                repository: worktree.repositoryId,
                kind: "clone",
              });
            })
          : Effect.void;

      const create = <E>(wanted: NewWorktree<E>) =>
        Stream.callback<
          SetupEvent,
          E | WorktreeFailure | PortsExhausted | RepoGone | StateWriteFailed
        >((queue) =>
          Effect.gen(function* () {
            const offer = (event: SetupEvent) => Queue.offer(queue, event).pipe(Effect.asVoid);
            yield* offer({ kind: "running", step: "fetch" });
            const { repository } = wanted;
            const [, branch] = yield* Effect.all(
              [repository.source === null ? Effect.void : sync.recent(repository), wanted.branch],
              { concurrency: 2 },
            );
            // Trust is read from the default branch just fetched, before any
            // of the repository's commands runs.
            const commands = yield* readCommands(repository.id, repository.clone);
            yield* offer({ kind: "running", step: "worktree" });
            const worktree = yield* make(wanted, branch);
            yield* submodulesIn(worktree, commands, (text) => offer({ kind: "output", text }));
            yield* offer({
              kind: "made",
              worktree,
              wanted:
                typeof branch === "string"
                  ? branch
                  : "newBranch" in branch
                    ? branch.newBranch
                    : branch.branch,
            });
            yield* offer({ kind: "running", step: "include" });
            yield* offer({
              kind: "included",
              ...(yield* copyIncluded(repository.id, repository.clone, worktree.path)),
            });
            const waits = commands.kind === "trusted" && commands.commands.waitForSetup === true;
            if (!waits) yield* offer({ kind: "ready" });
            const ended = yield* runSetup(worktree, commands, offer);
            // A repository that waits for its setup starts its agent only on one that ended well.
            if (waits && ended) yield* offer({ kind: "ready" });
            yield* Queue.end(queue);
          }).pipe(Effect.provide(context)),
        );

      /** Runs the repository's setup in a worktree that is there: Try again,
       * or the first run once the person trusts its commands, which prepares
       * the worktree as its first making would have (its submodules). */
      const setup = (worktree: Worktree) =>
        Stream.callback<SetupEvent, WorktreeFailure>((queue) =>
          Effect.gen(function* () {
            const offer = (event: SetupEvent) => Queue.offer(queue, event).pipe(Effect.asVoid);
            const commands = yield* readCommands(worktree.repositoryId, worktree.clone);
            yield* submodulesIn(worktree, commands, (text) => offer({ kind: "output", text }));
            yield* runSetup(worktree, commands, offer);
            yield* Queue.end(queue);
          }).pipe(Effect.provide(context)),
        );

      /** A worktree at its path again, on its branch, by whoever holds the
       * clone's turn. Code never deletes a thread's branch; one that went is
       * the person's to explain. */
      const again = Effect.fn("Worktrees.again")(function* (worktree: Removed) {
        const { repositoryId, clone, branch, path } = worktree;
        yield* git.inLook(
          Effect.gen(function* () {
            if (!(yield* refThere(repositoryId, clone, `refs/heads/${branch}`)))
              return yield* new BranchGone({ branch, repository: worktree.repository });
            yield* addWorktree(repositoryId, clone, path, branch);
          }),
        );
        clearSize(path);
      }, Effect.provide(context));

      /** A worktree made again prepared as its first making was: its
       * submodules, where the trusted commands ask, then the clone's ignored
       * files it takes. */
      const included = (worktree: Removed) =>
        Effect.gen(function* () {
          const commands = yield* readCommands(worktree.repositoryId, worktree.clone);
          // Made again after a prune, it has no submodules yet: a line here is only kept.
          yield* submodulesIn(worktree, commands, (text) => Effect.logInfo(text.trim()));
          const copied = yield* copyIncluded(worktree.repositoryId, worktree.clone, worktree.path);
          clearSize(worktree.path);
          return copied;
        }).pipe(Effect.provide(context));

      const ensure = (worktree: Worktree) =>
        Effect.suspend(() =>
          existsSync(worktree.path)
            ? Effect.succeed(Option.none<Included>())
            : again(worktree).pipe(
                git.serial(worktree.clone),
                Effect.andThen(included(worktree)),
                Effect.asSome,
              ),
        );

      const restore = <E>(removed: Removed, claim: Claim<E>) =>
        git
          .serial(removed.clone)(
            withPort(claim, (port) =>
              addKept(claim, new Worktree({ ...removed, port }), again(removed)),
            ),
          )
          .pipe(
            Effect.flatMap((worktree) =>
              Effect.map(included(worktree), (copied) => ({ worktree, included: copied })),
            ),
          );

      const statusOf = (worktree: Worktree) =>
        git.read(
          ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching"],
          { cwd: worktree.path, repository: worktree.repositoryId },
        );

      /** The real index as Git lists it, entry by entry: it reads the
       * index and writes nothing. */
      const indexOf = (worktree: Worktree) =>
        git.read(["ls-files", "--stage", "-z"], {
          cwd: worktree.path,
          repository: worktree.repositoryId,
        });

      /** The worktree's loose commits, as it is at `head`. History is read as
       * it is: a replace ref or a graft could make one look held. */
      const looseAt = (worktree: Worktree, head: string | null, ...options: readonly string[]) =>
        head === null
          ? Effect.succeed<readonly string[]>([])
          : git
              .read(
                [
                  "rev-list",
                  ...options,
                  head,
                  "--glob=refs/worktree",
                  "--not",
                  "--branches",
                  "--tags",
                  "--remotes",
                  "--",
                ],
                { cwd: worktree.path, repository: worktree.repositoryId, env: RAW_HISTORY },
              )
              .pipe(Effect.map((said) => said.split("\n").filter((id) => id !== "")));

      /** What Delete now is bound to, as of now: no size walk. */
      const revisionNow = Effect.fnUntraced(function* (worktree: Worktree) {
        return yield* git.listingOnce(
          Effect.gen(function* () {
            const [status, index, captured] = yield* Effect.all(
              [
                statusOf(worktree),
                indexOf(worktree),
                capture(worktree.path, worktree.repositoryId),
              ],
              { concurrency: 3 },
            );
            return revisionOf(status, index, captured, yield* looseAt(worktree, captured.head));
          }),
        );
      });

      const countsOf = (status: string, loose: readonly string[]): WorktreeCounts => {
        const counts = statusCounts(status);
        return {
          ...counts,
          loose: loose.length,
          settling: counts.changed + counts.untracked + loose.length === 0 ? "removes" : "keeps",
        };
      };

      const counts = Effect.fn("Worktrees.counts")(
        function* (worktree: Worktree) {
          const { path, repositoryId: repository } = worktree;
          const [status, loose] = yield* Effect.all(
            [
              statusOf(worktree),
              // A branch with no commit yet has none: its HEAD names nothing.
              looseAt(worktree, "HEAD", "--ignore-missing"),
            ],
            { concurrency: 2 },
          );
          // Refused as its snapshot would be.
          const operation = unfinishedAt(
            localGitDir(path) ??
              (yield* git.read(["rev-parse", "--absolute-git-dir"], {
                cwd: path,
                repository,
              })).trim(),
          );
          if (operation !== null) return yield* new OperationUnfinished({ path, operation });
          return countsOf(status, loose);
        },
        git.listingOnce,
        Effect.provide(context),
      );

      const facts = Effect.fn("Worktrees.facts")(
        function* (worktree: Worktree) {
          const [status, index, captured] = yield* Effect.all(
            [statusOf(worktree), indexOf(worktree), capture(worktree.path, worktree.repositoryId)],
            { concurrency: 3 },
          );
          const loose = yield* looseAt(worktree, captured.head);
          return {
            repository: worktree.repository,
            branch: captured.branch,
            path: worktree.path,
            ...countsOf(status, loose),
            revision: revisionOf(status, index, captured, loose),
          } satisfies WorktreeFacts;
        },
        // One look: the worktree's settings are listed once for its many commands.
        git.listingOnce,
        Effect.provide(context),
      );

      /** Runs the repository's `teardown` or `settle`, read and trusted as
       * of now: whether it ended well (or there was none to run), and the
       * end of what it printed. */
      const runNamed = Effect.fn("Worktrees.runNamed")(function* (
        worktree: Worktree,
        name: "teardown" | "settle",
      ) {
        const commands = yield* readCommands(worktree.repositoryId, worktree.clone);
        const command = commands.kind === "trusted" ? commands.commands[name] : undefined;
        if (command === undefined) return { ok: true, said: "" };
        const ended = yield* runCommand(command, worktree.path, commandEnv(worktree)).pipe(
          Stream.runFold(
            () => ({ code: null as number | null, said: "" }),
            (so, event) =>
              event.kind === "ended"
                ? { ...so, code: event.code }
                : { ...so, said: (so.said + event.text).slice(-SAID_TAIL) },
          ),
          Effect.timeoutOption(TEARDOWN),
        );
        return {
          ok: ended._tag === "Some" && ended.value.code === 0,
          said: ended._tag === "Some" ? ended.value.said.trim() : "",
        };
      });
      const tearDown = (worktree: Worktree) => runNamed(worktree, "teardown");

      /** Removes the worktree and has its owner write that down, as one
       * step no stop divides: a row never says present of a folder Code
       * removed. Answers Git's refusal when it kept the worktree. */
      const removed = <E>(worktree: Worktree, force: boolean, forget: Effect.Effect<void, E>) =>
        git
          .run([...REMOVE, ...(force ? ["--force"] : []), "--", worktree.path], {
            cwd: worktree.clone,
            repository: worktree.repositoryId,
            kind: "write",
          })
          .pipe(
            Effect.as(null),
            Effect.catchTag("GIT_FAILED", (refused) => Effect.succeed(refused)),
            Effect.tap((refused) =>
              refused === null
                ? Effect.sync(() => clearSize(worktree.path)).pipe(Effect.andThen(forget))
                : Effect.void,
            ),
            Effect.uninterruptible,
          );

      const settle = <E>(
        worktree: Worktree,
        forget: Effect.Effect<void, E>,
        beforeRemove: Effect.Effect<void> = Effect.void,
      ) =>
        Effect.gen(function* () {
          // The repository's settle command runs in every worktree of a
          // settling thread, kept or not; one that fails keeps it.
          const settleRan = yield* runNamed(worktree, "settle");
          if (!settleRan.ok)
            return {
              kind: "kept",
              why: "settle failed",
              said: settleRan.said,
              facts: yield* facts(worktree),
            } as const;
          const before = yield* facts(worktree);
          if (before.settling === "keeps")
            return { kind: "kept", why: "changes", facts: before } as const;
          const torn = yield* tearDown(worktree);
          if (!torn.ok)
            return {
              kind: "kept",
              why: "teardown failed",
              said: torn.said,
              facts: yield* facts(worktree),
            } as const;
          // Git decides: what the teardown left changed keeps the worktree, as
          // does a commit it left loose, which Git doesn't look for. Git
          // refusing for another reason (a lock, submodules) is its own failure.
          yield* beforeRemove;
          const refused = yield* git.serial(worktree.clone)(
            git.inLook(
              Effect.gen(function* () {
                const { head } = yield* headOf(worktree.path, worktree.repositoryId);
                if ((yield* looseAt(worktree, head)).length > 0) return "loose" as const;
                return yield* removed(worktree, false, forget);
              }),
            ),
          );
          if (refused === null) return { kind: "removed" } as const;
          const after = yield* facts(worktree);
          if (refused !== "loose" && after.settling === "removes") return yield* refused;
          return { kind: "kept", why: "changes", facts: after } as const;
        }).pipe(Effect.provide(context), Effect.withSpan("Worktrees.settle"));

      const deleteNow = <E, F = never>(
        worktree: Worktree,
        revision: string,
        forget: Effect.Effect<void, E>,
        ready: Effect.Effect<void, F> = Effect.void as Effect.Effect<void, F>,
        beforeRemove: Effect.Effect<void, F> = Effect.void as Effect.Effect<void, F>,
      ) =>
        Effect.gen(function* () {
          const still = revisionNow(worktree).pipe(
            Effect.flatMap((now) =>
              now === revision
                ? Effect.void
                : Effect.fail(new FactsChanged({ path: worktree.path })),
            ),
          );
          yield* still;
          const torn = yield* tearDown(worktree);
          if (!torn.ok) return yield* new TeardownFailed({ path: worktree.path, said: torn.said });
          yield* beforeRemove;
          // Check again after teardown and any script shutdown, which may write files.
          const refused = yield* git.serial(worktree.clone)(
            still.pipe(Effect.andThen(ready), Effect.andThen(removed(worktree, true, forget))),
          );
          if (refused !== null) return yield* refused;
        }).pipe(Effect.provide(context), Effect.withSpan("Worktrees.deleteNow"));

      const setupOf = (worktree: Worktree) =>
        readCommands(worktree.repositoryId, worktree.clone).pipe(
          Effect.map((read) => {
            const trusted = read.kind === "trusted" ? read.commands : undefined;
            return { waits: trusted?.waitForSetup === true, command: trusted?.setup ?? null };
          }),
          Effect.provide(context),
        );

      const scriptsOf = (worktree: Worktree) =>
        readCommands(worktree.repositoryId, worktree.clone).pipe(Effect.provide(context));

      return Worktrees.of({
        scripts: (worktree) =>
          Effect.map(scriptsOf(worktree), (commands) =>
            commands.kind === "trusted" || commands.kind === "untrusted"
              ? {
                  trusted: commands.kind === "trusted",
                  names: (commands.commands.scripts ?? []).map((each) => each.name),
                }
              : { trusted: false, names: [] },
          ),
        script: (worktree, name) =>
          Effect.flatMap(scriptsOf(worktree), (commands) => {
            const command =
              commands.kind === "trusted"
                ? commands.commands.scripts?.find((each) => each.name === name)?.command
                : undefined;
            return command === undefined
              ? Effect.fail(new ScriptUnavailable({ script: name }))
              : Effect.succeed(
                  runCommand(command, worktree.path, commandEnv(worktree)).pipe(
                    Stream.provideContext(context),
                  ),
                );
          }),
        size: (worktree) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const cached = sizeCache.get(worktree.path);
            if (cached !== undefined && now - cached.at < SIZE_TTL_MS) return cached.result;
            const result = yield* sizeOf(worktree.path);
            sizeCache.delete(worktree.path);
            sizeCache.set(worktree.path, { at: now, result });
            if (sizeCache.size > SIZE_CACHE_LIMIT) {
              const oldest = sizeCache.keys().next().value;
              if (oldest !== undefined) sizeCache.delete(oldest);
            }
            return result;
          }),
        create,
        setup,
        ensure,
        restore,
        take,
        newBranch,
        untake,
        standing,
        setupOf,
        facts,
        counts,
        settle,
        deleteNow,
      });
    }),
  );
}

/** What looking at a worktree, tearing it down and removing it can fail with. */
export type RemovalFailure =
  | GitFailure
  | WorktreeMoved
  | OperationUnfinished
  | NoLoginShell
  | CommandNotStarted;

export type WorktreeFailure =
  | GitFailure
  | WorktreeMoved
  | OperationUnfinished
  | BranchExists
  | BranchInvalid
  | BranchTaken
  | BranchGone
  | DefaultBranchMissing
  | StartBranchMissing
  | FolderTaken
  | FolderNotMade
  | NoLoginShell
  | CommandNotStarted
  | CloneNotReplaced;
