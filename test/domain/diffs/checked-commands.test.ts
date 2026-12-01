// A diff can run a program a setting names (a textconv, an external diff
// driver), so a comparison's file list and one file's diff check the clone's
// settings before each of their commands: one written between two is refused.
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { Checkpoints } from "../../../src/domain/checkpoints/checkpoints.ts";
import { Diffs } from "../../../src/domain/diffs/diffs.ts";
import { Comparison } from "../../../src/domain/diffs/shapes.ts";
import { Git } from "../../../src/domain/git/git.ts";
import { Programs } from "../../../src/domain/programs.ts";
import { nodePrograms } from "../node-programs.ts";
import { repo, sh, tempDir, untrusted, worktreeOf, write } from "../testing.ts";

/** Git whose first command matching `holds` waits, once started, to be let go. */
const holding = (holds: (args: readonly string[]) => boolean) =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const go = yield* Deferred.make<void>();
    let held = false;
    const programs = Layer.effect(
      Programs,
      Effect.map(Effect.service(Programs), (real) =>
        Programs.of({
          command: (file, args, options) => {
            if (held || !holds(args)) return real.command(file, args, options);
            held = true;
            return Effect.andThen(
              Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(go)),
              real.command(file, args, options),
            );
          },
        }),
      ),
    ).pipe(Layer.provide(nodePrograms));
    const git = Layer.fresh(Git.layer).pipe(Layer.provide([untrusted, programs]));
    return {
      started,
      go,
      layer: Layer.mergeAll(Diffs.layer, Checkpoints.layer).pipe(Layer.provideMerge(git)),
    };
  });

describe("A diff's commands", () => {
  it.live("refuse one file's patch after a setting written since its size was read", () =>
    Effect.gen(function* () {
      const hold = yield* holding((args) => args.includes("cat-file"));
      return yield* Effect.gen(function* () {
        const at = yield* worktreeOf(yield* repo({ "a.txt": "one\n" }), yield* tempDir);
        yield* write(at.path, { "a.txt": "two\n" });
        const diffs = yield* Diffs;
        const comparison = yield* diffs.thread(at);
        const { files } = yield* diffs.files(at, comparison, "shown");
        const file = files[0];
        if (file === undefined) throw new Error("No file");
        const reading = yield* Effect.forkChild(
          Effect.flip(diffs.file(at, comparison, file, "shown")),
        );
        yield* Deferred.await(hold.started);
        yield* sh(at.clone, "config", "diff.external", "touch ran; true");
        yield* Deferred.succeed(hold.go, undefined);
        assert.deepInclude(yield* Fiber.join(reading), { _tag: "GIT_SETTINGS_UNTRUSTED" });
      }).pipe(Effect.provide(hold.layer));
    }),
  );

  it.live("refuse a turn's own paths after a setting written since its files were listed", () =>
    Effect.gen(function* () {
      const hold = yield* holding((args) => args.includes("--raw"));
      return yield* Effect.gen(function* () {
        const at = yield* worktreeOf(yield* repo({ "a.txt": "one\n" }), yield* tempDir);
        const checkpoints = yield* Checkpoints;
        const start = yield* checkpoints.take("t", [at], { kind: "turn", agent: "a" });
        yield* sh(at.path, "commit", "--quiet", "--allow-empty", "-m", "moved");
        yield* write(at.path, { "b.txt": "new\n" });
        const end = yield* checkpoints.take("t", [at], { kind: "turn", agent: "a" });
        const comparison = new Comparison({
          repository: at.repositoryId,
          from: start.parts[0]?.commit ?? "",
          to: end.parts[0]?.commit ?? "",
          points: true,
        });
        const listing = yield* Effect.forkChild(
          Effect.flip((yield* Diffs).files(at, comparison, "shown")),
        );
        yield* Deferred.await(hold.started);
        yield* sh(at.clone, "config", "diff.external", "touch ran; true");
        yield* Deferred.succeed(hold.go, undefined);
        assert.deepInclude(yield* Fiber.join(listing), { _tag: "GIT_SETTINGS_UNTRUSTED" });
      }).pipe(Effect.provide(hold.layer));
    }),
  );
});
