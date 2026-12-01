// A thread's first message, on its way to the agent. It is written with the
// thread and held until the worktree is ready; it goes by its own id, so it
// is sent once however often it is tried, and one the agent didn't take
// stays on the thread with why.
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { failureAt } from "../failure.ts";
import type { StoreFailed } from "../stored/failures.ts";
import type { ThreadId } from "../stored/ids.ts";
import type { Thread } from "../stored/threads.ts";
import { ThreadAgents } from "./agents.ts";
import { Threads } from "./threads.ts";

export class FirstMessages extends Context.Service<
  FirstMessages,
  {
    /** Sends the thread's first message if it still waits: whether one did. */
    readonly deliver: (
      id: ThreadId,
      ready?: (thread: Thread) => Effect.Effect<boolean>,
    ) => Effect.Effect<boolean, StoreFailed>;
  }
>()("@matter/code/FirstMessages") {
  static readonly layer = Layer.effect(
    FirstMessages,
    Effect.gen(function* () {
      const threads = yield* Threads;
      const agents = yield* ThreadAgents;
      return FirstMessages.of({
        // In the thread's lane: no turn starts while an act holds it, and two
        // tries take turns, so the second finds the message already sent.
        deliver: (id, ready) =>
          agents
            .send(id, (thread, agent) =>
              Effect.gen(function* () {
                if (thread.held === null || (ready !== undefined && !(yield* ready(thread))))
                  return false;
                yield* agent.send(thread.held.message).pipe(
                  Effect.matchEffect({
                    onSuccess: () => threads.sent(id),
                    onFailure: (failure) =>
                      Clock.currentTimeMillis.pipe(
                        Effect.flatMap((at) => threads.sendFailed(id, failureAt(failure, at))),
                      ),
                  }),
                );
                return true;
              }),
            )
            // A thread deleted meanwhile has nothing left to send.
            .pipe(Effect.catchTag("THREAD_NOT_FOUND", () => Effect.succeed(false))),
      });
    }),
  );
}
