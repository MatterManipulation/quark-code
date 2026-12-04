// The terminal drawer under a thread's chat: how the person left it, and the
// thread's terminal, which Terminal runs and draws as its own gluon held by
// Code. The window imports this file: no Node here.
import {
  CodedError,
  DependencyUnavailable,
  defineService,
  GluonGone,
  gluonRefSchema,
} from "@matter/sdk";
import * as Schema from "effect/Schema";
import { StoreFailed } from "../stored/failures.ts";
import { ThreadId } from "../stored/ids.ts";
import { DRAWER_HEIGHT, Drawers } from "../stored/terminals.ts";
import { ThreadNotFound } from "../threads/service.ts";
import { FolderGone } from "./service.ts";

/** Terminal refused to open the thread's terminal, in its own words: a
 * folder it can't start in, a shell it can't find, too many terminals. */
export class TerminalNotOpened extends CodedError<TerminalNotOpened>()("TERMINAL_NOT_OPENED", {
  fields: { said: Schema.String },
  message: ({ said }) => `Terminal didn't open the thread's terminal: ${said}`,
  guidance: "Try again once that's fixed.",
}) {}

const thread = { threadId: ThreadId };

export const drawerService = defineService("terminal-drawer", {
  /** Each thread's drawer that was touched; one not listed is closed, at its first height. */
  drawers: Drawers,
  /** Whether Terminal is there for the drawer now, as Matter says it:
   * `unavailable` is not installed or off, `connecting` starting. */
  terminal: Schema.Literals(["connected", "connecting", "unavailable"]),
  /** Opens or closes a thread's drawer, or keeps the height a drag left it at. */
  setDrawer: {
    input: {
      ...thread,
      open: Schema.optionalKey(Schema.Boolean),
      height: Schema.optionalKey(
        Schema.Int.check(
          Schema.isBetween({ minimum: DRAWER_HEIGHT.least, maximum: DRAWER_HEIGHT.most }),
        ),
      ),
    },
    errors: [ThreadNotFound, StoreFailed],
  },
  /** The thread's terminal to draw, in the repository its details card has chosen:
   * the one Code holds for that worktree while Terminal has it, else a new
   * one there (the thread's folder when it has none), opened through
   * Terminal with its window left as it is. A terminal Code stops holding
   * stays in Terminal, running. */
  showTerminal: {
    input: thread,
    output: Schema.Struct({ gluon: gluonRefSchema }),
    // Matter's, as they are: a terminal gone as it opened, Terminal not running.
    errors: [
      ThreadNotFound,
      FolderGone,
      StoreFailed,
      TerminalNotOpened,
      GluonGone,
      DependencyUnavailable,
    ],
  },
});
