// A comparison's files are read anew each time: which are text comes from
// attributes Git reads in the folder, which change apart from the two sides.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Diffs } from "../../../src/domain/diffs/diffs.ts";
import { gitLayer, repo, tempDir, untrusted, worktreeOf, write } from "../testing.ts";

const layer = Diffs.layer.pipe(Layer.provideMerge([gitLayer, untrusted]));

describe("A comparison's files", () => {
  it.effect("follow the folder's attributes, the same two sides read again", () =>
    Effect.gen(function* () {
      const worktree = yield* worktreeOf(yield* repo({ "a.txt": "one\n" }), yield* tempDir);
      yield* write(worktree.path, { "b.txt": "new\n" });
      const diffs = yield* Diffs;
      const comparison = yield* diffs.thread(worktree);
      const kind = Effect.map(
        diffs.files(worktree, comparison, "shown"),
        ({ files }) => files.find((file) => file.path === "b.txt")?.kind,
      );
      assert.strictEqual(yield* kind, "text");
      yield* write(worktree.path, { ".gitattributes": "b.txt binary\n" });
      assert.strictEqual(yield* kind, "binary");
    }).pipe(Effect.provide(layer)),
  );
});
