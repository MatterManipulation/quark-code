// Edit from here: a thread's conversation goes back to the end of a turn, as
// a fork of its agent that Code starts, and with the files too, its worktrees
// go back to the point taken as that turn ended. The fork comes first and is
// deleted again unless the thread moves to it; the thread moves only once
// the files are back, and keeps the agent it had among its earlier ones.
import type { Confirmation } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { Guard } from "../allowed.ts";
import { Checkpoints } from "../domain/checkpoints/checkpoints.ts";
import { type RestoreReview, Restores } from "../domain/checkpoints/restore.ts";
import { logged } from "../jobs.ts";
import type { Thread } from "../stored/threads.ts";
import { Acts, type Reviewed } from "../threads/acts.ts";
import { type HeldAgent, ThreadAgents } from "../threads/agents.ts";
import { ThreadChanged } from "../threads/service.ts";
import { Threads } from "../threads/threads.ts";
import { clonesOf, Points } from "./points.ts";
import { atRest, pointWords, restoreCard } from "./restoring.ts";
import { ConversationMoved, TurnNotForkable } from "./service.ts";

/** Matter's card for Continue after a turn: the thread and the turn it goes
 * back to (its number in the title, its prompt as a row), what goes (the
 * later turns, and with `files` the files as the restore card lists them),
 * and what is kept. */
export function editCard(
  title: string,
  turn: { readonly name: string; readonly rows: readonly { label: string; value: string }[] },
  later: number,
  files: RestoreReview | null,
): Confirmation {
  const restore = files === null ? null : restoreCard({ kind: "thread", point: 1 }, files);
  const goes =
    later === 0 ? "nothing after it" : later === 1 ? "1 later turn" : `${later} later turns`;
  return {
    title: `Continue ${title} after ${turn.name}?`,
    summary:
      files === null
        ? "The conversation goes back to the end of that turn; the files stay as they are."
        : "The conversation and the files go back to the end of that turn. Code keeps a checkpoint of the files first.",
    rows: [...turn.rows, { label: "Goes back over", value: goes }, ...(restore?.rows ?? [])],
    ...(restore?.details === undefined ? {} : { details: restore.details }),
    confirmLabel: "Go back",
    danger: true,
  };
}

/** The journal's latest message or turn, as the card was shown it: a turn
 * that ends, starts, or a message that arrives after the card moves it. */
const latestSaid = (agent: Pick<HeldAgent, "changes">) =>
  Effect.map(Stream.runHead(agent.changes), (head) => {
    if (Option.isNone(head)) return null;
    const last = head.value.value.entries.findLast(
      (entry) =>
        entry.kind === "message" ||
        ((entry.kind === "start" || entry.kind === "turn") && entry.agent === undefined),
    );
    return last === undefined ? null : `${last.kind}:${last.id}`;
  });

/** A new key for the thread's next agent: its id and a few random letters. */
const nextKey = (thread: Thread) => `${thread.id}-${crypto.randomUUID().slice(0, 8)}`;

/** Edit from here, as one confirmed act (`Acts.confirmed`): the card from
 * the thread as it is, and in the thread's lane, the thread still as shown,
 * the fork, the files put back, then the thread moved to the fork. */
export const editedFrom = Effect.fn("editedFrom")(function* (
  thread: Thread,
  point: number,
  files: boolean,
  /** An agent's allowed action, read last before the fork and last before
   * a file is written. */
  guard: Guard,
) {
  const points = yield* Points;
  const restores = yield* Restores;
  const threads = yield* Threads;
  const agents = yield* ThreadAgents;
  const acts = yield* Acts;
  const target = { kind: "thread", point } as const;
  /** The worktrees there, as the card was shown them. */
  const worktreesOf = (shown: Reviewed) =>
    shown.worktrees.flatMap(({ looked }) => (looked === null ? [] : [looked.worktree]));
  yield* acts.confirmed(
    thread,
    "worktrees",
    (shown) =>
      Effect.gen(function* () {
        yield* atRest(shown.thread);
        const timeline = yield* (yield* Checkpoints).timeline(
          thread.id,
          yield* clonesOf(shown.thread),
        );
        const kind = timeline.find((each) => each.n === point)?.kind;
        if (kind?.kind !== "turn" || kind.turn === undefined) return yield* new TurnNotForkable();
        const review = files ? yield* restores.review(thread.id, worktreesOf(shown), target) : null;
        const said = yield* agents.use(shown.thread, latestSaid);
        const later = timeline.filter((each) => each.n > point && each.kind.kind === "turn").length;
        const card = editCard(
          shown.thread.title,
          yield* pointWords(shown.thread, point),
          later,
          review,
        );
        return { card, plan: { turn: kind.turn, review, said } };
      }),
    (shown, { turn, review, said }, still) =>
      Effect.gen(function* () {
        yield* atRest(shown.thread);
        const key = nextKey(shown.thread);
        yield* agents.use(shown.thread, (agent) =>
          Effect.gen(function* () {
            // A turn or a message since the card would be gone past unseen.
            if ((yield* latestSaid(agent)) !== said) return yield* new ConversationMoved();
            // The fork lives until the thread has moved to it: any other end,
            // a stop included, deletes it. The act starts here.
            yield* Effect.acquireRelease(guard(agent.fork({ turn, key })), (fork, exit) =>
              Exit.isSuccess(exit)
                ? Effect.void
                : logged("A fork Edit from here didn't keep wasn't deleted")(fork.delete()),
            );
            // Files already as the point holds them have nothing to go back:
            // the thread was still as shown, so none changed since.
            if (review !== null && review.repositories.length > 0)
              // Checked again after the point is taken, before a file is
              // written: no turn began and the worktrees didn't move.
              yield* restores.restore(
                thread.id,
                worktreesOf(shown),
                target,
                review.revision,
                Effect.andThen(
                  Effect.andThen(
                    atRest(shown.thread).pipe(Effect.provideService(ThreadAgents, agents)),
                    still,
                  ),
                  guard(Effect.void),
                ),
              );
            const at = yield* Clock.currentTimeMillis;
            if ((yield* threads.relife(thread.id, shown.thread.agentKey, key, at)) === "changed")
              return yield* new ThreadChanged();
          }).pipe(Effect.scoped),
        );
      }),
  );
  yield* agents.open(yield* threads.find(thread.id));
  yield* points.readAgain(thread.id);
});
