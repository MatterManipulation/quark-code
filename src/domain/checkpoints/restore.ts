// Precise restores: a whole thread or one repository back to a point, one
// file back to a side it had, or one hunk of a diff taken back. They write
// working files and nothing else: each branch and index stays as it is, and
// nothing is reset or cleaned wholesale. Ported from `code/src/restore.ts`;
// T3 Code's restore (`git restore` then `git clean` of the whole checkout) is
// the mechanism this one avoids.
import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Caught } from "../coded.ts";
import { fileDiffArgs } from "../diffs/diffs.ts";
import { blobId, hunkRanges, hunksOf, parseRaw, revertHunk } from "../diffs/parse.ts";
import type { GitFailure } from "../git/failures.ts";
import { Git } from "../git/git.ts";
import { pathBatches } from "../git/paths.ts";
import { GitInputInvalid, type Worktree } from "../thread.ts";
import { capture, headOf } from "./capture.ts";
import { type CheckpointFailure, Checkpoints } from "./checkpoints.ts";
import {
  FileChanged,
  NothingToRestore,
  type OperationUnfinished,
  RestoreLandedElsewhere,
  RestoreRefused,
  RestoreStale,
  RestoreStopped,
  type WorktreeMoved,
} from "./failures.ts";
import { RESTORE_AT_MOST, RestoreTarget } from "./targets.ts";

/** One file a restore writes: from the blob there now (or nothing) to another (or nothing). */
interface Planned {
  /** The repository's id, which a plan is kept by; its title, for words. */
  readonly repositoryId: string;
  readonly repository: string;
  readonly path: string;
  readonly from: string | null;
  readonly to: { readonly blob: string; readonly mode: "100644" | "100755" } | null;
  /** A hunk's result, which Git doesn't hold as an object. */
  readonly bytes?: Uint8Array;
}

export interface RestoreReview {
  readonly repositories: ReadonlyArray<{
    readonly repositoryId: string;
    readonly repository: string;
    readonly files: ReadonlyArray<{
      readonly path: string;
      readonly change: "changes" | "comes back" | "goes";
    }>;
  }>;
  /** Repositories the point doesn't hold (they joined later): left as they are. */
  readonly untouched: readonly string[];
  /** What `restore` is bound to. */
  readonly revision: string;
}

export type RestoreFailure =
  | GitFailure
  | GitInputInvalid
  | CheckpointFailure
  | WorktreeMoved
  | OperationUnfinished
  | RestoreRefused
  | FileChanged
  | RestoreStale
  | NothingToRestore
  | RestoreStopped
  | RestoreLandedElsewhere;

const FILE_MODES = new Set(["100644", "100755"]);
const decoder = new TextDecoder();
const encoder = new TextEncoder();

const refused = (reason: string) => new RestoreRefused({ reason });

/** Whether every folder on the way to `path` is a folder, never a link or a file. */
const throughFolders = Effect.fn(function* (
  worktree: string,
  path: string,
  verified?: Set<string>,
) {
  let at = worktree;
  for (const part of path.split("/").slice(0, -1)) {
    at = join(at, part);
    if (verified?.has(at)) continue;
    const stat = yield* Effect.tryPromise({
      try: () => lstat(at),
      catch: (cause) => new Caught({ cause }),
    }).pipe(Effect.catch(() => Effect.succeed(null)));
    if (stat && !stat.isDirectory()) return false;
    if (stat) verified?.add(at);
  }
  return true;
});

class ChangedAsRestored extends Error {}

/**
 * Writes planned files into a worktree. Every new file's bytes are first
 * written beside where it goes; only then, one file at a time, is each
 * destination checked against what the plan found there (its blob, or
 * nothing) and changed at once: renamed over, linked in where nothing may be
 * (so a file made meanwhile is never replaced), or removed with the folders
 * it leaves empty. An edit that arrives during a restore is refused, never
 * overwritten. What was prepared and not used is removed.
 */
