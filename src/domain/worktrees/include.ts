// `.worktreeinclude`, as other coding tools read it: patterns in
// `.gitignore`'s syntax at a repository's root naming which of the clone's
// ignored files (such as `.env`) a new worktree gets. Ported from
// `code/src/worktree-include.ts`.
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { Caught } from "../coded.ts";
import { Git } from "../git/git.ts";
import { defaultRef } from "./commands.ts";

export const INCLUDE_FILE = ".worktreeinclude";

/** What one worktree gets at most: past either, it gets nothing, and says so. */
export const INCLUDE_LIMITS = { files: 1_000, bytes: 256 * 1024 * 1024 } as const;

/** What copying did: how many files, and why it stopped or copied none. */
export interface Included {
  readonly copied: number;
  readonly problem: string | null;
}

const INCLUDE_CONCURRENCY = 8;

const listed = (out: string) => out.split("\0").filter(Boolean);

/** Whether every folder on the way to `path` under `root` is a folder, never a link. */
const throughFolders = Effect.fn(function* (root: string, path: string, verified: Set<string>) {
  let at = root;
  for (const part of path.split("/").slice(0, -1)) {
    at = join(at, part);
    if (verified.has(at)) continue;
    const stat = yield* Effect.tryPromise({
      try: () => lstat(at),
      catch: (cause) => new Caught({ cause }),
    }).pipe(Effect.catch(() => Effect.succeed(null)));
    if (stat && !stat.isDirectory()) return false;
    if (stat) verified.add(at);
  }
  return true;
});

/** Checks the plan whole before copying anything: an answer is a problem. */
const refusal = Effect.fn(function* (clone: string, worktree: string, paths: readonly string[]) {
  if (paths.length > INCLUDE_LIMITS.files)
    return `${INCLUDE_FILE} names ${paths.length} files; a worktree takes ${INCLUDE_LIMITS.files} at most, so none was copied`;
  const cloneDirs = new Set<string>();
  const worktreeDirs = new Set<string>();
  for (const path of paths) {
    if (
      !(yield* throughFolders(clone, path, cloneDirs)) ||
      !(yield* throughFolders(worktree, path, worktreeDirs))
    )
      return `${path} passes through a link or a file, so nothing was copied`;
  }
  const stats = yield* Effect.forEach(
    paths,
    (path) =>
      Effect.tryPromise({
        try: () => lstat(join(clone, path)),
        catch: (cause) => new Caught({ cause }),
      }),
    { concurrency: INCLUDE_CONCURRENCY },
  );
  let bytes = 0;
  for (let i = 0; i < paths.length; i += 1) {
    const path = paths[i];
    const source = stats[i];
    if (path === undefined || source === undefined) continue;
    if (!source.isFile()) return `${path} isn't a plain file, so nothing was copied`;
    bytes += source.size;
  }
  if (bytes > INCLUDE_LIMITS.bytes)
    return `What ${INCLUDE_FILE} names is over ${INCLUDE_LIMITS.bytes / 1024 / 1024} MB, so none was copied`;
  return null;
});

const copyProblem = (path: string, failure: Caught) => {
  const code = (failure.cause as NodeJS.ErrnoException).code;
  return code === "EEXIST"
    ? `${path} is in the worktree already, so it and what follows it weren't copied`
    : `${path} couldn't be copied (${code ?? "unknown"}), nor what follows it`;
};

/** Copies exclusively with bounded concurrency while preserving deterministic
 * stop-at-first-existing-file semantics: a file the branch has, or one that
 * appeared meanwhile, is never replaced. The worktree is already kept, and
 * retry skips inclusion, so interruption waits for this bounded copy. */
const copyAll = Effect.fn(function* (clone: string, worktree: string, paths: readonly string[]) {
  if (paths.length === 0) return { copied: 0, problem: null };
  // Detect any already-present destination first so nothing after it is copied.
  const present = yield* Effect.forEach(
    paths,
    (path) =>
      Effect.tryPromise({
        try: () => lstat(join(worktree, path)),
        catch: (cause) => new Caught({ cause }),
      }).pipe(
        Effect.as(true),
        Effect.catch(() => Effect.succeed(false)),
      ),
    { concurrency: INCLUDE_CONCURRENCY },
  );
  const stopAt = present.indexOf(true);
  const beforeStop = stopAt === -1 ? paths : paths.slice(0, stopAt);
  const dirs = [...new Set(beforeStop.map((path) => dirname(join(worktree, path))))];
  let copied = 0;
  const madeDirs = new Set<string>();
  const ensureDir = (dir: string): Effect.Effect<void, Caught> =>
    madeDirs.has(dir)
      ? Effect.void
      : Effect.tryPromise({
          try: () => mkdir(dir, { recursive: true }),
          catch: (cause) => new Caught({ cause }),
        }).pipe(
          Effect.asVoid,
          Effect.tap(() => {
            madeDirs.add(dir);
            return Effect.void;
          }),
        );
  // Pre-create parent folders in order so a failure stops before touching later folders.
  for (const dir of dirs) {
    const failed = yield* ensureDir(dir).pipe(
      Effect.as(null),
      Effect.catch((failure) => Effect.succeed(failure)),
    );
    if (failed !== null) {
      const first =
        beforeStop.find((path) => dirname(join(worktree, path)) === dir) ?? beforeStop[0] ?? "";
      return { copied: 0, problem: copyProblem(first, failed) };
    }
  }
  const results = yield* Effect.forEach(
    beforeStop,
    (path) =>
      Effect.tryPromise({
        try: () => copyFile(join(clone, path), join(worktree, path), constants.COPYFILE_EXCL),
        catch: (cause) => new Caught({ cause }),
      }).pipe(
        Effect.as(null as Caught | null),
        Effect.catch((failure) => Effect.succeed(failure)),
      ),
    { concurrency: INCLUDE_CONCURRENCY },
  );
  for (let i = 0; i < beforeStop.length; i += 1) {
    const path = beforeStop[i] ?? "";
    const failure = results[i] ?? null;
    if (failure !== null) return { copied, problem: copyProblem(path, failure) };
    copied += 1;
  }
  if (stopAt !== -1) {
    const path = paths[stopAt] ?? "";
    const failure = yield* ensureDir(dirname(join(worktree, path))).pipe(
      Effect.andThen(
        Effect.tryPromise({
          try: () => copyFile(join(clone, path), join(worktree, path), constants.COPYFILE_EXCL),
          catch: (cause) => new Caught({ cause }),
        }),
      ),
      Effect.as(null as Caught | null),
      Effect.catch((err) => Effect.succeed(err)),
    );
    if (failure !== null) return { copied, problem: copyProblem(path, failure) };
    copied += 1;
  }
  return { copied, problem: null };
}, Effect.uninterruptible);

