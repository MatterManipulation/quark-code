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
import { holding, repo, sh, tempDir, worktreeOf, write } from "../testing.ts";

const services = Layer.mergeAll(Diffs.layer, Checkpoints.layer);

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
      }).pipe(Effect.provide(services.pipe(Layer.provideMerge(hold.git))));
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
      }).pipe(Effect.provide(services.pipe(Layer.provideMerge(hold.git))));
    }),
  );
});
