// Code's one way to hand a pull request's work to an agent: to the window's
// thread, or from the page to the thread on the pull request's head branch,
// or a new one made there. The PR tab's acts (`handlers.ts`) and a review
// guide's questions (`guides/guides.ts`) hand off through it.
import { State } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { PrDetail } from "../domain/prs/detail.ts";
import type { PrRef } from "../domain/prs/model.ts";
import type { BranchOn } from "../domain/worktrees/worktrees.ts";
import { Repositories } from "../repositories/repositories.ts";
import { StoreFailed } from "../stored/failures.ts";
import type { ThreadId } from "../stored/ids.ts";
import { ThreadAgents } from "../threads/agents.ts";
import { Starts } from "../threads/starts.ts";
import { Threads } from "../threads/threads.ts";
import type { HandOff } from "./fix.ts";
import { repositoryOf } from "./named.ts";
import { PullRequests } from "./prs.ts";
import { PrFromFork, prService, ThreadNotStarted } from "./service.ts";

const make = Effect.gen(function* () {
  const threads = yield* Threads;
  const pulls = yield* PullRequests;
  const repositories = yield* Repositories;
  const starts = yield* Starts;
  const agents = yield* ThreadAgents;
  /** The hand-offs sent this run, by their keys: the window's sent marks. */
  const handedOff = yield* State.memory(prService.handedOff, []);

  /** How many hand-offs the window remembers as sent, the oldest let go first. */
  const HANDED_OFF = 500;
  /** Tells the thread's agent `handOff`, once by its key: Code's one way to
   * message it, in the thread's lane after any act that holds it. */
  const handOver = Effect.fn("PullRequests.handOver")(function* (
    threadId: ThreadId,
    handOff: HandOff,
  ) {
    if ((yield* handedOff.get).includes(handOff.key)) return;
    yield* agents.send(threadId, (_thread, agent) =>
      agent.tell({
        id: handOff.id,
        text: handOff.words,
        context: [{ kind: "text", ...handOff.context }],
      }),
    );
    yield* handedOff.change((sent) => {
      sent.push(handOff.key);
      if (sent.length > HANDED_OFF) sent.splice(0, sent.length - HANDED_OFF);
    });
  });

  /** Hands `handOff` on: to the window's thread; from the page, to the
   * thread whose worktree is on the pull request's head branch, or to a
   * new thread made there, the hand-off its first message. A fork's head
   * can't be pushed to: what pushes is refused for it; Explain reads it on
   * a branch of Code's (GitHub's `refs/pull/<n>/head`). */
  const handTo = Effect.fn("PullRequests.handTo")(function* (
    at: { readonly threadId?: ThreadId },
    ref: PrRef,
    detail: PrDetail,
    handOff: HandOff,
    pushes: boolean,
  ) {
    if (at.threadId !== undefined) {
      yield* handOver(at.threadId, handOff);
      return { threadId: at.threadId, started: false };
    }
    const fork = detail.fork !== null;
    if (fork && pushes) return yield* new PrFromFork();
    const repository = yield* repositoryOf(repositories, ref);
    if (!fork) {
      const holder = (yield* threads.state.get).find((thread) =>
        thread.repositories.some(
          (member) =>
            member.repositoryId === repository.id &&
            member.worktree._tag !== "planned" &&
            member.worktree.branch === detail.headBranch,
        ),
      );
      if (holder !== undefined) {
        yield* handOver(holder.id, handOff);
        return { threadId: holder.id, started: false };
      }
    }
    const on: BranchOn = fork
      ? {
          branch: `code/pr-${ref.number}`,
          ref: `refs/code/pull/${ref.number}`,
          fetch: `+refs/pull/${ref.number}/head:refs/code/pull/${ref.number}`,
          exact: false,
        }
      : {
          branch: detail.headBranch,
          ref: `refs/remotes/origin/${detail.headBranch}`,
          fetch: null,
          exact: true,
        };
    const [row] = yield* starts
      .startWaiting({
        repositoryId: repository.id,
        message: {
          id: handOff.id,
          text: handOff.words,
          context: [{ kind: "text", ...handOff.context }],
        },
        on,
      })
      .pipe(
        Effect.mapError((failure) =>
          failure instanceof StoreFailed
            ? failure
            : new ThreadNotStarted({ reason: failure.message }),
        ),
      );
    if (row?._tag !== "started")
      return yield* new ThreadNotStarted({
        reason: row?._tag === "failed" ? row.failure.reason : "Code didn't say why.",
      });
    // The pull request is the new thread's own from the start, so its
    // setup keeps to the head branch on every attempt.
    if (!fork) {
      const started = (yield* threads.state.get).find((thread) => thread.id === row.threadId);
      const member = started?.repositories[0];
      if (member !== undefined) yield* pulls.keep(member.id, ref, detail.headBranch);
    }
    yield* handedOff.change((sent) => {
      sent.push(handOff.key);
      if (sent.length > HANDED_OFF) sent.splice(0, sent.length - HANDED_OFF);
    });
    return { threadId: row.threadId, started: true };
  });

  return { handedOff, handOver, handTo };
});

export class HandOffs extends Context.Service<HandOffs, Effect.Success<typeof make>>()(
  "@matter/code/HandOffs",
) {
  static readonly layer = Layer.effect(HandOffs, make);
}
