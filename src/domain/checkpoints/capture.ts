// A worktree as Git would commit it, read without touching the index the
// person or the agent uses. Ported from `code/src/snapshot.ts`; T3 Code's
// capture reuses the real index’s stat cache while keeping its writes private.
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { GitFailed } from "../git/failures.ts";
import { Git } from "../git/git.ts";
import { pathBatches } from "../git/paths.ts";
import { OperationUnfinished, WorktreeMoved } from "./failures.ts";

/** What a merge, rebase, cherry-pick, revert or bisect left unfinished leaves in a Git directory. */
const UNFINISHED: ReadonlyArray<readonly [string, string]> = [
  ["MERGE_HEAD", "merge"],
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
  ["BISECT_LOG", "bisect"],
];

/** A Git operation left unfinished in this worktree's Git directory. */
export const unfinishedAt = (gitDir: string): string | null =>
  UNFINISHED.find(([marker]) => existsSync(join(gitDir, marker)))?.[1] ?? null;

/** Fast local `.git` directory lookup for a worktree root; returns `null` when
 * `GIT_DIR` is overridden or `.git` isn't a plain dir / `gitdir:` file so the
 * caller falls back to `git rev-parse --absolute-git-dir`. */
export const localGitDir = (path: string): string | null => {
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

export interface Captured {
  /** HEAD's commit, or null on a branch with no commit yet. */
  readonly head: string | null;
  /** The branch HEAD names, or null when it is detached. */
  readonly branch: string | null;
  /** The worktree as Git would commit it. */
  readonly tree: string;
}

/** Index settings a private index needs: no split index whose shared part
 * the real one still uses, no sparse expectations. */
const PRIVATE_INDEX = [
  "-c",
  "core.splitIndex=false",
  "-c",
  "splitIndex.sharedIndexExpire=never",
  "-c",
  "sparse.expectFilesOutsideOfPatterns=false",
];

/** The mode of an index entry that is another repository's commit. */
const GITLINK = "160000";

const decoder = new TextDecoder();
const branchOf = (ref: string) => (ref.startsWith("refs/heads/") ? ref.slice(11) : null);

/** HEAD's commit and branch as two reads: the one way that also answers a
 * branch with no commit yet. */
const headApart = Effect.fn("Capture.headApart")(function* (path: string, repository: string) {
  const git = yield* Git;
  const [head, branch] = yield* Effect.all(
    [
      git.run(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], {
        cwd: path,
        repository,
        ok: [1],
      }),
      git.run(["symbolic-ref", "--quiet", "HEAD"], { cwd: path, repository, ok: [1] }),
    ],
    { concurrency: 2 },
  );
  return {
    head: head.code === 0 ? decoder.decode(head.stdout).trim() : null,
    branch: branch.code === 0 ? branchOf(decoder.decode(branch.stdout).trim()) : null,
  };
});

/** What `rev-parse` prints after `before`: HEAD's commit and the full name
 * of the ref HEAD names (`HEAD` itself when detached), one line each. */
const HEAD_AND_BRANCH = ["HEAD^{commit}", "--symbolic-full-name", "HEAD"] as const;

/** `printed`'s lines when they are `count` and nothing after; none else. */
const linesOf = (printed: Uint8Array, count: number) => {
  const lines = decoder.decode(printed).split("\n");
  return lines.length === count + 1 && lines[count] === "" ? lines.slice(0, count) : undefined;
};

/** HEAD's commit and branch in one read; where Git can't say both at once
 * (no commit yet on the branch), as two. */
export const headOf = Effect.fn("Capture.headOf")(function* (path: string, repository: string) {
  const git = yield* Git;
  const ran = yield* git.run(["rev-parse", ...HEAD_AND_BRANCH], {
    cwd: path,
    repository,
    ok: [128],
  });
  const [head, ref] = (ran.code === 0 ? linesOf(ran.stdout, 2) : undefined) ?? [];
  if (head === undefined || ref === undefined) return yield* headApart(path, repository);
  return { head, branch: branchOf(ref) };
});

/** The worktree's Git folder, its index's path, and HEAD's commit and branch,
 * in one read where Git can say them all at once. */