export const writePlanned = Effect.fn(function* (
  worktree: string,
  plan: readonly Planned[],
  bytesOf: (planned: Planned) => Effect.Effect<Uint8Array, Caught>,
  format: "sha1" | "sha256",
  stageVerified: Set<string> = new Set(),
  moveVerified: Set<string> = new Set(),
) {
  type Op = { kind: "delete" } | { kind: "write"; temporary: string };
  const ops: { planned: Planned; op: Op }[] = [];
  let done = 0;
  // Keeping the write's Exit lets a cleanup refusal replace it, as finally did.
  const written = yield* Effect.acquireUseRelease(
    Effect.void,
    () =>
      Effect.gen(function* () {
        for (const each of plan) {
          if (each.to === null) {
            ops.push({ planned: each, op: { kind: "delete" } });
            continue;
          }
          const file = join(worktree, each.path);
          if (!(yield* throughFolders(worktree, each.path, stageVerified)))
            return yield* new Caught({ cause: new ChangedAsRestored(each.path) });
          yield* Effect.tryPromise({
            try: () => mkdir(dirname(file), { recursive: true }),
            catch: (cause) => new Caught({ cause }),
          });
          const temporary = join(
            dirname(file),
            `.${basename(file)}.${randomUUID().slice(0, 8)}.code`,
          );
          ops.push({ planned: each, op: { kind: "write", temporary } });
          const bytes = yield* bytesOf(each);
          yield* Effect.tryPromise({
            try: () =>
              writeFile(temporary, bytes, {
                mode: each.to?.mode === "100755" ? 0o755 : 0o644,
                flag: "wx",
              }),
            catch: (cause) => new Caught({ cause }),
          });
        }
        for (const { planned, op } of ops) {
          const file = join(worktree, planned.path);
          if (!(yield* throughFolders(worktree, planned.path, moveVerified)))
            return yield* new Caught({ cause: new ChangedAsRestored(planned.path) });
          const now = yield* Effect.tryPromise({
            try: () => lstat(file),
            catch: (cause) => new Caught({ cause }),
          }).pipe(Effect.catch(() => Effect.succeed(null)));
          if (planned.from === null ? now !== null : !now?.isFile())
            return yield* new Caught({ cause: new ChangedAsRestored(planned.path) });
          if (planned.from !== null) {
            const bytes = yield* Effect.tryPromise({
              try: () => readFile(file),
              catch: (cause) => new Caught({ cause }),
            });
            if (blobId(bytes, format) !== planned.from)
              return yield* new Caught({ cause: new ChangedAsRestored(planned.path) });
          }
          if (op.kind === "delete") {
            yield* Effect.tryPromise({
              try: () => rm(file, { force: true }),
              catch: (cause) => new Caught({ cause }),
            });
            for (
              let folder = dirname(file);
              folder.startsWith(worktree + sep);
              folder = dirname(folder)
            ) {
              const removed = yield* Effect.tryPromise({
                try: () => rmdir(folder),
                catch: (cause) => new Caught({ cause }),
              }).pipe(
                Effect.as(true),
                Effect.catch(() => Effect.succeed(false)),
              );
              if (!removed) break;
            }
          } else if (planned.from === null) {
            yield* Effect.tryPromise({
              try: () => link(op.temporary, file),
              catch: (cause) =>
                new Caught({
                  cause:
                    (cause as NodeJS.ErrnoException).code === "EEXIST"
                      ? new ChangedAsRestored(planned.path)
                      : cause,
                }),
            });
            yield* Effect.tryPromise({
              try: () => rm(op.temporary, { force: true }),
              catch: (cause) => new Caught({ cause }),
            });
          } else
            yield* Effect.tryPromise({
              try: () => rename(op.temporary, file),
              catch: (cause) => new Caught({ cause }),
            });
          done += 1;
        }
      }).pipe(Effect.exit),
    () =>
      Effect.gen(function* () {
        for (const { op } of ops.slice(done))
          if (op.kind === "write")
            yield* Effect.tryPromise({
              try: () => rm(op.temporary, { force: true }),
              catch: (cause) => new Caught({ cause }),
            });
      }),
  );
  return yield* written;
});

const changeOf = (planned: Planned) =>
  planned.from === null ? "comes back" : planned.to === null ? "goes" : "changes";

export class Restores extends Context.Service<
  Restores,
  {
    /** What restoring `target` would write, as the person reviews it. */
    readonly review: (
      thread: string,
      worktrees: readonly Worktree[],
      target: RestoreTarget,
    ) => Effect.Effect<RestoreReview, RestoreFailure>;
    /** Restores as reviewed: refused if anything the review named differs
     * now; a point of how things were is taken first. */
    readonly restore: <E = never>(
      thread: string,
      worktrees: readonly Worktree[],
      target: RestoreTarget,
      revision: string,
      /** Run after the point of how things were is taken and before the
       * first file is written: whoever asked checks there that nothing
       * moved (the branch, the index, a turn) while the point was taken. */
      beforeWrite?: Effect.Effect<void, E>,
    ) => Effect.Effect<{ readonly restored: readonly string[] }, RestoreFailure | E>;
  }
