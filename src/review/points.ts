// A thread's checkpoints, bound to Code's threads. The refs in each clone
// (`refs/code/checkpoints/<thread>/<n>`) are the whole history: nothing in
// `store.db` says a point again, so nothing can disagree with a ref. What is
// kept beside them is the points that couldn't be taken (`missed_points`).
//
// A turn starts when Matter lists its agent running and ends when it lists
// it at rest (`Agents.statuses`): a point of the person's edits as it starts,
// when there are some, and a point as it ends, over the thread's worktrees
// that are there. The journal is read once as a turn ends, for the turn's id
// a fork starts from, which Matter's list doesn't name.
import type { AgentStatus } from "@matter/sdk";
import { Agents, type QuarkState, State } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  type CheckpointFailure,
  Checkpoints,
  type Point,
} from "../domain/checkpoints/checkpoints.ts";
import type { GitFailure } from "../domain/git/failures.ts";
import type { GitInputInvalid, Worktree } from "../domain/thread.ts";
import { failureAt } from "../failure.ts";
import { logged } from "../jobs.ts";
import { Repositories } from "../repositories/repositories.ts";
import type { StoreFailed } from "../stored/failures.ts";
import type { ThreadId } from "../stored/ids.ts";
import { Paths } from "../stored/paths.ts";
import { Failure } from "../stored/repositories.ts";
import type { Edge } from "../stored/review.ts";
import { rowJson, Store } from "../stored/store.ts";
import type { Membership, Thread } from "../stored/threads.ts";
import { ThreadAgents } from "../threads/agents.ts";
import { Threads } from "../threads/threads.ts";
import { worktreeOf } from "../threads/worktree.ts";
import { reviewService, type Turn } from "./service.ts";
import { messagesOf } from "./turn-messages.ts";

/** A membership whose worktree its row says is there, as the domain works on it. */
export interface Present {
  readonly membership: Membership;
  readonly worktree: Worktree;
}

/** The turns that started and ended between Matter's list before and now:
 * running to at rest ends one, at rest to running starts one. An agent first
 * seen running started its turn before Code heard: only its end is taken. */
export function edgesOf(
  before: ReadonlyMap<string, boolean>,
  statuses: ReadonlyMap<string, AgentStatus>,
): readonly [ReadonlyMap<string, boolean>, readonly { key: string; edge: Edge }[]] {
  const running = new Map([...statuses].map(([key, status]) => [key, status.running]));
  const edges = [...running].flatMap(([key, now]): { key: string; edge: Edge }[] => {
    const was = before.get(key);
    if (was === false && now) return [{ key, edge: "start" }];
    if (was === true && !now) return [{ key, edge: "end" }];
    return [];
  });
  return [running, edges];
}

const failureJson = rowJson(Failure);

/** The clones a thread's points are in: each it made a worktree in. A
 * worktree never made took no point, and its clone may not be there yet. */
export const clonesOf = (thread: Thread) =>
  Effect.map(Paths, (paths) =>
    thread.repositories
      .filter((membership) => membership.worktree._tag !== "planned")
      .map(({ repositoryId }) => ({ repositoryId, clone: paths.clone(repositoryId) })),
  );

/** How many points the thread keeps, its worktrees there or not. */
export const pointsKept = Effect.fn("pointsKept")(function* (thread: Thread) {
  const points = yield* (yield* Checkpoints).timeline(thread.id, yield* clonesOf(thread));
  return points.length;
});

/** Drops the thread's checkpoints: its refs in every clone it made a
 * worktree in. No table's cascade reaches a ref, so whoever deletes a thread
 * calls this first, while its memberships still say where, and after its
 * agent is gone, so no turn ends into refs nobody will clear. */
export const forgetPoints = Effect.fn("forgetPoints")(function* (thread: Thread) {
  yield* (yield* Checkpoints).forget(thread.id, yield* clonesOf(thread));
});

/** A thread's turns, oldest first, from one read of its points and journal. */
export const turnsOf = (
  timeline: readonly Point[],
  messages: ReadonlyMap<string, string>,
  missed: readonly Turn[],
) => {
  const taken = timeline.flatMap((point): Turn[] =>
    point.kind.kind === "turn" &&
    (messages.size === 0 || point.kind.turn === undefined || messages.has(point.kind.turn))
      ? [
          {
            _tag: "taken",
            point: point.n,
            at: point.at,
            ...(point.kind.turn !== undefined && messages.has(point.kind.turn)
              ? { prompt: messages.get(point.kind.turn) }
              : {}),
          },
        ]
      : [],
  );
  // A point's time is Git's, to the second: one missed within that second came first.
  const at = (turn: Turn) =>
    turn._tag === "taken" ? turn.at : Math.floor(turn.failure.at / 1000) * 1000;
  return [...missed, ...taken].sort((a, b) => at(a) - at(b));
};

export class Points extends Context.Service<
  Points,
  {
    readonly checked: QuarkState<typeof reviewService.checked>;
    /** Moves the thread's `checked`, so the review panel reads it again:
     * Git changed its worktrees outside a turn (a commit, a push). */
    readonly readAgain: (thread: ThreadId) => Effect.Effect<void>;
    /** The thread's worktrees that are there, from its stored memberships. */
    readonly present: (thread: Thread) => Effect.Effect<readonly Present[]>;
    /** The thread's turns, oldest first: each point taken at a turn's end,
     * and each point that couldn't be taken. */
    readonly turns: (
      thread: Thread,
    ) => Effect.Effect<readonly Turn[], GitFailure | GitInputInvalid | StoreFailed>;
    /** The turns whose point could not be taken, oldest first. */
    readonly missed: (thread: ThreadId) => Effect.Effect<readonly Turn[], StoreFailed>;
  }
