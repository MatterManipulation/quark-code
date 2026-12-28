// Search over Code's threads: their titles and branches, read from the rows,
// and what was said in their conversations, from an index of the agents'
// journals (`lines`). A thread's journal is read into the index each time a
// turn of its agent ends, from where this run last read it, so nothing is
// followed per thread and nothing is read at rest. Settled threads past the
// windows' copy are found here too.
import type { AgentEntry } from "@matter/sdk";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { logged } from "../jobs.ts";
import { Repositories } from "../repositories/repositories.ts";
import type { StoreFailed } from "../stored/failures.ts";
import type { ThreadId } from "../stored/ids.ts";
import { Store } from "../stored/store.ts";
import type { Thread } from "../stored/threads.ts";
import { ThreadAgents } from "../threads/agents.ts";
import { Threads } from "../threads/threads.ts";
import type { Found } from "./service.ts";
import type { TurnLive } from "./status.ts";
import { Turns } from "./turns.ts";

/** Entries Matter gives a journal page. */
const PAGE = 100;
/** Pages one pass reads at most, from where the last stopped: past them the
 * rest waits for the next search or turn's end. */
const PAGES_AT_MOST = 50;
/** Threads a search answers with, by name and by what was said, each. */
const FOUND = 20;

/** A journal entry as the index keeps it: what someone said. */
export const lineOf = (entry: AgentEntry): { id: string; at: number; text: string } | null =>
  (entry.kind === "message" || (entry.kind === "reply" && entry.parent === undefined)) &&
  entry.text.trim() !== ""
    ? { id: entry.id, at: entry.at, text: entry.text }
    : null;

/** Each word of `query` as a literal word start, all of them to match:
 * never the person's text as FTS syntax. */
const prefixes = (words: readonly string[]) =>
  words.map((word) => `"${word.replaceAll('"', '""')}"*`).join(" AND ");

export class Search extends Context.Service<
  Search,
  {
    readonly find: (query: string) => Effect.Effect<readonly Found[], StoreFailed>;
  }
