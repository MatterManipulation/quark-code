// Each thread's Watch PR, as `domain/prs/watch.ts` steps it: one row a
// watching thread, gone with the thread or when Watch goes off. The window
// imports this file: no Node here.
import * as Schema from "effect/Schema";
import { ThreadId } from "./ids.ts";

export const WATCHES_SQL = `
CREATE TABLE watches (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  -- Its Watch, on or paused, as \`WatchState\` encodes it (JSON).
  state TEXT NOT NULL
) STRICT;
`;

/** A thread's Watch as its window draws it: watching, or paused after
 * three wakes with nothing from the person. Off has no entry. */
export const WatchFace = Schema.Literals(["on", "paused"]);
export type WatchFace = typeof WatchFace.Type;
export const WatchFaces = Schema.Record(ThreadId, WatchFace);
export type WatchFaces = typeof WatchFaces.Type;

/** Its row, as SQLite gives it. */
export interface WatchRow {
  readonly thread_id: ThreadId;
  readonly state: string;
}
