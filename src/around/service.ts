// Open in: what can open a thread's place now, and opening it in an editor.
// The file manager and a host's page are the window's to open (Matter's
// client); the window imports this file: no Node here.
import { CodedError, defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { StoreFailed } from "../stored/failures.ts";
import { MembershipId, ThreadId } from "../stored/ids.ts";
import { MembershipNotFound, ThreadNotFound } from "../threads/service.ts";
import { ThreadRequired, toolThreadInput } from "../threads/tool-input.ts";

// Shared with Code's contract, `@matter/code`.
export { AppUnavailable, OpenFailed, OpenUnavailable } from "./errors.ts";

import { FileGone, FileOutside } from "../files/service.ts";
import { AppUnavailable, EditorNotChosen, OpenFailed, OpenUnavailable } from "./errors.ts";

export class FolderGone extends CodedError<FolderGone>()("FOLDER_GONE", {
  message: "The selected thread folder or worktree isn't there.",
  guidance: "Open the thread and restore its worktree, then try again.",
}) {}

/** Where an editor on another computer reaches the thread's computer over
 * SSH: its name on the network, and the account there. */
export const Reached = Schema.Struct({
  host: Schema.String,
  user: Schema.optionalKey(Schema.String),
});
export type Reached = typeof Reached.Type;

export const OpenTargets = Schema.Struct({
  /** What opens: the worktree the thread's details card has chosen
   * (`membershipId`, the one its Git act is on), else the thread's folder, which holds
   * each of its worktrees. */
  folder: Schema.String,
  /** The system's file manager, by its name. */
  files: Schema.String,
  /** The editors found on this computer now. */
  editors: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  /** Each repository's page on its host: the thread's branch once pushed,
   * else the repository's. */
  pages: Schema.Array(
    Schema.Struct({ repository: Schema.String, host: Schema.String, url: Schema.String }),
  ),
  /** The named worktree's dev server page, as its repository's trusted
   * `.matter/code.json` gives it (`preview`, its PORT filled in); none
   * untrusted, unnamed or not said. */
  preview: Schema.NullOr(Schema.String),
  /** Where an editor on the person's own computer reaches this one, for a
   * person who isn't at it: none where this computer has no name to give. */
  reached: Schema.NullOr(Reached),
});
export type OpenTargets = typeof OpenTargets.Type;

/** The thread, and the membership its details card has chosen, when its worktree is there. */
const thread = { threadId: ThreadId, membershipId: Schema.NullOr(MembershipId) };

/** A line or column of a file, from 1. */
const Place = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000_000 }));

/** The file a thread's diff or chat names is outside the folder it is read in, or gone from it. */
export { FileGone, FileOutside };

export const openInService = defineService("open-in", {
  /** Looks for what can open the thread's place now. */
  targets: {
    input: thread,
    output: OpenTargets,
    errors: [ThreadNotFound, ThreadRequired, MembershipNotFound, FolderGone, StoreFailed],
  },
  /** Opens the thread's place in the editor, found again now. */
  openInEditor: {
    input: {
      ...toolThreadInput,
      membershipId: Schema.optionalKey(
        Schema.NullOr(MembershipId).annotate({
          description: "From read_thread. Omit for the thread folder.",
        }),
      ),
      editor: Schema.optionalKey(
        Schema.String.check(Schema.isMaxCodePoints(64)).annotate({
          description: "Editor id. Omit for the person's editor.",
        }),
      ),
      path: Schema.optionalKey(
        Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(4096)).annotate({
          description: "File path. Omit for the folder.",
        }),
      ),
      line: Schema.optionalKey(Place),
      column: Schema.optionalKey(Place),
    },
    errors: [
      ThreadNotFound,
      ThreadRequired,
      MembershipNotFound,
      FolderGone,
      FileOutside,
      FileGone,
      AppUnavailable,
      EditorNotChosen,
      OpenUnavailable,
      OpenFailed,
      StoreFailed,
    ],
    tool: {
      title: "Open in the person's editor",
      describes: true,
      description: "Opens a thread folder or file in the person's editor for them to edit.",
    },
  },
  /** Opens a file of the thread's worktree (`path` from the worktree) at a
   * line, in the editor chosen in Code's settings. With none chosen it opens
   * nothing: it answers the file's absolute path, for the window to open in
   * the system's app, and its `place` from the folder, for an answer's path
   * to show in the thread's Files. `inFiles` asks for that answer alone,
   * opening nothing: a window whose person isn't at the thread's computer,
   * whose editor would open on that computer's screen. */
  openFile: {
    input: {
      ...thread,
      openFolderIfMissing: Schema.optionalKey(Schema.Boolean),
      inFiles: Schema.optionalKey(Schema.Literal(true)),
      path: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(4_096)),
      line: Schema.optionalKey(Place),
      column: Schema.optionalKey(Place),
    },
    output: Schema.Struct({
      opened: Schema.Boolean,
      path: Schema.String,
      place: Schema.String,
      create: Schema.optionalKey(Schema.Literal(true)),
    }),
    errors: [
      ThreadNotFound,
      ThreadRequired,
      MembershipNotFound,
      FolderGone,
      FileOutside,
      FileGone,
      AppUnavailable,
      OpenUnavailable,
      OpenFailed,
      StoreFailed,
    ],
  },
});
