// Since your review: the point the person marked reviewed is kept, and the
// scope shows what changed from it to the latest point.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { reviewService, type Section } from "../../src/review/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import {
  type Code,
  folderOf,
  startedThread,
  threadOf,
  withRepository,
} from "../threads-testing.ts";

const checked = (quark: Code, id: ThreadId, count: number) =>
  quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= count);

const filesOf = (quark: Code, id: ThreadId, section: Section | undefined) =>
  Effect.gen(function* () {
    if (section?.shown._tag !== "compared") return section?.shown._tag;
    const { files } = yield* quark.call(reviewService.files, {
      threadId: id,
      comparison: section.shown.comparison,
      whitespace: "hidden",
    });
    return files.map((file) => file.path);
  });

describe("Since your review", () => {
  it.effect("shows what changed after the point the person marked reviewed", () =>
    Effect.gen(function* () {
      const { quark, turn, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id);
      const { agentKey } = yield* threadOf(quark, id);
      const folder = folderOf(quark, id, membership);
      const turnWriting = (file: string, count: number) =>
        Effect.gen(function* () {
          yield* turn(agentKey, true);
          yield* checked(quark, id, count - 1);
          writeFileSync(join(folder, file), `${file}\n`);
          yield* turn(agentKey, false);
          yield* checked(quark, id, count);
        });
      yield* turnWriting("first.txt", 2);

      const unreviewed = yield* quark.call(reviewService.sinceReview, { threadId: id });
      assert.isNull(unreviewed.reviewed);
      assert.deepStrictEqual(yield* filesOf(quark, id, unreviewed.sections[0]), ["first.txt"]);

      yield* quark.call(reviewService.markReviewed, { threadId: id, point: 1 });
      yield* turnWriting("second.txt", 4);
      const since = yield* quark.call(reviewService.sinceReview, { threadId: id });
      assert.strictEqual(since.reviewed?.point, 1);
      assert.deepStrictEqual(yield* filesOf(quark, id, since.sections[0]), ["second.txt"]);

      yield* quark.call(reviewService.markReviewed, { threadId: id, point: 2 });
      const none = yield* quark.call(reviewService.sinceReview, { threadId: id });
      assert.strictEqual(yield* filesOf(quark, id, none.sections[0]), "unchanged");

      const refused = yield* Effect.flip(
        quark.call(reviewService.markReviewed, { threadId: id, point: 9 }),
      );
      assert.strictEqual(refused._tag, "GIT_INPUT_INVALID");
    }),
  );
});
