import { resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { CallAgent } from "@matter/sdk";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { threadListService as list } from "../../src/list/service.ts";
import { toldOf } from "../../src/list/told.ts";

const folder = resolve(import.meta.dirname, "../..");

const writer = {
  id: "a-1",
  access: "auto",
  kind: "matter",
  name: "Matter",
} as unknown as CallAgent;

describe("An agent's message to a thread, with files", () => {
  it("carries each file and image as a path the thread's agent reads itself", () => {
    assert.deepStrictEqual(toldOf("Look at these", ["/work/app.ts", "/work/shot.png"], writer), {
      text: "Look at these",
      context: [
        { kind: "file", path: "/work/app.ts", title: "app.ts" },
        { kind: "file", path: "/work/shot.png", title: "shot.png" },
      ],
      from: writer,
    });
    assert.deepStrictEqual(toldOf("Look", ["C:\\work\\shot.png"], undefined), {
      text: "Look",
      context: [{ kind: "file", path: "C:\\work\\shot.png", title: "shot.png" }],
    });
  });

  it("with none, is the words alone, as before", () => {
    assert.strictEqual(toldOf("Continue", undefined, undefined), "Continue");
    assert.deepStrictEqual(toldOf("Continue", [], writer), { text: "Continue", from: writer });
  });

  it.live("reaches the thread with its words; past fifty, or a path not absolute, is refused", () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({
        folder,
        permissions: { "start-threads": true, "message-threads": true },
      });
      const [started] = yield* quark.agent.call(list.startThread, {
        repositoryId: null,
        message: "Notes",
      });
      if (started?._tag !== "started") throw new Error("No thread");
      const threadId = started.threadId;
      yield* quark.agent.call(list.sendToThread, {
        threadId,
        text: "Look at these",
        files: ["/work/app.ts", "/work/shot.png"],
      });
      assert.strictEqual(quark.agents.messages.at(-1)?.text, "Look at these");
      const told = quark.agents.messages.length;
      const many = yield* quark.agent.mcp("matter_code_send_to_thread", {
        threadId,
        text: "Too many",
        files: Array.from({ length: 51 }, (_, at) => `/work/${at}.ts`),
      });
      // Matter holds an agent's input to the tool's schema before Code sees it.
      assert.include(JSON.stringify(many), "more than 50 items");
      const relative = yield* quark.agent.mcp("matter_code_send_to_thread", {
        threadId,
        text: "Relative",
        files: ["notes.md"],
      });
      assert.include(JSON.stringify(relative), "A file goes by its absolute path");
      assert.lengthOf(quark.agents.messages, told);
    }).pipe(Effect.scoped),
  );
});
