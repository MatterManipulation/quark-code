// Each thread's turn as Code sees it this run, from Matter's one list of the
// agents it opened: when work or a wait for the person started, and a turn that ended
// and that the person hasn't looked at since. Live and never stored: a
// restart forgets an unseen end, and a turn under way when Code starts has
// no start time.
import { isDeepStrictEqual } from "node:util";
import { Agents, type QuarkState, State } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { logged } from "../jobs.ts";
import { reconcile } from "../stored/store.ts";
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
      yield* agents.statuses.pipe(
        Stream.runForEach((statuses) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const [before, after] = yield* Ref.modify(heard, (was) => {
              const next = turnsAfter(was, statuses, now);
              return [[was, next] as const, next];
            });
            if (!isDeepStrictEqual(before.turns, after.turns))
              yield* state.change((draft) => {
                reconcile(draft, after.turns);
              });
            const returned = new Set(returnedBetween(before, after));
            // A turn that began, stood otherwise or ended is something happening in its thread;
            // one back with the person also moves to the top in the same write.
            for (const [key, turn] of Object.entries(after.turns))
              if (turnNow(turn) !== turnNow(before.turns[key]))
                yield* threads
                  .touched({ agent: key }, now, returned.has(key))
                  .pipe(logged("A thread's last activity wasn't kept"));
          }),
        ),
        Effect.forkScoped,
      );
      return Turns.of({
        state,
        seen: (agentKey) =>
          Effect.gen(function* () {
            const removed = yield* Ref.modify(heard, (before) => {
              if (before.turns[agentKey]?._tag !== "done") return [false, before] as const;
              const { [agentKey]: _seen, ...turns } = before.turns;
              return [true, { ...before, turns }] as const;
            });
            if (removed)
              yield* state.change((draft) => {
                delete draft[agentKey];
              });
          }),
        unread: (agentKey) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const added = yield* Ref.modify(heard, (before) =>
              // At rest, listed or not (Matter lists only agents this run
              // opened): at work, waiting or already Done, it changes nothing.
              before.turns[agentKey] !== undefined
                ? ([false, before] as const)
                : ([
                    true,
                    {
                      ...before,
                      turns: { ...before.turns, [agentKey]: { _tag: "done", at: now } },
                    },
                  ] as const),
            );
            if (added)
              yield* state.change((draft) => {
                draft[agentKey] = { _tag: "done", at: now };
              });
          }),
      });
    }),
  );
}
