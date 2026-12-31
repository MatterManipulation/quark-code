// A thread settled by hand: moved to Settled at once, its worktrees left
// alone while its settle can be undone, then each settled by the domain's
// rule (removed after teardown when Git takes it without force and it has no
// commits on no branch, kept with its work otherwise). Memberships mark pending and kept worktrees so a
// restart resumes pending settles and leaves restored worktrees alone.
import { AGENT_STANDS_ON_PERSON } from "@matter/sdk";
import { Poller, Quark } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { asIs } from "../allowed.ts";
import { Worktrees } from "../domain/worktrees/worktrees.ts";
import { logged } from "../jobs.ts";
import { Repositories } from "../repositories/repositories.ts";
import { AgentWorking } from "../review/service.ts";
import type { StoreFailed } from "../stored/failures.ts";
import type { ThreadId } from "../stored/ids.ts";
import { exists, Paths } from "../stored/paths.ts";
import type { Membership, Thread } from "../stored/threads.ts";
import { ThreadAgents } from "../threads/agents.ts";
import { Copies } from "../threads/copies.ts";
import { ProjectScripts } from "../threads/project-scripts.ts";
import { type AgentLive, ThreadNotFound } from "../threads/service.ts";
import { Setups } from "../threads/setups.ts";
import { Threads } from "../threads/threads.ts";
import { worktreeOf } from "../threads/worktree.ts";
import { Cleanup } from "./cleanup.ts";
import { SETTLE_UNDO_MS } from "./service.ts";
import { AT_WORK } from "./status.ts";

/** Whether a worktree's settle is still to do. */
const isPending = ({ worktree }: Pick<Membership, "worktree">) =>
  worktree._tag === "present" && worktree.settling === "pending";

/** How long an agent rests, unbroken, before its settled thread's worktrees
 * go: its Undo's time, and enough for the checkpoint its turn ends with and
 * for a message that waited in its queue to start the next one. */
const REST_MS = SETTLE_UNDO_MS;
/** How long a merged thread's agent that stopped keeps them at most: a server
 * it left running, or a question nobody answers now, may never end. */
const HELD_MS = 60 * 60 * 1000;

const isRunning = (agent: AgentLive | undefined) => agent?._tag === "open" && agent.running;
/** Whether it runs, waits on work of its own (a subagent, a command in the
 * background) or stands on the person, whose answer goes on with its turn. */
const isHolding = (agent: AgentLive | undefined) =>
  isRunning(agent) ||
  (agent?._tag === "open" &&
    agent.standing !== null &&
    (AT_WORK.has(agent.standing) || AGENT_STANDS_ON_PERSON.has(agent.standing)));

/** How long a thread is quiet before it settles by itself. */
export const QUIET_MS = 7 * 24 * 60 * 60 * 1000;
/** How often Code looks for quiet threads and cleans up. */
const QUIET_CHECK = "1 hour";

