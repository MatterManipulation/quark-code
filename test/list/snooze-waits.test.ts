// Snooze waits while a thread's agent waits on the person (T3's `canSnooze`):
// an approval or its setup. An agent's move_thread is refused as the window
// is, in a coded failure that says what to do; a question can be snoozed.
import { assert, describe, it } from "@effect/vitest";
import type { AgentState } from "@matter/sdk";
import * as Effect from "effect/Effect";
import { threadListService as list } from "../../src/list/service.ts";
import { threadsService as threads } from "../../src/threads/service.ts";
import { start, threadOf, withCode } from "../threads-testing.ts";

/** A thread whose agent waits on `kind`, as Matter lists it. */
const waitingOn = (kind: "approval" | "question") =>
  Effect.gen(function* () {
    const code = yield* withCode({});
    const id = yield* start(code.quark, null, "Set up the build");
    yield* code.quark.permit("change-threads", true);
    const { agentKey } = yield* threadOf(code.quark, id);
    const state = code.quark.agents.journal(agentKey).state;
    const waiting: AgentState["waiting"] = [
      kind === "approval"
        ? { id: "a1", kind: "approval", title: "Run npm install" }
        : {
            id: "q1",
            kind: "question",
            title: "Which system?",
            question: {
              fields: [{ key: "os", title: "System", required: true, kind: "text" }],
            },
          },
    ];
    yield* code.quark.agents.news(agentKey, { state: { ...state, waiting } });
    const standing = kind === "approval" ? "approval" : "input";
    yield* code.quark.until(threads.agents, (all) => {
      const agent = all[agentKey];
      return agent?._tag === "open" && agent.standing === standing;
    });
    return { ...code, id };
  });

const later = () => Date.now() + 3_600_000;

describe("A snoozed thread woken by a new question", () => {
  // Fails if the tools still call a thread snoozed that is back in the list.
  it.live("is back in the list for the tools too, as its row is", () =>
    Effect.gen(function* () {
      const { quark, id } = yield* waitingOn("question");
      yield* quark.agent.mcp("matter_quark_move_thread", {
        threadId: id,
        to: { _tag: "snoozed", until: later() },
      });
      const { agentKey } = yield* threadOf(quark, id);
      const state = quark.agents.journal(agentKey).state;
      // The question answered, then another asked after the snooze.
      yield* quark.agents.news(agentKey, { state: { ...state, waiting: [] } });
      yield* quark.until(threads.agents, (all) => {
        const agent = all[agentKey];
        return agent?._tag === "open" && agent.standing === null;
      });
      yield* Effect.sleep("20 millis");
      yield* quark.agents.news(agentKey, {
        state: {
          ...state,
          waiting: [
            {
              id: "q2",
              kind: "question",
              title: "Milk?",
              question: { fields: [{ key: "milk", title: "Milk", required: true, kind: "text" }] },
            },
          ],
        },
      });
      yield* quark.until(threads.agents, (all) => {
        const agent = all[agentKey];
        return agent?._tag === "open" && agent.standing === "input";
      });
      const all = yield* quark.agent.call(list.listThreads, {});
      assert.strictEqual(all.threads.find((each) => each.id === id)?.place, "active");
      const read = yield* quark.agent.call(list.readThread, { threadId: id });
      assert.strictEqual(read.place, "active");
    }),
  );
});

describe("Snoozing a thread whose agent waits on the person", () => {
  // Fails if move_thread snoozes a thread the window wouldn't offer to.
  it.effect(
    "is refused for an approval, by move_thread and by the window, naming what comes first",
    () =>
      Effect.gen(function* () {
        const { quark, id } = yield* waitingOn("approval");
        const answer = JSON.stringify(
          yield* quark.agent.mcp("matter_quark_move_thread", {
            threadId: id,
            to: { _tag: "snoozed", until: later() },
          }),
        );
        assert.include(answer, "AGENT_WAITS_ON_PERSON");
        assert.include(answer, "approval or setup");
        const refused = yield* Effect.flip(
          quark.call(list.move, { threadId: id, to: { _tag: "snoozed", until: later() } }),
        );
        assert.strictEqual(refused.code, "AGENT_WAITS_ON_PERSON");
        assert.strictEqual((yield* quark.call(list.thread, { threadId: id })).place._tag, "active");
      }),
  );

  // Fails if a question keeps a thread from being snoozed, which T3 allows.
  it.effect("goes through for a question, to answer later", () =>
    Effect.gen(function* () {
      const { quark, id } = yield* waitingOn("question");
      const answer = JSON.stringify(
        yield* quark.agent.mcp("matter_quark_move_thread", {
          threadId: id,
          to: { _tag: "snoozed", until: later() },
        }),
      );
      assert.notInclude(answer, '"isError":true');
      assert.strictEqual((yield* quark.call(list.thread, { threadId: id })).place._tag, "snoozed");
      // The windows' copy says when it was snoozed, this run, so a question
      // asked before then doesn't wake it (T3's snoozedAt).
      const listed = yield* quark.until(threads.threads, (all) =>
        all.some((each) => each.id === id && each.place._tag === "snoozed"),
      );
      const place = listed.find((each) => each.id === id)?.place;
      assert.isNumber(place?._tag === "snoozed" ? place.at : undefined);
    }),
  );
});
