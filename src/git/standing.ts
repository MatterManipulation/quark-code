// Where a worktree's branch stands, read from Git each time and never kept:
// its files against HEAD's (fast read-only status, falling back to capture
// for unborn or ambiguous states), then HEAD against origin's branch by its
// name. Nothing here asks a host. The branch it reads is what the thread's
// row keeps (the handler writes it).
import { lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { type Captured, capture, unfinishedAt } from "../domain/checkpoints/capture.ts";
import { OperationUnfinished } from "../domain/checkpoints/failures.ts";
import { commandLine, shellOf } from "../domain/command-line.ts";
import { changedCount } from "../domain/diffs/diffs.ts";
import { Git, text } from "../domain/git/git.ts";
import type { Worktree } from "../domain/thread.ts";
import { startRef } from "../domain/worktrees/start.ts";

/** Fast local `.git` directory lookup for a worktree root; returns `null` when
 * `GIT_DIR` is overridden or `.git` isn't a plain dir / `gitdir:` file so the
 * caller falls back to `git rev-parse --absolute-git-dir`. */
const localGitDir = (path: string): string | null => {
  if (process.env.GIT_DIR !== undefined) return null;
  try {
    const dotGit = join(path, ".git");
    const stat = lstatSync(dotGit);
    if (stat.isDirectory()) return dotGit;
    if (!stat.isFile() || stat.size > 4096) return null;
    const line = readFileSync(dotGit, "utf8").split(/\r?\n/, 1)[0] ?? "";
    if (!line.startsWith("gitdir:")) return null;
    const target = line.slice("gitdir:".length).trim();
    if (target.length === 0) return null;
    const resolved = resolve(path, target);
    return lstatSync(resolved).isDirectory() ? resolved : null;
  } catch {
    return null;
  }
};

/** Where HEAD stands against origin's branch of its name: nothing ahead of
 * the branch the worktree started from, ahead of origin's branch (or none
 * there), there, or behind commits of origin's own. */
const against = (worktree: Worktree, head: string, branch: string, knownStart?: string) =>
  Effect.gen(function* () {
    const git = yield* Git;
    const call = { cwd: worktree.path, repository: worktree.repositoryId };
    const start = knownStart ?? (yield* startRef(worktree, worktree.path));
    const ahead = yield* git.read(
      ["rev-list", "--count", "--end-of-options", `${start}..${head}`],
      call,
    );
    const commits = Number(ahead.trim());
    if (commits === 0) return { _tag: "nothing", branch } as const;
    const origin = yield* git.run(
      ["rev-parse", "--verify", "--quiet", "--end-of-options", `refs/remotes/origin/${branch}`],
      { ...call, ok: [1] },
    );
    const remote = text(origin.stdout).trim();
    // No branch on origin: every commit ahead of the default branch goes.
    if (origin.code !== 0) return { _tag: "unpushed", head, branch, commits } as const;
    if (remote === head) return { _tag: "pushed", head, branch } as const;
    const [behindText = "0", aheadText = "0"] = (yield* git.read(
      ["rev-list", "--left-right", "--count", "--end-of-options", `${remote}...${head}`],
      call,
    ))
      .trim()
      .split("\t");
    return Number(behindText) === 0
      ? ({
          _tag: "unpushed",
          head,
          branch,
          commits: Number(aheadText),
        } as const)
      : ({
          _tag: "diverged",
          head,
          remote,
          branch,
          command: commandLine(shellOf(process.platform), [
            "git",
            "-C",
            call.cwd,
            "pull",
            "--no-rebase",
            "origin",
            branch,
          ]),
        } as const);
  });

const withChanges = (
  worktree: Worktree,
  local: boolean,
  head: string,
  branch: string | null,
  files: number,
  knownStart?: string,
) =>
  Effect.gen(function* () {
    // Changes to commit, and commits of part of the work that wait to go:
    // Push is offered beside Commit.
    if (local || branch === null)
      return { _tag: "changes", branch, unpushed: null, files } as const;
    const stands = yield* against(worktree, head, branch, knownStart);
    return {
      _tag: "changes",
      branch,
      files,
      unpushed: stands._tag === "unpushed" ? { head: stands.head, branch: stands.branch } : null,
      ...(stands._tag === "pushed"
        ? { pushed: { head: stands.head, branch: stands.branch, host: null } }
        : {}),
    } as const;
  });

const look = (worktree: Worktree, local: boolean, now: Captured, knownStart?: string) =>
  Effect.gen(function* () {
    const git = yield* Git;
    const call = { cwd: worktree.path, repository: worktree.repositoryId };
    if (now.head === null)
      return {
        _tag: "changes",
        branch: now.branch,
        unpushed: null,
        files: (yield* git.read(["ls-tree", "-r", "-z", "--name-only", now.tree], call))
          .split("\0")
          .filter((path) => path !== "").length,
      } as const;
    const headTree = (yield* git.read(
      ["rev-parse", "--verify", "--end-of-options", `${now.head}^{tree}`],
      call,
    )).trim();
    if (now.tree !== headTree) {
      const files = yield* changedCount(worktree, headTree, now.tree);
      return yield* withChanges(worktree, local, now.head, now.branch, files, knownStart);
    }
    if (local) return { _tag: "local" } as const;
    if (now.branch === null) return { _tag: "detached" } as const;
    return yield* against(worktree, now.head, now.branch, knownStart);
  });

/**
 * Parses `git status --porcelain=v2 --branch -z --untracked-files=all`.
 * Returns `null` when the state requires full `capture` + `diff -M` parity
 * (unborn branch, unmerged entries, index+worktree double edits that could
 * cancel out against HEAD, gitlink entries, or delete + add/untracked pairs
 * that `-M` rename detection could merge into one file).
 */
const parseStatus = (out: string) => {
  const fields = out.split("\0");
  let head: string | null | undefined;
  let branch: string | null | undefined;
  let files = 0;
  let hasDelete = false;
  let hasAddOrUntracked = false;
  for (let at = 0; at < fields.length; at += 1) {
    const entry = fields[at];
    if (!entry) continue;
    if (entry.startsWith("# branch.oid ")) {
      const oid = entry.slice("# branch.oid ".length);
      head = oid === "(initial)" ? null : oid;
    } else if (entry.startsWith("# branch.head ")) {
      const name = entry.slice("# branch.head ".length);
      branch = name === "(detached)" ? null : name;
    } else if (entry.startsWith("# ")) {
      // Other porcelain v2 branch headers (upstream, ahead/behind).
    } else if (entry.startsWith("1 ")) {
      const x = entry[2];
      const y = entry[3];
      if (x !== "." && y !== ".") return null;
      const parts = entry.split(" ");
      if (parts[3] === "160000" || parts[4] === "160000" || parts[5] === "160000") return null;
      if (x === "D" || y === "D") hasDelete = true;
      if (x === "A") hasAddOrUntracked = true;
      files += 1;
    } else if (entry.startsWith("2 ")) {
      const x = entry[2];
      const y = entry[3];
      at += 1; // Skip origPath field.
      if (x !== "." && y !== ".") return null;
      files += 1;
    } else if (entry.startsWith("? ")) {
      hasAddOrUntracked = true;
      files += 1;
    } else {
      return null;
    }
  }
  if (head === undefined || head === null || branch === undefined) return null;
  if (hasDelete && hasAddOrUntracked) return null;
  return { head, branch, files };
};

/** Where `worktree`'s branch stands, and the branch it is on (none when
 * detached); `local` for a repository made here, which has no origin. One
 * look: its settings are listed once. */
export const readStanding = (worktree: Worktree, local: boolean) =>
  Effect.flatMap(Git, (git) =>
    git.listingOnce(
      Effect.gen(function* () {
        const call = { cwd: worktree.path, repository: worktree.repositoryId };
        const fastDir = localGitDir(worktree.path);
        const [gitDir, status, indexFlags, prefetchedStart] = yield* Effect.all(
          [
            fastDir !== null
              ? Effect.succeed(fastDir)
              : git.read(["rev-parse", "--absolute-git-dir"], call),
            git.read(["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"], call),
            git.read(["ls-files", "-v", "-z"], call),
            local
              ? Effect.succeed(undefined)
              : startRef(worktree, worktree.path).pipe(
                  Effect.catch(() => Effect.succeed(undefined)),
                ),
          ],
          { concurrency: "unbounded" },
        );
        const unfinished = unfinishedAt(gitDir.trim());
        if (unfinished !== null)
          return yield* new OperationUnfinished({ path: worktree.path, operation: unfinished });
        const hasHiddenEntries = indexFlags.split("\0").some((entry) => /^[a-zS] /.test(entry));
        const fast = hasHiddenEntries ? null : parseStatus(status);
        if (fast === null) {
          const now = yield* capture(worktree.path, worktree.repositoryId);
          return {
            standing: yield* look(worktree, local, now, prefetchedStart),
            branch: now.branch,
          };
        }
        if (fast.files > 0)
          return {
            standing: yield* withChanges(
              worktree,
              local,
              fast.head,
              fast.branch,
              fast.files,
              prefetchedStart,
            ),
            branch: fast.branch,
          };
        if (local) return { standing: { _tag: "local" as const }, branch: fast.branch };
        if (fast.branch === null) return { standing: { _tag: "detached" as const }, branch: null };
        return {
          standing: yield* against(worktree, fast.head, fast.branch, prefetchedStart),
          branch: fast.branch,
        };
      }),
    ),
  );
