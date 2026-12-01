// Where a worktree's branch stands, read from Git each time and never kept:
// its files against HEAD's (captured as a commit would take them), then
// HEAD against origin's branch by its name. Nothing here asks a host. The
// branch it reads is what the thread's row keeps (the handler writes it).
import * as Effect from "effect/Effect";
import { type Captured, capture } from "../domain/checkpoints/capture.ts";
import { commandLine, shellOf } from "../domain/command-line.ts";
import { changedCount } from "../domain/diffs/diffs.ts";
import { Git, text } from "../domain/git/git.ts";
import type { Worktree } from "../domain/thread.ts";
import { startRef } from "../domain/worktrees/start.ts";

/** Where HEAD stands against origin's branch of its name: nothing ahead of
 * the branch the worktree started from, ahead of origin's branch (or none
 * there), there, or behind commits of origin's own. */
const against = (worktree: Worktree, head: string, branch: string) =>
  Effect.gen(function* () {
    const git = yield* Git;
    const call = { cwd: worktree.path, repository: worktree.repositoryId };
    const ahead = yield* git.read(
      ["rev-list", "--count", "--end-of-options", `${yield* startRef(worktree)}..${head}`],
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
    const behind = yield* git.run(
      ["merge-base", "--is-ancestor", "--end-of-options", remote, head],
      { ...call, ok: [1] },
    );
    return behind.code === 0
      ? ({
          _tag: "unpushed",
          head,
          branch,
          commits: Number(
            (yield* git.read(
              ["rev-list", "--count", "--end-of-options", `${remote}..${head}`],
              call,
            )).trim(),
          ),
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

const look = (worktree: Worktree, local: boolean, now: Captured) =>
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
      // Changes to commit, and commits of part of the work that wait to go:
      // Push is offered beside Commit.
      if (local || now.branch === null)
        return { _tag: "changes", branch: now.branch, unpushed: null, files } as const;
      const stands = yield* against(worktree, now.head, now.branch);
      return {
        _tag: "changes",
        branch: now.branch,
        files,
        unpushed: stands._tag === "unpushed" ? { head: stands.head, branch: stands.branch } : null,
        ...(stands._tag === "pushed"
          ? { pushed: { head: stands.head, branch: stands.branch, host: null } }
          : {}),
      } as const;
    }
    if (local) return { _tag: "local" } as const;
    if (now.branch === null) return { _tag: "detached" } as const;
    return yield* against(worktree, now.head, now.branch);
  });

/** Where `worktree`'s branch stands, and the branch it is on (none when
 * detached); `local` for a repository made here, which has no origin. One
 * look: its settings are listed once. */
export const readStanding = (worktree: Worktree, local: boolean) =>
  Effect.flatMap(Git, (git) =>
    git.listingOnce(
      Effect.gen(function* () {
        const now = yield* capture(worktree.path, worktree.repositoryId);
        return { standing: yield* look(worktree, local, now), branch: now.branch };
      }),
    ),
  );
