import { assert, describe, it } from "@effect/vitest";
import type { AgentJournal } from "@matter/sdk";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { threadListService as list } from "../../src/list/service.ts";
import { waitedOf } from "../../src/threads/conversation.ts";
import { start, threadOf, withCode, withRepository } from "../threads-testing.ts";

/** Matter keeps a message before the engine reports its turn. The earlier
 * idle state is deliberately retained, as in that real transport window. */
const beforeRunning = (queued = false) =>
  Effect.gen(function* () {
    const seen = yield* Deferred.make<AgentJournal>();
    let armed = true;
    return {
      seen: Deferred.await(seen),
      arm: (on: boolean) => {
        armed = on;
      },
      outside: {
        journalView: (value: AgentJournal) =>
          Effect.gen(function* () {
            const message = value.entries.findLast((entry) => entry.kind === "message");
            if (!armed || message?.kind !== "message" || !("turn" in message.delivery))
              return value;
            const turn = message.delivery.turn;
            if (
              turn === undefined ||
              value.entries.some((entry) => entry.kind === "turn" && entry.id === turn)
            )
              return value;
            const pending: AgentJournal = {
              ...value,
              state: { ...value.state, running: false, settled: true },
              entries: value.entries
                .filter((entry) => !(entry.kind === "start" && entry.turn === turn))
                .map((entry) =>
                  entry.id !== message.id
                    ? entry
                    : {
                        ...message,
                        ...(queued ? { to: { id: "codex", name: "Codex" } } : {}),
                        delivery: queued
                          ? { state: "queued", position: [1], revision: 1 }
                          : { state: "sending", turn },
                      },
                ),
            };
            yield* Deferred.succeed(seen, pending);
            return pending;
          }),
      },
    };
  });

