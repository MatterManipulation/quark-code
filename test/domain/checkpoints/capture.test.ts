// A capture asks Git few times, and still says HEAD as it is: detached, on a
// branch with no commit yet, moved by a switch or a commit meanwhile, and with a
// repository nested in the worktree left at its commit.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { capture } from "../../../src/domain/checkpoints/capture.ts";
import { CAPTURES_AT_ONCE, Checkpoints } from "../../../src/domain/checkpoints/checkpoints.ts";
import { Git } from "../../../src/domain/git/git.ts";
import { Programs } from "../../../src/domain/programs.ts";
import { nodePrograms } from "../node-programs.ts";
import { failureOf, IDENTITY, repo, sh, tempDir, trusted, worktreeOf, write } from "../testing.ts";

/** The subcommand of Git's arguments, past the settings ahead of it. */
const subcommandOf = (args: readonly string[]) => {
  let at = 0;
  while (args[at] === "-c") at += 2;
  return args[at];
};

/** Git over real programs that counts the commands it starts, past the
 * listings of a folder's settings; `before` runs ahead of each. */
const counting = (before: (args: readonly string[]) => void = () => {}) => {
  const seen = { commands: [] as string[], running: 0, most: 0 };
  const programs = Layer.effect(
    Programs,
    Effect.map(Effect.service(Programs), (real) =>
      Programs.of({
        command: (file, args, options) => {
          before(args);
          if (args.includes("--show-scope") || args.includes("--version"))
            return real.command(file, args, options);
          seen.commands.push(subcommandOf(args) ?? "");
          if (subcommandOf(args) !== "add") return real.command(file, args, options);
          // Each add held a while, so captures that may overlap do.
          return Effect.gen(function* () {
            seen.running++;
            seen.most = Math.max(seen.most, seen.running);
            yield* Effect.promise(() => new Promise((done) => setTimeout(done, 100)));
            const program = yield* real.command(file, args, options);
            return {
              ...program,
              exited: Effect.ensuring(
                program.exited,
                Effect.sync(() => seen.running--),
              ),
            };
          });
        },
      }),
    ),
  ).pipe(Layer.provide(nodePrograms));
  const git = Layer.fresh(Git.layer).pipe(Layer.provide([trusted, programs]));
  return { seen, layer: Checkpoints.layer.pipe(Layer.provideMerge(git)) };
};

const worktree = Effect.gen(function* () {
  const origin = yield* repo({ "a.txt": "one\n" });
  return yield* worktreeOf(origin, yield* tempDir);
});

