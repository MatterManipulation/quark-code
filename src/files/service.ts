// A thread's Files, as its side panel reads them: a folder of the
// thread's at a time, and one file, read-only and bounded. Nothing outside
// the thread's folder, by real path. The window imports this file: no Node.
import { CodedError, defineService, QUARK_LIMITS } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { StoreFailed } from "../stored/failures.ts";
import { ThreadId } from "../stored/ids.ts";
import { ThreadNotFound } from "../threads/service.ts";

/** Entries a folder shows; past them, how many more it holds. */
export const FOLDER_SHOWN = 500;
/** Characters of a text file the panel shows; past them it is cut. */
export const TEXT_SHOWN = 200_000;
/** The largest image the panel draws: half a call's answer, so the picture
 * in base64 (a third larger) crosses with room. Past it, Open shows it. */
export const IMAGE_SHOWN = QUARK_LIMITS.resultBytes / 2;

export class FileOutside extends CodedError<FileOutside>()("FILE_OUTSIDE", {
  fields: { path: Schema.String },
  message: ({ path }) => `${path} is outside where this thread works, so Code doesn't open it.`,
  guidance: "Open it in your editor or file manager instead.",
}) {}

export class FileGone extends CodedError<FileGone>()("FILE_GONE", {
  fields: { path: Schema.String },
  message: ({ path }) => `${path} isn't in the thread's folder any more.`,
  guidance: "Look at the folder again.",
}) {}

export class FileUnreadable extends CodedError<FileUnreadable>()("FILE_UNREADABLE", {
  fields: { path: Schema.String, reason: Schema.String },
  message: ({ path, reason }) =>
    `Code can't read ${path === "" ? "the thread's folder" : path} (${reason}).`,
  guidance: "Check who may read it, then look again.",
}) {}

/** A path inside the thread's folder, `/` between its parts; "" is the folder. */
const Path = Schema.String.check(Schema.isMaxCodePoints(4096));

export const Entry = Schema.Struct({
  name: Schema.String,
  /** A link is listed as one, never followed. */
  kind: Schema.Literals(["folder", "file", "link", "other"]),
  /** Bytes, for a file. */
  size: Schema.Int,
});
export type Entry = typeof Entry.Type;

export const Listing = Schema.Struct({
  entries: Schema.Array(Entry),
  /** Entries past the ones shown. */
  more: Schema.Int,
});
export type Listing = typeof Listing.Type;

export const Shown = Schema.Union([
  Schema.TaggedStruct("text", { text: Schema.String, size: Schema.Int, cut: Schema.Boolean }),
  Schema.TaggedStruct("image", { mediaType: Schema.String, data: Schema.String, size: Schema.Int }),
  /** Anything else, by what it is: a binary file, one too large, a fifo… */
  Schema.TaggedStruct("other", { kind: Schema.String, size: Schema.Int }),
]);
export type Shown = typeof Shown.Type;

const failures = [ThreadNotFound, FileOutside, FileGone, FileUnreadable, StoreFailed];

export const filesService = defineService("thread-files", {
  /** One folder's entries: folders first, then the rest by name; names
   * starting with a dot only with `hidden`, as a file manager hides them. */
  folder: {
    input: { threadId: ThreadId, path: Path, hidden: Schema.Boolean },
    output: Listing,
    errors: failures,
  },
  /** One file as the panel shows it. */
  file: { input: { threadId: ThreadId, path: Path }, output: Shown, errors: failures },
});
