// A comment on a diff's lines reaches the thread's agent as the person's
// message, the lines it quotes read by Code from the side it is on.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { reviewService } from "../../src/review/service.ts";
import { folderOf, startedThread, threadOf, withRepository } from "../threads-testing.ts";

describe("A comment on lines of a diff", () => {
  it.effect("goes to the thread's agent with the file and the lines of its side", () =>
    Effect.gen(function* () {
      const { quark, told, sentTimes, repository } = yield* withRepository({
        "a.txt": "one\ntwo\nthree\n",
      });
      const { id, membership } = yield* startedThread(quark, repository.id);
      const folder = folderOf(quark, id, membership);
      writeFileSync(join(folder, "a.txt"), "one\nTWO\nthree\n");
      const [section] = yield* quark.call(reviewService.thread, { threadId: id });
      if (section?.shown._tag !== "compared") throw new Error("not compared");
      const { comparison } = section.shown;
      const { agentKey } = yield* threadOf(quark, id);
      const before = told.length;

      yield* quark.call(reviewService.comment, {
        threadId: id,
        comparison,
        lineThread: "lcomment0001",
        pair: "p",
        id: "c1",
        path: "a.txt",
        range: { side: "new", from: 2, to: 3 },
        text: "Why upper case?",
      });
      yield* quark.call(reviewService.comment, {
        threadId: id,
        comparison,
        lineThread: "lcomment0002",
        pair: "p",
        id: "c2",
        path: "a.txt",
        range: { side: "old", from: 2, to: 2 },
        text: "Keep this one.",
      });
      yield* sentTimes(before + 2);

      assert.deepStrictEqual(told.slice(before), [
        {
          key: agentKey,
          id: "c1",
          text: "Why upper case?",
          context: [
            {
              kind: "text",
              title: "a.txt:2–3",
              text: `File: ${join(folder, "a.txt")}\na.txt, lines 2–3\nTWO\nthree\n\nlcomment0001: answer on these lines with matter_code_reply_on_line.`,
            },
          ],
        },
        {
          key: agentKey,
          id: "c2",
          text: "Keep this one.",
          context: [
            {
              kind: "text",
              title: "a.txt:2",
              text: `File: ${join(folder, "a.txt")}\na.txt, line 2, as it was before\ntwo\n\nlcomment0002: answer on these lines with matter_code_reply_on_line.`,
            },
          ],
        },
      ]);
    }),
  );

  it.effect("on lines its side doesn't have is refused, and nothing is sent", () =>
    Effect.gen(function* () {
      const { quark, told, repository } = yield* withRepository({ "a.txt": "one\n" });
      const { id } = yield* startedThread(quark, repository.id);
      const [section] = yield* quark.call(reviewService.thread, { threadId: id });
      if (section?.shown._tag !== "compared") throw new Error("not compared");
      const before = told.length;
      const refused = yield* Effect.flip(
        quark.call(reviewService.comment, {
          threadId: id,
          comparison: section.shown.comparison,
          lineThread: "lcomment0003",
          pair: "p",
          id: "c1",
          path: "a.txt",
          range: { side: "new", from: 5, to: 6 },
          text: "Here?",
        }),
      );
      assert.strictEqual(refused._tag, "GIT_INPUT_INVALID");
      assert.strictEqual(told.length, before);
    }),
  );
});
