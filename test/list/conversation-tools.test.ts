import { resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { AgentEntry, AgentState } from "@matter/sdk";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { threadListService as list } from "../../src/list/service.ts";
import { WAIT_MS } from "../../src/threads/conversation.ts";
import { start, threadOf, withCode } from "../threads-testing.ts";

describe("Handing work to a Code thread", () => {
  it.effect("waits once for the journal's turn end, with its reply, then answers at rest", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode(
        {},
        {
          journalView: (journal) =>
            Effect.succeed({
              ...journal,
              entries: journal.entries.map((entry) =>
                entry.kind === "reply"
                  ? { ...entry, agent: { id: "opencode", name: "OpenCode" } }
                  : entry,
              ),
            }),
        },
      );
      const id = yield* start(quark, null, "Work");
      const { agentKey } = yield* threadOf(quark, id);
      yield* quark.agents.until(({ messages }) =>
        messages.some(
          (message) => message.kind === "quark" && message.key === agentKey && message.person,
        ),
      );
      if (!quark.agents.journal(agentKey).state.running) yield* quark.agents.working(agentKey);
      const wait = yield* quark.call(list.waitForThread, { threadId: id }).pipe(Effect.forkScoped);
      yield* quark.agents.finish(agentKey, "completed", "The work is done.");
      const answer = yield* Fiber.join(wait);
      assert.strictEqual(answer.reason, "done");
      assert.deepStrictEqual(answer.lastReply, { text: "The work is done.", truncated: false });
      assert.include(answer.note, "does not stop");
      assert.strictEqual((yield* quark.call(list.waitForThread, { threadId: id })).reason, "done");
    }),
  );

  it.effect("tells a question apart from an approval and preserves Matter's title and id", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const id = yield* start(quark, null, "Work");
      const { agentKey } = yield* threadOf(quark, id);
      for (const kind of ["question", "approval"] as const) {
        const waiting = [{ id: `${kind}-1`, kind, title: `A ${kind}` }];
        yield* quark.agents.news(agentKey, {
          state: { ...quark.agents.journal(agentKey).state, running: true, waiting },
        });
        const answer = yield* quark.call(list.waitForThread, { threadId: id });
        assert.strictEqual(answer.reason, "waits");
        assert.deepStrictEqual(answer.waitingFor, waiting);
        assert.deepStrictEqual(
          (yield* quark.call(list.readThread, { threadId: id })).waitingFor,
          waiting,
        );
      }
    }),
  );

  it.effect("keeps the journal's failure and bounds the last reply with an explicit note", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const id = yield* start(quark, null, "Work");
      const { agentKey } = yield* threadOf(quark, id);
      yield* quark.agents.finish(agentKey, "failed", "🧵".repeat(8_000));
      yield* quark.agents.news(agentKey, {
        state: { ...quark.agents.journal(agentKey).state, problem: "Engine is unavailable" },
      });
      const answer = yield* quark.call(list.waitForThread, { threadId: id });
      assert.strictEqual(answer.reason, "failed");
      assert.strictEqual(answer.problem, "Engine is unavailable");
      assert.isTrue(answer.lastReply?.truncated);
      assert.isAtMost(Buffer.byteLength(JSON.stringify(answer)), 64 * 1024);
    }),
  );

  it.effect("ends at the hour while work continues; cancelling a wait never stops the agent", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const id = yield* start(quark, null, "Work");
      const { agentKey } = yield* threadOf(quark, id);
      yield* quark.agents.until(({ messages }) =>
        messages.some(
          (message) => message.kind === "quark" && message.key === agentKey && message.person,
        ),
      );
      if (!quark.agents.journal(agentKey).state.running) yield* quark.agents.working(agentKey);
      const cancelled = yield* quark
        .call(list.waitForThread, { threadId: id })
        .pipe(Effect.forkScoped);
      yield* Fiber.interrupt(cancelled);
      assert.isTrue(quark.agents.journal(agentKey).state.running);
      assert.isEmpty(quark.agents.stopped);
      const wait = yield* quark.call(list.waitForThread, { threadId: id }).pipe(Effect.forkScoped);
      yield* TestClock.adjust(WAIT_MS);
      assert.strictEqual((yield* Fiber.join(wait)).reason, "still working");
      assert.isTrue(quark.agents.journal(agentKey).state.running);
    }),
  );

  it.effect(
    "reads whole messages newest last across journal pages and excludes thoughts and child replies",
    () =>
      Effect.gen(function* () {
        const { quark } = yield* withCode();
        const id = yield* start(quark, null, "Work");
        const { agentKey } = yield* threadOf(quark, id);
        const entries: AgentEntry[] = Array.from({ length: 130 }, (_, at) => ({
          kind: "reply",
          id: `reply-${at}`,
          agent: { id: "opencode", name: "OpenCode" },
          at,
          turn: null,
          text: `${at}: ${"🧵".repeat(300)}`,
        }));
        entries.push({
          kind: "thought",
          id: "private",
          at: 131,
          turn: null,
          text: "Not a message",
        });
        entries.push({
          kind: "reply",
          id: "child",
          at: 132,
          turn: null,
          parent: "child-tool",
          text: "A child said this",
        });
        yield* quark.agents.news(agentKey, { entries });
        const read: string[] = [];
        let before: number | null | undefined;
        do {
          const page = yield* quark.call(list.readThreadConversation, {
            threadId: id,
            ...(before == null ? {} : { before }),
          });
          assert.isAtMost(Buffer.byteLength(JSON.stringify(page)), 64 * 1024);
          read.unshift(...page.messages.map(({ id }) => id));
          before = page.before;
        } while (before !== null);
        assert.deepStrictEqual(
          read.filter((id) => id.startsWith("reply-")),
          entries.slice(0, 130).map(({ id }) => id),
        );
        assert.notInclude(read, "private");
        assert.notInclude(read, "child");
        assert.include(
          read,
          quark.agents.journal(agentKey).entries.find((entry) => entry.kind === "message")?.id,
        );
      }),
  );

  // Fails if what Code passed on from another agent reads as Code's own.
  it.effect("names a message passed on from another agent by its writer, in Matter's words", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const id = yield* start(quark, null, "Work");
      const { agentKey } = yield* threadOf(quark, id);
      const passed = (id: string, writer?: string): AgentEntry => ({
        kind: "message",
        id,
        at: 200,
        from: { kind: "quark" },
        text: "Please also count the lines.",
        delivery: { state: "accepted", turn: "t1" },
        ...(writer === undefined ? {} : { writer }),
      });
      yield* quark.agents.news(agentKey, {
        entries: [passed("m-writer", "Matter's agent"), passed("m-own")],
      });
      const { messages } = yield* quark.agent.call(list.readThreadConversation, { threadId: id });
      assert.deepStrictEqual(
        messages.filter((each) => each.id.startsWith("m-")).map(({ id, from }) => [id, from]),
        [
          ["m-writer", "Matter's agent"],
          ["m-own", "quark"],
        ],
      );
    }),
  );

  it.effect("refuses one oversized whole message with a visible recovery", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const id = yield* start(quark, null, "Work");
      const { agentKey } = yield* threadOf(quark, id);
      yield* quark.agents.news(agentKey, {
        entries: [{ kind: "reply", id: "huge", at: 1, turn: null, text: "x".repeat(70_000) }],
      });
      const failure = yield* Effect.flip(quark.call(list.readThreadConversation, { threadId: id }));
      assert.strictEqual(failure._tag, "CONVERSATION_MESSAGE_TOO_LARGE");
      assert.include(failure.guidance ?? "", "conversation");
    }),
  );

  // The reviewer's four fields, twenty options each and 1,000-character
  // descriptions overflowed both tools at Matter's real result boundary.
  it.live(
    "reads and waits on a large question within Matter's answer limit, with whole keys and values",
    () =>
      Effect.gen(function* () {
        const quark = yield* runQuark({
          folder: resolve(import.meta.dirname, "../.."),
          permissions: { "start-threads": true, "message-threads": true },
        });
        const id = yield* start(quark, null, "Work");
        const { agentKey } = yield* quark.call(list.thread, { threadId: id });
        const fields = Array.from({ length: 4 }, (_, n) => ({
          key: `field${n}`,
          title: `Field ${n}`,
          kind: "choice" as const,
          required: true,
          description: "f".repeat(1_000),
          options: Array.from({ length: 20 }, (_, m) => ({
            value: `option${m}`,
            title: `Option ${m}`,
            description: "d".repeat(1_000),
          })),
        }));
        const waiting: AgentState["waiting"] = [
          { id: "big-question", kind: "question", title: "Choose", question: { fields } },
        ];
        yield* quark.agents.news(agentKey, {
          state: { ...quark.agents.journal(agentKey).state, running: true, waiting },
        });
        for (const name of ["matter_code_read_thread", "matter_code_wait_for_thread"]) {
          const result = yield* quark.agent.mcp(name, { threadId: id });
          assert.isNotTrue(result.isError, JSON.stringify(result));
          assert.isAtMost(Buffer.byteLength(JSON.stringify(result)), 64 * 1024);
        }
        for (const read of [
          () => quark.agent.call(list.readThread, { threadId: id }),
          () => quark.agent.call(list.waitForThread, { threadId: id }),
        ]) {
          const answer = yield* read();
          const question = answer.waitingFor[0]?.question;
          assert.isAtMost(Buffer.byteLength(JSON.stringify(question)), 16 * 1024);
          assert.lengthOf(question?.fields ?? [], fields.length);
          for (const [n, field] of fields.entries()) {
            const shown = question?.fields[n] as typeof field;
            assert.deepInclude(shown, { key: field.key, kind: field.kind, title: field.title });
            assert.include(shown.description, "[truncated]");
            assert.deepStrictEqual(
              shown.options.map(({ value, title }) => ({ value, title })),
              field.options.map(({ value, title }) => ({ value, title })),
            );
            assert.include(shown.options[0]?.description ?? "", "[truncated]");
          }
        }
        yield* quark.agent.call(list.answerThreadQuestion, {
          threadId: id,
          question: "big-question",
          answers: Object.fromEntries(fields.map(({ key }) => [key, "option19"])),
        });
        assert.isEmpty(quark.agents.journal(agentKey).state.waiting);
        // Keys/values cannot be shortened: if those alone exceed the budget,
        // the response must still fit and say how the agent can go on.
        for (const field of fields)
          for (const option of field.options) option.value = option.value.padEnd(200, "v");
        yield* quark.agents.news(agentKey, {
          state: { ...quark.agents.journal(agentKey).state, running: true, waiting },
        });
        for (const read of [
          () => quark.agent.call(list.readThread, { threadId: id }),
          () => quark.agent.call(list.waitForThread, { threadId: id }),
        ]) {
          const answer = yield* read();
          const question = answer.waitingFor[0]?.question;
          assert.isAtMost(Buffer.byteLength(JSON.stringify(answer)), 64 * 1024);
          assert.isEmpty(question?.fields);
          assert.include(question?.message ?? "", "too large");
          // The ways on that work.
          assert.include(question?.message ?? "", "its card");
          assert.include(question?.message ?? "", "stop_thread then send_to_thread");
          assert.include(question?.message ?? "", "answer_thread_question");
        }
        // Many questions open at once: the first eight share the budget, the
        // rest are listed by id and title alone, and the answer still fits.
        const many: AgentState["waiting"] = Array.from({ length: 300 }, (_, n) => ({
          id: `q${n}`,
          kind: "question" as const,
          title: `Question ${n}`,
          question: { fields },
        }));
        yield* quark.agents.news(agentKey, {
          state: { ...quark.agents.journal(agentKey).state, running: true, waiting: many },
        });
        for (const read of [
          () => quark.agent.call(list.readThread, { threadId: id }),
          () => quark.agent.call(list.waitForThread, { threadId: id }),
        ]) {
          const answer = yield* read();
          assert.isAtMost(Buffer.byteLength(JSON.stringify(answer)), 64 * 1024);
          assert.lengthOf(answer.waitingFor, 300);
          assert.isDefined(answer.waitingFor[7]?.question);
          assert.isUndefined(answer.waitingFor[8]?.question);
          assert.deepInclude(answer.waitingFor[299], { id: "q299", title: "Question 299" });
        }
      }).pipe(Effect.scoped),
  );

  it.live("uses this thread only when the id is omitted; an explicit wrong id fails", () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({
        folder: resolve(import.meta.dirname, "../.."),
        permissions: { "start-threads": true },
      });
      const [started] = yield* quark.agent.call(list.startThread, {
        repositoryId: null,
        message: "Work",
      });
      if (started?._tag !== "started") throw new Error("No thread");
      const id = started.threadId;
      const { agentKey } = yield* quark.call(list.thread, { threadId: id });
      yield* quark.agents.finish(agentKey, "completed", "Done");
      const own = quark.ownAgent(agentKey);
      for (const name of [
        "matter_code_read_thread",
        "matter_code_read_thread_conversation",
        "matter_code_wait_for_thread",
        "matter_code_read_thread_diff",
      ]) {
        assert.deepStrictEqual(yield* own.mcp(name, {}), yield* own.mcp(name, { threadId: id }));
        const wrong = yield* own.mcp(name, { threadId: "t00000000000" });
        assert.include(JSON.stringify(wrong), "THREAD_NOT_FOUND");
        assert.include(JSON.stringify(wrong), "List Code");
        const missing = yield* quark.agent.mcp(name, {});
        assert.include(JSON.stringify(missing), "THREAD_REQUIRED");
        assert.include(JSON.stringify(missing), "threadId");
      }
      // Its own agent is in the thread already: the answer brings no copy of
      // it; another agent's answer brings the thread.
      const result = yield* own.mcp("matter_code_wait_for_thread", {});
      assert.notInclude(JSON.stringify(result), "thread-gluon");
      const elsewhere = yield* quark.agent.mcp("matter_code_wait_for_thread", { threadId: id });
      assert.include(JSON.stringify(elsewhere), "thread-gluon");
      assert.include(JSON.stringify(elsewhere), id);
    }).pipe(Effect.scoped),
  );
});
