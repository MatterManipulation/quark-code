// Which paths a turn wrote itself, so its files leave out what a pull or a
// merge brought in. A point is a commit whose parent is the HEAD it was taken
// on, so two points say how HEAD moved between them; a path counts as the
// turn's when it was uncommitted at either point, or in a commit the branch
// gained or lost meanwhile and made after the first point (a merge counted by
// what it resolved, `--diff-merges=remerge`, never by what came in clean).
//
// Ported from T3 Code (MIT License, Copyright (c) 2026 T3 Tools Inc.; see
// THIRD-PARTY-NOTICES.md): `listAuthoredPaths` in
// `apps/server/src/vcs/GitVcsDriver.ts` and `isGitImport` in
// `apps/server/src/checkpointing/Diffs.ts`.
import * as Effect from "effect/Effect";
import { Git } from "../git/git.ts";
import type { Worktree } from "../thread.ts";

/** Ahead of each listing: paths from the top, and no signature checked. */
const PLAIN = ["-c", "diff.relative=false", "-c", "log.showSignature=false"];
const NAMES = ["--name-only", "-z", "--no-renames", "--no-ext-diff"];

/** The paths the turn between points `from` and `to` wrote, or none to go
 * by (HEAD didn't move, or a point has no parent): then every path is. */
export const authoredPaths = Effect.fn("Diffs.authoredPaths")(function* (
  worktree: Pick<Worktree, "repositoryId" | "path">,
  from: string,
  to: string,
) {
  const git = yield* Git;
  return yield* git.inLook(
    Effect.gen(function* () {
      const call = { cwd: worktree.path, repository: worktree.repositoryId };
      const heads = yield* git.read(
        ["log", "--no-walk=unsorted", "--format=%P %ct", "--end-of-options", from, to],
        call,
      );
      const [fromLine = "", toLine = ""] = heads.trimEnd().split("\n");
      const [startHead = "", takenAt = ""] = fromLine.split(" ");
      const [endHead = ""] = toLine.split(" ");
      if (startHead === "" || endHead === "" || startHead === endHead) return null;
      const listed = (args: readonly string[]) =>
        Effect.map(git.read([...PLAIN, ...args], call), (out) => out.split("\0"));
      const lists = yield* Effect.all(
        [
          listed(["diff", ...NAMES, "--end-of-options", startHead, from]),
          listed(["diff", ...NAMES, "--end-of-options", endHead, to]),
          listed([
            "log",
            "--format=",
            "--diff-merges=remerge",
            ...NAMES,
            "--end-of-options",
            `${endHead}..${startHead}`,
          ]),
          listed([
            "log",
            "--format=",
            "--diff-merges=remerge",
            `--since=@${takenAt}`,
            ...NAMES,
            "--end-of-options",
            `${startHead}..${endHead}`,
          ]),
        ],
        { concurrency: 4 },
      );
      return new Set(lists.flat().filter((path) => path.length > 0));
    }),
  );
});

/** Whether a listed file is one the turn didn't write: by its path, or the
 * path it was renamed from. */
export const brought = (
  file: { readonly path: string; readonly from: string | null },
  authored: ReadonlySet<string> | null,
): boolean =>
  authored !== null && !authored.has(file.path) && (file.from === null || !authored.has(file.from));
