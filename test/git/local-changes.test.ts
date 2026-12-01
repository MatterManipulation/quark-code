// What moves a shown thread's local changes, which its window reads Git
// again on: its agent's tool calls that may change files, a script of Code's
// ending; and its turn's end moves `checked` beside it. Files coming and going
// in its worktree move nothing: nothing watches them.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { AgentEntry } from "@matter/sdk";
import * as Effect from "effect/Effect";
import { stepEnded } from "../../src/git/local-changes.ts";
import { gitService } from "../../src/git/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { reviewService } from "../../src/review/service.ts";
import { threadsService } from "../../src/threads/service.ts";
import { folderOf, startedThread, threadOf, withRepository } from "../threads-testing.ts";

type ToolCall = Extract<AgentEntry, { kind: "tool" }>;

const toolCall = (id: string, toolKind: ToolCall["toolKind"], status: ToolCall["status"]) =>
  ({ kind: "tool", id, at: 0, turn: null, title: id, toolKind, status }) satisfies ToolCall;

describe("A shown thread's local changes", () => {
  it.effect(
    "a build's burst of files moves nothing and stops nothing; the agent's tool call and its turn's end do",
    () =>
      Effect.gen(function* () {
        const code = yield* withRepository();
        const { quark } = code;
        const { id, membership } = yield* startedThread(quark, code.repository.id);
        const { agentKey } = yield* threadOf(quark, id);
        const local = yield* quark.follow(gitService.localChanges, { threadId: id });
        // The paced check reads once as the thread shows, then not for its gap.
        const shown = yield* local.until((revision) => revision > 0);
        yield* code.turn(agentKey, true);
        // The agent's build makes and removes thousands of files.
        const out = join(folderOf(quark, id, membership), "target");
        for (let round = 0; round < 20; round++) {
          mkdirSync(join(out, `${round}`, "classes"), { recursive: true });
          for (let n = 0; n < 100; n++)
            writeFileSync(join(out, `${round}`, "classes", `${n}.class`), "");
          rmSync(out, { recursive: true, force: true });
        }
        // Each of its tool calls that may change files moves it once.
        for (const [n, call] of [
          toolCall("build", "execute", "completed"),
          toolCall("fix", "edit", "completed"),
        ].entries()) {
          yield* quark.agents.news(agentKey, { entries: [call] });
          assert.strictEqual(yield* local.until((revision) => revision > shown + n), shown + n + 1);
        }
        const checked = (yield* quark.read(reviewService.checked))[id] ?? 0;
        yield* code.turn(agentKey, false);
        yield* quark.until(reviewService.checked, (all) => (all[id] ?? 0) > checked);
      }),
  );

  it.effect("a script of Code's ending moves it", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        {
          ".matter/code.json": JSON.stringify({ scripts: [{ name: "Format", command: "exit 0" }] }),
        },
        { answer: () => "confirmed" },
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const { id, membership } = yield* startedThread(quark, repository.id);
      const local = yield* quark.follow(gitService.localChanges, { threadId: id });
      const shown = yield* local.until((revision) => revision > 0);
      yield* quark.call(threadsService.runScript, { membershipId: membership.id, name: "Format" });
      yield* quark.until(
        threadsService.scriptRuns,
        (runs) => runs[membership.id]?.running === false,
      );
      yield* local.until((revision) => revision > shown);
    }),
  );

  it("a tool call that ran and may change files ends a step; a read, one under way or one declined doesn't", () => {
    const ends = (call: ToolCall) => stepEnded({ entries: [call] });
    assert.isTrue(ends(toolCall("a", "edit", "completed")));
    assert.isTrue(ends(toolCall("b", "execute", "failed")));
    assert.isTrue(ends(toolCall("c", undefined, "interrupted")));
    assert.isFalse(ends(toolCall("d", "read", "completed")));
    assert.isFalse(ends(toolCall("e", "search", "completed")));
    assert.isFalse(ends(toolCall("f", "edit", "in_progress")));
    assert.isFalse(ends(toolCall("g", "edit", "declined")));
    assert.isFalse(stepEnded({ reset: true }));
  });
});
