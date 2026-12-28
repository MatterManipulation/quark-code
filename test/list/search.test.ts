import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { AgentEntry } from "@matter/sdk";
import Database from "better-sqlite3";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";
import { vi } from "vitest";
import { threadListService as list } from "../../src/list/service.ts";
import { reviewService } from "../../src/review/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import { STORE_FILE } from "../../src/stored/store.ts";
import {
  folderOf,
  inStore,
  start,
  startedThread,
  threadOf,
  withCode,
  withRepository,
} from "../threads-testing.ts";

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
          message("d", 2_000, "the lantern, in the same moment"),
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

  // Matter's fork copies the journal through the chosen turn, ids and times
  // kept. Fails if the copies are indexed again: they'd be the 400 read in last.
  it.effect(
    "Edit from here on a long old thread leaves the others found, and doubles nothing",
    () =>
      Effect.gen(function* () {
        const journal = new Map<string, readonly AgentEntry[]>();
        const { quark, turn, forks, repository } = yield* withRepository(
          { "a.txt": "first\n" },
          { answer: () => "confirmed" },
          { journal },
        );
        const { id: long, membership } = yield* startedThread(quark, repository.id, "Long");
        const others = [yield* start(quark, null, "One"), yield* start(quark, null, "Two")];
        const keyOf = (id: ThreadId) => Effect.map(threadOf(quark, id), ({ agentKey }) => agentKey);
        /** A turn of the thread's agent now, that leaves its journal as `entries`. */
        const turnOf = (id: ThreadId, entries: readonly AgentEntry[]) =>
          Effect.gen(function* () {
            const key = yield* keyOf(id);
            const points = (yield* quark.read(reviewService.checked))[long] ?? 0;
            yield* TestClock.adjust(1_000);
            yield* turn(key, true);
            yield* quark.until(list.turns, (turns) => turns[key]?._tag === "at");
            if (id === long) {
              yield* quark.until(reviewService.checked, (all) => (all[long] ?? 0) > points);
              writeFileSync(
                join(folderOf(quark, long, membership), "a.txt"),
                `${entries.length}\n`,
              );
            }
            journal.set(key, entries);
            yield* turn(key, false);
            yield* quark.until(list.turns, (turns) => turns[key]?._tag === "done");
            if (id === long)
              yield* quark.until(reviewService.checked, (all) => (all[long] ?? 0) > points + 1);
          });
        const search = (query: string) =>
          Effect.map(quark.call(list.search, { query }), (found) =>
            found.map(({ threadId, said }) => ({ threadId, said })),
          );
        /** Edit from here, `back` turns before the last, whose end left the
         * journal as `through`: the journal the fork starts with. */
        const edited = (at: number, back: number, through: readonly AgentEntry[]) =>
          Effect.gen(function* () {
            const points = yield* quark.call(reviewService.history, { threadId: long });
            const turns = points.flatMap((each) => (each.kind === "turn" ? [each.point] : []));
            const point = turns.toSorted((a, b) => b - a)[back] ?? 0;
            yield* quark.call(reviewService.editFrom, { threadId: long, point, files: false });
            assert.strictEqual(forks.at(-1)?.key, yield* keyOf(long));
            const top: AgentEntry = { kind: "start", id: `top-${at}`, at, turn: "fork" };
            return [top, ...through];
          });
        const doubled = () =>
          inStore(quark, (db) =>
            db.prepare("SELECT entry FROM lines GROUP BY entry HAVING count(*) > 1").all(),
          );

        const old = Array.from({ length: 420 }, (_, n) => message(`old${n}`, n, `lantern ${n}`));
        yield* turnOf(long, old);
        // Gone back over: more than a page of lines the fork won't have.
        const left = Array.from({ length: 120 }, (_, n) =>
          message(`left${n}`, 1_000 + n, "a lamp"),
        );
        yield* turnOf(long, [...old, ...left]);
        for (const [n, id] of others.entries())
          yield* turnOf(id, [message(`other${n}`, 10_000 + n, `lantern of ${n}`)]);
        const before = yield* search("lantern");
        assert.deepStrictEqual(
          before.map(({ threadId }) => threadId),
          [others[1], others[0], long],
        );

        const first = [...(yield* edited(20_000, 1, old)), message("new1", 20_001, "a kettle")];
        yield* turnOf(long, first);
        assert.deepStrictEqual(yield* search("lantern"), before);
        assert.deepStrictEqual(yield* search("kettle"), [{ threadId: long, said: "a kettle" }]);
        assert.deepStrictEqual(doubled(), []);

        // A new run counts the fork's own lines alone, and reads its journal from the start.
        yield* quark.restart;
        const second = [...first, message("new2", 30_000, "a saucer")];
        yield* turnOf(long, second);
        assert.deepStrictEqual(yield* search("saucer"), [{ threadId: long, said: "a saucer" }]);
        assert.deepStrictEqual(yield* search("lantern"), before);

        // The second fork's copies are of both agents before it.
        yield* turnOf(long, [
          ...(yield* edited(40_000, 0, second)),
          message("new3", 40_001, "a teapot"),
        ]);
        assert.lengthOf(forks, 2);
        assert.deepStrictEqual(yield* search("teapot"), [{ threadId: long, said: "a teapot" }]);
        assert.deepStrictEqual(yield* search("lantern"), before);
        assert.deepStrictEqual(doubled(), []);
        const count = inStore(quark, (db) =>
          db.prepare("SELECT count(*) FROM lines WHERE thread_id = ?").pluck().get(long),
        );
        assert.strictEqual(count, old.length + left.length + 3);
      }),
  );

  // A fork's lines are few beside its journal, so a new run starts it over:
  // fails if a pass that stopped at its most counts as the turn's end read in.
  it.effect("reads a journal longer than one pass on at the next search, with no other turn", () =>
    Effect.gen(function* () {
      const journal = new Map<string, readonly AgentEntry[]>();
      const { quark, turn } = yield* withCode({}, { journal });
      const id = yield* start(quark, null, "Long");
      const { agentKey } = yield* threadOf(quark, id);
      const steps = Array.from({ length: 5_100 }, (_, n): AgentEntry => {
        return { kind: "start", id: `s${n}`, at: n, turn: `t${n}` };
      });
      journal.set(agentKey, [...steps, message("last", 6_000, "a kettle")]);
      yield* TestClock.adjust(1_000);
      yield* turn(agentKey, true);
      yield* quark.until(list.turns, (turns) => turns[agentKey]?._tag === "at");
      yield* turn(agentKey, false);
      yield* quark.until(list.turns, (turns) => turns[agentKey]?._tag === "done");
      yield* quark.call(list.search, { query: "kettle" });
      const found = yield* quark.call(list.search, { query: "kettle" });
      assert.deepStrictEqual(
        found.map(({ threadId }) => threadId),
        [id],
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
