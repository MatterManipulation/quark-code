// A thread's place in the list and its turn: pinned, snoozed and woken by
// hand, never once settled; Unsettle puts it ahead of every other; a turn's
// start and its unseen end as Matter lists the agent, seen once the person
// looks.
import { resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";
import { threadListService } from "../../src/list/service.ts";
import { threadsService } from "../../src/threads/service.ts";
import { type Code, start, threadOf, withCode } from "../threads-testing.ts";

describe("A thread's place", () => {
  it.effect("is pinned, snoozed and woken by hand, keeping its place in the order", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const id = yield* start(quark, null, "Keep this");
      const { order } = yield* threadOf(quark, id);
      yield* quark.call(threadListService.move, { threadId: id, to: { _tag: "pinned" } });
      assert.deepStrictEqual((yield* threadOf(quark, id)).place, { _tag: "pinned" });
      yield* quark.call(threadListService.move, {
        threadId: id,
        to: { _tag: "snoozed", until: 5_000 },
      });
      // With when it was snoozed, this run (T3's snoozedAt), never stored.
      const snoozed = (yield* threadOf(quark, id)).place;
      assert.deepInclude(snoozed, { _tag: "snoozed", until: 5_000 });
      assert.isNumber(snoozed._tag === "snoozed" ? snoozed.at : undefined);
      yield* quark.call(threadListService.move, { threadId: id, to: { _tag: "active" } });
      const woken = yield* threadOf(quark, id);
      assert.deepStrictEqual([woken.place, woken.order], [{ _tag: "active" }, order]);
    }),
  );

  it.effect("is refused once settled, and Unsettle puts the thread ahead of every other", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const old = yield* start(quark, null, "Old");
      yield* start(quark, null, "Newer");
      yield* quark.call(threadListService.settle, { threadId: old });
      const refused = yield* Effect.exit(
        quark.call(threadListService.move, { threadId: old, to: { _tag: "pinned" } }),
      );
      assert.strictEqual((yield* threadOf(quark, old)).place._tag, "settled");
      assert.include(String(refused), "THREAD_SETTLED");
      // Past its Undo: brought back by hand, ahead of every other.
      yield* TestClock.adjust("11 seconds");
      yield* quark.call(threadListService.unsettle, { threadId: old });
      const [first] = yield* quark.read(threadsService.threads);
      assert.strictEqual(first?.id, old);
    }),
  );

  it.effect("taken back while its Undo is offered, a settled thread goes back where it was", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const old = yield* start(quark, null, "Old");
      const newer = yield* start(quark, null, "Newer");
      const order = () =>
        Effect.map(quark.read(threadsService.threads), (all) => all.map((each) => each.id));
      assert.deepStrictEqual(yield* order(), [newer, old]);
      yield* quark.call(threadListService.settle, { threadId: old });
      yield* TestClock.adjust("9 seconds");
      yield* quark.call(threadListService.unsettle, { threadId: old });
      assert.deepStrictEqual(yield* order(), [newer, old]);
    }),
  );
});

describe("A thread's turn", () => {
  it.effect("starts and ends as Matter lists its agent, stays Completed until seen", () =>
    Effect.gen(function* () {
      const { quark, turn } = yield* withCode();
      const id = yield* start(quark, null, "Work");
      const { agentKey } = yield* threadOf(quark, id);
      yield* quark.until(threadsService.agents, (agents) => agents[agentKey]?._tag === "open");
      yield* TestClock.adjust("7 seconds");
      yield* turn(agentKey, true);
      const working = yield* quark.until(
        threadListService.turns,
        (turns) => turns[agentKey]?._tag === "at",
      );
      assert.deepStrictEqual(working[agentKey], { _tag: "at", standing: "working", since: 7_000 });
      yield* TestClock.adjust("51 seconds");
      yield* turn(agentKey, false);
      const done = yield* quark.until(
        threadListService.turns,
        (turns) => turns[agentKey]?._tag === "done",
      );
      assert.deepStrictEqual(done[agentKey], { _tag: "done", at: 58_000 });
      yield* quark.until(threadsService.agents, (agents) => {
        const agent = agents[agentKey];
        return agent?._tag === "open" && !agent.running;
      });
      const read = yield* quark.call(threadListService.readThread, { threadId: id });
      assert.deepStrictEqual([read.place, read.status], ["active", "completed"]);
      const listed = yield* quark.call(threadListService.listThreads, {});
      assert.deepStrictEqual(
        listed.threads.map((row) => [row.place, row.status]),
        [["active", "completed"]],
      );
      assert.deepStrictEqual(
        (yield* quark.call(threadListService.listThreads, { settled: true })).threads,
        [],
      );
      yield* quark.call(threadListService.seen, { threadId: id });
      assert.deepStrictEqual(yield* quark.read(threadListService.turns), {});
      assert.strictEqual(
        (yield* quark.call(threadListService.readThread, { threadId: id })).status,
        null,
      );
      yield* quark.call(threadListService.settle, { threadId: id });
      assert.strictEqual(
        (yield* quark.call(threadListService.readThread, { threadId: id })).place,
        "settled",
      );
      yield* quark.call(threadListService.unsettle, { threadId: id });
      assert.strictEqual(
        (yield* quark.call(threadListService.readThread, { threadId: id })).place,
        "active",
      );
    }),
  );
});

