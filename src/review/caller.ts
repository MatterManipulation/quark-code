// Review answers carry the thread resolved by Code's shared identity rule,
// and who writes on a thread's lines comes from what Matter stamped.
import { Call } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import type { ThreadId } from "../stored/ids.ts";
import type { Thread } from "../stored/threads.ts";
import { callerOf } from "../threads/caller.ts";
import { Threads } from "../threads/threads.ts";
import { attachThreads, toolThread } from "../threads/tool-thread.ts";
import type { LineAuthor } from "./lines.ts";

export const reviewThread = Effect.fn(function* (id: ThreadId | undefined) {
  const thread = yield* toolThread(id);
  yield* attachThreads(yield* Threads, [thread.id]);
  return thread;
});

/** Who an agent's words on `thread`'s lines are: its own agent's, or another
 * agent's as Matter stamped it on the call. */
export const lineAuthor = (thread: Thread) =>
  Effect.map(Call, ({ ownAgent, agent }): LineAuthor => {
    if (ownAgent === thread.agentKey) return { author: "agent" };
    // A tool is an agent's door: Matter stamps every agent's call.
    return {
      author: "caller",
      caller: callerOf(agent) ?? { _tag: "outside" },
      ...(agent === undefined ? {} : { from: agent }),
    };
  });
