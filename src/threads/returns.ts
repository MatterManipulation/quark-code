// A turn in a thread whose worktrees were removed makes them again, as T3's
// `restoreMissingWorktree` does before a turn: each on the branch it had,
// through its setup (`Setups.start`), so the person or an agent keeps
// working there with no Restore to press. T3 restores before the turn
// starts; Matter sends the person's message to the agent itself, with no
// step for a quark before it, so Code restores as the turn starts, and the
// agent's instructions say so (`agents.ts`).
import { Agents } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { logged } from "../jobs.ts";
import { edgesOf } from "../review/points.ts";
import { Setups } from "./setups.ts";
import { Threads } from "./threads.ts";

export const RestoreOnTurn = Layer.effectDiscard(
  Effect.gen(function* () {
    const agents = yield* Agents;
    const threads = yield* Threads;
    const setups = yield* Setups;
    const restore = (key: string) =>
      Effect.gen(function* () {
        const thread = (yield* threads.all).find((each) => each.agentKey === key);
        if (thread === undefined) return;
        for (const membership of thread.repositories)
          if (membership.worktree._tag === "removed") yield* setups.start(thread.id, membership);
      }).pipe(logged("A thread's removed worktrees weren't made again"));
    yield* agents.statuses.pipe(
      Stream.mapAccum(() => new Map<string, boolean>() as ReadonlyMap<string, boolean>, edgesOf),
      Stream.runForEach(({ key, edge }) => (edge === "start" ? restore(key) : Effect.void)),
      Effect.forkScoped,
    );
  }),
);
