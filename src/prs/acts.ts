// The acts on a pull request itself beyond its merge, for the window and
// agents alike, by its reference alone so the Pull requests page acts the
// same way: ready and draft, close and reopen, auto-merge off, an update of
// its branch, a revert, its branch deleted, a fork's workflows let run. Each
// checks, as T3's `runAction` does, that the host can and the viewer may,
// the viewer's standing read now in its turn; refuses where the pull
// request's state doesn't take it; sends through the caller's guard; answers
// once the host took it; and reads it again after, in the background.
import * as Effect from "effect/Effect";
import type { Guard } from "../allowed.ts";
import type { Hosts } from "../domain/hosts/hosts.ts";
import { ACTION_STATES, type PrDetail, type StandingRead } from "../domain/prs/detail.ts";
import { headNamed } from "../domain/prs/diff.ts";
import { checkedHead, githubOnly, PrBaseMoved, PrHeadMoved } from "../domain/prs/failures.ts";
import type { PrLane } from "../domain/prs/lane.ts";
import type { MergeMethod, PrRef, PrStatus, ReadHead } from "../domain/prs/model.ts";
import type { GitActs } from "../git/acts.ts";
import { PrNotOpen } from "../git/service.ts";

const TAKES = ACTION_STATES;

export const prActs = <E>(deps: {
  readonly acts: GitActs;
  readonly hosts: Hosts["Service"];
  readonly prLane: PrLane["Service"];
  /** Its detail as the lane holds it, read now: how many workflow runs wait. */
  readonly detailNow: (ref: PrRef) => Effect.Effect<PrDetail, E>;
}) => {
  const { acts, hosts, prLane, detailNow } = deps;

  /** Its state as the host says it now, refused where `action` doesn't fit
   * it (`takes`); approving workflows reads how many wait. */
  const fits = Effect.fn("PrActs.fits")(function* (ref: PrRef, action: keyof typeof TAKES) {
    if (action === "approve-workflows") return yield* acts.untaken(action, yield* detailNow(ref));
    yield* acts.untaken(action, yield* prLane.refresh(ref, "paced"));
  });

  /** Ready for review, back to a draft, closed (declined on Bitbucket),
   * reopened, or auto-merge turned off. */
  const simple = Effect.fn("PrActs.simple")(function* (
    ref: PrRef,
    action: "ready" | "draft" | "close" | "reopen" | "disable-auto-merge",
    guard: Guard,
  ) {
    yield* acts.permit(ref, action);
    yield* fits(ref, action);
    yield* guard(hosts.act(ref, { action }));
    yield* acts.reread(ref);
  });

  /** Brings the base into its branch by `method`, while its head is `head`,
   * as read. */
  const updateBranch = Effect.fn("PrActs.updateBranch")(function* (
    ref: PrRef,
    head: ReadHead,
    method: "merge" | "rebase",
    guard: Guard,
  ) {
    yield* acts.permit(ref, "update-branch", { update: method });
    yield* fits(ref, "update-branch");
    yield* checkedHead(guard(hosts.act(ref, { action: "update-branch", reviewed: head, method })));
    yield* acts.reread(ref);
  });

  /** Deletes a closed or merged pull request's branch, while it is at `head`
   * and, where a card showed them, still that branch of that repository. */
  const deleteBranch = Effect.fn("PrActs.deleteBranch")(function* (
    ref: PrRef,
    head: ReadHead,
    shown: { readonly branch: string; readonly repository: string } | null,
    guard: Guard,
    /** Its card's act checked it may, on its own read just before. */
    checked = false,
  ) {
    if (!checked) {
      yield* acts.permit(ref, "delete-branch");
      yield* fits(ref, "delete-branch");
    }
    yield* checkedHead(guard(hosts.act(ref, { action: "delete-branch", reviewed: head, shown })));
    yield* acts.reread(ref);
  });

  /** Lets the fork's workflow runs on `head` that `runs` names run, those
   * that still wait (null: each that waits now); answers those it skipped. */
  const approveWorkflows = Effect.fn("PrActs.approveWorkflows")(function* (
    ref: PrRef,
    head: ReadHead,
    runs: readonly number[] | null,
    guard: Guard,
    /** Its card's act checked it may, on its own read just before. */
    checked = false,
  ) {
    const github = yield* githubOnly(ref, "approve-workflows");
    if (!checked) {
      yield* acts.permit(ref, "approve-workflows");
      yield* fits(ref, "approve-workflows");
    }
    const done = yield* checkedHead(guard(hosts.approveWorkflows(github, head, runs)));
    yield* acts.reread(ref);
    return done;
  });

  /** Opens a pull request that reverts this merged one, and answers it. */
  const revert = Effect.fn("PrActs.revert")(function* (ref: PrRef, guard: Guard) {
    yield* acts.permit(ref, "revert");
    const github = yield* githubOnly(ref, "revert");
    yield* fits(ref, "revert");
    const opened = yield* guard(hosts.revert(github));
    yield* acts.reread(ref);
    return opened;
  });

  /** Merges a pull request no thread holds at `head` (a thread's own goes
   * through its Git acts, which keep it merged and settle the thread);
   * `auto` merges it once its requirements are met (GitHub). */
  const merge = Effect.fn("PrActs.merge")(function* (
    ref: PrRef,
    options: {
      readonly head: string;
      /** The base the card showed; null where the caller showed none (the
       * window's page, whose button names the pull request as read now),
       * which binds the base read here. */
      readonly base: string | null;
      /** Whether the card showed its base's merge queue; null as for `base`. */
      readonly queue: boolean | null;
      readonly method: MergeMethod;
      readonly auto: boolean;
      readonly dropAgentCredits: boolean;
    },
    guard: Guard,
    /** What its card's act read and checked just before: no reads of its own then. */
    read?: {
      readonly pull: Pick<PrStatus, "head" | "base" | "state">;
      readonly standing: StandingRead;
    },
  ) {
    const standing =
      read?.standing ??
      (yield* acts.permitRead(ref, options.auto ? "enable-auto-merge" : "merge", {
        merge: options.method,
      }));
    const status = read?.pull ?? (yield* prLane.refresh(ref, "now"));
    if (status.state !== "open" && status.state !== "draft") return yield* new PrNotOpen();
    yield* acts.untaken(options.auto ? "enable-auto-merge" : "merge", status);
    const head = headNamed(status.head, options.head);
    if (head === null) return yield* new PrHeadMoved();
    if (options.base !== null && options.base !== status.base) return yield* new PrBaseMoved();
    const done = yield* acts.mergeOnHost(
      ref,
      {
        reviewed: head,
        base: options.base ?? status.base,
        queue: options.queue ?? standing.pull?.mergeQueue === true,
        method: options.method,
        dropAgentCredits: options.dropAgentCredits,
        auto: options.auto,
      },
      guard,
    );
    yield* acts.reread(ref);
    return done;
  });

  /** Whether `action` would be taken now, without taking it: what an agent's
   * card is checked against before it asks the person. */
  const check = Effect.fn("PrActs.check")(function* (
    ref: PrRef,
    action: keyof typeof TAKES | "enable-auto-merge",
    method?: MergeMethod,
  ) {
    const read = yield* acts.permitRead(
      ref,
      action,
      method === undefined ? undefined : { merge: method },
    );
    yield* fits(ref, action);
    return read;
  });

  return { simple, updateBranch, deleteBranch, approveWorkflows, revert, merge, check };
};

export type PrActs = ReturnType<typeof prActs>;