describe("capture", () => {
  it.effect("asks Git five times for a worktree with changes", () => {
    const { seen, layer } = counting();
    return Effect.gen(function* () {
      const at = yield* worktree;
      yield* write(at.path, { "a.txt": "two\n", "b.txt": "new\n" });
      const point = yield* capture(at.path, at.repositoryId);
      assert.deepStrictEqual(seen.commands, [
        "rev-parse",
        "ls-files",
        "add",
        "write-tree",
        "rev-parse",
      ]);
      assert.strictEqual(yield* sh(at.path, "show", `${point.tree}:b.txt`), "new\n");
      assert.deepInclude(point, { branch: "code/app", head: at.base });
    }).pipe(Effect.provide(layer));
  });

  it.effect("says a detached HEAD has no branch", () => {
    const { layer } = counting();
    return Effect.gen(function* () {
      const at = yield* worktree;
      yield* sh(at.path, "switch", "--quiet", "--detach");
      assert.deepInclude(yield* capture(at.path, at.repositoryId), { head: at.base, branch: null });
    }).pipe(Effect.provide(layer));
  });

  it.effect("says a branch with no commit yet, and captures its files", () => {
    const { layer } = counting();
    return Effect.gen(function* () {
      const at = yield* worktree;
      yield* sh(at.path, "switch", "--quiet", "--orphan", "fresh");
      yield* write(at.path, { "c.txt": "first\n" });
      const point = yield* capture(at.path, at.repositoryId);
      assert.deepInclude(point, { head: null, branch: "fresh" });
      assert.strictEqual(yield* sh(at.path, "show", `${point.tree}:c.txt`), "first\n");
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    ["switched to another branch", ["switch", "--quiet", "-c", "elsewhere"]],
    ["committed to", ["commit", "--quiet", "--allow-empty", "-m", "meanwhile"]],
  ] as const)("refuses a worktree %s while it read", ([, moving]) => {
    const at = { path: "" };
    const { layer } = counting((args) => {
      if (subcommandOf(args) === "write-tree")
        execFileSync("git", moving, {
          cwd: at.path,
          env: { ...process.env, ...IDENTITY },
        });
    });
    return Effect.gen(function* () {
      const made = yield* worktree;
      at.path = made.path;
      const failed = failureOf(yield* Effect.exit(capture(made.path, made.repositoryId)));
      assert.strictEqual(failed._tag, "WORKTREE_MOVED");
    }).pipe(Effect.provide(layer));
  });

  it.effect("leaves a repository nested in the worktree at the commit it was added at", () => {
    const { layer } = counting();
    return Effect.gen(function* () {
      const at = yield* worktree;
      const nested = join(at.path, "inner");
      mkdirSync(nested);
      yield* sh(nested, "init", "--quiet");
      yield* write(nested, { "x.txt": "x\n" });
      yield* sh(nested, "add", "--all");
      yield* sh(nested, "-c", "user.name=T", "-c", "user.email=t@e.invalid", "commit", "-qm", "x");
      const added = (yield* sh(nested, "rev-parse", "HEAD")).trim();
      yield* sh(at.path, "add", "inner");
      yield* write(nested, { "x.txt": "moved on\n" });
      yield* sh(nested, "-c", "user.name=T", "-c", "user.email=t@e.invalid", "commit", "-qam", "y");
      const point = yield* capture(at.path, at.repositoryId);
      assert.strictEqual((yield* sh(at.path, "rev-parse", `${point.tree}:inner`)).trim(), added);
    }).pipe(Effect.provide(layer));
  });
});

describe("Checkpoints", () => {
  it.live("captures at most a few worktrees at once, across threads", () => {
    const { seen, layer } = counting();
    return Effect.gen(function* () {
      const origin = yield* repo({ "a.txt": "one\n" });
      const folder = yield* tempDir;
      const worktrees = yield* Effect.forEach(["a", "b", "c", "d", "e", "f"], (name) =>
        worktreeOf(origin, folder, name),
      );
      for (const each of worktrees) yield* write(each.path, { "a.txt": `${each.repository}\n` });
      const checkpoints = yield* Checkpoints;
      yield* Effect.all(
        [
          checkpoints.take("t1", worktrees.slice(0, 3), { kind: "edits" }),
          checkpoints.take("t2", worktrees.slice(3), { kind: "edits" }),
          checkpoints.take("t3", worktrees.slice(1, 4), { kind: "edits" }),
        ],
        { concurrency: "unbounded" },
      );
      assert.isAtMost(seen.most, CAPTURES_AT_ONCE);
      assert.isAtLeast(seen.most, 2);
    }).pipe(Effect.provide(layer));
  });
});

describe("A turn's start", () => {
  it.live("takes its point at once, never behind other threads' points", () =>
    Effect.gen(function* () {
      const origin = yield* repo({ "a.txt": "one\n" });
      const folder = yield* tempDir;
      const busy = yield* Effect.forEach(["a", "b", "c", "d"], (name) =>
        worktreeOf(origin, folder, name),
      );
      const starting = yield* worktreeOf(origin, folder, "e");
      const held = new Set(busy.map((each) => each.path));
      const started = { adds: 0 };
      const go = yield* Deferred.make<void>();
      const programs = Layer.effect(
        Programs,
        Effect.map(Effect.service(Programs), (real) =>
          Programs.of({
            command: (file, args, options) =>
              subcommandOf(args) === "add" && held.has(options?.cwd ?? "")
                ? Effect.andThen(
                    Effect.andThen(
                      Effect.sync(() => started.adds++),
                      Deferred.await(go),
                    ),
                    real.command(file, args, options),
                  )
                : real.command(file, args, options),
          }),
        ),
      ).pipe(Layer.provide(nodePrograms));
      const git = Layer.fresh(Git.layer).pipe(Layer.provide([trusted, programs]));
      return yield* Effect.gen(function* () {
        for (const each of [...busy, starting]) yield* write(each.path, { "a.txt": "two\n" });
        const checkpoints = yield* Checkpoints;
        // Another thread's turn ends: its points hold every place to capture.
        const ending = yield* Effect.forkChild(
          checkpoints.take("t1", busy, { kind: "turn", agent: "a" }),
        );
        while (started.adds < CAPTURES_AT_ONCE) yield* Effect.sleep("20 millis");
        const point = yield* checkpoints
          .turnStarts("t2", [starting])
          .pipe(Effect.timeout("10 seconds"));
        assert.strictEqual(point?.kind.kind, "edits");
        yield* Deferred.succeed(go, undefined);
        yield* Fiber.join(ending);
      }).pipe(Effect.provide(Checkpoints.layer.pipe(Layer.provideMerge(git))));
    }),
  );
});
