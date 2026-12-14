// The one owner of what dev servers each shown thread has. A thread's server
// is what answers on the port Code gave a worktree (`PORT`), and nothing
// else: an agent told its worktree's PORT starts its server there. A thread
// is shown while a window reads its servers; one paced look
// (`Poller.every`, which Matter pauses while no Code window is on screen)
// connects once to each shown thread's worktree ports. Code ends no server:
// whoever started it owns it.
import { Poller, type QuarkState } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import type { ThreadId } from "../stored/ids.ts";
import type { Thread } from "../stored/threads.ts";
import { Threads } from "../threads/threads.ts";
import { Ports } from "./ports.ts";
import {
  NO_SERVERS,
  type Server,
  type serversService,
  type ThreadServers,
} from "./servers-service.ts";

/** How long between two looks: the least gap Matter's poller takes. */
export const LOOK_GAP = "10 seconds";
const PROBE_CONCURRENCY = 8;

const sameServers = (a: ThreadServers, b: ThreadServers) =>
  a.looked === b.looked &&
  a.servers.length === b.servers.length &&
  a.servers.every(
    (each, i) =>
      each.membershipId === b.servers[i]?.membershipId &&
      each.port === b.servers[i]?.port &&
      each.address === b.servers[i]?.address,
  );

type Shown = QuarkState<typeof serversService.servers>;

export class Servers extends Context.Service<
  Servers,
  {
    /** Shows the thread for the scope: its servers are looked for, into
     * `state`, from now until the scope ends. */
    /** The snapshot already shared by the windows, or looked: false when none is shown. */
    readonly read: (thread: ThreadId) => Effect.Effect<ThreadServers>;
    readonly shown: (thread: ThreadId, state: Shown) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@matter/code/Servers") {
  static readonly layer = Layer.effect(
    Servers,
    Effect.gen(function* () {
      const threads = yield* Threads;
      const ports = yield* Ports;
      // Each shown thread, with the states its windows read.
      const shownThreads = yield* Ref.make(new Map<ThreadId, ReadonlySet<Shown>>());

      /** The thread's worktrees that are there, each whose port answers. */
      const serversOf = (thread: ThreadId, shown: readonly Thread[]) =>
        Effect.gen(function* () {
          const inState = shown.find((each) => each.id === thread);
          const found =
            inState !== undefined
              ? Option.some(inState)
              : yield* threads.find(thread).pipe(Effect.option);
          if (found._tag === "None") return [];
          const present = found.value.repositories.flatMap((membership) =>
            membership.worktree._tag === "present"
              ? [{ membershipId: membership.id, port: membership.worktree.port }]
              : [],
          );
          const probed = yield* Effect.forEach(
            present,
            ({ membershipId, port }) =>
              Effect.map(ports.up(port), (up): Server | null =>
                up ? { membershipId, port, address: `http://localhost:${port}` } : null,
              ),
            { concurrency: PROBE_CONCURRENCY },
          );
          return probed.filter((each): each is Server => each !== null);
        });

      /** One look: each shown thread's worktree ports, once each. */
      const look = Effect.gen(function* () {
        const entries = [...(yield* Ref.get(shownThreads))];
        if (entries.length === 0) return;
        const shown = yield* threads.state.get;
        yield* Effect.forEach(
          entries,
          ([thread, states]) =>
            Effect.gen(function* () {
              const now: ThreadServers = {
                servers: yield* serversOf(thread, shown),
                looked: true,
              };
              for (const state of states) {
                if (!sameServers(yield* state.get, now)) yield* state.set(now);
              }
            }),
          { concurrency: PROBE_CONCURRENCY, discard: true },
        );
      });
      // The one owner of the looks' order and pace: never two at once.
      const lookNow = yield* Poller.every(LOOK_GAP, look);

      return Servers.of({
        read: (thread) =>
          Effect.flatMap(Ref.get(shownThreads), (all) => {
            const state = all.get(thread)?.values().next().value;
            return state === undefined ? Effect.succeed(NO_SERVERS) : state.get;
          }),
        shown: (thread, state) =>
          Effect.acquireRelease(
            Ref.update(shownThreads, (all) =>
              new Map(all).set(thread, new Set([...(all.get(thread) ?? []), state])),
            ),
            () =>
              Ref.update(shownThreads, (all) => {
                const left = new Set([...(all.get(thread) ?? [])].filter((each) => each !== state));
                const next = new Map(all);
                if (left.size === 0) next.delete(thread);
                else next.set(thread, left);
                return next;
              }),
          ).pipe(
            // A thread newly shown brings the one look forward, through the
            // poller: it looks at every shown thread's ports, in its lane.
            Effect.andThen(Effect.forkScoped(lookNow)),
            Effect.asVoid,
          ),
      });
    }),
  );
}