export class Settling extends Context.Service<
  Settling,
  {
    readonly settle: (
      id: ThreadId,
    ) => Effect.Effect<void, ThreadNotFound | AgentWorking | StoreFailed>;
    /** Settles the thread because every pull request it has merged: a
     * worker agent doesn't hold it back, since its worktrees are settled
     * only once the agent is quiet. One gone or settled already stays so. */
    readonly settleMerged: (id: ThreadId) => Effect.Effect<void, StoreFailed>;
    readonly unsettle: (id: ThreadId) => Effect.Effect<void, ThreadNotFound | StoreFailed>;
    /** Runs `work` with the thread's pending settle stopped (a removal under
     * way ends first); what is still pending after it goes on. */
    readonly pausing: <A, E, R>(
      id: ThreadId,
      work: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
  }
>()("@matter/code/Settling") {
  static readonly layer = Layer.effect(
    Settling,
    Effect.gen(function* () {
      const threads = yield* Threads;
      const agents = yield* ThreadAgents;
      const setups = yield* Setups;
      const worktrees = yield* Worktrees;
      const scripts = yield* ProjectScripts;
      const repositories = yield* Repositories;
      const paths = yield* Paths;
      const copies = yield* Copies;
      const cleanup = yield* Cleanup;
      const quark = yield* Quark;
      /** Whether a settled thread has a worktree its settle may still remove,
       * its subagents' own among them. */
      const pending = (thread: Thread) =>
        thread.place._tag !== "settled"
          ? Effect.succeed(false)
          : thread.repositories.some(isPending)
            ? Effect.succeed(true)
            : Effect.map(copies.of(thread.id), (rows) => rows.some(isPending));
      /** Each thread's settle still to do, until it is done or undone. */
      const settles = yield* FiberMap.make<ThreadId>();

      const working = (thread: Thread) =>
        Effect.map(agents.state.get, (live) => isRunning(live[thread.agentKey]));

      /** Waits until the agent hasn't been `busy` for `ms`, unbroken. */
      const rested = (agentKey: string, busy: typeof isRunning, ms: number) =>
        agents.state.changes.pipe(
          Stream.map((live) => busy(live[agentKey])),
          Stream.changes,
          Stream.switchMap((now) => (now ? Stream.never : Stream.fromEffect(Effect.sleep(ms)))),
          Stream.runHead,
        );

      /** Settles the thread's worktrees once its agent has rested, which
       * outlasts its Undo, if it is still settled then. One whose setup runs
       * stays pending. */
      const settleWorktrees = (id: ThreadId) =>
        Effect.gen(function* () {
          const { agentKey, place } = yield* threads.find(id);
          if (place._tag !== "settled") return false;
          // A merge settles it whatever its agent is at: what that left has its hour.
          yield* place.reason === "merged"
            ? Effect.raceFirst(
                rested(agentKey, isHolding, REST_MS),
                rested(agentKey, isRunning, HELD_MS),
              )
            : rested(agentKey, isRunning, REST_MS);
          // Read in its lane: what the thread is can't change under its removals.
          return yield* threads.lane(id)(
            Effect.gen(function* () {
              const thread = yield* threads.find(id);
              if (!(yield* pending(thread))) return false;
              // At work again since, by what this waited behind: once more.
              if (yield* working(thread)) return true;
              yield* settleIn(thread);
              return false;
            }),
          );
        }).pipe(
          Effect.repeat({ while: (again) => again }),
          logged("A settled thread's worktrees weren't settled"),
        );

      /** Each worktree of the thread there now, settled by the domain's rule. */
      const settleIn = (thread: Thread) =>
        Effect.gen(function* () {
          const repoById = new Map((yield* repositories.all).map((each) => [each.id, each]));
          for (const membership of thread.repositories) {
            const { worktree } = membership;
            const repository = repoById.get(membership.repositoryId);
            if (worktree._tag !== "present" || !isPending(membership) || repository === undefined)
              continue;
            const there = worktreeOf(paths, thread, { ...membership, worktree }, repository);
            // One gone missing has nothing to remove; opening the thread again makes it.
            if (!(yield* exists(there.path))) continue;
            yield* setups.alone(
              membership.id,
              worktrees
                .settle(there, threads.worktreeRemoved(membership.id), scripts.stop(membership.id))
                .pipe(
                  Effect.tap((result) =>
                    result.kind === "kept"
                      ? threads.worktreeSettling(membership.id, "kept")
                      : Effect.void,
                  ),
                ),
            );
          }
          // Its subagents' own, each by the same rule; one it can't read stays
          // as it is, and holds no other up.
          for (const row of (yield* copies.of(thread.id)).filter(isPending)) {
            const repository = repoById.get(row.repositoryId);
            if (repository !== undefined)
              yield* copies
                .alone([row], copies.settle(row, repository))
                .pipe(
                  Effect.asVoid,
                  logged("A settled thread's subagent's worktree wasn't settled"),
                );
          }
        });

      const later = (id: ThreadId) =>
        FiberMap.run(settles, id, settleWorktrees(id), { onlyIfMissing: true });

      // A thread nothing happened in for seven days settles, idle, through the
      // same settle and Undo as by hand. Work under way, or something waiting
      // for the person, isn't quiet. Checked on Matter's pace, for every
      // thread at once, while a window of Code's is on screen.
      const settleQuiet = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const cutoff = now - QUIET_MS;
        // In its lane, as every settle: no message is on its way to it meanwhile.
        for (const id of yield* threads.quietSince(cutoff))
          yield* threads
            .lane(id)(
              Effect.gen(function* () {
                const thread = yield* threads.find(id);
                // Quiet still, read in the lane: an act it waited behind is activity.
                if (thread.place._tag === "settled" || thread.activeAt > cutoff) return;
                const agent = (yield* agents.state.get)[thread.agentKey];
                if (
                  agent?._tag === "open" &&
                  (agent.running ||
                    (agent.standing !== null && AGENT_STANDS_ON_PERSON.has(agent.standing)))
                )
                  return;
                if ((yield* threads.settle(id, now, "idle")) === "settled") yield* later(id);
              }),
            )
            .pipe(Effect.catchTag("THREAD_NOT_FOUND", () => Effect.void));
      });
      // Cleanup runs in the same check, on the same pace: its rules wait on
      // time (an hour of quiet, days settled), which no event says. Once at
      // start too, so the last run is known after a restart.
      const check = settleQuiet.pipe(
        Effect.andThen(cleanup.rules.get),
        Effect.flatMap((rules) => cleanup.sweep("automatic", rules, asIs)),
      );
      const checkNow = yield* Poller.every(QUIET_CHECK, check);
      yield* quark.background(checkNow.pipe(logged("Code's hourly check didn't finish")));

      // Settles a stop cut short: each goes on from what its rows say.
      const [allThreads, allCopies] = yield* Effect.all([threads.all, copies.all]);
      const pendingCopies = new Set(allCopies.filter(isPending).map((row) => row.threadId));
      yield* Effect.forEach(
        allThreads.filter(
          (thread) =>
            thread.place._tag === "settled" &&
            (thread.repositories.some(isPending) || pendingCopies.has(thread.id)),
        ),
        (thread) => later(thread.id),
        { discard: true },
      );

      return Settling.of({
        // Every settle is an act on the thread: in its lane, so a message on
        // its way to the agent (`ThreadAgents.send`) arrives first or not at all.
        settle: (id) =>
          threads.lane(id)(
            Effect.gen(function* () {
              const thread = yield* threads.find(id);
              if (yield* working(thread)) return yield* new AgentWorking();
              const settled = yield* threads.settle(id, yield* Clock.currentTimeMillis, "byHand");
              if (settled === "gone") return yield* new ThreadNotFound();
              if (settled === "settled") yield* later(id);
            }),
          ),
        settleMerged: (id) =>
          threads.lane(id)(
            Effect.gen(function* () {
              // Its worktrees wait for a quiet agent all the same (`settleWorktrees`).
              const settled = yield* threads.settle(id, yield* Clock.currentTimeMillis, "merged");
              if (settled === "settled") yield* later(id);
            }),
          ),
        unsettle: Effect.fn(function* (id) {
          // A removal under way ends first, so what it removed is known.
          yield* FiberMap.remove(settles, id);
          // Taken back while its Undo is offered, it goes back where it was.
          const now = yield* Clock.currentTimeMillis;
          if ((yield* threads.unsettle(id, now - SETTLE_UNDO_MS, now)) === "gone")
            return yield* new ThreadNotFound();
          // Moved back by hand: its seven quiet days start again.
          yield* threads.touched({ thread: id }, yield* Clock.currentTimeMillis);
          const thread = yield* threads.find(id);
          // Listed by Matter again, as an unsettled thread's agent is.
          yield* agents.open(thread);
          for (const membership of thread.repositories)
            if (membership.worktree._tag === "removed") yield* setups.start(thread.id, membership);
        }),
        pausing: (id, work) =>
          FiberMap.remove(settles, id).pipe(
            Effect.andThen(work),
            Effect.ensuring(
              threads.find(id).pipe(
                Effect.flatMap((thread) =>
                  Effect.flatMap(pending(thread), (left) => (left ? later(id) : Effect.void)),
                ),
                Effect.ignore,
              ),
            ),
          ),
      });
    }),
  );
}
