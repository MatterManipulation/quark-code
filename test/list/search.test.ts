// Search over Code's threads: by title, branch or repository, by what was
// said in them once a turn ended, and settled ones past the windows' copy.
import { assert, describe, it } from "@effect/vitest";
import type { AgentEntry } from "@matter/sdk";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";
import { threadListService } from "../../src/list/service.ts";
import { SETTLED_SHOWN } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { start, startedThread, threadOf, withCode, withRepository } from "../threads-testing.ts";

const said = (id: string, text: string, at: number): AgentEntry =>
  ({
    kind: "message",
    id,
    at,
    from: { kind: "person" },
    text,
    delivery: { kind: "sent" },
  }) as never;

describe("Searching threads", () => {
  it.effect("finds them by title, branch or repository", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const login = yield* startedThread(quark, repository.id, "Fix the login form");
      yield* startedThread(quark, repository.id, "Add dark mode");
      const byTitle = yield* quark.call(threadListService.search, { query: "login fix" });
      assert.deepStrictEqual(
        byTitle.map((each) => [each.threadId, each.matched]),
        [[login.id, "title"]],
      );
      const byBranch = yield* quark.call(threadListService.search, { query: "code/add-dark" });
      assert.deepStrictEqual(
        byBranch.map((each) => each.matched),
        ["branch"],
      );
    }),
  );

  it.effect("finds them by what was said, once a turn of theirs ended", () =>
    Effect.gen(function* () {
      const journal = new Map<string, readonly AgentEntry[]>();
      const { quark, turn } = yield* withCode({}, { journal });
      const id = yield* start(quark, null, "Notes");
      const { agentKey } = yield* threadOf(quark, id);
      journal.set(agentKey, [said("e1", "Why is the flaky checkout test red?", 1)]);
      // Not read at rest: nothing found yet.
      assert.deepStrictEqual(yield* quark.call(threadListService.search, { query: "flaky" }), []);
      yield* turn(agentKey, true);
      yield* quark.until(threadListService.turns, (turns) => turns[agentKey]?._tag === "at");
      yield* turn(agentKey, false);
      yield* quark.until(threadListService.turns, (turns) => turns[agentKey]?._tag === "done");
      // What the list shows ended is what a search finds.
      const found = yield* quark.call(threadListService.search, { query: "flak checkout" });
      assert.deepStrictEqual(
        found.map((each) => [each.threadId, each.matched]),
        [[id, "message"]],
      );
      assert.include(found[0]?.said ?? "", "flaky checkout test");
    }),
  );

  it.effect("goes on past a journal's first 5,000 entries, a bounded read each turn", () =>
    Effect.gen(function* () {
      const journal = new Map<string, readonly AgentEntry[]>();
      const { quark, turn } = yield* withCode({}, { journal });
      const id = yield* start(quark, null, "Long talk");
      const { agentKey } = yield* threadOf(quark, id);
      const filler = Array.from({ length: 5_000 }, (_, n) => said(`f${n}`, `entry ${n}`, n + 1));
      journal.set(agentKey, [...filler, said("late", "The zebra crossing broke", 5_001)]);
      const ended = (count: number) =>
        Effect.gen(function* () {
          yield* turn(agentKey, true);
          yield* quark.until(threadListService.turns, (turns) => turns[agentKey]?._tag === "at");
          yield* TestClock.adjust("1 millis");
          yield* turn(agentKey, false);
          yield* quark.until(
            threadListService.turns,
            (turns) => turns[agentKey]?._tag === "done" && turns[agentKey].at >= count,
          );
        });
      yield* ended(0);
      yield* quark.call(threadListService.search, { query: "entry" });
      // The next turn's read goes on from where the last one stopped.
      yield* ended(1);
      const found = yield* quark.call(threadListService.search, { query: "zebra" });
      assert.deepStrictEqual(
        found.map((each) => each.threadId),
        [id],
      );
    }),
  );

  it.effect("finds a settled thread the windows' copy no longer holds, and reads it", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const oldest = yield* start(quark, null, "Oldest settled");
      yield* quark.call(threadListService.settle, { threadId: oldest });
      for (let n = 0; n < SETTLED_SHOWN; n += 1) {
        yield* TestClock.adjust("1 millis");
        const id = yield* start(quark, null, `Later ${n}`);
        yield* quark.call(threadListService.settle, { threadId: id });
      }
      const copy = yield* quark.read(threadsService.threads);
      assert.strictEqual(
        copy.filter((each) => each.place._tag === "settled").length,
        SETTLED_SHOWN,
      );
      assert.isFalse(copy.some((each) => each.id === oldest));
      const [found] = yield* quark.call(threadListService.search, { query: "oldest" });
      assert.strictEqual(found?.threadId, oldest);
      const read = yield* quark.call(threadListService.thread, { threadId: oldest });
      assert.strictEqual(read.title, "Oldest settled");
    }),
  );
});