/** The disk refused the temporary copy of the rules. */
class Unwritten extends Data.TaggedError("Unwritten")<{ readonly cause: unknown }> {}

/** The ignored files `.worktreeinclude` names, or why none can be taken. */
export interface Includes {
  readonly paths: readonly string[];
  readonly problem: string | null;
}

/** The ignored files of `clone` that `.worktreeinclude` names, never one
 * Git tracks: what a new worktree, or a clone made again, gets. */
export const includedPaths = Effect.fn("Worktrees.includedPaths")(function* (
  repository: string,
  clone: string,
) {
  const git = yield* Git;
  return yield* Effect.gen(function* () {
    const entry = yield* git.read(
      [
        "ls-tree",
        "-z",
        "--end-of-options",
        yield* defaultRef(repository, clone),
        "--",
        INCLUDE_FILE,
      ],
      { cwd: clone, repository },
    );
    if (entry === "") return { paths: [], problem: null } satisfies Includes;
    const blob = /^100644 blob ([0-9a-f]+)\t/.exec(entry)?.[1];
    if (blob === undefined)
      return { paths: [], problem: `${INCLUDE_FILE} isn't a plain file` } satisfies Includes;
    const contents = yield* git.read(["cat-file", "blob", blob], {
      cwd: clone,
      repository,
      limit: 64 * 1024,
    });
    // Git reads the rules from a file, so they are written out for it. A disk
    // that refuses that is the copy's own problem, said beside the steps.
    const unwritten = (cause: unknown) => new Unwritten({ cause });
    return yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        try: () => mkdtemp(join(tmpdir(), "code-include-")),
        catch: unwritten,
      }),
      (temporary) =>
        Effect.gen(function* () {
          const rules = join(temporary, INCLUDE_FILE);
          yield* Effect.tryPromise({ try: () => writeFile(rules, contents), catch: unwritten });
          const [named, ignored] = yield* Effect.all(
            [
              git.read(["ls-files", "-z", "--others", "--ignored", `--exclude-from=${rules}`], {
                cwd: clone,
                repository,
              }),
              git.read(["ls-files", "-z", "--others", "--ignored", "--exclude-standard"], {
                cwd: clone,
                repository,
              }),
            ],
            { concurrency: 2 },
          );
          const ignoredSet = new Set(listed(ignored));
          const paths = [...new Set(listed(named))].filter((path) => ignoredSet.has(path)).sort();
          return { paths, problem: null } satisfies Includes;
        }),
      (temporary) => Effect.promise(() => rm(temporary, { recursive: true, force: true })),
    ).pipe(
      Effect.catchTag("Unwritten", ({ cause }) =>
        Effect.succeed<Includes>({
          paths: [],
          problem: `${INCLUDE_FILE}'s rules couldn't be written out (${(cause as NodeJS.ErrnoException).code ?? "unknown"}), so none of its files was copied`,
        }),
      ),
    );
  }).pipe(git.inLook);
});

/** Copies into a new worktree the ignored files of its clone that
 * `.worktreeinclude` names: never one Git tracks, never a folder, nothing
 * from or to outside the two folders. */
export const copyIncluded = Effect.fn("Worktrees.copyIncluded")(function* (
  repository: string,
  clone: string,
  worktree: string,
) {
  const named = yield* includedPaths(repository, clone);
  if (named.problem !== null) return { copied: 0, problem: named.problem } satisfies Included;
  const problem = yield* refusal(clone, worktree, named.paths).pipe(
    Effect.catch(({ cause }) =>
      Effect.succeed(
        `${INCLUDE_FILE}'s files couldn't be read (${(cause as NodeJS.ErrnoException).code ?? "unknown"}), so none was copied`,
      ),
    ),
  );
  return problem === null
    ? yield* copyAll(clone, worktree, named.paths)
    : ({ copied: 0, problem } satisfies Included);
});