>()("@matter/code/Points") {
  static readonly layer = Layer.effect(
    Points,
    Effect.gen(function* () {
      const checkpoints = yield* Checkpoints;
      const paths = yield* Paths;
      const store = yield* Store;
      const threads = yield* Threads;
      const repositories = yield* Repositories;
      const agents = yield* Agents;
      const threadAgents = yield* ThreadAgents;
      const checked = yield* State.memory(reviewService.checked, {});
      // A thread deleted meanwhile keeps nothing.
      const insertMissed = store.prepare<[string, number, Edge, string, string]>(
        `INSERT INTO missed_points (thread_id, at, edge, failure)
         SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM threads WHERE id = ?)`,
      );
      const selectMissed = store.prepare<[string], { edge: Edge; failure: string }>(
        "SELECT edge, failure FROM missed_points WHERE thread_id = ? ORDER BY at",
      );

      const present = (thread: Thread) =>
        Effect.map(repositories.state.get, (all) =>
          thread.repositories.flatMap((membership): Present[] => {
            const repository = all.find((each) => each.id === membership.repositoryId);
            const { worktree } = membership;
            return worktree._tag === "present" && repository !== undefined
              ? [
                  {
                    membership,
                    worktree: worktreeOf(paths, thread, { ...membership, worktree }, repository),
                  },
                ]
              : [];
          }),
        );

      const missedOf = (thread: ThreadId) =>
        store.read((db) =>
          db.all(selectMissed, thread).map(
            (row): Turn => ({
              _tag: "missed",
              edge: row.edge,
              failure: failureJson.decode(row.failure),
            }),
          ),
        );

      const checks = (thread: ThreadId) =>
        checked.change((draft) => {
          draft[thread] = (draft[thread] ?? 0) + 1;
        });

      /** A point that couldn't be taken, kept. */
      const missed = (thread: ThreadId, edge: Edge, failure: CheckpointFailure) =>
        Effect.flatMap(Clock.currentTimeMillis, (at) =>
          store.write((db) =>
            db.run(
              insertMissed,
              thread,
              at,
              edge,
              failureJson.encode(failureAt(failure, at)),
              thread,
            ),
          ),
        );

      /** Matter's id of the agent's last ended turn, read once from its
       * journal: none when it can't be read, and then no Edit from here
       * starts at that point. Matter's list of agents names no turn, so this
       * read stands in for it. */
      const lastTurn = (thread: Thread) =>
        threadAgents
          .use(thread, (agent) => Stream.runHead(agent.changes))
          .pipe(
            Effect.map((journal) =>
              Option.isSome(journal)
                ? journal.value.value.entries.findLast((entry) => entry.kind === "turn")?.id
                : undefined,
            ),
            Effect.catch(() => Effect.succeed(undefined)),
          );

      const pointOf = (thread: Thread, key: string, edge: Edge) =>
        Effect.gen(function* () {
          const worktrees = (yield* present(thread)).map((each) => each.worktree);
          if (worktrees.length === 0) return;
          const taken =
            edge === "start"
              ? checkpoints.turnStarts(thread.id, worktrees)
              : Effect.flatMap(lastTurn(thread), (turn) =>
                  checkpoints.take(thread.id, worktrees, {
                    kind: "turn",
                    agent: key,
                    ...(turn === undefined ? {} : { turn }),
                  }),
                );
          yield* Effect.catch(taken, (failure) => missed(thread.id, edge, failure));
        });

      const pointAt = (key: string, edge: Edge) =>
        Effect.gen(function* () {
          // From the rows, not the windows' copy, which holds only the last settled.
          const thread = yield* threads.findByAgentKey(key);
          if (thread !== undefined)
            yield* pointOf(thread, key, edge).pipe(Effect.ensuring(checks(thread.id)));
        }).pipe(logged("A thread's checkpoint wasn't kept"));

      // One agent's turns in order, each agent's apart from the others'.
      yield* agents.statuses.pipe(
        Stream.mapAccum(() => new Map<string, boolean>() as ReadonlyMap<string, boolean>, edgesOf),
        Stream.groupByKey(({ key }) => key),
        Stream.mapEffect(
          ([, edges]) => Stream.runForEach(edges, ({ key, edge }) => pointAt(key, edge)),
          { concurrency: "unbounded" },
        ),
        Stream.runDrain,
        Effect.forkScoped,
      );

      const turns = Effect.fn("Points.turns")(function* (thread: Thread) {
        const clones = yield* clonesOf(thread).pipe(Effect.provideService(Paths, paths));
        const [timeline, rows] = yield* Effect.all([
          checkpoints.timeline(thread.id, clones),
          missedOf(thread.id),
        ]);
        const messages = yield* messagesOf(thread).pipe(
          Effect.provideService(ThreadAgents, threadAgents),
        );
        return turnsOf(timeline, messages, rows);
      });

      return Points.of({
        checked,
        readAgain: checks,
        present,
        missed: missedOf,
        turns,
      });
    }),
  );
}
