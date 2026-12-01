// A comment told to the thread's agent and then not stored is tried again in
// a new tool call: fails if that call is a new comment under new ids, told twice.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { threadListService } from "../../src/list/service.ts";
import { reviewAgentService, reviewService } from "../../src/review/service.ts";
import { folderOf, startedThread, threadOf, withRepository } from "../threads-testing.ts";

it.effect("an agent's comment asked again is the same comment, told and kept once", () =>
  Effect.gen(function* () {
    const code = yield* withRepository({ "a.txt": "first\n" });
    yield* code.quark.permit("message-threads", true);
    const { id, membership } = yield* startedThread(code.quark, code.repository.id);
    const { agentKey } = yield* threadOf(code.quark, id);
    yield* code.turn(agentKey, true);
    writeFileSync(join(folderOf(code.quark, id, membership), "a.txt"), "changed\n");
    yield* code.turn(agentKey, false);
    yield* code.quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= 2);
    const diff = yield* code.quark.agent.call(threadListService.readThreadDiff, { threadId: id });
    const repo = diff._tag === "files" ? diff.repositories[0] : undefined;
    const file = repo?.files?.[0];
    if (repo?.comparison == null || file === undefined) throw new Error("No file");
    const comment = {
      threadId: id,
      comparison: repo.comparison,
      pair: file.pair,
      path: file.path,
      range: { side: "new", from: 1, to: 1 } as const,
      text: "Why this line?",
    };
    const toAgent = () =>
      code.quark.agents.messages.filter(
        (each) =>
          each.kind === "quark" && each.key === agentKey && each.text.includes("Why this line?"),
      ).length;
    const first = yield* code.quark.agent.call(reviewAgentService.commentOnLines, comment);
    const again = yield* code.quark.agent.call(reviewAgentService.commentOnLines, comment);
    assert.strictEqual(again.lineThread, first.lineThread);
    // Matter keeps a told message once per id: the agent heard it once.
    assert.strictEqual(toAgent(), 1);
    const lines = yield* code.quark.call(reviewService.lineThreads, { threadId: id });
    assert.lengthOf(lines, 1);
    assert.lengthOf(lines[0]?.messages ?? [], 1);
  }),
);