describe("Marking a thread unread", () => {
  it.effect("makes a resting thread Completed where it is, until it is looked at again", () =>
    Effect.gen(function* () {
      const { quark, turn } = yield* withCode();
      const a = yield* start(quark, null, "A");
      const b = yield* start(quark, null, "B");
      const { agentKey } = yield* threadOf(quark, a);
      const { agentKey: busy } = yield* threadOf(quark, b);
      yield* quark.until(
        threadsService.agents,
        (agents) => agents[agentKey]?._tag === "open" && agents[busy]?._tag === "open",
      );
      yield* turn(busy, true);
      yield* quark.until(threadListService.turns, (turns) => turns[busy]?._tag === "at");
      const before = (yield* quark.read(threadsService.threads)).map((each) => each.id);
      yield* TestClock.adjust("9 seconds");
      yield* quark.call(threadListService.markUnread, { threadIds: [a, b] });
      const turns = yield* quark.read(threadListService.turns);
      assert.deepStrictEqual(turns[agentKey], { _tag: "done", at: 9_000 });
      // One at work stays at work.
      assert.strictEqual(turns[busy]?._tag, "at");
      assert.strictEqual(
        (yield* quark.call(threadListService.readThread, { threadId: a })).status,
        "completed",
      );
      // It stays where it was.
      assert.deepStrictEqual(
        (yield* quark.read(threadsService.threads)).map((each) => each.id),
        before,
      );
      yield* quark.call(threadListService.seen, { threadId: a });
      assert.isUndefined((yield* quark.read(threadListService.turns))[agentKey]);
    }),
  );

  it.live("is the person's alone: no tool marks a thread unread", () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({ folder: resolve(import.meta.dirname, "../..") });
      const names = (yield* quark.tools).map((tool) => tool.name);
      assert.isFalse(names.some((name) => /unread|seen/.test(name)));
    }).pipe(Effect.scoped),
  );
});

