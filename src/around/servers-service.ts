// Dev servers in a thread's worktrees, as the thread's Browser tab reads
// them, and opening one's page in Browser's tab gluon. The window imports
// this file: no Node here.
import { DependencyUnavailable, defineService, GluonGone, gluonRefSchema } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { StoreFailed } from "../stored/failures.ts";
import { MembershipId, ThreadId } from "../stored/ids.ts";
import { MembershipNotFound, ThreadNotFound } from "../threads/service.ts";
import { HoldsFull, PageNotOpened } from "./holds-service.ts";

/** A port on this computer. */
const Port = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 }));

/** What answers on the port Code gave a worktree of the thread (`PORT`). */
export const Server = Schema.Struct({
  membershipId: MembershipId,
  port: Port,
  /** Its page on this computer: `http://localhost:<port>`. */
  address: Schema.String,
});
export type Server = typeof Server.Type;

export const ThreadServers = Schema.Struct({
  servers: Schema.Array(Server),
  /** Whether a look has been made since the thread was shown. */
  looked: Schema.Boolean,
});
export type ThreadServers = typeof ThreadServers.Type;

export const NO_SERVERS: ThreadServers = { servers: [], looked: false };

export const serversService = defineService("servers", {
  /** A thread's dev servers, looked for while a window shows the thread. */
  servers: {
    input: { threadId: ThreadId },
    state: ThreadServers,
    errors: [ThreadNotFound, StoreFailed],
  },
  /** Whether Browser is there to show a page, as Matter says it. */
  browser: Schema.Literals(["connected", "connecting", "unavailable"]),
  /** Opens a worktree's server page as a tab of Browser's, its window left
   * as it is, and the thread holds it in front: the repository's preview
   * address where its `code.json` names one, else `http://localhost:<PORT>`.
   * Answers the address and the tab's gluon; without Browser no gluon, and
   * the window opens the address in the system's browser. */
  openServer: {
    input: { threadId: ThreadId, membershipId: MembershipId },
    output: Schema.Struct({ address: Schema.String, gluon: Schema.NullOr(gluonRefSchema) }),
    errors: [
      ThreadNotFound,
      MembershipNotFound,
      StoreFailed,
      HoldsFull,
      PageNotOpened,
      GluonGone,
      DependencyUnavailable,
    ],
  },
});
