// What the diff panel reads: one turn, the whole thread, or one commit, each
// a comparison of two trees per repository, which never change, so what is
// read of them holds for as long as the person looks.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { capture } from "../checkpoints/capture.ts";
import type { OperationUnfinished, WorktreeMoved } from "../checkpoints/failures.ts";
import { CodedError } from "../coded.ts";
import type { GitFailure } from "../git/failures.ts";
import { Git, text } from "../git/git.ts";
import { isTestPath } from "../prs/file-kind.ts";
import { filesOfPatch } from "../prs/patch.ts";
import { GitInputInvalid, objectId, type Worktree } from "../thread.ts";
import { startRef } from "../worktrees/start.ts";
import { authoredPaths, brought } from "./authored.ts";
import {
  hunksOf,
  kindOf,
  parseNumstat,
  parseRaw,
  parseRawAndNumstat,
  type RawEntry,
} from "./parse.ts";
import {
  BRANCH_COMMITS,
  type BranchCommit,
  Comparison,
  type DiffFile,
  type FileDiff,
  type Hunk,
  PAGE,
  SHOWN_BYTES,
  type Whitespace,
} from "./shapes.ts";

/** Immutable tree comparisons need an object database, even after a worktree goes. */
type DiffFolder = Pick<Worktree, "repositoryId" | "path">;

const checked = (worktree: DiffFolder, comparison: Comparison) =>
  Schema.decodeUnknownEffect(Comparison)(comparison, { onExcessProperty: "error" }).pipe(
    Effect.mapError(() => new GitInputInvalid()),
    Effect.filterOrFail(
      (value) => value.repository === worktree.repositoryId,
      () => new GitInputInvalid(),
    ),
  );

/** Both sides of a listed file as Git names them, blob and mode each. */
const pairOf = (entry: RawEntry) =>
  `${entry.oldBlob ?? "0"}:${entry.oldMode}>${entry.newBlob ?? "0"}:${entry.newMode}`;
/** Whether a pair's two blobs differ, so more than its mode changed. */
const blobsDiffer = (pair: string) => {
  const [before = "", after = ""] = pair.split(">").map((side) => side.split(":")[0]);
  return before !== after;
};

/** How files' hunks are read, the one way for whoever reads them: what the
 * panel draws, what an agent's list holds and what an Undo is planned from
 * are the same diff, so a hunk's id is found in all or none. */
const patchArgs = (
  comparison: Comparison,
  whitespace: Whitespace,
  files: readonly Pick<DiffFile, "path" | "from">[],
) => [
  "diff",
  "-U3",
  // Whatever the person's Git puts before a path, `filesOfPatch` reads these.
  "--src-prefix=a/",
  "--dst-prefix=b/",
  ...FLAGS,
  ...IGNORING[whitespace],
  "--end-of-options",
  comparison.from,
  comparison.to,
  "--",
  ...files.flatMap(({ path, from }) => [
    ...(from ? [`:(literal)${from}`] : []),
    `:(literal)${path}`,
  ]),
];
export const fileDiffArgs = (
  comparison: Comparison,
  whitespace: Whitespace,
  path: string,
  renamedFrom: string | null,
) => patchArgs(comparison, whitespace, [{ path, from: renamedFrom }]);

/** `git log -z --format=%H%x00%ct%x00%s` read into commits: each record is
 * three NUL-separated fields, and records are NUL-separated too. */
export function branchCommitsOf(out: string): BranchCommit[] {
  const fields = out.split("\0");
  const commits: BranchCommit[] = [];
  for (let at = 0; at + 2 < fields.length; at += 3) {
    // Each record after the first starts with the line break git puts between them.
    const sha = (fields[at] ?? "").replace(/^\n/, "");
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) break;
    commits.push({ sha, at: Number(fields[at + 1]) * 1000, subject: fields[at + 2] ?? "" });
  }
  return commits;
}

/** Lines one read of a file's unchanged context answers at most. */
const LINES = 1000;

const FLAGS = ["-M", "--no-ext-diff", "--no-textconv", "--no-color"];
/** The files two sides list, one entry each (a rename is one file). */
const rawArgs = (from: string, to: string) => [
  "diff",
  "--raw",
  "-z",
  "--no-abbrev",
  ...FLAGS,
  "--end-of-options",
  from,
  to,
];

/** How many files differ between two sides, counted as the review panel
 * lists them, so a count said elsewhere agrees with its file list. */
export const changedCount = (folder: DiffFolder, from: string, to: string) =>
  Effect.flatMap(Git, (git) =>
    git.read(rawArgs(from, to), { cwd: folder.path, repository: folder.repositoryId }),
  ).pipe(Effect.map((raw) => parseRaw(raw).length));
