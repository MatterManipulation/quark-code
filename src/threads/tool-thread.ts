// The explicit thread wins. Only an omitted id means the caller's own thread.
import type { AgentKey } from "@matter/sdk";
import { Call } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import type { ThreadId } from "../stored/ids.ts";
import { Threads } from "./threads.ts";
import { ThreadRequired } from "./tool-input.ts";

export const toolThread = Effect.fn(function* (threadId: ThreadId | undefined) {
  const threads = yield* Threads;
  const own = yield* resolveToolThread(threads, threadId, (yield* Call).ownAgent);
  if (own === undefined) return yield* new ThreadRequired();
  return own;
});

/** Each page carries at most Matter's ten gluons; callers page whole threads.
 * A thread's own agent is in that thread already: its call shows it no copy
 * of the place it is in, under the call or pinned at its top. */
export const attachThreads = Effect.fn(function* (
  threads: (typeof Threads)["Service"],
  ids: readonly ThreadId[],
) {
  const call = yield* Call;
  if (call.agent === undefined || ids.length === 0) return;
  const own =
    call.ownAgent === undefined
      ? undefined
      : (yield* threads.all).find((thread) => thread.agentKey === call.ownAgent)?.id;
  const shown = [...new Set(ids)].filter((id) => id !== own);
  if (shown.length === 0) return;
  yield* call.attach(...shown.map((id) => ({ gluon: { kind: "thread-gluon", id } })));
});

/** The same exact target for a call and its line. Only an omitted id uses the asker. */
export const resolveToolThread = Effect.fn(function* (
  threads: (typeof Threads)["Service"],
  threadId: ThreadId | undefined,
  ownAgent: AgentKey | undefined,
) {
  if (threadId !== undefined) return yield* threads.find(threadId);
  if (ownAgent === undefined) return undefined;
  return (yield* threads.all).find((thread) => thread.agentKey === ownAgent);
});

export const threadForDescription = (
  threads: (typeof Threads)["Service"],
  threadId: ThreadId | undefined,
  ownAgent: AgentKey | undefined,
) =>
  resolveToolThread(threads, threadId, ownAgent).pipe(
    Effect.catchTag("THREAD_NOT_FOUND", () => Effect.succeed(undefined)),
  );