>()("@matter/code/Search") {
  static readonly layer = Layer.effect(
    Search,
    Effect.gen(function* () {
      const store = yield* Store;
      const threads = yield* Threads;
      const repositories = yield* Repositories;
      const agents = yield* ThreadAgents;
      const turns = yield* Turns;
      const insert = store.prepare<[ThreadId, string, string, number, string]>(
        "INSERT INTO lines (thread_id, agent_key, entry, at, text) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
      );
      const existingEntries = store.prepare<[string], { entry: string }>(
        "SELECT entry FROM lines WHERE agent_key = ?",
      );
      const hasEntry = store.prepare<[string, string], { entry: string }>(
        "SELECT entry FROM lines WHERE agent_key = ? AND entry = ?",
      );
      // The 400 read in last, which the index gives without reading the rest;
      // then as they were said, for a conversation read in late.
      const said = store.prepare<[string], { thread_id: ThreadId; text: string }>(
        `SELECT thread_id, text FROM (
           SELECT l.id, l.thread_id, l.at, snippet(line_search, 0, '', '', '…', 16) AS text
             FROM line_search JOIN lines l ON l.id = line_search.rowid
             WHERE line_search MATCH ? ORDER BY line_search.rowid DESC LIMIT 400
         ) ORDER BY at DESC, id`,
      );
      /** One reading into the index at a time. */
      const lane = yield* Semaphore.make(1);
      /** How many entries of each agent's journal this run has read, and
       * the end of the last turn read in. */
      const read = yield* Ref.make(
        new Map<string, { readonly entries: number; readonly through: number }>(),
      );

      const hasUnindexed = (
        shown: Readonly<Record<string, TurnLive>>,
        done: ReadonlyMap<string, { readonly entries: number; readonly through: number }>,
      ) => {
        for (const [key, turn] of Object.entries(shown))
          if (turn._tag === "done" && (done.get(key)?.through ?? -1) < turn.at) return true;
        return false;
      };

      /** Reads the thread's agent's journal on from where this run left it. */
      const index = (thread: Thread, ended: number) =>
        Effect.gen(function* () {
          const prev = (yield* Ref.get(read)).get(thread.agentKey);
          const existing =
            prev === undefined
              ? new Set(
                  (yield* store.read((db) => db.all(existingEntries, thread.agentKey))).map(
                    (row) => row.entry,
                  ),
                )
              : null;
          const from = prev?.entries ?? existing?.size ?? 0;
          const first = Math.floor(from / PAGE);
          const entries = yield* agents.use(thread, (agent) =>
            Effect.gen(function* () {
              const all: AgentEntry[] = [];
              // At most PAGES_AT_MOST a pass, from where the last one stopped.
              for (let page = first; page < first + PAGES_AT_MOST; page += 1) {
                const got = yield* agent.read(page);
                all.push(...got);
                if (got.length < PAGE) break;
              }
              return { all, through: first * PAGE + all.length };
            }),
          );
          const offset = prev !== undefined ? from - first * PAGE : 0;
          const lines: { readonly id: string; readonly at: number; readonly text: string }[] = [];
          for (let i = offset; i < entries.all.length; i += 1) {
            const entry = entries.all[i];
            if (entry === undefined) continue;
            const line = lineOf(entry);
            if (line !== null && (existing === null || !existing.has(line.id))) lines.push(line);
          }
          if (lines.length > 0) {
            // Edit from here's fork has its agent's entries, ids and all: those
            // stay as first read in, or old lines would be the last read in.
            const earlier = yield* threads.earlierAgents(thread.id);
            yield* store.write((db) => {
              for (const line of lines)
                if (!earlier.some((key) => db.get(hasEntry, key, line.id) !== undefined))
                  db.run(insert, thread.id, thread.agentKey, line.id, line.at, line.text);
            });
          }
          // A pass that read its most may not have reached the turn's end.
          const through = entries.all.length < PAGES_AT_MOST * PAGE ? ended : -1;
          yield* Ref.update(read, (before) =>
            new Map(before).set(thread.agentKey, { entries: entries.through, through }),
          );
        });

      /** Every turn shown ended that isn't read in yet, read in now: what
       * the list says ended is what a search finds. */
      const caughtUp = Effect.gen(function* () {
        const [shown, done] = yield* Effect.all([turns.state.get, Ref.get(read)]);
        for (const [key, turn] of Object.entries(shown)) {
          if (turn._tag !== "done" || (done.get(key)?.through ?? -1) >= turn.at) continue;
          const thread = yield* threads.findByAgentKey(key);
          if (thread !== undefined)
            yield* index(thread, turn.at).pipe(
              logged("A thread's conversation wasn't indexed for search"),
            );
        }
      }).pipe(lane.withPermits(1));

      // Each turn that ends has its journal read into the index.
      yield* turns.state.changes.pipe(
        Stream.runForEach((shown) =>
          Effect.flatMap(Ref.get(read), (done) =>
            hasUnindexed(shown, done) ? caughtUp.pipe(Effect.ignore) : Effect.void,
          ),
        ),
        Effect.forkScoped,
      );

      return Search.of({
        find: (query) =>
          Effect.gen(function* () {
            yield* caughtUp;
            const words = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
            if (words.length === 0) return [];
            const [all, known] = yield* Effect.all([threads.all, repositories.all]);
            const byId = new Map(all.map((thread) => [thread.id, thread]));
            const repoTitles = new Map(known.map((row) => [row.id, row.title.toLowerCase()]));
            const named = all.flatMap((thread): Found[] => {
              const title = thread.title.toLowerCase();
              const branches = thread.repositories.flatMap(({ worktree }) =>
                worktree._tag === "planned" ? [] : [worktree.branch.toLowerCase()],
              );
              const repos = thread.repositories.flatMap(
                (each) => repoTitles.get(each.repositoryId) ?? [],
              );
              const where = [title, ...branches, ...repos].join("\n");
              if (!words.every((word) => where.includes(word))) return [];
              const byTitle = words.every((word) => title.includes(word));
              return [
                {
                  threadId: thread.id,
                  title: thread.title,
                  place: thread.place._tag,
                  matched: byTitle ? "title" : "branch",
                  said: null,
                },
              ];
            });
            const shown = new Set(named.map((each) => each.threadId));
            const rows = yield* store.read((db) => db.all(said, prefixes(words)));
            const spoken: Found[] = [];
            for (const row of rows) {
              const thread = byId.get(row.thread_id);
              if (thread === undefined || shown.has(thread.id) || spoken.length >= FOUND) continue;
              shown.add(thread.id);
              spoken.push({
                threadId: thread.id,
                title: thread.title,
                place: thread.place._tag,
                matched: "message",
                said: row.text,
              });
            }
            return [...named.slice(0, FOUND), ...spoken];
          }),
      });
    }),
  );
}