/** What a diff's lines and counts leave out. */
const IGNORING: Record<Whitespace, readonly string[]> = {
  shown: [],
  hidden: ["--ignore-all-space"],
};
const EMPTY_TREE = {
  sha1: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
  sha256: "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321",
} as const;

export class NoMergeBase extends CodedError<NoMergeBase>()("NO_MERGE_BASE", {
  fields: { branch: Schema.String },
  message: ({ branch }) => `${branch} shares no history with the branch it started from.`,
}) {}

export class Diffs extends Context.Service<
  Diffs,
  {
    /** The worktree now against where its branch left the branch it started from:
     * everything the thread did, committed or not. */
    readonly thread: (
      worktree: Worktree,
    ) => Effect.Effect<Comparison, GitFailure | WorktreeMoved | OperationUnfinished | NoMergeBase>;
    /** The branch's own commits, newest first: those since it left the
     * branch it started from, `BRANCH_COMMITS` at most, `truncated` when there are more. */
    readonly commits: (
      worktree: Worktree,
    ) => Effect.Effect<
      { readonly commits: readonly BranchCommit[]; readonly truncated: boolean },
      GitFailure | NoMergeBase
    >;
    /** One commit against its first parent. */
    readonly commit: (
      worktree: Worktree,
      commit: string,
    ) => Effect.Effect<Comparison, GitFailure | GitInputInvalid>;
    /** Every file of the comparison, in path order. */
    readonly all: (
      worktree: DiffFolder,
      comparison: Comparison,
      whitespace: Whitespace,
    ) => Effect.Effect<readonly DiffFile[], GitFailure | GitInputInvalid>;
    /** A page of the comparison's files in path order; `after` continues one. */
    readonly files: (
      worktree: DiffFolder,
      comparison: Comparison,
      whitespace: Whitespace,
      after?: string,
    ) => Effect.Effect<
      { readonly files: readonly DiffFile[]; readonly next: string | null },
      GitFailure | GitInputInvalid
    >;
    /** One file the list gave, drawn: the comparison isn't diffed again. */
    readonly file: (
      worktree: Worktree,
      comparison: Comparison,
      file: DiffFile,
      whitespace: Whitespace,
    ) => Effect.Effect<FileDiff, GitFailure | GitInputInvalid>;
    /** The hunks of text files the list gave, by path, all read by one diff.
     * Left out: one `file` calls large, and one Git pairs otherwise among
     * these alone. */
    readonly hunks: (
      worktree: Worktree,
      comparison: Comparison,
      files: readonly DiffFile[],
    ) => Effect.Effect<ReadonlyMap<string, readonly Hunk[]>, GitFailure | GitInputInvalid>;
    /** Lines `from` to `to` (from 1) of a file on one side of the
     * comparison, by its path there: unchanged context to unfold, or the
     * lines a comment is on. */
    readonly lines: (
      worktree: Worktree,
      comparison: Comparison,
      at: { readonly side: "old" | "new"; readonly path: string },
      from: number,
      to: number,
    ) => Effect.Effect<readonly string[], GitFailure | GitInputInvalid>;
  }
