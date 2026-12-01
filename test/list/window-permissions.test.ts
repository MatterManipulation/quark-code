import { existsSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { threadListService as list } from "../../src/list/service.ts";
import { threadsService as threads } from "../../src/threads/service.ts";
import { write } from "../domain/testing.ts";
import {
  folderOf,
  membershipOf,
  settledWorktrees,
  setupEnded,
  start,
  startedThread,
  threadOf,
  withCode,
  withRepository,
} from "../threads-testing.ts";

const off = <A, E extends { readonly _tag: string }, R>(call: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const failure = yield* Effect.flip(call);
    assert.strictEqual(failure._tag, "PERMISSION_OFF");
  });

describe("Agent grants leave the person's window usable", () => {
  it.effect(
    "rename, pin, order, snooze, settle and unsettle work while change-threads is off",
    () =>
      Effect.gen(function* () {
        const { quark } = yield* withCode({ permissions: { "change-threads": false } });
        const id = yield* start(quark, null, "Before");
        yield* off(quark.agent.call(list.renameThread, { threadId: id, title: "Agent" }));
        yield* quark.call(list.rename, { threadId: id, title: "From the window" });
        assert.strictEqual((yield* threadOf(quark, id)).title, "From the window");
        yield* off(
          quark.agent.call(list.moveThread, {
            threadId: id,
            to: { _tag: "pinned" },
          }),
        );
        yield* quark.call(list.move, { threadId: id, to: { _tag: "pinned" } });
        assert.strictEqual((yield* threadOf(quark, id)).place._tag, "pinned");
        yield* quark.call(list.place, { threadId: id, to: "active", position: null });
        assert.strictEqual((yield* threadOf(quark, id)).place._tag, "active");
        yield* quark.call(list.move, { threadId: id, to: { _tag: "snoozed", until: 100_000 } });
        assert.strictEqual((yield* threadOf(quark, id)).place._tag, "snoozed");
        yield* quark.call(list.settle, { threadId: id });
        assert.strictEqual((yield* threadOf(quark, id)).place._tag, "settled");
        yield* quark.call(list.unsettle, { threadId: id });
        assert.strictEqual((yield* threadOf(quark, id)).place._tag, "active");
        assert.isEmpty(quark.asked);
      }),
  );

  it.effect("Delete uses its original window door and card while change-threads is off", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode({
        permissions: { "change-threads": false },
        answer: () => "confirmed",
      });
      const id = yield* start(quark, null, "Delete from the window");
      yield* off(quark.agent.call(list.deleteThread, { threadId: id }));
      assert.isEmpty(quark.asked);
      yield* quark.call(list.delete, { threadIds: [id] });
      assert.lengthOf(quark.asked, 1);
      assert.isFalse(existsSync(join(quark.dataDir, "t", id)));
      assert.isFalse((yield* quark.read(threads.threads)).some((thread) => thread.id === id));
    }),
  );

  it.effect("Delete now and Run setup work in the window while their agent action is off", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        {},
        { permissions: { "change-threads": false }, answer: () => "confirmed" },
      );
      const { id, membership } = yield* startedThread(quark, repository.id, "Keep this copy");
      const path = folderOf(quark, id, membership);
      yield* write(path, { "kept.txt": "work" });
      yield* settledWorktrees(quark, id);
      const [row] = yield* quark.call(threads.worktrees);
      if (row?.facts._tag !== "read") throw new Error("No copy");
      const input = { membershipId: membership.id, revision: row.facts.revision };
      yield* off(quark.agent.call(threads.deleteWorktree, input));
      assert.isEmpty(quark.asked);
      yield* quark.call(threads.removeKeptWorktree, input);
      assert.isFalse(existsSync(path));
      yield* off(quark.agent.call(threads.setUpWorktree, { membershipId: membership.id }));
      yield* quark.call(threads.runSetup, { membershipId: membership.id });
      yield* setupEnded(quark, id, membership.id);
      assert.isTrue(existsSync(path));
      assert.strictEqual((yield* membershipOf(quark, id)).worktree._tag, "present");
    }),
  );

  it.effect("Send now still releases the person's held message while start-threads is off", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const { quark, repository, sentTimes } = yield* withRepository(
        {},
        {},
        {
          gitWaits: (args) =>
            args[0] === "worktree" && args[1] === "add"
              ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release))
              : undefined,
        },
      );
      const id = yield* start(quark, repository.id, "Held first message");
      yield* Deferred.await(reached);
      assert.isNotNull((yield* threadOf(quark, id)).held);
      yield* quark.permit("start-threads", false);
      yield* off(quark.agent.call(threads.sendNow, { threadId: id }));
      yield* quark.call(threads.sendHeld, { threadId: id });
      yield* sentTimes(1);
      assert.isNull((yield* threadOf(quark, id)).held);
      yield* Deferred.succeed(release, undefined);
      yield* setupEnded(quark, id, (yield* membershipOf(quark, id)).id);
    }),
  );

  it.effect("the original start tool is separate from the person's first-message method", () =>
    Effect.gen(function* () {
      const { quark, sentTimes, told } = yield* withCode({
        permissions: { "start-threads": false },
      });
      yield* off(
        quark.agent.call(list.startThread, {
          repositoryId: null,
          message: "Agent",
        }),
      );
      const [created] = yield* quark.call(threads.begin, {
        repositoryId: null,
        message: { id: "person-start", text: "Person starts" },
        targets: [{ engine: "codex" }],
      });
      assert.strictEqual(created?._tag, "started");
      yield* sentTimes(1);
      assert.strictEqual(told[0]?.text, "Person starts");
    }),
  );

  it.effect(
    "the original messaging tool and Stop leave Matter's native conversation controls available",
    () =>
      Effect.gen(function* () {
        const { quark, stopAgent } = yield* withCode();
        const id = yield* start(quark, null, "A conversation");
        const { agentKey } = yield* threadOf(quark, id);
        yield* quark.permit("message-threads", false);
        yield* off(
          quark.agent.call(list.sendToThread, {
            threadId: id,
            text: "Agent writes",
          }),
        );
        yield* off(quark.agent.call(list.stopThread, { threadId: id }));
        yield* quark.agents.personWrites(agentKey, "Person writes");
        assert.isTrue(
          quark.agents
            .journal(agentKey)
            .entries.some(
              (entry) =>
                entry.kind === "message" &&
                entry.from.kind === "person" &&
                entry.text === "Person writes",
            ),
        );
        yield* stopAgent(agentKey);
        assert.deepStrictEqual(quark.agents.stopped, [agentKey]);
        assert.isFalse(quark.agents.journal(agentKey).state.running);
      }),
  );
});
