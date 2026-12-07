// An agent elsewhere answers a thread's open question, as itself: Matter
// stamps who answered from the call. The thread's own agent, and a helper it
// started (whose calls Matter stamps as that agent's: they share its
// endpoint), can't; nor anyone with the allowed action off; a question gone
// or values that don't fit its fields are refused in Matter's words.
import { assert, describe, it } from "@effect/vitest";
import type { AgentState } from "@matter/sdk";
import * as Effect from "effect/Effect";
import { threadListService as list } from "../../src/list/service.ts";
import { start, threadOf, withCode } from "../threads-testing.ts";

/** A thread whose agent asks which system, with the person's card open. */
const asking = Effect.gen(function* () {
  const code = yield* withCode({});
  const id = yield* start(code.quark, null, "Set up the build");
  yield* code.quark.permit("message-threads", true);
  const { agentKey } = yield* threadOf(code.quark, id);
  const state = code.quark.agents.journal(agentKey).state;
  const waiting: AgentState["waiting"] = [
    {
      id: "q1",
      kind: "question",
      title: "Which system?",
      question: {
        fields: [
          {
            key: "os",
            title: "System",
            required: true,
            kind: "choice",
            options: [
              { value: "linux", title: "Linux" },
              { value: "mac", title: "macOS" },
            ],
          },
        ],
      },
    },
    { id: "a1", kind: "approval", title: "Run npm install" },
  ];
  yield* code.quark.agents.news(agentKey, { state: { ...state, waiting } });
  const open = () => code.quark.agents.journal(agentKey).state.waiting.map((each) => each.id);
  return { ...code, id, agentKey, open };
});

describe("Answering a thread's question", () => {
  // Fails if the question's fields can't be read, or the answer isn't given
  // as the calling agent.
  it.effect("an agent elsewhere reads its fields and answers it, as itself", () =>
    Effect.gen(function* () {
      const { quark, id, agentKey, open } = yield* asking;
      const read = yield* quark.agent.call(list.readThread, { threadId: id });
      const question = read.waitingFor.find((each) => each.id === "q1")?.question;
      assert.deepInclude(question?.fields[0] ?? {}, { key: "os", kind: "choice" });
      yield* quark.agent.call(list.answerThreadQuestion, {
        threadId: id,
        question: "q1",
        answers: { os: "linux" },
      });
      assert.deepStrictEqual(open(), ["a1"]);
      const answered = quark.agents
        .journal(agentKey)
        .entries.find((entry) => entry.kind === "asked" && entry.id === "q1");
      assert.deepInclude(answered ?? {}, {
        answeredBy: 'an agent outside Matter ("Test client")',
      });
    }),
  );

  // Fails if the thread's own agent (or a helper it started, stamped as it)
  // can answer the question its thread asks someone else.
  it.effect("the thread's own agent is refused, and the question waits", () =>
    Effect.gen(function* () {
      const { quark, id, agentKey, open } = yield* asking;
      const refused = yield* Effect.flip(
        quark.ownAgent(agentKey).call(list.answerThreadQuestion, {
          threadId: id,
          question: "q1",
          answers: { os: "linux" },
        }),
      );
      assert.strictEqual(refused._tag, "OWN_THREAD_QUESTION");
      assert.deepStrictEqual(open(), ["q1", "a1"]);
    }),
  );

  // Fails if an answer goes with the allowed action off, if a gone question
  // or an approval is answered, or if values outside the fields are taken.
  it.effect(
    "refused with the action off, for a question gone or an approval, and for values that don't fit",
    () =>
      Effect.gen(function* () {
        const { quark, id, open } = yield* asking;
        const answer = (question: string, answers: Record<string, string>) =>
          Effect.flip(
            quark.agent.call(list.answerThreadQuestion, { threadId: id, question, answers }),
          );
        yield* quark.permit("message-threads", false);
        assert.strictEqual((yield* answer("q1", { os: "linux" }))._tag, "PERMISSION_OFF");
        yield* quark.permit("message-threads", true);
        assert.strictEqual((yield* answer("q9", { os: "linux" }))._tag, "QUESTION_GONE");
        assert.strictEqual((yield* answer("a1", { os: "linux" }))._tag, "QUESTION_GONE");
        assert.strictEqual((yield* answer("q1", { os: "windows" }))._tag, "INVALID_INPUT");
        assert.deepStrictEqual(open(), ["q1", "a1"]);
      }),
  );
});