>()("@matter/code/Diffs") {
  static readonly layer = Layer.effect(
    Diffs,
    Effect.gen(function* () {
      const git = yield* Git;
      const context = yield* Effect.context<Git>();

      const listAll = Effect.fn("Diffs.listAll")(function* (
        worktree: DiffFolder,
        comparison: Comparison,
        whitespace: Whitespace,
      ) {
        const sides = [comparison.from, comparison.to];
        const call = { cwd: worktree.path, repository: worktree.repositoryId };
        const { entries, counts } =
          whitespace === "shown"
            ? parseRawAndNumstat(
                yield* git.read(
                  [
                    "diff",
                    "--raw",
                    "--numstat",
                    "-z",
                    "--no-abbrev",
                    ...FLAGS,
                    "--end-of-options",
                    ...sides,
                  ],
                  call,
                ),
              )
            : yield* git.inLook(
                Effect.map(
                  Effect.all(
                    [
                      git.read(rawArgs(comparison.from, comparison.to), call),
                      git.read(
                        [
                          "diff",
                          "--numstat",
                          "-z",
                          ...FLAGS,
                          ...IGNORING[whitespace],
                          "--end-of-options",
                          ...sides,
                        ],
                        call,
                      ),
                    ],
                    { concurrency: 2 },
                  ),
                  ([raw, numstat]) => ({
                    entries: parseRaw(raw),
                    counts: parseNumstat(numstat),
                  }),
                ),
              );
        // A turn's: what a pull or merge brought in isn't the agent's work.
        // Separate from the diff listing above so settings written meanwhile are checked.
        const authored =
          comparison.points === true
            ? yield* authoredPaths(worktree, comparison.from, comparison.to).pipe(
                Effect.provide(context),
              )
            : null;
        return entries
          .filter((entry) => !brought(entry, authored))
          .map((entry): DiffFile => {
            const counted = counts.get(entry.path);
            return {
              path: entry.path,
              from: entry.from,
              status: entry.status,
              kind: kindOf(entry, counted),
              additions: counted?.additions ?? 0,
              deletions: counted?.deletions ?? 0,
              pair: pairOf(entry),
              test: isTestPath(entry.path),
            };
          })
          .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      });

      const all = Effect.fn("Diffs.all")(function* (
        worktree: DiffFolder,
        input: Comparison,
        whitespace: Whitespace,
      ) {
        const comparison = yield* checked(worktree, input);
        if (comparison.from === comparison.to) return [];
        // Settings are verified before diff commands (and fresh before authoredPaths).
        return yield* listAll(worktree, comparison, whitespace);
      });

      const files = Effect.fn("Diffs.files")(function* (
        worktree: DiffFolder,
        comparison: Comparison,
        whitespace: Whitespace,
        after?: string,
      ) {
        const listed = yield* all(worktree, comparison, whitespace);
        const start = after === undefined ? 0 : listed.findIndex((file) => file.path > after);
        const page = start < 0 ? [] : listed.slice(start, start + PAGE);
        return {
          files: page,
          next: start >= 0 && start + PAGE < listed.length ? (page.at(-1)?.path ?? null) : null,
        };
      });

      /** Each file's bytes on its larger side, by path: over `SHOWN_BYTES` it
       * isn't drawn. */
      const sizesOf = Effect.fn("Diffs.sizesOf")(function* (
        worktree: Worktree,
        comparison: Comparison,
        files: readonly DiffFile[],
      ) {
        const sizesIn = (tree: string, paths: readonly string[]) =>
          // With no path named, Git would list the tree's root.
          paths.length === 0
            ? Effect.succeed(new Map<string, number>())
            : git
                .read(
                  [
                    ...["ls-tree", "-z", "--long", "--end-of-options", tree, "--"],
                    ...paths.map((path) => `:(literal)${path}`),
                  ],
                  { cwd: worktree.path, repository: worktree.repositoryId },
                )
                .pipe(
                  Effect.map((out) => {
                    const listed = out.matchAll(/ blob \w+ +(\d+)\t([^\0]+)\0/g);
                    return new Map(
                      Array.from(listed, ([, size, path = ""]) => [path, Number(size)]),
                    );
                  }),
                );
        const was = (file: DiffFile) => file.from ?? file.path;
        const [before, after] = yield* git.inLook(
          Effect.all(
            [
              sizesIn(comparison.from, files.filter(({ status }) => status !== "added").map(was)),
              sizesIn(
                comparison.to,
                files.filter(({ status }) => status !== "deleted").map(({ path }) => path),
              ),
            ],
            { concurrency: 2 },
          ),
        );
        return new Map(
          files.map((file) => [
            file.path,
            Math.max(before.get(was(file)) ?? 0, after.get(file.path) ?? 0),
          ]),
        );
      });

      const file = Effect.fn("Diffs.file")(function* (
        worktree: Worktree,
        input: Comparison,
        found: DiffFile,
        whitespace: Whitespace,
      ) {
        const comparison = yield* checked(worktree, input);
        const { path } = found;
        if (found.kind !== "text") return { kind: found.kind } as const;
        const bytes = (yield* sizesOf(worktree, comparison, [found])).get(path) ?? 0;
        if (bytes > SHOWN_BYTES) return { kind: "large", bytes } as const;
        // Patch diff runs outside the size look so settings written since are checked fresh.
        const text = yield* git.read(fileDiffArgs(comparison, whitespace, path, found.from), {
          cwd: worktree.path,
          repository: worktree.repositoryId,
        });
        const hunks = hunksOf(text);
        // Git prints nothing for sides that differ only in what it was told to ignore.
        if (hunks.length === 0 && whitespace === "hidden" && blobsDiffer(found.pair))
          return { kind: "whitespace" } as const;
        return { kind: "text", hunks } as const;
      });

      const hunks = Effect.fn("Diffs.hunks")(function* (
        worktree: Worktree,
        input: Comparison,
        files: readonly DiffFile[],
      ) {
        const comparison = yield* checked(worktree, input);
        const sizes = yield* sizesOf(worktree, comparison, files);
        const drawn = files.filter((file) => (sizes.get(file.path) ?? 0) <= SHOWN_BYTES);
        // With no path named, Git would read the whole comparison.
        if (drawn.length === 0) return new Map<string, readonly Hunk[]>();
        const patch = yield* git.read(patchArgs(comparison, "shown", drawn), {
          cwd: worktree.path,
          repository: worktree.repositoryId,
        });
        const from = new Map(drawn.map((file) => [file.path, file.from]));
        return new Map(
          filesOfPatch(patch).flatMap((file) =>
            file.lines.kind === "text" && from.get(file.path) === file.from
              ? [[file.path, file.lines.hunks] as const]
              : [],
          ),
        );
      });

      const lines = Effect.fn("Diffs.lines")(function* (
        worktree: Worktree,
        input: Comparison,
        at: { readonly side: "old" | "new"; readonly path: string },
        from: number,
        to: number,
      ) {
        const comparison = yield* checked(worktree, input);
        const side = at.side === "old" ? comparison.from : comparison.to;
        const text = yield* git.read(["cat-file", "blob", `${side}:${at.path}`], {
          cwd: worktree.path,
          repository: worktree.repositoryId,
          limit: SHOWN_BYTES,
        });
        return text.split("\n").slice(Math.max(0, from - 1), Math.min(to, from - 1 + LINES));
      });

      /** Where the worktree's branch left the branch it started from. */
      const forkPointAt = Effect.fn("Diffs.forkPoint")(function* (
        worktree: Worktree,
        head: string,
        knownStart?: string,
      ) {
        return yield* git.inLook(
          Effect.gen(function* () {
            // Origin's branch it started from: by default origin's default
            // branch, or a repository made here its clone's own.
            const main = knownStart ?? (yield* startRef(worktree));
            const ran = yield* git.run(["merge-base", "--end-of-options", head, main], {
              cwd: worktree.path,
              repository: worktree.repositoryId,
              ok: [1],
            });
            if (ran.code === 1) return yield* new NoMergeBase({ branch: worktree.branch });
            return text(ran.stdout).trim();
          }),
        );
      }, Effect.provide(context));

      const forkPoint = (worktree: Worktree) => forkPointAt(worktree, "HEAD");

      const thread = Effect.fn("Diffs.thread")(function* (worktree: Worktree) {
        const [now, main] = yield* git.inLook(
          Effect.all([capture(worktree.path, worktree.repositoryId), startRef(worktree)], {
            concurrency: 2,
          }),
        );
        return {
          repository: worktree.repositoryId,
          from: yield* forkPointAt(worktree, now.head ?? "HEAD", main),
          to: now.tree,
        } satisfies Comparison;
      }, Effect.provide(context));

      const commits = Effect.fn("Diffs.commits")(function* (worktree: Worktree) {
        return yield* git.inLook(
          Effect.gen(function* () {
            const from = yield* forkPoint(worktree);
            const out = yield* git.read(
              [
                "log",
                "-z",
                "--no-notes",
                "--no-show-signature",
                "--format=%H%x00%ct%x00%s",
                `--max-count=${BRANCH_COMMITS + 1}`,
                "--end-of-options",
                `${from}..HEAD`,
              ],
              { cwd: worktree.path, repository: worktree.repositoryId },
            );
            const listed = branchCommitsOf(out);
            return {
              commits: listed.slice(0, BRANCH_COMMITS),
              truncated: listed.length > BRANCH_COMMITS,
            };
          }),
        );
      });

      const commit = Effect.fn("Diffs.commit")(function* (worktree: Worktree, sha: string) {
        yield* objectId(sha);
        const cwd = worktree.path;
        const repository = worktree.repositoryId;
        return yield* git.inLook(
          Effect.gen(function* () {
            const [parent, verified] = yield* Effect.all(
              [
                git.run(
                  ["rev-parse", "--verify", "--quiet", "--end-of-options", `${sha}^1^{commit}`],
                  { cwd, repository, ok: [1] },
                ),
                git.read(["rev-parse", "--verify", "--end-of-options", `${sha}^{commit}`], {
                  cwd,
                  repository,
                }),
              ],
              { concurrency: 2 },
            );
            return {
              repository: worktree.repositoryId,
              from:
                parent.code === 0
                  ? text(parent.stdout).trim()
                  : EMPTY_TREE[sha.length === 64 ? "sha256" : "sha1"],
              to: verified.trim(),
            } satisfies Comparison;
          }),
        );
      });

      return Diffs.of({ thread, commits, commit, all, files, file, hunks, lines });
    }),
  );
}
