// Conversations on lines of a diff: the one owner of `line_threads` and
// `line_messages`. A comment of the person's starts one, the thread's agent
// answers on it with its tool, and the person writes again, resolves it or
// opens it again. Whether one is outdated is read from the files each time.
import type { CallAgent } from "@matter/sdk";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Guard } from "../allowed.ts";
import { Checkpoints } from "../domain/checkpoints/checkpoints.ts";
import { SHOWN_BYTES } from "../domain/diffs/shapes.ts";
import { Git } from "../domain/git/git.ts";
import type { LineThreadId, RepositoryId, ThreadId } from "../stored/ids.ts";
import { Paths } from "../stored/paths.ts";
import {
  LINE_MESSAGES,
  LINE_THREADS,
  type LineMessage,
  type LineThread,
} from "../stored/review.ts";
import { type Reading, Store } from "../stored/store.ts";
import type { Thread } from "../stored/threads.ts";
import { Caller } from "../threads/caller-shape.ts";
import { Points } from "./points.ts";
import { LineThreadFull, LineThreadNotFound, LineThreadsFull } from "./service.ts";

interface ThreadRow {
  readonly id: LineThreadId;
  readonly thread_id: ThreadId;
  readonly repository_id: RepositoryId;
  readonly path: string;
  readonly pair: string;
  readonly side: "old" | "new";
  readonly from_line: number;
  readonly to_line: number;
  readonly quoted: string;
  readonly at: number;
  readonly resolved_at: number | null;
}
interface MessageRow {
  readonly line_thread_id: LineThreadId;
  readonly author: "person" | "agent" | "caller";
  readonly caller: string | null;
  readonly text: string;
  readonly at: number;
}

const callerOfRow = Schema.decodeUnknownSync(Schema.fromJsonString(Caller));
const decoder = new TextDecoder();

/** A kept message as its schema says it: a caller's with who it was. */
const messageOf = ({ author, caller, text, at }: MessageRow): LineMessage =>
  author === "caller" ? { author, caller: callerOfRow(caller), text, at } : { author, text, at };

/** Where a new line thread is: the file, the side and lines, as shown. */
export interface LinePlace {
  readonly id: LineThreadId;
  readonly repositoryId: RepositoryId;
  readonly path: string;
  readonly pair: string;
  readonly side: "old" | "new";
  readonly from: number;
  readonly to: number;
  readonly quoted: string;
}

/** A line thread as kept, with when it was started. */
export type LineThreadKept = LineThread & { readonly at: number; readonly threadId: ThreadId };

const shownOf = (row: ThreadRow, messages: readonly MessageRow[]): LineThreadKept => ({
  id: row.id,
  threadId: row.thread_id,
  repositoryId: row.repository_id,
  path: row.path,
  pair: row.pair,
  side: row.side,
  from: row.from_line,
  to: row.to_line,
  quoted: row.quoted,
  resolved: row.resolved_at !== null,
  at: row.at,
  messages: messages.map(messageOf),
});

const prepareStatements = (store: (typeof Store)["Service"]) => ({
  threadsOf: store.prepare<[string, number], ThreadRow>(
    "SELECT * FROM line_threads WHERE thread_id = ? ORDER BY at LIMIT ?",
  ),
  one: store.prepare<[string], ThreadRow>("SELECT * FROM line_threads WHERE id = ?"),
  messagesOf: store.prepare<[string], MessageRow>(
    `SELECT m.line_thread_id, m.author, m.caller, m.text, m.at FROM line_messages m
     JOIN line_threads t ON t.id = m.line_thread_id WHERE t.thread_id = ? ORDER BY m.n`,
  ),
  messagesOfOne: store.prepare<[string], MessageRow>(
    "SELECT line_thread_id, author, caller, text, at FROM line_messages WHERE line_thread_id = ? ORDER BY n",
  ),
  insertThread: store.prepare<
    [string, string, string, string, string, string, number, number, string, number, string]
  >(
    `INSERT INTO line_threads (id, thread_id, repository_id, path, pair, side, from_line, to_line, quoted, at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM threads WHERE id = ?)
     ON CONFLICT (id) DO NOTHING`,
  ),
  insertMessage: store.prepare<[string, string, string, string | null, string, number, string]>(
    `INSERT INTO line_messages (line_thread_id, n, id, author, caller, text, at)
     SELECT ?, COALESCE(MAX(n), 0) + 1, ?, ?, ?, ?, ? FROM line_messages WHERE line_thread_id = ?
     ON CONFLICT (line_thread_id, id) DO NOTHING`,
  ),
  count: store.prepare<[string], { n: number }>(
    "SELECT COUNT(*) AS n FROM line_messages WHERE line_thread_id = ?",
  ),
  threadCount: store.prepare<[string], { n: number }>(
    "SELECT COUNT(*) AS n FROM line_threads WHERE thread_id = ?",
  ),
  hasMessage: store.prepare<[string, string], { n: number }>(
    "SELECT 1 AS n FROM line_messages WHERE line_thread_id = ? AND id = ?",
  ),
  resolve: store.prepare<[number | null, string, string]>(
    "UPDATE line_threads SET resolved_at = ? WHERE id = ? AND thread_id = ?",
  ),
});

