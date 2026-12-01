import { CodedError } from "@matter/sdk";
import * as Schema from "effect/Schema";

export class StoreUnreadable extends CodedError<StoreUnreadable>()("STORE_UNREADABLE", {
  fields: { cause: Schema.Defect() },
  message: "Code couldn't open its records.",
  agentGuidance: "store.db in Code's data folder didn't open; the log has SQLite's reason.",
}) {}

export class StoreFormatUnknown extends CodedError<StoreFormatUnknown>()("STORE_FORMAT_UNKNOWN", {
  fields: { format: Schema.Int },
  message: "Code's saved data is from another version and isn't converted.",
  guidance:
    "Remove Code with “Also delete its data” selected, then install it again to start with empty data.",
}) {}

/** Code's records couldn't be read or written: the disk refused, with
 * nothing half written, or a row holds what this Code can't read. */
export class StoreFailed extends CodedError<StoreFailed>()("STORE_FAILED", {
  fields: { reason: Schema.Literals(["disk", "unreadable"]), cause: Schema.Defect() },
  message: ({ reason }) =>
    reason === "disk"
      ? "Code couldn't read or write its records."
      : "Code's saved data doesn't match this version and isn't converted.",
  guidance: ({ reason }) =>
    reason === "disk"
      ? "Check the disk has room and Matter's folder can be written, then try again."
      : "Remove Code with “Also delete its data” selected, then install it again to start with empty data.",
  agentGuidance:
    "store.db in Code's data folder: the log has SQLite's reason, or the row and column that didn't decode.",
}) {}

export class DataFolderTooLong extends CodedError<DataFolderTooLong>()("DATA_FOLDER_TOO_LONG", {
  message: "Matter's folder is too deep for Code's worktrees.",
  guidance: "Move Matter's folder nearer the top of the disk, then start Code again.",
}) {}
