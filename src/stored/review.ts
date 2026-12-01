// What Code keeps of a thread's review beside its checkpoints, which are refs
// and kept nowhere here: the points that couldn't be taken, the files the
// person marked Viewed, and the point they last marked reviewed. No Node
// here: the window reads these too.
import * as Schema from "effect/Schema";
import { Caller } from "../threads/caller-shape.ts";
import { toolThreadInput } from "../threads/thread-id-input.ts";
import { LineThreadId, RepositoryId } from "./ids.ts";

/** Which point of a turn: the one before it, of the person's edits, or the
 * one at its end. */
export const Edge = Schema.Literals(["start", "end"]);
export type Edge = typeof Edge.Type;

/** A file the person marked Viewed, for the exact pair of sides they saw
 * (`DiffFile.pair`): a change to it since is no longer Viewed. */
export const ViewedMark = Schema.Struct({
  repositoryId: RepositoryId,
  path: Schema.String,
  pair: Schema.String,
});
export type ViewedMark = typeof ViewedMark.Type;

/** Messages a line thread keeps at most, line threads a thread keeps at
 * most, and characters an agent's reply on a line holds at most. Past either
 * limit one more is refused, never taken and dropped. */
export const LINE_MESSAGES = 200;
export const LINE_THREADS = 500;
export const LINE_REPLY_MAX = 20_000;

/** One message on a line: the person's, the thread's own agent's, or
 * another agent's (`caller`), kept as Matter stamped that agent. */
export const LineMessage = Schema.Union([
  Schema.Struct({
    author: Schema.Literals(["person", "agent"]),
    text: Schema.String,
    at: Schema.Finite,
  }),
  Schema.Struct({
    author: Schema.Literal("caller"),
    caller: Caller,
    text: Schema.String,
    at: Schema.Finite,
  }),
]);
export type LineMessage = typeof LineMessage.Type;

/** A conversation on lines of a diff: where it was started (the file's path
 * and pair of sides then, the side and lines), the lines as they were, its
 * messages in order, and whether the person resolved it. Whether it is
 * outdated is read from the file each time, never kept. */
export const LineThread = Schema.Struct({
  id: LineThreadId,
  repositoryId: RepositoryId,
  path: Schema.String,
  pair: Schema.String,
  side: Schema.Literals(["old", "new"]),
  from: Schema.Int,
  to: Schema.Int,
  quoted: Schema.String,
  resolved: Schema.Boolean,
  messages: Schema.Array(LineMessage),
});
export type LineThread = typeof LineThread.Type;

/** What the thread's agent writes on a line: the line thread its message
 * named, and its words, with inline code in the reply. */
export const LineReplyInput = Schema.Struct({
  ...toolThreadInput,
  lineThread: LineThreadId.annotate({ description: "The comment's lineThread." }),
  text: Schema.Trimmed.check(
    Schema.isMinCodePoints(1),
    Schema.isMaxCodePoints(LINE_REPLY_MAX),
  ).annotate({ description: "Markdown for these lines." }),
});
/** Where the reply went, as the conversation's pointer line says it. */
export const LineReplyAt = Schema.Struct({
  at: Schema.String.annotate({ description: "The file and line it went under." }),
  sent: Schema.Boolean.annotate({ description: "The thread's agent was sent this reply." }),
});

/** The point the person last marked reviewed, and when. */
export const Reviewed = Schema.Struct({ point: Schema.Int, at: Schema.Finite });
export type Reviewed = typeof Reviewed.Type;

/** A point that couldn't be taken, for as long as its thread: the history it
 * would have held never comes back. Written by `review/points.ts` alone. */
export const REVIEW_SQL = `
CREATE TABLE missed_points (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  edge TEXT NOT NULL CHECK (edge IN ('start', 'end')),
  -- Why (a Failure, as JSON).
  failure TEXT NOT NULL CHECK (json_valid(failure))
) STRICT;
CREATE INDEX missed_points_by_thread ON missed_points (thread_id, at);
-- A file marked Viewed, one mark a file: for the pair of sides it had then.
-- Written by \`review/viewed.ts\` alone.
CREATE TABLE viewed (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL,
  path TEXT NOT NULL,
  pair TEXT NOT NULL,
  PRIMARY KEY (thread_id, repository_id, path)
) STRICT;
-- The point the person last marked reviewed, one a thread: Since your review
-- compares it with the latest. Written by \`review/since.ts\` alone.
-- A conversation on lines of a diff, and its messages in order. Written by
-- \`review/lines.ts\` alone.
CREATE TABLE line_threads (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL,
  path TEXT NOT NULL,
  pair TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('old', 'new')),
  from_line INTEGER NOT NULL CHECK (from_line >= 1),
  to_line INTEGER NOT NULL CHECK (to_line >= from_line),
  quoted TEXT NOT NULL,
  at INTEGER NOT NULL,
  -- When the person resolved it; NULL while it is open.
  resolved_at INTEGER
) STRICT;
CREATE INDEX line_threads_by_thread ON line_threads (thread_id, at);
CREATE TABLE line_messages (
  line_thread_id TEXT NOT NULL REFERENCES line_threads(id) ON DELETE CASCADE,
  n INTEGER NOT NULL CHECK (n >= 1),
  -- The person's message id, or the agent's tool call: the same again is kept once.
  id TEXT NOT NULL,
  author TEXT NOT NULL CHECK (author IN ('person', 'agent', 'caller')),
  -- Another agent, as Matter stamped it (a Caller, as JSON); only for 'caller'.
  caller TEXT CHECK (json_valid(caller)),
  text TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (line_thread_id, n),
  UNIQUE (line_thread_id, id),
  CHECK ((author = 'caller') = (caller IS NOT NULL))
) STRICT;
CREATE TABLE reviewed (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  point INTEGER NOT NULL CHECK (point >= 1),
  at INTEGER NOT NULL
) STRICT;
`;