const statementsCache = new WeakMap<
  (typeof Store)["Service"],
  ReturnType<typeof prepareStatements>
>();

const statements = (store: (typeof Store)["Service"]) => {
  let cached = statementsCache.get(store);
  if (cached === undefined) {
    cached = prepareStatements(store);
    statementsCache.set(store, cached);
  }
  return cached;
};

/** The line thread, refused unless it is one of `thread`'s. */
export const lineThreadOf = Effect.fn("lineThreadOf")(function* (
  thread: ThreadId,
  id: LineThreadId,
) {
  const store = yield* Store;
  const sql = statements(store);
  const found = yield* store.read((db) => {
    const row = db.get(sql.one, id);
    return row === undefined ? undefined : shownOf(row, db.all(sql.messagesOfOne, id));
  });
  if (found === undefined || found.threadId !== thread) return yield* new LineThreadNotFound();
  return found;
});

/** Whether another thread's conversation has the id already. */
export const lineThreadElsewhere = Effect.fn("lineThreadElsewhere")(function* (id: LineThreadId) {
  const store = yield* Store;
  const sql = statements(store);
  return (yield* store.read((db) => db.get(sql.one, id))) !== undefined;
});

/** Why message `messageId` can't go on line thread `id`, or none: the one
 * check, with `threadFull`, that the send paths make before sending and the
 * store makes before keeping, so the two can't disagree. A message kept
 * already is no new one. */
const messageFull = (
  db: Reading,
  sql: ReturnType<typeof statements>,
  id: LineThreadId,
  messageId: string,
) =>
  db.get(sql.hasMessage, id, messageId) === undefined &&
  (db.get(sql.count, id)?.n ?? 0) >= LINE_MESSAGES
    ? new LineThreadFull()
    : undefined;

/** Why a comment can't start line thread `id` on `thread`, or none: a thread
 * with room for no more, else the line thread's own room (a send tried again). */
const threadFull = (
  db: Reading,
  sql: ReturnType<typeof statements>,
  thread: ThreadId,
  id: LineThreadId,
  messageId: string,
) =>
  db.get(sql.one, id) === undefined
    ? (db.get(sql.threadCount, thread)?.n ?? 0) >= LINE_THREADS
      ? new LineThreadsFull()
      : undefined
    : messageFull(db, sql, id, messageId);

/** Refused before the comment is sent when it couldn't start its line thread. */
export const roomForComment = Effect.fn("roomForComment")(function* (
  thread: ThreadId,
  id: LineThreadId,
  messageId: string,
) {
  const store = yield* Store;
  const sql = statements(store);
  const full = yield* store.read((db) => threadFull(db, sql, thread, id, messageId));
  if (full !== undefined) return yield* full;
});

/** Refused before a message is sent when its line thread couldn't keep it. */
export const roomOnLine = Effect.fn("roomOnLine")(function* (id: LineThreadId, messageId: string) {
  const store = yield* Store;
  const sql = statements(store);
  const full = yield* store.read((db) => messageFull(db, sql, id, messageId));
  if (full !== undefined) return yield* full;
});

/** Who wrote a message on a line: the person, the thread's own agent, or
 * another agent as Matter stamped it. */
export type LineAuthor =
  | { readonly author: "person" | "agent" }
  /** Another agent: as Code keeps it, and its call's agent whole, which
   * goes to Matter as the writer of what the thread's agent is told. */
  | { readonly author: "caller"; readonly caller: Caller; readonly from?: CallAgent };

type Message = LineAuthor & { readonly id: string; readonly text: string };

const callerColumn = (message: Message) =>
  message.author === "caller" ? JSON.stringify(message.caller) : null;

/** Starts a line thread at `place` with the person's comment, once per
 * message id; refused past `LINE_THREADS` with nothing written. A thread
 * deleted meanwhile keeps nothing. */
export const startedOnLine = Effect.fn("startedOnLine")(function* (
  thread: ThreadId,
  place: LinePlace,
  message: Message,
) {
  const store = yield* Store;
  const sql = statements(store);
  const at = yield* Clock.currentTimeMillis;
  const full = yield* store.write((db) => {
    const refused = threadFull(db, sql, thread, place.id, message.id);
    if (refused !== undefined) return refused;
    db.run(
      sql.insertThread,
      place.id,
      thread,
      place.repositoryId,
      place.path,
      place.pair,
      place.side,
      place.from,
      place.to,
      place.quoted,
      at,
      thread,
    );
    db.run(
      sql.insertMessage,
      place.id,
      message.id,
      message.author,
      callerColumn(message),
      message.text,
      at,
      place.id,
    );
    return undefined;
  });
  if (full !== undefined) return yield* full;
  yield* (yield* Points).readAgain(thread);
});

