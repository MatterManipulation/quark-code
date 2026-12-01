import { existsSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { Checkpoints } from "../../../src/domain/checkpoints/checkpoints.ts";
import { Restores } from "../../../src/domain/checkpoints/restore.ts";
import type { RestoreTarget } from "../../../src/domain/checkpoints/targets.ts";
import { fileDiffArgs } from "../../../src/domain/diffs/diffs.ts";
import { hunksOf } from "../../../src/domain/diffs/parse.ts";
import type { Comparison } from "../../../src/domain/diffs/shapes.ts";
import { Git } from "../../../src/domain/git/git.ts";
import { type Worktree, Worktree as WorktreeClass } from "../../../src/domain/thread.ts";
import {
  failureOf,
  gitLayer,
  repo,
  sh,
  tempDir,
  trustedGitLayer,
  untrusted,
  windowsGitLayer,
  worktreeOf,
  write,
} from "../testing.ts";

const layer = Restores.layer.pipe(
  Layer.provideMerge(Checkpoints.layer),
  Layer.provideMerge([gitLayer, untrusted]),
);

const setup = Effect.gen(function* () {
  const origin = yield* repo({ "a.txt": "one\n", "b.txt": "b\n", ".gitignore": "*.log\n" });
  const folder = yield* tempDir;
  return { origin, folder, worktree: yield* worktreeOf(origin, folder) };
});

const reviewAndRestore = (worktrees: readonly Worktree[], target: RestoreTarget) =>
  Effect.gen(function* () {
    const restores = yield* Restores;
    const review = yield* restores.review("t", worktrees, target);
    return { review, done: yield* restores.restore("t", worktrees, target, review.revision) };
  });

const read = (worktree: Worktree, path: string) => readFileSync(join(worktree.path, path), "utf8");

/** The file's hunks as the panel reads them, with this whitespace setting. */
const shownHunks = (
  worktree: Worktree,
  comparison: Comparison,
  path: string,
  whitespace: "shown" | "hidden",
) => Effect.map(sh(worktree.path, ...fileDiffArgs(comparison, whitespace, path, null)), hunksOf);

describe("Restores", () => {
  it.effect("reviews long path lists within the Windows command-line limit", () =>
    Effect.gen(function* () {
      const files = Array.from(
        { length: 220 },
        (_, n) => `${String(n).padStart(3, "0")}-${"p".repeat(180)}.txt`,
      );
      const origin = yield* repo(Object.fromEntries(files.map((file) => [file, "one\n"])));
      const worktree = yield* worktreeOf(origin, yield* tempDir);
      const point = yield* (yield* Checkpoints).take("t", [worktree], { kind: "edits" });
      yield* write(worktree.path, Object.fromEntries(files.map((file) => [file, "two\n"])));
      const review = yield* (yield* Restores).review("t", [worktree], {
        kind: "thread",
        point: point.n,
      });
      assert.strictEqual(review.repositories[0]?.files.length, files.length);
    }).pipe(
      Effect.provide(
        Restores.layer.pipe(
          Layer.provideMerge(Checkpoints.layer),
          Layer.provideMerge([windowsGitLayer, untrusted]),
        ),
      ),
    ),
  );
  it.effect("plans each repository by its id, two with one title apart", () =>
    Effect.gen(function* () {
      const folder = yield* tempDir;
      const app = yield* worktreeOf(yield* repo({ "a.txt": "one\n" }), folder, "app");
      // Another repository the person also called "app".
      const other = new WorktreeClass({
        ...(yield* worktreeOf(yield* repo({ "a.txt": "one\n" }), folder, "lib")),
        repository: app.repository,
      });
      const point = yield* (yield* Checkpoints).take("t", [app, other], { kind: "edits" });
      yield* write(app.path, { "a.txt": "two\n" });
      yield* write(other.path, { "a.txt": "three\n" });
      const review = yield* (yield* Restores).review("t", [app, other], {
        kind: "thread",
        point: point.n,
      });
      assert.deepStrictEqual(
        review.repositories.map((each) => [each.repositoryId, each.repository, each.files.length]),
        [
          ["app", "app", 1],
          ["lib", "app", 1],
        ],
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses conversion under Windows' default autocrlf setting before writes", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      yield* sh(worktree.path, "config", "core.autocrlf", "true");
      yield* write(worktree.path, { "a.txt": "agent\r\n" });
      const failure = failureOf(
        yield* Effect.exit(
          (yield* Restores).review("t", [worktree], {
            kind: "file",
            repository: "app",
            source: worktree.base,
            path: "a.txt",
          }),
        ),
      );
      assert.strictEqual(failure._tag, "RESTORE_REFUSED");
      assert.strictEqual(read(worktree, "a.txt"), "agent\r\n");
      // The setting is the clone's own here, which only a trusted repository may have.
    }).pipe(
      Effect.provide(
        Restores.layer.pipe(
          Layer.provideMerge(Checkpoints.layer),
          Layer.provideMerge(trustedGitLayer),
        ),
      ),
    ),
  );

  it.effect("writes each file before reading the next restore blob", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const real = yield* Git;
      const second = (yield* sh(worktree.path, "rev-parse", "HEAD:b.txt")).trim();
      const runner = Layer.succeed(Git, {
        ...real,
        run: (args, call) =>
          real
            .run(args, call)
            .pipe(
              Effect.tap(() =>
                args[0] === "cat-file" && args[1] === "blob" && args[2] === second
                  ? Effect.sync(() => assert.strictEqual(read(worktree, "a.txt"), "one\n"))
                  : Effect.void,
              ),
            ),
      });
      yield* Effect.gen(function* () {
        const point = yield* (yield* Checkpoints).take("t", [worktree], { kind: "edits" });
        yield* write(worktree.path, { "a.txt": "agent\n", "b.txt": "agent b\n" });
        yield* reviewAndRestore([worktree], { kind: "thread", point: point.n });
        assert.strictEqual(read(worktree, "b.txt"), "b\n");
      }).pipe(
        Effect.provide(
          Restores.layer.pipe(
            Layer.provideMerge(Checkpoints.layer),
            Layer.provideMerge([runner, untrusted]),
          ),
        ),
      );
    }).pipe(Effect.provide(gitLayer)),
  );

  it.effect("holds the thread lane until every restore write finishes", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const real = yield* Git;
      const reading = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const runner = Layer.succeed(Git, {
        ...real,
        run: (args, call) =>
          real
            .run(args, call)
            .pipe(
              Effect.tap(() =>
                args[0] === "cat-file" && args[1] === "blob"
                  ? Deferred.succeed(reading, undefined).pipe(
                      Effect.andThen(Deferred.await(release)),
                    )
                  : Effect.void,
              ),
            ),
      });
      yield* Effect.gen(function* () {
        const checkpoints = yield* Checkpoints;
        const restores = yield* Restores;
        const point = yield* checkpoints.take("t", [worktree], { kind: "edits" });
        yield* write(worktree.path, { "a.txt": "agent\n", "b.txt": "agent b\n" });
        const target = { kind: "thread", point: point.n } as const;
        const review = yield* restores.review("t", [worktree], target);
        const restoring = yield* Effect.forkScoped(
          restores.restore("t", [worktree], target, review.revision),
        );
        yield* Deferred.await(reading);
        const observed = yield* Effect.forkScoped(
          checkpoints.changing("t", () => Effect.sync(() => read(worktree, "a.txt"))),
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(restoring);
        assert.strictEqual(yield* Fiber.join(observed), "one\n");
        const turn = yield* checkpoints.take("t", [worktree], { kind: "turn", agent: "done" });
        assert.strictEqual(yield* sh(worktree.path, "show", `${turn.parts[0]?.tree}:b.txt`), "b\n");
      }).pipe(
        Effect.provide(
          Restores.layer.pipe(
            Layer.provideMerge(Checkpoints.layer),
            Layer.provideMerge([runner, untrusted]),
          ),
        ),
      );
    }).pipe(Effect.provide(gitLayer)),
  );

  it.effect("refuses a revision option without writing its output path", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const output = join(yield* tempDir, "outside");
      const exit = yield* Effect.exit(
        (yield* Restores).review("t", [worktree], {
          kind: "file",
          repository: "app",
          source: `--output=${output}`,
          path: "a.txt",
        }),
      );
      assert.strictEqual(failureOf(exit)._tag, "GIT_INPUT_INVALID");
      assert.isFalse(existsSync(output));
    }).pipe(Effect.provide(layer)),
  );

  it.effect("puts a thread's files back as a point had them, branch and index untouched", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const checkpoints = yield* Checkpoints;
      const point = yield* checkpoints.take("t", [worktree], { kind: "edits" });
      yield* write(worktree.path, { "a.txt": "agent\n", "c.txt": "new\n" });
      yield* sh(worktree.path, "rm", "--quiet", "b.txt");
      yield* sh(worktree.path, "add", "a.txt");
      const index = yield* sh(worktree.path, "ls-files", "--stage");
      const { review, done } = yield* reviewAndRestore([worktree], {
        kind: "thread",
        point: point.n,
      });
      assert.deepStrictEqual(review.repositories, [
        {
          repositoryId: "app",
          repository: "app",
          files: [
            { path: "a.txt", change: "changes" },
            { path: "b.txt", change: "comes back" },
            { path: "c.txt", change: "goes" },
          ],
        },
      ]);
      assert.deepStrictEqual(done.restored, ["app"]);
      assert.strictEqual(read(worktree, "a.txt"), "one\n");
      assert.strictEqual(read(worktree, "b.txt"), "b\n");
      assert.isFalse(existsSync(join(worktree.path, "c.txt")));
      assert.strictEqual(yield* sh(worktree.path, "ls-files", "--stage"), index);
      assert.strictEqual((yield* sh(worktree.path, "rev-parse", "HEAD")).trim(), worktree.base);
      // The point before the restore holds what the agent had.
      const before = (yield* checkpoints.timeline("t", [worktree])).at(-1);
      assert.deepStrictEqual(before?.kind, { kind: "before restore", target: 1 });
      assert.strictEqual(
        yield* sh(worktree.path, "show", `${before?.parts[0]?.commit}:a.txt`),
        "agent\n",
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses when the files changed since the review", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const checkpoints = yield* Checkpoints;
      const point = yield* checkpoints.take("t", [worktree], { kind: "edits" });
      yield* write(worktree.path, { "a.txt": "agent\n" });
      const restores = yield* Restores;
      const target = { kind: "thread", point: point.n } as const;
      const review = yield* restores.review("t", [worktree], target);
      yield* write(worktree.path, { "a.txt": "agent again\n" });
      const failure = failureOf(
        yield* Effect.exit(restores.restore("t", [worktree], target, review.revision)),
      );
      assert.strictEqual(failure._tag, "STATE_CHANGED");
      assert.strictEqual(read(worktree, "a.txt"), "agent again\n");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("restores one repository of several, and one file", () =>
    Effect.gen(function* () {
      const { origin, folder, worktree } = yield* setup;
      const other = yield* worktreeOf(origin, folder, "api");
      const checkpoints = yield* Checkpoints;
      const point = yield* checkpoints.take("t", [worktree, other], { kind: "edits" });
      yield* write(worktree.path, { "a.txt": "app\n", "b.txt": "app\n" });
      yield* write(other.path, { "a.txt": "api\n" });
      yield* reviewAndRestore([worktree, other], {
        kind: "repository",
        repository: "api",
        point: point.n,
      });
      assert.strictEqual(read(other, "a.txt"), "one\n");
      assert.strictEqual(read(worktree, "a.txt"), "app\n");
      const source = point.parts.find((part) => part.repository === "app")?.commit as string;
      yield* reviewAndRestore([worktree, other], {
        kind: "file",
        repository: "app",
        source,
        path: "b.txt",
      });
      assert.strictEqual(read(worktree, "b.txt"), "b\n");
      assert.strictEqual(read(worktree, "a.txt"), "app\n");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("writes a thread's restore into each repository by its id, titles alike", () =>
    Effect.gen(function* () {
      const { origin, folder, worktree } = yield* setup;
      const twin = new WorktreeClass({
        ...(yield* worktreeOf(origin, folder, "twin")),
        repository: worktree.repository,
      });
      const point = yield* (yield* Checkpoints).take("t", [worktree, twin], { kind: "edits" });
      yield* write(worktree.path, { "a.txt": "app\n" });
      yield* write(twin.path, { "b.txt": "twin\n" });
      yield* reviewAndRestore([worktree, twin], { kind: "thread", point: point.n });
      assert.strictEqual(read(worktree, "a.txt"), "one\n");
      assert.strictEqual(read(twin, "b.txt"), "b\n");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("takes back the hunk the person saw with whitespace hidden, never a hidden one", () =>
    Effect.gen(function* () {
      const lines = Array.from({ length: 20 }, (_, n) => `line ${n + 1}\n`);
      const origin = yield* repo({ "a.txt": lines.join("") });
      const worktree = yield* worktreeOf(origin, yield* tempDir);
      const changed = [...lines];
      // Hunk 0 of the whole diff only reindents; hunk 1 changes code.
      changed[1] = "  line 2\n";
      changed[17] = "CODE\n";
      yield* write(worktree.path, { "a.txt": changed.join("") });
      const point = yield* (yield* Checkpoints).take("t", [worktree], { kind: "turn", agent: "u" });
      const comparison = {
        repository: "app",
        from: worktree.base,
        to: point.parts[0]?.commit as string,
      };
      // The first hunk shown with whitespace hidden: the code's.
      const [shown] = yield* shownHunks(worktree, comparison, "a.txt", "hidden");
      const hunk = {
        kind: "hunk",
        comparison,
        path: "a.txt",
        renamedFrom: null,
        hunk: shown?.id ?? "",
      } as const;
      // The reindent's hunk is in the diff with whitespace shown alone: named
      // with whitespace hidden, it is no hunk of the diff, and refused.
      const [reindent] = yield* shownHunks(worktree, comparison, "a.txt", "shown");
      const hidden = yield* Effect.exit(
        (yield* Restores).review("t", [worktree], {
          ...hunk,
          hunk: reindent?.id ?? "",
          whitespace: "hidden",
        }),
      );
      assert.strictEqual(failureOf(hidden)._tag, "FILE_CHANGED");
      yield* reviewAndRestore([worktree], { ...hunk, whitespace: "hidden" });
      const expected = [...changed];
      expected[17] = "line 18\n";
      assert.strictEqual(read(worktree, "a.txt"), expected.join(""));
    }).pipe(Effect.provide(layer)),
  );

  it.effect("takes back one hunk of a diff, the rest as it is", () =>
    Effect.gen(function* () {
      const lines = Array.from({ length: 20 }, (_, n) => `line ${n + 1}\n`);
      const origin = yield* repo({ "a.txt": lines.join("") });
      const worktree = yield* worktreeOf(origin, yield* tempDir);
      const changed = [...lines];
      changed[1] = "FIRST\n";
      changed[17] = "SECOND\n";
      yield* write(worktree.path, { "a.txt": changed.join("") });
      const checkpoints = yield* Checkpoints;
      const point = yield* checkpoints.take("t", [worktree], { kind: "turn", agent: "u" });
      const comparison = {
        repository: "app",
        from: worktree.base,
        to: point.parts[0]?.commit as string,
      };
      const hunks = yield* shownHunks(worktree, comparison, "a.txt", "shown");
      yield* reviewAndRestore([worktree], {
        kind: "hunk",
        comparison,
        path: "a.txt",
        renamedFrom: null,
        hunk: hunks[1]?.id ?? "",
        whitespace: "shown",
      });
      const expected = [...changed];
      expected[17] = "line 18\n";
      assert.strictEqual(read(worktree, "a.txt"), expected.join(""));
      // The file isn't the diff's new side any more: that hunk can't be taken back again.
      const restores = yield* Restores;
      const failure = failureOf(
        yield* Effect.exit(
          restores.review("t", [worktree], {
            kind: "hunk",
            comparison,
            path: "a.txt",
            renamedFrom: null,
            hunk: hunks[0]?.id ?? "",
            whitespace: "shown",
          }),
        ),
      );
      assert.strictEqual(failure._tag, "FILE_CHANGED");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses to write a link", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      symlinkSync("a.txt", join(worktree.path, "link"));
      const point = yield* (yield* Checkpoints).take("t", [worktree], { kind: "edits" });
      rmSync(join(worktree.path, "link"));
      const failure = failureOf(
        yield* Effect.exit(reviewAndRestore([worktree], { kind: "thread", point: point.n })),
      );
      assert.strictEqual(failure._tag, "RESTORE_REFUSED");
      assert.isFalse(existsSync(join(worktree.path, "link")));
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses to write a submodule back", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const point = yield* (yield* Checkpoints).take("t", [worktree], { kind: "edits" });
      // b.txt, a file at the point, is a submodule's entry now, as a commit holds one.
      const head = (yield* sh(worktree.path, "rev-parse", "HEAD")).trim();
      yield* sh(worktree.path, "rm", "--quiet", "b.txt");
      yield* sh(worktree.path, "update-index", "--add", "--cacheinfo", `160000,${head},b.txt`);
      yield* sh(worktree.path, "commit", "--quiet", "-m", "b.txt is a submodule");
      const failure = failureOf(
        yield* Effect.exit(reviewAndRestore([worktree], { kind: "thread", point: point.n })),
      );
      assert.strictEqual(failure._tag, "RESTORE_REFUSED");
      assert.include(failure.message, "a submodule");
      assert.isFalse(existsSync(join(worktree.path, "b.txt")));
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses to write a file Git filters as it writes it", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const point = yield* (yield* Checkpoints).take("t", [worktree], { kind: "edits" });
      yield* write(worktree.path, { "a.txt": "two\n", ".gitattributes": "a.txt filter=crypt\n" });
      const failure = failureOf(
        yield* Effect.exit(reviewAndRestore([worktree], { kind: "thread", point: point.n })),
      );
      assert.strictEqual(failure._tag, "RESTORE_REFUSED");
      assert.include(failure.message, "a.txt");
      assert.strictEqual(read(worktree, "a.txt"), "two\n");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses to bring a file back over one Git now ignores", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const point = yield* (yield* Checkpoints).take("t", [worktree], { kind: "edits" });
      yield* sh(worktree.path, "rm", "--quiet", "b.txt");
      yield* write(worktree.path, { ".gitignore": "*.log\nb.txt\n" });
      yield* sh(worktree.path, "commit", "--quiet", "-am", "b.txt is ignored now");
      yield* write(worktree.path, { "b.txt": "mine\n" });
      const failure = failureOf(
        yield* Effect.exit(reviewAndRestore([worktree], { kind: "thread", point: point.n })),
      );
      assert.strictEqual(failure._tag, "RESTORE_REFUSED");
      assert.strictEqual(read(worktree, "b.txt"), "mine\n");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("says when there is nothing to restore", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const point = yield* (yield* Checkpoints).take("t", [worktree], { kind: "edits" });
      const failure = failureOf(
        yield* Effect.exit(reviewAndRestore([worktree], { kind: "thread", point: point.n })),
      );
      assert.strictEqual(failure._tag, "NOTHING_TO_RESTORE");
    }).pipe(Effect.provide(layer)),
  );
});
