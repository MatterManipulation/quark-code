import type { PermissionOff } from "@matter/sdk";
import { type QuarkState, State } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { Guard } from "../allowed.ts";
import type { Worktree } from "../domain/thread.ts";
import { Worktrees } from "../domain/worktrees/worktrees.ts";
import type { MembershipId } from "../stored/ids.ts";
import { ScriptNotRunning, type ScriptRun, ScriptRunning, threadsService } from "./service.ts";

/** What a script's run keeps of what it printed: its end. */
const SCRIPT_TAIL = 16 * 1024;

type Run = typeof ScriptRun.Type;
type DraftRun = { -readonly [Key in keyof Run]: Run[Key] };

/** Starts a script, and gives the wait for how that run ends. */
type Start = (
  membershipId: MembershipId,
  worktree: Worktree,
  name: string,
  guard: Guard,
) => Effect.Effect<
  Effect.Effect<Run>,
  Effect.Error<ReturnType<Worktrees["Service"]["script"]>> | ScriptRunning | PermissionOff
>;

/** The header and tools share each membership's run. Changes run in its thread's lane. */
export class ProjectScripts extends Context.Service<
  ProjectScripts,
  {
    readonly state: QuarkState<typeof threadsService.scriptRuns>;
    readonly start: Start;
    readonly stop: (membershipId: MembershipId) => Effect.Effect<void>;
    readonly stopNamed: (
      membershipId: MembershipId,
      name: string,
      guard: Guard,
    ) => Effect.Effect<void, ScriptNotRunning | PermissionOff>;
  }
>()("@matter/code/ProjectScripts") {
  static readonly layer = Layer.effect(
    ProjectScripts,
    Effect.gen(function* () {
      const worktrees = yield* Worktrees;
      const state = yield* State.memory(threadsService.scriptRuns, {});
      const running = yield* FiberMap.make<MembershipId>();
      const stop = (id: MembershipId) => FiberMap.remove(running, id);

      return ProjectScripts.of({
        state,
        start: Effect.fn(function* (id, worktree, name, guard) {
          if (yield* FiberMap.has(running, id)) return yield* new ScriptRunning();
          const events = yield* worktrees.script(worktree, name);
          const ended = yield* Deferred.make<Run>();
          const kept = (change: (run: DraftRun) => void) =>
            state.change((runs) => {
              const run = runs[id];
              if (run !== undefined) change(run);
            });
          const run = events.pipe(
            Stream.runForEach((event) =>
              kept((current) => {
                if (event.kind === "ended") current.code = event.code;
                else current.output = (current.output + event.text).slice(-SCRIPT_TAIL);
              }),
            ),
            Effect.catch((failure) =>
              kept((current) => {
                current.failure = failure.message;
              }),
            ),
            Effect.ensuring(
              Effect.gen(function* () {
                yield* kept((current) => {
                  current.running = false;
                });
                // Read before another run can take its place.
                const run = (yield* state.get)[id];
                if (run !== undefined) yield* Deferred.succeed(ended, run);
              }),
            ),
            Effect.interruptible,
          );
          // Publish and register together so an interrupted call leaves no phantom run.
          yield* guard(
            Effect.andThen(
              state.change((runs) => {
                runs[id] = { name, running: true, code: null, output: "", failure: null };
              }),
              FiberMap.run(running, id, run),
            ).pipe(Effect.uninterruptible),
          );
          return Deferred.await(ended);
        }),
        stop,
        stopNamed: Effect.fn(function* (id, name, guard) {
          const run = (yield* state.get)[id];
          if (run?.name !== name || !run.running) return yield* new ScriptNotRunning();
          yield* guard(stop(id));
        }),
      });
    }),
  );
}
