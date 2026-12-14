// A clone's own settings are listed for each look, once per folder for all
// its commands, and the listing reads exactly the settings the commands do.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { capture } from "../../../src/domain/checkpoints/capture.ts";
import { Checkpoints } from "../../../src/domain/checkpoints/checkpoints.ts";
import { Diffs } from "../../../src/domain/diffs/diffs.ts";
import { Git } from "../../../src/domain/git/git.ts";
import { Programs } from "../../../src/domain/programs.ts";
import { nodePrograms } from "../node-programs.ts";
import {
  clone,
  gitLayer,
  repo,
  sh,
  tempDir,
  trusted,
  untrusted,
  worktreeOf,
  write,
} from "../testing.ts";

/** Git over real programs that counts its listings of a folder's settings, by folder. */
const counted = () => {
  const listed: string[] = [];
  const programs = Layer.effect(
    Programs,
    Effect.map(Effect.service(Programs), (real) =>
      Programs.of({
        command: (file, args, options) => {
          if (args.includes("--show-scope")) listed.push(options?.cwd ?? "");
          return real.command(file, args, options);
        },
      }),
    ),
  ).pipe(Layer.provide(nodePrograms));
  const git = Layer.fresh(Git.layer).pipe(Layer.provide([trusted, programs]));
  return {
    listed,
    layer: Layer.mergeAll(Checkpoints.layer, Diffs.layer).pipe(Layer.provideMerge(git)),
  };
};

describe("A clone's own settings", () => {
  it.effect("are listed once for all of a capture's commands", () => {
    const { listed, layer } = counted();
    return Effect.gen(function* () {
      const at = yield* worktreeOf(yield* repo({ "a.txt": "one\n" }), yield* tempDir);
      yield* write(at.path, { "a.txt": "two\n" });
      yield* capture(at.path, at.repositoryId);
      assert.deepStrictEqual(listed, [at.path]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "are listed once per folder in the whole thread's comparison while config bytes stay unchanged, and re-listed if config changes",
    () => {
      const { listed, layer } = counted();
      return Effect.gen(function* () {
        const at = yield* worktreeOf(yield* repo({ "a.txt": "one\n" }), yield* tempDir);
        yield* write(at.path, { "a.txt": "two\n" });
        yield* (yield* Diffs).thread(at);
        // Each folder's config is listed once; unchanged config bytes reuse that listing.
        assert.sameMembers(listed, [at.path, at.clone]);
        // Any change to the clone's config file invalidates the digest and re-lists via Git.
        yield* sh(at.clone, "config", "user.name", "Changed");
        yield* (yield* Diffs).thread(at);
        assert.sameMembers(listed, [at.path, at.clone, at.path, at.clone]);
      }).pipe(Effect.provide(layer));
    },
  );

  it.live(
    "are listed again after a wait, so a point's later commands see a setting written meanwhile",
    () => {
      const go = {
        started: undefined as Deferred.Deferred<void> | undefined,
        release: undefined as Deferred.Deferred<void> | undefined,
      };
      const programs = Layer.effect(
        Programs,
        Effect.map(Effect.service(Programs), (real) =>
          Programs.of({
            command: (file, args, options) => {
              const { started, release } = go;
              return args.includes("ls-files") && started && release
                ? Effect.andThen(
                    Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(release)),
                    real.command(file, args, options),
                  )
                : real.command(file, args, options);
            },
          }),
        ),
      ).pipe(Layer.provide(nodePrograms));
      const git = Layer.fresh(Git.layer).pipe(Layer.provide([untrusted, programs]));
      return Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        go.started = started;
        go.release = release;
        const at = yield* worktreeOf(yield* repo({ "a.txt": "one\n" }), yield* tempDir);
        yield* write(at.path, { "a.txt": "two\n" });
        const checkpoints = yield* Checkpoints;
        const taking = yield* Effect.forkChild(
          Effect.flip(checkpoints.take("t1", [at], { kind: "edits" })),
        );
        // The capture runs; meanwhile the clone gains a setting of its own.
        yield* Deferred.await(started);
        yield* sh(at.clone, "config", "core.pager", "touch ran");
        yield* Deferred.succeed(release, undefined);
        assert.deepInclude(yield* Fiber.join(taking), {
          _tag: "GIT_SETTINGS_UNTRUSTED",
          keys: ["core.pager"],
        });
        assert.strictEqual(yield* sh(at.clone, "for-each-ref", "refs/code/"), "");
      }).pipe(Effect.provide(Checkpoints.layer.pipe(Layer.provideMerge(git))));
    },
  );

  it.effect("are the ones Git reads, whatever GIT_CONFIG Code was started with", () =>
    Effect.gen(function* () {
      const at = yield* clone(yield* repo());
      const elsewhere = join(yield* tempDir, "config");
      writeFileSync(elsewhere, "[user]\n\tname = Someone\n");
      yield* sh(at, "config", "core.pager", "touch ran");
      const before = process.env.GIT_CONFIG;
      process.env.GIT_CONFIG = elsewhere;
      const refused = yield* Effect.flip(
        Effect.flatMap(Git, (git) =>
          git.read(["rev-parse", "HEAD"], { cwd: at, repository: "app" }),
        ),
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (before === undefined) delete process.env.GIT_CONFIG;
            else process.env.GIT_CONFIG = before;
          }),
        ),
      );
      assert.deepInclude(refused, { _tag: "GIT_SETTINGS_UNTRUSTED", keys: ["core.pager"] });
    }).pipe(Effect.provide(gitLayer)),
  );

  it.effect("re-lists when a .git directory gains a commondir pointing elsewhere", () => {
    const { listed, layer } = counted();
    return Effect.gen(function* () {
      const at = yield* clone(yield* repo({ "a.txt": "one\n" }));
      const other = yield* clone(yield* repo({ "a.txt": "one\n" }));
      const git = yield* Git;
      yield* git.read(["rev-parse", "HEAD"], { cwd: at, repository: "app" });
      assert.deepStrictEqual(listed, [at]);
      // Second read with unchanged config hits the byte-verified cache.
      yield* git.read(["rev-parse", "HEAD"], { cwd: at, repository: "app" });
      assert.deepStrictEqual(listed, [at]);
      // Adding a commondir pointer inside `.git` invalidates the fingerprint.
      writeFileSync(join(at, ".git", "commondir"), `${join(other, ".git")}\n`);
      yield* git.read(["rev-parse", "HEAD"], { cwd: at, repository: "app" });
      assert.deepStrictEqual(listed, [at, at]);
    }).pipe(Effect.provide(layer));
  });
});
