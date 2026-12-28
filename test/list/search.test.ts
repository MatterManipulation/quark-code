import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { AgentEntry } from "@matter/sdk";
import Database from "better-sqlite3";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";
import { vi } from "vitest";
import { threadListService as list } from "../../src/list/service.ts";
import { STORE_FILE } from "../../src/stored/store.ts";
import { start, threadOf, withCode } from "../threads-testing.ts";

const message = (id: string, at: number, text: string): AgentEntry => ({
  kind: "message",
  id,
  at,
  from: { kind: "person" },
  text,
  delivery: { state: "accepted", turn: "turn" },
});

describe("Searching what was said", () => {
  it.effect(
    "lists the thread it was said in last first, though an older one was read in later",
    () =>
      Effect.gen(function* () {
        const journal = new Map<string, readonly AgentEntry[]>();
        const { quark, turn } = yield* withCode({}, { journal });
        const older = yield* start(quark, null, "One");
        const newer = yield* start(quark, null, "Two");
        const readIn = (id: typeof older, entries: readonly AgentEntry[]) =>
          Effect.gen(function* () {
            const { agentKey } = yield* threadOf(quark, id);
            journal.set(agentKey, entries);
            // Its end is after any the start left.
            yield* TestClock.adjust(1_000);
            yield* turn(agentKey, true);
            yield* quark.until(list.turns, (turns) => turns[agentKey]?._tag === "at");
            yield* turn(agentKey, false);
            yield* quark.until(list.turns, (turns) => turns[agentKey]?._tag === "done");
            yield* quark.call(list.search, { query: "lantern" });
          });
        yield* readIn(newer, [message("a", 3_000, "the lantern, newer")]);
        yield* readIn(older, [
          message("b", 1_000, "the lantern, first"),
          message("c", 2_000, "the lantern, older"),
        ]);
        const found = yield* quark.call(list.search, { query: "lant" });
        assert.deepStrictEqual(
          found.map(({ threadId, matched, said }) => ({ threadId, matched, said })),
          [
            { threadId: newer, matched: "message", said: "the lantern, newer" },
            { threadId: older, matched: "message", said: "the lantern, older" },
          ],
        );
      }),
  );

  it.effect("stops at the lines it answers from: a letter in every line sorts only those", () =>
    Effect.gen(function* () {
      const prepared = vi.spyOn(Database.prototype, "prepare");
      yield* Effect.addFinalizer(() => Effect.sync(() => prepared.mockRestore()));
      const { quark } = yield* withCode();
      const said = prepared.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes("MATCH"));
      assert.lengthOf(said, 1);
      const db = new Database(join(quark.dataDir, STORE_FILE), { readonly: true });
      yield* Effect.addFinalizer(() => Effect.sync(() => db.close()));
      const plan = db
        .prepare<[string], { detail: string }>(`EXPLAIN QUERY PLAN ${said[0]}`)
        .all('"t"*')
        .map(({ detail }) => detail);
      // SQLite sorts after it has the 400, never every line that matches.
      const taken = plan.findIndex((step) => step.startsWith("SCAN (subquery"));
      const sorts = plan.findIndex((step) => step.includes("TEMP B-TREE"));
      assert.isAbove(taken, -1);
      assert.isAbove(sorts, taken);
    }),
  );
});
