// Each thread's turn as Code sees it this run, from Matter's one list of the
// agents it opened: when work or a wait for the person started, and a turn that ended
// and that the person hasn't looked at since. Live and never stored: a
// restart forgets an unseen end, and a turn under way when Code starts has
// no start time.
import { Agents, type QuarkState, State } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { logged } from "../jobs.ts";
import { Threads } from "../threads/threads.ts";
import { threadListService } from "./service.ts";
import { type Heard, NOTHING_HEARD, returnedBetween, turnNow, turnsAfter } from "./status.ts";

export class Turns extends Context.Service<
  Turns,
  {
    readonly state: QuarkState<typeof threadListService.turns>;
    /** The person looked at the agent's thread: its ended turn is seen. */
    readonly seen: (agentKey: string) => Effect.Effect<void>;
    /** The person marked the agent's thread unread: resting with nothing
     * new, it reads as a turn that ended now, unseen. */
    readonly unread: (agentKey: string) => Effect.Effect<void>;
  }
>()("@matter/code/Turns") {
  static readonly layer = Layer.effect(
    Turns,
    Effect.gen(function* () {
      const agents = yield* Agents;
      const threads = yield* Threads;
      const state = yield* State.memory(threadListService.turns, {});
      /** What Code has heard, the one owner of the turns the windows read. */
      const heard = yield* Ref.make<Heard>(NOTHING_HEARD);
      const changed = (change: (before: Heard) => Heard) =>
        Effect.flatMap(Ref.updateAndGet(heard, change), (now) => state.set({ ...now.turns }));
      yield* agents.statuses.pipe(
        Stream.runForEach((statuses) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const [before, after] = yield* Ref.modify(heard, (was) => {
              const next = turnsAfter(was, statuses, now);
              return [[was, next] as const, next];
            });
            yield* state.set({ ...after.turns });
            // A turn that began, stood otherwise or ended is something happening in its thread.
            for (const [key, turn] of Object.entries(after.turns))
              if (turnNow(turn) !== turnNow(before.turns[key]))
                yield* threads
                  .touched({ agent: key }, now)
                  .pipe(logged("A thread's last activity wasn't kept"));
            // A thread back with the person goes to the top of their list.
            for (const key of returnedBetween(before, after))
              yield* threads
                .returned(key, now)
                .pipe(logged("A thread that came back wasn't put at the top"));
          }),
        ),
        Effect.forkScoped,
      );
      return Turns.of({
        state,
        seen: (agentKey) =>
          changed((before) => {
            if (before.turns[agentKey]?._tag !== "done") return before;
            const { [agentKey]: _seen, ...turns } = before.turns;
            return { ...before, turns };
          }),
        unread: (agentKey) =>
          Effect.flatMap(Clock.currentTimeMillis, (now) =>
            changed((before) =>
              // At rest, listed or not (Matter lists only agents this run
              // opened): at work, waiting or already Done, it changes nothing.
              before.turns[agentKey] !== undefined
                ? before
                : { ...before, turns: { ...before.turns, [agentKey]: { _tag: "done", at: now } } },
            ),
          ),
      });
    }),
  );
}