describe("Waiting immediately after handing work over", () => {
  it.effect(
    "a cloned-repository start waits for its message's turn, before running is reported",
    () =>
      Effect.gen(function* () {
        const before = yield* beforeRunning();
        const { quark, repository } = yield* withRepository(
          {},
          { permissions: { "start-threads": true } },
          before.outside,
        );
        const [started] = yield* quark.call(list.startThread, {
          repositoryId: repository.id,
          message: "Make the change",
        });
        if (started?._tag !== "started") throw new Error("No thread");
        const wait = yield* quark
          .call(list.waitForThread, { threadId: started.threadId })
          .pipe(Effect.forkScoped);
        const journal = yield* before.seen;
        const pending = waitedOf(journal);
        assert.strictEqual(pending.reason, "still working");
        assert.isNotNull(pending.messageId);
        assert.isNotNull(pending.turnId);
        assert.isNull(pending.lastReply);
        yield* Effect.yieldNow;
        assert.isUndefined(yield* Effect.sync(() => wait.pollUnsafe()));
        before.arm(false);
        const { agentKey } = yield* threadOf(quark, started.threadId);
        yield* quark.agents.finish(agentKey, "completed", "Made the change");
        const answer = yield* Fiber.join(wait);
        assert.strictEqual(answer.reason, "done");
        assert.strictEqual(answer.messageId, pending.messageId);
        assert.strictEqual(answer.turnId, pending.turnId);
        assert.strictEqual(answer.lastReply?.text, "Made the change");
      }),
  );

  it.effect(
    "a held worktree start waits for that first message, through its delivery and turn",
    () =>
      Effect.gen(function* () {
        const making = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const { quark, repository } = yield* withRepository(
          {},
          {},
          {
            gitWaits: (args) =>
              args[0] === "worktree" && args[1] === "add"
                ? Effect.andThen(Deferred.succeed(making, undefined), Deferred.await(release))
                : undefined,
          },
        );
        const id = yield* start(quark, repository.id, "Make the change");
        const wait = yield* quark
          .call(list.waitForThread, { threadId: id })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(making);
        const thread = yield* threadOf(quark, id);
        const messageId = thread.held?.message.id;
        assert.isDefined(messageId);
        const detail = yield* quark.call(list.readThread, { threadId: id });
        assert.strictEqual(detail.firstMessage?.id, messageId);
        assert.strictEqual(detail.firstMessage?.text, "Make the change");
        assert.strictEqual(detail.worktrees[0]?.setup, "running");
        assert.strictEqual(
          waitedOf(quark.agents.journal(thread.agentKey), thread).reason,
          "still working",
        );
        yield* Effect.yieldNow;
        assert.isUndefined(yield* Effect.sync(() => wait.pollUnsafe()));
        yield* Deferred.succeed(release, undefined);
        yield* quark.agents.until(({ messages }) =>
          messages.some(
            (message) =>
              message.kind === "quark" && message.key === thread.agentKey && message.person,
          ),
        );
        yield* quark.agents.finish(thread.agentKey, "completed", "Ready");
        const answer = yield* Fiber.join(wait);
        assert.strictEqual(answer.messageId, messageId);
        assert.isNotNull(answer.turnId);
        assert.strictEqual(answer.lastReply?.text, "Ready");
      }),
  );

  it.effect(
    "message then wait ignores the previous reply until the queued message has a turn and its own end",
    () =>
      Effect.gen(function* () {
        const before = yield* beforeRunning(true);
        before.arm(false);
        const { quark } = yield* withCode(
          { permissions: { "message-threads": true } },
          before.outside,
        );
        const id = yield* start(quark, null, "First task");
        const { agentKey } = yield* threadOf(quark, id);
        yield* quark.agents.until(({ messages }) =>
          messages.some(
            (message) => message.kind === "quark" && message.key === agentKey && message.person,
          ),
        );
        yield* quark.agents.finish(agentKey, "completed", "Old reply");
        const old = yield* quark.call(list.waitForThread, { threadId: id });
        before.arm(true);
        yield* quark.call(list.sendToThread, { threadId: id, text: "Next task" });
        const wait = yield* quark
          .call(list.waitForThread, { threadId: id })
          .pipe(Effect.forkScoped);
        const pending = waitedOf(yield* before.seen);
        assert.strictEqual(pending.reason, "still working");
        assert.notStrictEqual(pending.messageId, old.messageId);
        assert.isNull(pending.turnId);
        assert.isNull(pending.lastReply);
        yield* Effect.yieldNow;
        assert.isUndefined(yield* Effect.sync(() => wait.pollUnsafe()));
        before.arm(false);
        yield* quark.agents.finish(agentKey, "completed", "New reply");
        const answer = yield* Fiber.join(wait);
        assert.strictEqual(answer.messageId, pending.messageId);
        assert.notStrictEqual(answer.turnId, old.turnId);
        assert.strictEqual(answer.lastReply?.text, "New reply");
      }),
  );

  // Fails if a thread where nothing has run reads as done.
  it.effect("a thread with no message, no turn and nothing held answers nothing ran", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const id = yield* start(quark, null, "First task");
      const thread = yield* threadOf(quark, id);
      const journal = quark.agents.journal(thread.agentKey);
      const empty = { ...journal, entries: [], state: { ...journal.state, running: false } };
      const waited = waitedOf(empty, { ...thread, held: null });
      assert.strictEqual(waited.reason, "nothing ran");
      assert.isNull(waited.messageId);
      assert.isNull(waited.turnId);
    }),
  );

  // Fails if a wait asked while a new turn runs, before its start is in the
  // journal, answers done with the turn before and its old reply.
  it.effect(
    "a turn running before its start is journaled is waited for, never the one before",
    () =>
      Effect.gen(function* () {
        const { quark } = yield* withCode();
        const id = yield* start(quark, null, "First task");
        const thread = { ...(yield* threadOf(quark, id)), held: null };
        const journal = quark.agents.journal(thread.agentKey);
        // An old message, its turn and reply, all ended: the reviewer's probe.
        const entries = [
          {
            kind: "message",
            id: "m1",
            at: 1,
            from: { kind: "person" },
            text: "Old task",
            delivery: { state: "accepted", turn: "t1" },
          },
          { kind: "start", id: "s1", at: 2, turn: "t1" },
          { kind: "reply", id: "r1", at: 3, turn: "t1", text: "Old reply" },
          { kind: "turn", id: "t1", at: 4, outcome: "completed" },
        ] as unknown as AgentJournal["entries"];
        const atRest = { ...journal, entries, state: { ...journal.state, running: false } };
        assert.strictEqual(waitedOf(atRest, thread).reason, "done");
        // Matter says running before it records the new turn's start.
        const running = { ...atRest, state: { ...atRest.state, running: true } };
        const waited = waitedOf(running, thread);
        assert.strictEqual(waited.reason, "still working");
        assert.isNull(waited.turnId);
        assert.isNull(waited.lastReply);
      }),
  );
});
