// A Code thread as a gluon: another quark or a conversation holds it, and
// Code draws it live wherever it is held (`thread-gluon` in ui/views.ts):
// found by its title, branches and repositories, described by its title and,
// as its status, where it works and the state its row shows, told again
// whenever a thread, its turn or a repository's name changes.
import { Gluons, implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { Repositories } from "../repositories/repositories.ts";
import type { ThreadId } from "../stored/ids.ts";
import { ThreadAgents } from "../threads/agents.ts";
import { Threads } from "../threads/threads.ts";
import { Search } from "./search.ts";
import { needsPerson, STATUS_WORDS, statusOf } from "./status.ts";
import { Turns } from "./turns.ts";

export const ThreadGluon = Gluons.of("thread-gluon");

/** The most a gluon's status holds, in code points (Matter's `gluonFields`). */
const STATUS_MAX = 200;

/** A held thread's status: where it works, then its state. Only where is cut
 * to fit, so the state always stays whole. */
export const statusLine = (where: string, word: string | null): string => {
  const said = word === null ? "" : ` · ${word}`;
  const room = STATUS_MAX - [...said].length;
  const shown = [...where].length > room ? `${[...where].slice(0, room - 1).join("")}…` : where;
  return shown === "" ? (word ?? "") : `${shown}${said}`;
};

export const threadGluonHandlers = Effect.gen(function* () {
  const threads = yield* Threads;
  const agents = yield* ThreadAgents;
  const turns = yield* Turns;
  const search = yield* Search;
  const repositories = yield* Repositories;

  // Matter describes each held thread again as threads, agents or turns move.
  yield* Stream.zipLatestAll(
    threads.state.changes,
    agents.state.changes,
    turns.state.changes,
    repositories.state.changes,
  ).pipe(
    Stream.runForEach(() => Gluons.changed("thread-gluon")),
    Effect.forkScoped,
  );

  return implement(ThreadGluon, {
    find: ({ query, limit }) =>
      Effect.gen(function* () {
        if (query === undefined || query.trim() === "") {
          const recent = (yield* threads.state.get).filter((each) => each.place._tag !== "settled");
          return {
            items: recent.slice(0, limit).map(({ id, title }) => ({ id, title })),
            more: recent.length > limit,
          };
        }
        const found = yield* search.find(query);
        return {
          items: found.slice(0, limit).map(({ threadId, title }) => ({ id: threadId, title })),
          more: found.length > limit,
        };
      }),
    describe: ({ id }) =>
      Effect.gen(function* () {
        const thread = yield* threads
          .find(id as ThreadId)
          .pipe(Effect.catchTag("THREAD_NOT_FOUND", () => Effect.succeed(null)));
        if (thread === null) return { gone: true as const };
        const [live, turned, known] = yield* Effect.all([
          agents.state.get,
          turns.state.get,
          repositories.state.get,
        ]);
        const status = statusOf(thread, live[thread.agentKey], turned[thread.agentKey]);
        const word =
          thread.place._tag === "settled"
            ? "Settled"
            : status === null
              ? null
              : STATUS_WORDS[status.kind];
        const titleById = new Map(known.map((row) => [row.id, row.title]));
        // Where it works comes first: two threads of one name tell apart by it.
        const where = thread.repositories
          .flatMap((each) => titleById.get(each.repositoryId) ?? [])
          .join(", ");
        const line = statusLine(where, word);
        return {
          title: [...thread.title].slice(0, 200).join(""),
          ...(line === "" ? {} : { status: line }),
          ...(needsPerson(status) ? { needsYou: true } : {}),
        };
      }),
  });
});