const placeOf = Effect.fn("Capture.placeOf")(function* (path: string, repository: string) {
  const git = yield* Git;
  const ran = yield* git.run(
    [
      "rev-parse",
      "--absolute-git-dir",
      "--path-format=absolute",
      "--git-path",
      "index",
      ...HEAD_AND_BRANCH,
    ],
    { cwd: path, repository, ok: [128] },
  );
  const [gitDir, index, head, ref] = (ran.code === 0 ? linesOf(ran.stdout, 4) : undefined) ?? [];
  if (gitDir !== undefined && index !== undefined && head !== undefined && ref !== undefined)
    return { gitDir, index, head: { head, branch: branchOf(ref) } };
  return {
    gitDir: (yield* git.read(["rev-parse", "--absolute-git-dir"], {
      cwd: path,
      repository,
    })).trim(),
    index: (yield* git.read(["rev-parse", "--path-format=absolute", "--git-path", "index"], {
      cwd: path,
      repository,
    })).trim(),
    head: yield* headApart(path, repository),
  };
});

/**
 * Captures the worktree at `path`: HEAD's tree with every change Git doesn't
 * ignore, written through a private index in the repository's Git directory,
 * removed after. HEAD and its branch are read again after: a commit landing
 * meanwhile makes a pair that never existed, which is refused. So is an
 * unfinished merge, rebase or the like.
 */
export const capture = (path: string, repositoryId: string) =>
  // Its commands run back to back: one look, or part of the one under way.
  Effect.flatMap(Git, (git) => git.inLook(captureNow(path, repositoryId)));

const captureNow = Effect.fn("Capture.capture")(function* (path: string, repositoryId: string) {
  const git = yield* Git;
  const repository = repositoryId;
  const { gitDir, index: realIndex, head: before } = yield* placeOf(path, repository);
  const unfinished = unfinishedAt(gitDir);
  if (unfinished) return yield* new OperationUnfinished({ path, operation: unfinished });
  const index = join(gitDir, `code-index-${randomUUID()}`);
  const env = { GIT_INDEX_FILE: index };
  const tree = yield* Effect.gen(function* () {
    /** The private index's entries, each with its flag and mode (`ls-files -v --stage`). */
    const entries = () =>
      Effect.map(
        git.read([...PRIVATE_INDEX, "ls-files", "-v", "--stage", "-z"], {
          cwd: path,
          repository,
          env,
        }),
        (out) => out.split("\0").filter((entry) => entry !== ""),
      );
    let listed: readonly string[];
    if (existsSync(realIndex)) {
      // Preserve the index timestamp: Git’s racy-file check compares against it.
      yield* Effect.try({
        try: () => cpSync(realIndex, index, { preserveTimestamps: true }),
        // A disk that refuses the copy is Git's files not being workable.
        catch: (cause) =>
          new GitFailed({
            command: "copy the index",
            output: cause instanceof Error ? cause.message : String(cause),
            exitCode: -1,
          }),
      });
      listed = yield* entries();
      const flagged = listed
        .filter((entry) => /^[a-zS] /.test(entry))
        .map((entry) => entry.slice(entry.indexOf("\t") + 1));
      for (const batch of pathBatches(flagged))
        yield* git.run(
          [
            ...PRIVATE_INDEX,
            "update-index",
            "--no-assume-unchanged",
            "--no-skip-worktree",
            "--",
            ...batch,
          ],
          { cwd: path, repository, env, kind: "read" },
        );
    } else {
      yield* git.run(
        [
          ...PRIVATE_INDEX,
          "read-tree",
          ...(before.head ? ["--end-of-options", before.head] : ["--empty"]),
        ],
        { cwd: path, repository, env, kind: "read" },
      );
      listed = yield* entries();
    }
    // A repository nested in the worktree stays the commit it was added at:
    // `add` would look into it to see whether it changed, running its filters.
    // A flag cleared above changes no entry's mode.
    const nested = listed
      .filter((entry) => entry.slice(2).startsWith(`${GITLINK} `))
      .map((entry) => entry.slice(entry.indexOf("\t") + 1));
    for (const batch of pathBatches(nested))
      yield* git.run([...PRIVATE_INDEX, "update-index", "--assume-unchanged", "--", ...batch], {
        cwd: path,
        repository,
        env,
        kind: "read",
      });
    yield* git.run([...PRIVATE_INDEX, "add", "--all"], {
      cwd: path,
      repository,
      env,
      kind: "read",
    });
    return (yield* git.read([...PRIVATE_INDEX, "write-tree"], {
      cwd: path,
      repository,
      env,
      kind: "read",
    })).trim();
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        rmSync(index, { force: true });
        rmSync(`${index}.lock`, { force: true });
      }),
    ),
  );
  const after = yield* headOf(path, repository);
  if (after.head !== before.head || after.branch !== before.branch)
    return yield* new WorktreeMoved({ path });
  return { ...before, tree } satisfies Captured;
});