>()("@matter/code/Restores") {
  static readonly layer = Layer.effect(
    Restores,
    Effect.gen(function* () {
      const git = yield* Git;
      const checkpoints = yield* Checkpoints;
      const context = yield* Effect.context<Git>();

      const entryOf = Effect.fn("Restores.entryOf")(function* (
        cwd: string,
        repository: string,
        tree: string,
        path: string,
      ) {
        const out = yield* git.read(
          ["ls-tree", "-z", "--end-of-options", tree, "--", `:(literal)${path}`],
          { cwd, repository },
        );
        const match = /^(\d{6}) (\w+) ([0-9a-f]+)\t/.exec(out);
        if (!match) return null;
        const [, mode = "", kind = "", blob = ""] = match;
        if (kind !== "blob" || !FILE_MODES.has(mode))
          return yield* refused(`${path} isn't a plain file`);
        return { blob, mode: mode as "100644" | "100755" };
      });

      const blob = (cwd: string, repository: string, id: string) =>
        git
          .run(["cat-file", "blob", id], { cwd, repository })
          .pipe(Effect.map((ran) => ran.stdout));

      /** What makes the files of `now` those of `then`, at `paths` alone when any are given. */
      const between = Effect.fn("Restores.between")(function* (
        worktree: Worktree,
        now: string,
        then: string,
        paths: readonly string[],
      ) {
        if (now === then) return [];
        const raw = yield* git.read(
          [
            "diff",
            "--raw",
            "-z",
            "--no-abbrev",
            "--no-renames",
            "--end-of-options",
            now,
            then,
            ...(paths.length ? ["--", ...paths.map((path) => `:(literal)${path}`)] : []),
          ],
          { cwd: worktree.path, repository: worktree.repositoryId },
        );
        const planned: Planned[] = [];
        for (const entry of parseRaw(raw)) {
          for (const mode of [entry.oldMode, entry.newMode])
            if (mode !== "000000" && !FILE_MODES.has(mode))
              return yield* refused(
                `${worktree.repository}/${entry.path} is ${mode === "120000" ? "a symbolic link" : mode === "160000" ? "a submodule" : "not a plain file"} on one side`,
              );
          planned.push({
            repositoryId: worktree.repositoryId,
            repository: worktree.repository,
            path: entry.path,
            from: entry.oldBlob,
            to:
              entry.newBlob === null
                ? null
                : { blob: entry.newBlob, mode: entry.newMode as "100644" | "100755" },
          });
        }
        return planned;
      });

      const hunkPlan = Effect.fn("Restores.hunkPlan")(function* (
        worktree: Worktree,
        target: Extract<RestoreTarget, { kind: "hunk" }>,
      ) {
        const { comparison, path } = target;
        const cwd = worktree.path;
        const repository = worktree.repositoryId;
        const now = (yield* capture(cwd, worktree.repositoryId)).tree;
        const [shown, current] = yield* Effect.all(
          [entryOf(cwd, repository, comparison.to, path), entryOf(cwd, repository, now, path)],
          { concurrency: 2 },
        );
        if (current === null || shown?.blob !== current.blob || shown.mode !== current.mode)
          return yield* new FileChanged({ path });
        // The diff as the person was shown it: the hunk they pointed at is
        // found by its id there, or the diff no longer has it.
        const diff = yield* git.read(
          fileDiffArgs(comparison, target.whitespace, path, target.renamedFrom),
          { cwd, repository },
        );
        const range = hunkRanges(diff)[hunksOf(diff).findIndex((each) => each.id === target.hunk)];
        if (range === undefined) return yield* new FileChanged({ path });
        const was = target.renamedFrom ?? path;
        const thenEntry = yield* entryOf(cwd, repository, comparison.from, was);
        const [thenText, nowBytes] = yield* Effect.all(
          [
            thenEntry === null
              ? Effect.succeed("")
              : Effect.map(blob(cwd, repository, thenEntry.blob), (bytes) => decoder.decode(bytes)),
            blob(cwd, repository, current.blob),
          ],
          { concurrency: 2 },
        );
        const nowText = decoder.decode(nowBytes);
        // Part of a file is taken back only where its text reads back byte for byte.
        if (!Buffer.from(nowText, "utf8").equals(Buffer.from(nowBytes)))
          return yield* refused(`${path} isn't text Code can change part of`);
        const bytes = encoder.encode(revertHunk(thenText, nowText, range));
        const format = (yield* git.read(["rev-parse", "--show-object-format"], {
          cwd,
          repository,
        })).trim();
        return [
          {
            repositoryId: worktree.repositoryId,
            repository: worktree.repository,
            path,
            from: current.blob,
            to: {
              blob: blobId(bytes, format === "sha256" ? "sha256" : "sha1"),
              mode: current.mode,
            },
            bytes,
          },
        ] satisfies Planned[];
      });

      /** Refuses what Code can't write faithfully: a file Git filters or
       * converts, a file coming back where something Git ignores is now,
       * and a path through a link. */
      const check = Effect.fn("Restores.check")(function* (
        worktree: Worktree,
        plan: readonly Planned[],
      ) {
        if (plan.length === 0) return;
        const cwd = worktree.path;
        const repository = worktree.repositoryId;
        const attributes = (yield* Effect.forEach(
          pathBatches(plan.map((each) => each.path)),
          (paths) =>
            git.read(
              ["check-attr", "-z", "filter", "eol", "working-tree-encoding", "--", ...paths],
              { cwd, repository },
            ),
          { concurrency: 4 },
        )).join("");
        const fields = attributes.split("\0");
        for (let at = 0; at + 2 < fields.length; at += 3)
          if (fields[at + 2] !== "unspecified" && fields[at + 2] !== "unset")
            return yield* refused(`Git converts ${fields[at]} as it writes it (${fields[at + 1]})`);
        const autocrlf = yield* git.run(["config", "--get", "core.autocrlf"], {
          cwd,
          repository,
          ok: [1],
        });
        if (decoder.decode(autocrlf.stdout).trim() === "true")
          return yield* refused("Git converts line endings in this repository");
        const verified = new Set<string>();
        for (const each of plan) {
          const blocked = yield* Effect.gen(function* () {
            if (!(yield* throughFolders(cwd, each.path, verified)))
              return "passes through a link or a file";
            if (
              each.from === null &&
              (yield* Effect.tryPromise({
                try: () => lstat(join(cwd, each.path)),
                catch: (cause) => new Caught({ cause }),
              }).pipe(Effect.catch(() => Effect.succeed(null))))
            )
              return "would come back where Git ignores what is there now";
            return null;
          });
          if (blocked) return yield* refused(`${each.repository}/${each.path} ${blocked}`);
        }
      });

      const plan = Effect.fn("Restores.plan")(function* (
        thread: string,
        worktrees: readonly Worktree[],
        target: RestoreTarget,
      ) {
        target = yield* Schema.decodeUnknownEffect(RestoreTarget)(target, {
          onExcessProperty: "error",
        }).pipe(Effect.mapError(() => new GitInputInvalid()));
        return yield* git.inLook(
          Effect.gen(function* () {
            const planned: Planned[] = [];
            const untouched: string[] = [];
            if (target.kind === "thread" || target.kind === "repository") {
              const point = (yield* checkpoints.timeline(thread, worktrees)).find(
                (each) => each.n === target.point,
              );
              if (point === undefined) return yield* refused(`There is no point ${target.point}`);
              for (const worktree of worktrees) {
                if (target.kind === "repository" && worktree.repositoryId !== target.repository)
                  continue;
                const part = point.parts.find((each) => each.repository === worktree.repositoryId);
                if (part === undefined) {
                  if (target.kind === "repository")
                    return yield* refused(`${worktree.repository} joined after this point`);
                  untouched.push(worktree.repository);
                  continue;
                }
                const now = (yield* capture(worktree.path, worktree.repositoryId)).tree;
                planned.push(...(yield* between(worktree, now, part.tree, [])));
              }
            } else {
              const id = target.kind === "file" ? target.repository : target.comparison.repository;
              const worktree = worktrees.find((each) => each.repositoryId === id);
              if (worktree === undefined)
                return yield* refused("That repository isn't in this thread");
              if (target.kind === "file") {
                const now = (yield* capture(worktree.path, worktree.repositoryId)).tree;
                planned.push(...(yield* between(worktree, now, target.source, [target.path])));
              } else planned.push(...(yield* hunkPlan(worktree, target)));
            }
            if (planned.length > RESTORE_AT_MOST)
              return yield* refused(
                `That is ${planned.length} files; a restore writes ${RESTORE_AT_MOST} at most`,
              );
            for (const worktree of worktrees)
              yield* check(
                worktree,
                planned.filter((each) => each.repositoryId === worktree.repositoryId),
              );
            return { planned, untouched };
          }),
        );
      });

      const reviewOf = (
        target: RestoreTarget,
        { planned, untouched }: { planned: readonly Planned[]; untouched: readonly string[] },
      ): RestoreReview => {
        const repositories = new Map<
          string,
          { repository: string; files: { path: string; change: ReturnType<typeof changeOf> }[] }
        >();
        for (const each of planned) {
          let entry = repositories.get(each.repositoryId);
          if (entry === undefined) {
            entry = { repository: each.repository, files: [] };
            repositories.set(each.repositoryId, entry);
          }
          entry.files.push({ path: each.path, change: changeOf(each) });
        }
        return {
          repositories: [...repositories].map(([repositoryId, { repository, files }]) => ({
            repositoryId,
            repository,
            files,
          })),
          untouched,
          revision: createHash("sha256")
            .update(
              JSON.stringify([
                target,
                planned.map(({ repositoryId, path, from, to }) => [repositoryId, path, from, to]),
              ]),
            )
            .digest("hex")
            .slice(0, 32),
        };
      };

      const review = Effect.fn("Restores.review")(function* (
        thread: string,
        worktrees: readonly Worktree[],
        target: RestoreTarget,
      ) {
        return reviewOf(target, yield* plan(thread, worktrees, target));
      }, Effect.provide(context));

      const write = (worktree: Worktree, planned: readonly Planned[]) =>
        git.inLook(
          Effect.gen(function* () {
            const cwd = worktree.path;
            const repository = worktree.repositoryId;
            const format = (yield* git.read(["rev-parse", "--show-object-format"], {
              cwd,
              repository,
            })).trim();
            const stageVerified = new Set<string>();
            const moveVerified = new Set<string>();
            for (const each of planned) {
              const bytes =
                each.to === null
                  ? new Uint8Array()
                  : (each.bytes ?? (yield* blob(cwd, repository, each.to.blob)));
              yield* writePlanned(
                cwd,
                [each],
                () => Effect.succeed(bytes),
                format === "sha256" ? "sha256" : "sha1",
                stageVerified,
                moveVerified,
              );
            }
          }),
        );

      const restore = Effect.fn("Restores.restore")(function* <E = never>(
        thread: string,
        worktrees: readonly Worktree[],
        target: RestoreTarget,
        revision: string,
        beforeWrite: Effect.Effect<void, E> = Effect.void as Effect.Effect<void, E>,
      ) {
        const planned = yield* plan(thread, worktrees, target);
        if (reviewOf(target, planned).revision !== revision) return yield* new RestoreStale();
        if (planned.planned.length === 0) return yield* new NothingToRestore();
        return yield* checkpoints.changing(thread, (take) =>
          Effect.gen(function* () {
            yield* take(worktrees, {
              kind: "before restore",
              ...("point" in target ? { target: target.point } : {}),
            });
            // Each worktree's branch and commit, read before the last check:
            // a restore moves neither, so after its write they are looked at again.
            const before = yield* Effect.forEach(
              worktrees,
              (each) => headOf(each.path, each.repositoryId),
              { concurrency: 4 },
            );
            yield* beforeWrite;
            const restored: string[] = [];
            for (const worktree of worktrees) {
              const mine = planned.planned.filter(
                (each) => each.repositoryId === worktree.repositoryId,
              );
              if (mine.length === 0) continue;
              // Once a repository's files are being written they are written to the
              // end: a writer left running past an interruption would race the next.
              yield* Effect.uninterruptible(write(worktree, mine)).pipe(
                // Files before the one that stopped it are written: the point before holds them.
                Effect.mapError(
                  (cause) =>
                    new RestoreStopped({
                      restored: [...restored],
                      stopped: worktree.repository,
                      cause: cause instanceof Caught ? cause.cause : cause,
                    }),
                ),
              );
              restored.push(worktree.repository);
            }
            // Code holds no program outside it: one that moved a worktree in
            // the instant before its write is said, with where the files are.
            for (const [at, worktree] of worktrees.entries()) {
              const was = before[at];
              const now = yield* headOf(worktree.path, worktree.repositoryId);
              if (was !== undefined && (now.branch !== was.branch || now.head !== was.head))
                return yield* new RestoreLandedElsewhere({
                  repository: worktree.repository,
                  branch: now.branch,
                  expected: was.branch,
                });
            }
            return { restored };
          }),
        );
      }, Effect.provide(context));

      return Restores.of({ review, restore });
    }),
  );
}
