// The thread input of tools and cards: schemas alone, for view declarations.
import * as Schema from "effect/Schema";
import { ThreadId } from "../stored/ids.ts";

/** A tool's thread. Matter lists a field's words on every tool that has it,
 * and no quark-level text reaches an agent beside the tools, so the hint
 * that a thread's own agent may leave it out is said only on the tools that
 * agent calls first in its own thread (`ownThreadInput`). */
export const toolThreadInput = { threadId: Schema.optionalKey(ThreadId) };

/** A thread's own agent's first calls in its thread: reading it, its Git and
 * its diff, committing, pushing and opening its pull request. */
export const ownThreadInput = {
  threadId: Schema.optionalKey(ThreadId.annotate({ description: "Omit for own thread." })),
};