describe("Placing a thread", () => {
  /** The ids in the list's stored order. */
  const order = (quark: Code) =>
    Effect.map(quark.read(threadsService.threads), (threads) => threads.map((each) => each.id));

  it.effect("an agent puts it before another of this computer's, or last", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode({ permissions: { "change-threads": true } });
      const a = yield* start(quark, null, "A");
      const b = yield* start(quark, null, "B");
      const c = yield* start(quark, null, "C");
      assert.deepStrictEqual(yield* order(quark), [c, b, a]);
      const move = (threadId: typeof a, to: "pinned" | "active", before?: typeof a) =>
        quark.agent.call(threadListService.moveThread, {
          threadId,
          to: before === undefined ? { _tag: to } : { _tag: to, before },
        });
      yield* move(a, "active", b);
      assert.deepStrictEqual(yield* order(quark), [c, a, b]);
      yield* move(c, "active");
      assert.deepStrictEqual(yield* order(quark), [a, b, c]);
      yield* move(b, "pinned", a);
      assert.deepStrictEqual(yield* order(quark), [b, a, c]);
      assert.strictEqual((yield* threadOf(quark, b)).place._tag, "pinned");
    }),
  );

  it.effect(
    "the window puts it at the position it sends, kept when Code reads its threads again",
    () =>
      Effect.gen(function* () {
        const { quark } = yield* withCode();
        const a = yield* start(quark, null, "A");
        const b = yield* start(quark, null, "B");
        // Between two rows of another computer, at -2.5: only A is written.
        const before = yield* threadOf(quark, b);
        yield* quark.call(threadListService.place, { threadId: a, to: "pinned", position: -2.5 });
        const placed = yield* threadOf(quark, a);
        assert.deepStrictEqual([placed.place, placed.order], [{ _tag: "pinned" }, -2.5]);
        assert.deepStrictEqual(yield* threadOf(quark, b), before);
        // None keeps where it is.
        yield* quark.call(threadListService.place, { threadId: a, to: "active", position: null });
        assert.strictEqual((yield* threadOf(quark, a)).order, -2.5);
        const again = yield* quark.call(threadListService.thread, { threadId: a });
        assert.strictEqual(again.order, -2.5);
      }),
  );

  it.effect(
    "a new thread, one back with the person and one unsettled take their place from the clock",
    () =>
      Effect.gen(function* () {
        const { quark, turn } = yield* withCode();
        yield* TestClock.adjust(1_000_000);
        const a = yield* start(quark, null, "A");
        // Ahead of any position a computer with fewer threads would give it.
        assert.strictEqual((yield* threadOf(quark, a)).order, -1_000_000);
        yield* TestClock.adjust(1_000);
        const b = yield* start(quark, null, "B");
        assert.strictEqual((yield* threadOf(quark, b)).order, -1_001_000);
        yield* quark.call(threadListService.settle, { threadId: a });
        yield* TestClock.adjust(60_000);
        yield* quark.call(threadListService.unsettle, { threadId: a });
        assert.strictEqual((yield* threadOf(quark, a)).order, -1_061_000);
        const kb = (yield* threadOf(quark, b)).agentKey;
        yield* quark.until(threadsService.agents, (agents) => agents[kb]?._tag === "open");
        yield* turn(kb, true);
        yield* quark.until(threadListService.turns, (turns) => turns[kb]?._tag === "at");
        yield* TestClock.adjust(5_000);
        yield* turn(kb, false);
        yield* quark.until(threadsService.threads, (threads) => threads[0]?.id === b);
        assert.strictEqual((yield* threadOf(quark, b)).order, -1_066_000);
      }),
  );

  it.effect(
    "a thread back with the person goes to the top of the list; a pin keeps its place",
    () =>
      Effect.gen(function* () {
        const { quark, turn } = yield* withCode();
        const a = yield* start(quark, null, "A");
        const b = yield* start(quark, null, "B");
        const c = yield* start(quark, null, "C");
        const d = yield* start(quark, null, "D");
        yield* quark.call(threadListService.move, { threadId: d, to: { _tag: "pinned" } });
        assert.deepStrictEqual(yield* order(quark), [d, c, b, a]);
        const keyOf = (id: typeof a) => Effect.map(threadOf(quark, id), (each) => each.agentKey);
        const [ka, kb, kd] = [yield* keyOf(a), yield* keyOf(b), yield* keyOf(d)];
        yield* quark.until(threadsService.agents, (agents) =>
          [ka, kb, kd].every((key) => agents[key]?._tag === "open"),
        );
        // A turn that starts moves nothing; one that ends comes back on top.
        yield* turn(ka, true);
        yield* quark.until(threadListService.turns, (turns) => turns[ka]?._tag === "at");
        assert.deepStrictEqual(yield* order(quark), [d, c, b, a]);
        yield* turn(ka, false);
        // Ahead of every other in the one order: the list draws it first under Pinned.
        yield* quark.until(threadsService.threads, (threads) => threads[0]?.id === a);
        assert.deepStrictEqual(yield* order(quark), [a, d, c, b]);
        // A pinned thread's return leaves Pinned's order as the person set it.
        yield* turn(kd, true);
        yield* quark.until(threadListService.turns, (turns) => turns[kd]?._tag === "at");
        yield* turn(kd, false);
        yield* quark.until(threadListService.turns, (turns) => turns[kd]?._tag === "done");
        // Turns are heard in order: once B's return is seen, D's was handled.
        yield* turn(kb, true);
        yield* quark.until(threadListService.turns, (turns) => turns[kb]?._tag === "at");
        yield* turn(kb, false);
        yield* quark.until(threadsService.threads, (threads) => threads[0]?.id === b);
        assert.deepStrictEqual(yield* order(quark), [b, a, d, c]);
      }),
  );

  it.effect("into Settled settles it, and out of Settled moves it back where it is put", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const a = yield* start(quark, null, "A");
      const b = yield* start(quark, null, "B");
      yield* quark.call(threadListService.place, { threadId: b, to: "settled", position: null });
      const place = (yield* threadOf(quark, b)).place;
      assert.strictEqual(place._tag === "settled" && place.reason, "byHand");
      yield* quark.call(threadListService.place, { threadId: b, to: "active", position: 5 });
      assert.strictEqual((yield* threadOf(quark, b)).place._tag, "active");
      assert.deepStrictEqual(yield* order(quark), [a, b]);
    }),
  );

  it.effect("out of Snoozed wakes it", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const a = yield* start(quark, null, "A");
      yield* quark.call(threadListService.move, {
        threadId: a,
        to: { _tag: "snoozed", until: 9_999_999 },
      });
      yield* quark.call(threadListService.place, { threadId: a, to: "pinned", position: null });
      assert.deepStrictEqual((yield* threadOf(quark, a)).place, { _tag: "pinned" });
    }),
  );
});
