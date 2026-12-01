// What each thread holds beside it: live items of other quarks (a page of
// Browser's, a device, a terminal), each kept by Matter's reference to it,
// exactly as it was received, and video files, each by its path, in the
// order they were held. What another quark's item is stays its owner's: Code
// reads no kind. One row an item a thread holds, gone with the thread. The
// window imports this file: no Node here.
import { type GluonRef, gluonKey, gluonRefSchema } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { ThreadId } from "./ids.ts";

/** The most one thread holds at once. What it protects: a row of held
 * items a person can still read. */
export const HELD_MOST = 50;

export const HOLDS_SQL = `
CREATE TABLE thread_holds (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  -- The item's key (heldKey): one row an item a thread holds.
  gluon_key TEXT NOT NULL CHECK (length(gluon_key) BETWEEN 1 AND 2048),
  -- The item as JSON: Matter's reference as it was received, or a video's path.
  gluon TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (thread_id, gluon_key)
) STRICT;
`;

/** A video file beside a thread, by its absolute path on the thread's
 * computer: Code's own kind, which Code draws. Its name is read from the path. */
export const HeldVideo = Schema.Struct({ video: Schema.String });
export type HeldVideo = typeof HeldVideo.Type;

/** One item a thread holds: another quark's, by Matter's reference, or a video file. */
export const HeldItem = Schema.Union([gluonRefSchema, HeldVideo]);
export type HeldItem = typeof HeldItem.Type;

export const isVideo = (item: HeldItem): item is HeldVideo => "video" in item;

/** An item's key in its thread: Matter's own (`gluonKey`, a JSON array) for
 * another quark's, `video:` and its path for a video. */
export const heldKey = (item: HeldItem): string =>
  isVideo(item) ? `video:${item.video}` : gluonKey(item);

/** A video's name: the last part of its path, on either system. */
export const videoName = (path: string): string => path.split(/[\\/]/).at(-1) ?? path;

/** What the person reads an item as: its owner's title, or a video's name. */
export const heldTitle = (item: HeldItem): string =>
  isVideo(item) ? videoName(item.video) : item.title;

/** The items of other quarks, in their order. */
export const gluonsOf = (items: readonly HeldItem[]): GluonRef[] =>
  items.filter((item): item is GluonRef => !isVideo(item));

/** The latest show of an item beside a thread: an event, not a row's
 * value. `count` grows by one with each show (a hold, or an item held already
 * shown again) and nothing else, a removal least of all; `run` names the run
 * of Code that counts, which starts again from nothing. Kept in memory: a show
 * is for the windows open now. */
export const Shown = Schema.Struct({
  /** The item shown, by `heldKey`; it may have been let go since. */
  key: Schema.String,
  count: Schema.Int,
  run: Schema.String,
});
export type Shown = typeof Shown.Type;

/** What a thread holds, as the windows read it. */
export const Held = Schema.Struct({
  /** In the order they were held. */
  items: Schema.Array(HeldItem),
  /** The latest show in this run, if any. */
  shown: Schema.NullOr(Shown),
});
export type Held = typeof Held.Type;

/** Each thread that holds something; one not listed holds nothing. */
export const HeldByThread = Schema.Record(ThreadId, Held);
export type HeldByThread = typeof HeldByThread.Type;

export const NOTHING_HELD: Held = { items: [], shown: null };

/** Its row, as SQLite gives it. */
export interface HoldRow {
  readonly thread_id: ThreadId;
  readonly gluon_key: string;
  readonly gluon: string;
  readonly position: number;
}
