// Viewed: a file marked holds its mark for its exact content as viewed, so a
// file changed since is no longer Viewed, and a mark goes with its thread.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { reviewService } from "../../src/review/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import { type Code, folderOf, startedThread, withRepository } from "../threads-testing.ts";

/** The thread's files as Whole thread lists them now. */
const listed = (quark: Code, id: ThreadId) =>
  Effect.gen(function* () {
    const [section] = yield* quark.call(reviewService.thread, { threadId: id });
    if (section?.shown._tag !== "compared") throw new Error("not compared");
    const { files } = yield* quark.call(reviewService.files, {
      threadId: id,
      comparison: section.shown.comparison,
      whitespace: "hidden",
    });
    return files;
  });

const viewedPaths = (quark: Code, id: ThreadId, files: readonly { path: string; pair: string }[]) =>
  Effect.map(quark.call(reviewService.viewed, { threadId: id }), (marks) =>
    files
      .filter((file) => marks.some((mark) => mark.path === file.path && mark.pair === file.pair))
      .map((file) => file.path),
  );

describe("Viewed", () => {
  it.effect("holds for a file's content as viewed, and a change to it clears it", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id);
      const folder = folderOf(quark, id, membership);
      writeFileSync(join(folder, "a.txt"), "a\n");
      writeFileSync(join(folder, "b.txt"), "b\n");
      const before = yield* listed(quark, id);
      const a = before.find((file) => file.path === "a.txt");
      if (a === undefined) throw new Error("a.txt isn't listed");

      yield* quark.call(reviewService.markViewed, {
        threadId: id,
        repositoryId: repository.id,
        path: a.path,
        pair: a.pair,
        viewed: true,
      });
      assert.deepStrictEqual(yield* viewedPaths(quark, id, before), ["a.txt"]);
      writeFileSync(join(folder, "a.txt"), "a, changed\n");
      assert.deepStrictEqual(yield* viewedPaths(quark, id, yield* listed(quark, id)), []);

      const now = yield* listed(quark, id);
      const b = now.find((file) => file.path === "b.txt");
      if (b === undefined) throw new Error("b.txt isn't listed");
      yield* quark.call(reviewService.markViewed, {
        threadId: id,
        repositoryId: repository.id,
        path: b.path,
        pair: b.pair,
        viewed: true,
      });
      yield* quark.call(reviewService.markViewed, {
        threadId: id,
        repositoryId: repository.id,
        path: b.path,
        pair: b.pair,
        viewed: false,
      });
      assert.deepStrictEqual(yield* viewedPaths(quark, id, now), []);
    }),
  );

  it.effect("is refused for a repository the thread doesn't work in", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id } = yield* startedThread(quark, repository.id);
      const refused = yield* Effect.flip(
        quark.call(reviewService.markViewed, {
          threadId: id,
          repositoryId: "rnotathread1",
          path: "a.txt",
          pair: "x",
          viewed: true,
        }),
      );
      assert.strictEqual(refused._tag, "GIT_INPUT_INVALID");
    }),
  );
});