/** Keeps a message on line thread `id`, once per message id; refused past
 * `LINE_MESSAGES` with nothing written. */
export const keptOnLine = Effect.fn("keptOnLine")(function* (
  thread: ThreadId,
  id: LineThreadId,
  message: Message,
) {
  const store = yield* Store;
  const sql = statements(store);
  const at = yield* Clock.currentTimeMillis;
  const full = yield* store.write((db) => {
    const refused = messageFull(db, sql, id, message.id);
    if (refused !== undefined) return refused;
    db.run(
      sql.insertMessage,
      id,
      message.id,
      message.author,
      callerColumn(message),
      message.text,
      at,
      id,
    );
    return undefined;
  });
  if (full !== undefined) return yield* full;
  yield* (yield* Points).readAgain(thread);
});

/** Resolves a line thread of `thread`, or opens it again. */
export const resolvedOnLine = Effect.fn("resolvedOnLine")(function* (
  thread: ThreadId,
  id: LineThreadId,
  resolved: boolean,
  guard: Guard,
) {
  yield* lineThreadOf(thread, id);
  const store = yield* Store;
  const sql = statements(store);
  const at = yield* Clock.currentTimeMillis;
  yield* guard(store.write((db) => db.run(sql.resolve, resolved ? at : null, id, thread)));
  yield* (yield* Points).readAgain(thread);
});

/** A block of lines, found anywhere in a text's lines. */
export const holdsLines = (text: string, quoted: string) => {
  const lines = text.split("\n");
  const block = quoted.split("\n");
  for (let at = 0; at + block.length <= lines.length; at += 1)
    if (block.every((line, index) => lines[at + index] === line)) return true;
  return false;
};

/**
 * The thread's line threads, oldest first, each saying whether it is
 * outdated: a turn has ended since it was started, and the file at that
 * turn's checkpoint no longer has the lines it was written on, as they were.
 * A comment on removed lines doesn't go outdated: those lines are gone already.
 */
export const lineThreadsShown = Effect.fn("lineThreadsShown")(function* (thread: Thread) {
  const store = yield* Store;
  const sql = statements(store);
  const kept = yield* store.read((db) => {
    const byThread = new Map<LineThreadId, MessageRow[]>();
    for (const message of db.all(sql.messagesOf, thread.id)) {
      let list = byThread.get(message.line_thread_id);
      if (list === undefined) {
        list = [];
        byThread.set(message.line_thread_id, list);
      }
      list.push(message);
    }
    return db
      .all(sql.threadsOf, thread.id, LINE_THREADS)
      .map((row) => shownOf(row, byThread.get(row.id) ?? []));
  });
  if (kept.length === 0) return [];
  const git = yield* Git;
  const paths = yield* Paths;
  const worktrees = (yield* (yield* Points).present(thread)).map((each) => each.worktree);
  const latest = (yield* (yield* Checkpoints).timeline(thread.id, worktrees)).at(-1);
  // Points keep Git's seconds: one ended in the same second as a comment came before it.
  const after = (line: LineThreadKept) =>
    latest !== undefined && latest.at >= Math.floor(line.at / 1000) * 1000 + 1000;
  const asked = [
    ...new Set(
      kept
        .filter((line) => line.side === "new" && after(line))
        .map((line) => `${line.repositoryId}\0${line.path}`),
    ),
  ];
  /** Each file asked about, at the latest point: its text, or null where it isn't there. */
  const files = new Map(
    asked.length === 0
      ? []
      : yield* git.inLook(
          Effect.forEach(
            asked,
            (key) => {
              const [repositoryId = "", path = ""] = key.split("\0");
              const commit = latest?.parts.find((part) => part.repository === repositoryId)?.commit;
              if (commit === undefined) return Effect.succeed([key, undefined] as const);
              return git
                .run(["cat-file", "blob", `${commit}:${path}`], {
                  cwd: paths.clone(repositoryId as RepositoryId),
                  repository: repositoryId,
                  ok: [128],
                  limit: SHOWN_BYTES,
                })
                .pipe(
                  Effect.map(
                    (ran) => [key, ran.code === 0 ? decoder.decode(ran.stdout) : null] as const,
                  ),
                  // A file that can't be read now isn't claimed to have changed.
                  Effect.catch(() => Effect.succeed([key, undefined] as const)),
                );
            },
            { concurrency: 4 },
          ),
        ),
  );
  return kept.map((line) => {
    const file = files.get(`${line.repositoryId}\0${line.path}`);
    return {
      ...line,
      outdated: file !== undefined && (file === null || !holdsLines(file, line.quoted)),
    };
  });
});
