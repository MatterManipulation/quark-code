// The PR tab's reads and the acts on a pull request's words and people,
// served to the window (`service.ts`) and to agents (`tools-service.ts`)
// over the same acts. Each act checks, as T3's `runAction` does, that the
// host can and the viewer may, reading the viewer's standing now; then it
// writes, and the tab's reads are taken again in the background.
import { callLine, implement, Person, Quark, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { asIs, type Guard, whenAllowed } from "../allowed.ts";
import { Hosts } from "../domain/hosts/hosts.ts";
import { repoSlug } from "../domain/hosts/repo.ts";
import type { PrAct } from "../domain/prs/detail.ts";
import {
  canEditChangeRequest,
  canEditMaintainerEdits,
  capabilitiesOf,
  type PrActivity,
  type PrDetail,
  type PrReactionContent,
  type PrVerdict,
  type StandingRead,
} from "../domain/prs/detail.ts";
import { headNamed, type PrReviewComment, sameHead } from "../domain/prs/diff.ts";
import {
  githubOnly,
  PrChanged,
  PrHeadMoved,
  PrHostCannot,
  PrNotAllowed,
} from "../domain/prs/failures.ts";
import {
  type DetailRead,
  MERGED_GAP,
  type Part,
  PrLane,
  READ_GAP,
  samePart,
} from "../domain/prs/lane.ts";
import {
  isGitHub,
  type MergeMethod,
  type PrRef,
  prKey,
  prPage,
  type ReadHead,
} from "../domain/prs/model.ts";
import { failureAt } from "../failure.ts";
import type { At, GitActs } from "../git/acts.ts";
import { limitWaits } from "../git/limits.ts";
import { PrMethodNotAllowed } from "../git/service.ts";
import { Repositories } from "../repositories/repositories.ts";
import type { MembershipId, ThreadId } from "../stored/ids.ts";
import { type KeptPr, onBranch } from "../stored/prs.ts";
import { MembershipNotFound } from "../threads/service.ts";
import { Threads } from "../threads/threads.ts";
import { attachThreads, threadForDescription } from "../threads/tool-thread.ts";
import {
  type AutoMergeFacts,
  autoMergeCard,
  autoMergeFacts,
  branchCard,
  branchFacts,
  type GivenReview,
  maintainerCard,
  maintainerFacts,
  marksCard,
  marksFacts,
  type PullRead,
  reviewCard,
  reviewFacts,
  workflowCard,
  workflowFacts,
} from "./act-cards.ts";
import { prActs } from "./acts.ts";
import { stillAsShown } from "./card-facts.ts";
import { agentPage, COMMIT_DIFF_GAP, codeActs, cursorOf, VIEWED_GAP } from "./code.ts";
import { type Finding, failingChecks, gatherFindings } from "./findings.ts";
import {
  explainHandOff,
  fixFindingHandOff,
  fixFindingsHandOff,
  resolveConflictsHandOff,
} from "./fix.ts";
import { HandOffs } from "./hand-offs.ts";
import { type PrNamed, prOfUrl, refusedForAgents } from "./name.ts";
import { ofCode, prNamer } from "./named.ts";
import { PullRequests } from "./prs.ts";
import { namedReviewers } from "./reviewers.ts";
import {
  type PrAt,
  PrCommentNotFound,
  PrCommitNotInPr,
  PrFileNotInDiff,
  PrFromFork,
  PrLabelsUnknown,
  PrMaintainerEditsNotAllowed,
  PrNoWorkflowsWaiting,
  PrReviewEmpty,
  type PrShown,
  PrVerdictNotAllowed,
  prService,
} from "./service.ts";
import { liveOf, PrStatuses } from "./statuses.ts";
import {
  CARD_COMMENTS,
  CARD_TEXT,
  PrCommentFields,
  PrEditEmpty,
  PrMarksTooLarge,
  PrReviewTooLarge,
  prToolsService,
} from "./tools-service.ts";
import { viewedMarkStore } from "./viewed-marks.ts";

type Location = { readonly _tag: "page"; readonly ref: PrRef } | ({ readonly _tag: "thread" } & At);

/** The window sends flat fields. Resolve their shape at the service boundary. */
const locate = ({
  threadId,
  membershipId,
  pr,
}: PrAt): Effect.Effect<Location, MembershipNotFound> =>
  threadId !== undefined && membershipId !== undefined && pr === undefined
    ? Effect.succeed({ _tag: "thread", threadId, membershipId })
    : pr !== undefined && threadId === undefined && membershipId === undefined
      ? Effect.succeed({ _tag: "page", ref: pr })
      : Effect.fail(new MembershipNotFound());

/** The pull request an act is on. */
interface On {
  readonly ref: PrRef;
}

/** A part as the window has it. */
const partOf = <A>(part: Part<A>) => ({
  value: part.held?.value ?? null,
  readAt: part.held?.readAt ?? null,
  failure: part.failure === null ? null : failureAt(part.failure.failure, part.failure.at),
});

const shownOf = (read: DetailRead): PrShown => ({
  ref: read.ref,
  page: prPage(read.ref),
  detail: partOf(read.detail),
  activity: partOf(read.activity),
  breakdown: partOf(read.breakdown),
});

/** A read not yet answered. */
const EMPTY_PART = { value: null, readAt: null, failure: null };

/** What a comment is, found in an activity: an edit and a reaction need its kind. */
const commentIn = (activity: PrActivity, id: string) => {
  const loose = activity.comments.find((each) => each.id === id);
  if (loose !== undefined) return { kind: loose.kind, canEdit: loose.canEdit } as const;
  for (const thread of activity.threads) {
    const said = thread.comments.find((each) => each.id === id);
    if (said !== undefined) return { kind: "review-comment" as const, canEdit: said.canEdit };
  }
  return undefined;
};

/** The card for an agent's change of who may push to a fork's branch. */

const codePoints = (text: string) => [...text].length;

/** Whether a review's card shows all of it: every line comment and every
 * word, none cut. */
const reviewFits = (summary: string, comments: GivenReview) =>
  comments.length <= CARD_COMMENTS &&
  codePoints(summary) <= CARD_TEXT &&
  comments.every((each) => codePoints(each.body) <= CARD_TEXT);

export const prHandlers = (acts: GitActs) =>
  Effect.gen(function* () {
    const threads = yield* Threads;
    const pulls = yield* PullRequests;
    const prLane = yield* PrLane;
    const statuses = yield* PrStatuses;
    const repositories = yield* Repositories;
    const hosts = yield* Hosts;
    const quark = yield* Quark;
    const runScope = yield* Effect.scope;
    const marks = yield* viewedMarkStore;
    const { handedOff, handTo } = yield* HandOffs;
    /** `ref`'s detail as the lane holds it for its pace, else read now. */
    const detailOf = (ref: PrRef, asked: "paced" | "now" = "paced") =>
      prLane
        .kept("detail", prKey(ref), ref.repo.host, hosts.detail(ref), asked, (detail) =>
          detail.state === "merged" || detail.state === "closed" ? MERGED_GAP : READ_GAP,
        )
        .pipe(Effect.map(({ value }) => value));
    /** The head read now that `given` names, else refused: the one a write
     * bound to the head then sends, whole. */
    const headNow = Effect.fn(function* (ref: PrRef, given: string) {
      const head = headNamed((yield* detailOf(ref, "now")).head, given);
      if (head === null) return yield* new PrHeadMoved();
      return head;
    });
    const activityOf = (ref: PrRef, asked: "paced" | "now") =>
      prLane
        .kept("activity", prKey(ref), ref.repo.host, hosts.activity(ref), asked, () => READ_GAP)
        .pipe(Effect.map(({ value }) => value));

    const knownDetail = (ref: PrRef) =>
      Effect.flatMap(prLane.lastKept<PrDetail>("detail", prKey(ref)), (held) =>
        held === undefined ? detailOf(ref, "now") : Effect.succeed(held.value),
      );

    const checked = Effect.fn(function* (
      ref: PrRef,
      act: PrAct,
      may: (detail: PrDetail) => boolean,
    ) {
      const standing = yield* acts.permit(ref, act);
      const detail = { ...(yield* knownDetail(ref)), viewer: standing };
      if (!may(detail)) return yield* new PrNotAllowed({ action: act });
      return { pr: { ref }, detail };
    });

    const code = codeActs({
      hosts,
      prLane,
      marks,
      runScope,
      detailOf,
      activityOf,
      support: acts.support,
      checked,
      reread: acts.reread,
    });

    /** The comment `id` names on the pull request: in the activity as held, else as read now. */
    const comment = Effect.fn(function* (ref: PrRef, id: string) {
      const held = commentIn(yield* activityOf(ref, "paced"), id);
      if (held !== undefined) return held;
      const now = commentIn(yield* activityOf(ref, "now"), id);
      if (now === undefined) return yield* new PrCommentNotFound();
      return now;
    });

    /** A review's head and lines as the agent gave them, checked: the head is
     * the host's now, and each line is on its diff. Only reads. */
    /** Line comments as given, placed where the host takes them. */
    const positioned = (given: GivenReview) =>
      given.map((comment) => {
        const position = (line: number) =>
          (comment.side ?? "right") === "right"
            ? { _tag: "added" as const, newLine: line }
            : { _tag: "deleted" as const, oldLine: line };
        return {
          path: comment.path,
          position: position(comment.line),
          ...(comment.startLine === undefined || comment.startLine === comment.line
            ? {}
            : { start: position(comment.startLine) }),
          body: comment.body,
        };
      });
    const reviewing = Effect.fn(function* (
      ref: PrRef,
      head: string,
      given: readonly {
        readonly path: string;
        readonly line: number;
        readonly side?: "right" | "left";
        readonly startLine?: number;
        readonly body: string;
      }[],
    ) {
      const detail = yield* detailOf(ref, "now");
      if (headNamed(detail.head, head) === null) return yield* new PrHeadMoved();
      const comments = positioned(given);
      // What the host or the viewer would refuse is refused before any card.
      if (comments.length > 0) {
        yield* acts.support(ref, "line-comment");
        if (comments.some((comment) => comment.start !== undefined))
          yield* acts.support(ref, "range-comment");
      }
      const { detail: checkedDetail } = yield* checked(
        ref,
        "review",
        (known) => known.viewer.permissions.comment || comments.length === 0,
      );
      if (
        !checkedDetail.capabilities.review.verdicts.includes("comment") ||
        !checkedDetail.viewer.permissions.verdicts.includes("comment")
      )
        return yield* new PrVerdictNotAllowed({ verdict: "comment" });
      yield* code.onLines(ref, detail.head, comments);
      return { detail, comments };
    });

    // Each act, for either door: `guard` asks the agent's allowed action once
    // more just before the host is asked.

    /** What a change of maintainers' edits is checked and shown with, from
     * GitHub's one standing read, read now: the viewer's say, and the pull
     * request's title, state and fork as that same answer has them. Never
     * the whole detail: nothing here needs its reviews or its fork's runs. */
    /** The pull request as one narrow read has it (`PullRead`): GitHub's
     * standing read alone, Bitbucket's own read of it beside its standing.
     * Before a card `standing` is `acts.permitRead`, which refuses what the
     * viewer may not; after the yes, `hosts.standing`, which only reads. */
    const narrowly = <E>(ref: PrRef, standing: Effect.Effect<StandingRead, E>) =>
      Effect.gen(function* () {
        const read = yield* standing;
        if (read.pull !== undefined)
          return { pull: read.pull, standing: read.standing } satisfies PullRead;
        const status = yield* hosts.read(ref);
        return {
          pull: {
            title: status.title,
            state: status.state,
            head: status.head,
            headBranch: "",
            base: status.base,
            fork: null,
            mergeQueue: false,
          },
          standing: read.standing,
        } satisfies PullRead;
      });
    /** A change of maintainers' edits' card facts, read now in GitHub's one
     * standing read (`maintainerFacts`). */
    const maintainerRead = <E>(ref: PrRef, standing: Effect.Effect<StandingRead, E>) =>
      Effect.gen(function* () {
        if (!isGitHub(ref)) return yield* new PrMaintainerEditsNotAllowed();
        const narrow = yield* narrowly(ref, standing);
        return { facts: maintainerFacts(narrow), standing: narrow.standing };
      });
    /** Its facts where it may be changed now, else refused: the check before a card. */
    const maintainerEligible = Effect.fn(function* (ref: PrRef) {
      const { facts, standing } = yield* maintainerRead(ref, acts.permitRead(ref, "edit"));
      const may = canEditMaintainerEdits({
        state: facts.decide.state,
        capabilities: capabilitiesOf(ref.repo.host),
        viewer: standing,
        fork: facts.decide.fork,
      });
      if (!may) return yield* new PrMaintainerEditsNotAllowed();
      return facts;
    });
    const edit = Effect.fn(function* (
      input: On & {
        readonly title?: string;
        readonly body?: string;
        readonly maintainerEdits?: boolean;
        /** The caller read and checked the maintainers' facts just now. */
        readonly factsRead?: true;
      },
      guard: Guard,
    ) {
      const words = input.title !== undefined || input.body !== undefined;
      // Maintainers' edits alone need no more than their own facts.
      if (input.maintainerEdits !== undefined && !words) {
        if (input.factsRead !== true) yield* maintainerEligible(input.ref);
      } else {
        const { detail } = yield* checked(
          input.ref,
          "edit",
          (detail) => !words || canEditChangeRequest(detail),
        );
        if (input.maintainerEdits !== undefined && !canEditMaintainerEdits(detail))
          return yield* new PrMaintainerEditsNotAllowed();
      }
      const pr = { ref: input.ref };
      yield* guard(
        hosts.edit(pr.ref, {
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.body === undefined ? {} : { body: input.body }),
          ...(input.maintainerEdits === undefined
            ? {}
            : { maintainerEdits: input.maintainerEdits }),
        }),
      );
      yield* acts.reread(pr.ref, ["detail"], input.title !== undefined);
    });
    const commentOn = Effect.fn(function* (input: On & { readonly body: string }, guard: Guard) {
      const { pr } = yield* checked(
        input.ref,
        "comment",
        (detail) => detail.viewer.permissions.comment,
      );
      const id = yield* guard(hosts.comment(pr.ref, input.body));
      yield* acts.reread(pr.ref, ["detail", "activity"]);
      return id;
    });
    const editComment = Effect.fn(function* (
      input: On & { readonly commentId: string; readonly body: string },
      guard: Guard,
    ) {
      const { pr } = yield* checked(input.ref, "edit-comment", () => true);
      const found = yield* comment(pr.ref, input.commentId);
      if (found.kind === "review" || !found.canEdit)
        return yield* new PrNotAllowed({ action: "edit-comment" });
      yield* guard(
        hosts.editComment(pr.ref, { id: input.commentId, kind: found.kind }, input.body),
      );
      yield* acts.reread(pr.ref, ["activity"]);
    });
    const react = Effect.fn(function* (
      input: On & {
        readonly commentId: string;
        readonly content: PrReactionContent;
        readonly on: boolean;
      },
      guard: Guard,
    ) {
      const { pr } = yield* checked(input.ref, "react", () => true);
      const ref = yield* githubOnly(pr.ref, "react");
      yield* comment(ref, input.commentId);
      yield* guard(hosts.react(ref, input.commentId, input.content, input.on));
      yield* acts.reread(ref, ["activity"]);
    });
    const resolve = Effect.fn(function* (
      input: On & { readonly conversationId: string; readonly resolved: boolean },
      guard: Guard,
    ) {
      const { pr } = yield* checked(
        input.ref,
        "resolve",
        (detail) => detail.viewer.permissions.resolve,
      );
      const activity = yield* activityOf(pr.ref, "paced");
      const known =
        activity.threads.some((each) => each.id === input.conversationId) ||
        (yield* activityOf(pr.ref, "now")).threads.some((each) => each.id === input.conversationId);
      if (!known) return yield* new PrCommentNotFound();
      yield* guard(hosts.resolve(pr.ref, input.conversationId, input.resolved));
      yield* acts.reread(pr.ref, ["activity"]);
    });
    // Who can be asked, and the repository's labels: kept on the lane for its
    // minute, as the detail is, and taken again after a write to them. A
    // search past the first hundred goes to the host as typed.
    const reviewerCandidates = Effect.fn(function* (input: On & { readonly search?: string }) {
      yield* acts.support(input.ref, "request-reviewers");
      if (input.search?.trim()) return yield* hosts.reviewerCandidates(input.ref, input.search);
      return (yield* prLane.kept(
        "reviewers",
        prKey(input.ref),
        input.ref.repo.host,
        hosts.reviewerCandidates(input.ref),
        "paced",
        () => READ_GAP,
      )).value;
    });
    const requestReviewers = Effect.fn(function* (
      input: On & {
        readonly reviewers: readonly { readonly id: string; readonly kind: "user" | "team" }[];
        readonly requested: boolean;
      },
      guard: Guard,
    ) {
      const { pr } = yield* checked(
        input.ref,
        "request-reviewers",
        (detail) => detail.viewer.permissions.requestReviewers,
      );
      yield* guard(hosts.requestReviewers(pr.ref, input.reviewers, input.requested));
      yield* prLane.written(pr.ref, ["reviewers"]);
      yield* acts.reread(pr.ref, ["detail"]);
    });
    const labelCandidates = Effect.fn(function* (input: On) {
      yield* acts.support(input.ref, "labels");
      const detail = yield* knownDetail(input.ref);
      const ref = yield* githubOnly(input.ref, "labels");
      const on = new Set(detail.labels.map((each) => each.name));
      const { candidates, truncated } = (yield* prLane.kept(
        "labels",
        prKey(ref),
        ref.repo.host,
        hosts.labelCandidates(ref, new Set()),
        "paced",
        () => READ_GAP,
      )).value;
      // Which are on it, as the detail held says now.
      return {
        candidates: candidates.map((each) => ({ ...each, applied: on.has(each.name) })),
        truncated,
      };
    });
    const setLabels = Effect.fn(function* (
      input: On & { readonly names: readonly string[]; readonly applied: boolean },
      guard: Guard,
    ) {
      const { pr } = yield* checked(
        input.ref,
        "labels",
        (detail) => detail.viewer.permissions.labels !== false,
      );
      const ref = yield* githubOnly(pr.ref, "labels");
      yield* guard(hosts.setLabels(ref, input.names, input.applied));
      yield* acts.reread(ref, ["detail"]);
    });

    const asAgent = whenAllowed(quark, "pull-requests", true);
    const named = yield* prNamer(acts);
    /** The page's pull request: one of Code's repositories' alone. */
    const ours = (ref: PrRef) => Effect.map(ofCode(repositories, ref), (each) => ({ ref: each }));
    const on = Effect.fn(function* (input: PrAt) {
      const at = yield* locate(input);
      if (at._tag === "page") {
        const { ref } = yield* ours(at.ref);
        const live = (yield* statuses.state.get)[prKey(ref)];
        return { ref, status: live?.status ?? null };
      }
      const { pr, status } = yield* acts.kept(at);
      return { ref: pr.ref, status };
    });

    /** The pull request at a window's location, including replacements while shown. */
    const observed = Effect.fn(function* (input: PrAt) {
      const at = yield* locate(input);
      type Shown = Pick<KeptPr, "ref" | "mergedAt"> | null;
      if (at._tag === "page") {
        const { ref } = yield* ours(at.ref);
        const reads: Stream.Stream<Shown> = Stream.make({ ref, mergedAt: null });
        return reads;
      }
      const { threadId, membershipId } = at;
      const thread = yield* threads.find(threadId);
      if (!thread.repositories.some((each) => each.id === membershipId))
        return yield* new MembershipNotFound();
      const reads: Stream.Stream<Shown> = Stream.zipLatest(
        pulls.state.changes,
        threads.state.changes,
      ).pipe(
        Stream.map(([kept, all]) => {
          const member = all
            .find((each) => each.id === threadId)
            ?.repositories.find((each) => each.id === membershipId);
          return member === undefined ? null : onBranch(kept[membershipId], member.worktree);
        }),
        Stream.changesWith(
          (one, other) =>
            (one === null ? null : `${prKey(one.ref)} ${one.mergedAt}`) ===
            (other === null ? null : `${prKey(other.ref)} ${other.mergedAt}`),
        ),
      );
      return reads;
    });

    /** `ref` whole, from its first reader to its last, at T3's detail pace. */
    const wholeOf = (ref: PrRef) =>
      Stream.unwrap(
        Effect.as(
          prLane.showDetail(ref),
          prLane.details.pipe(
            Stream.map((all) => all.get(prKey(ref))),
            Stream.filter((read) => read !== undefined),
            Stream.changesWith(
              (one, other) =>
                samePart(one.detail, other.detail) &&
                samePart(one.activity, other.activity) &&
                samePart(one.breakdown, other.breakdown),
            ),
            Stream.map(shownOf),
          ),
        ),
      );

    const acting = prActs({
      acts,
      hosts,
      prLane,
      detailNow: (ref) => detailOf(ref, "now"),
    });

    /** From the page, a hand-off that pushes is refused for a fork before anything more is read. */
    const unforked = (at: PrAt, detail: PrDetail) =>
      at.threadId === undefined && detail.fork !== null ? new PrFromFork() : Effect.void;

    /** What the host says about `checks`' failing ones at `head`, read with
     * Code's sign-in on the person's click: none to read is none; a read that
     * fails is said in the message (null). */
    const reportsOf = (ref: PrRef, head: string, checks: readonly { readonly name: string }[]) =>
      checks.length === 0
        ? Effect.succeed([])
        : hosts.checkReports(ref, head).pipe(
            Effect.tapError((failure) =>
              Effect.logWarning("Fix couldn't read what the host says about its checks", failure),
            ),
            Effect.orElseSucceed(() => null),
          );

    /** The finding a window's Fix names, as the host last said it. */
    const findingOf = Effect.fn("PullRequests.findingOf")(function* (
      ref: PrRef,
      checks: readonly {
        readonly name: string;
        readonly state: string;
        readonly url: string | null;
      }[],
      asked:
        | { readonly _tag: "thread"; readonly id: string }
        | { readonly _tag: "comment"; readonly id: string }
        | { readonly _tag: "check"; readonly name: string; readonly url: string | null },
    ) {
      if (asked._tag === "check") {
        const check = failingChecks(checks as Parameters<typeof failingChecks>[0]).find(
          (each) => each.name === asked.name && each.url === asked.url,
        );
        if (check === undefined) return yield* new PrCommentNotFound();
        return { kind: "check", check } satisfies Finding;
      }
      const look = (activity: PrActivity): Finding | undefined => {
        if (asked._tag === "thread") {
          const thread = activity.threads.find((each) => each.id === asked.id);
          return thread === undefined ? undefined : { kind: "thread", thread };
        }
        const comment = activity.comments.find((each) => each.id === asked.id);
        return comment === undefined ? undefined : { kind: "comment", comment };
      };
      const found = look(yield* activityOf(ref, "paced")) ?? look(yield* activityOf(ref, "now"));
      if (found === undefined) return yield* new PrCommentNotFound();
      return found;
    });

    const firstCache = yield* Stream.runHead(prLane.cache);
    const readCache = yield* State.memory(prService.readCache, Option.getOrThrow(firstCache));
    yield* prLane.cache.pipe(Stream.runForEach(readCache.set), Effect.forkIn(runScope));
    const window = implement(prService, {
      readCache,
      shown: Effect.fn(function* (input) {
        const prs = yield* observed(input);
        const state = yield* State.memory(prService.shown, null);
        const work = prs.pipe(
          Stream.map((pr) => pr?.ref ?? null),
          Stream.changesWith((one, other) => (one && prKey(one)) === (other && prKey(other))),
          Stream.switchMap((ref) => (ref === null ? Stream.make(null) : wholeOf(ref))),
          Stream.runForEach(state.set),
        );
        return { state, work };
      }),
      live: Effect.fn(function* (input) {
        const prs = yield* observed(input);
        const state = yield* State.memory(prService.live, null);
        const work = prs.pipe(
          Stream.switchMap((pr) => {
            if (pr === null) return Stream.make(null);
            const key = prKey(pr.ref);
            return Stream.unwrap(
              Effect.as(
                pr.mergedAt === null ? prLane.show(pr.ref) : Effect.void,
                prLane.reads.pipe(
                  Stream.map((all) => all.get(key) ?? null),
                  Stream.changesWith(
                    (one, other) =>
                      one === other ||
                      (one !== null &&
                        other !== null &&
                        one.readAt === other.readAt &&
                        one.checksAt === other.checksAt &&
                        one.retryAt === other.retryAt &&
                        one.askedAt === other.askedAt &&
                        Option.getOrUndefined(one.status) === Option.getOrUndefined(other.status) &&
                        Option.getOrUndefined(one.failure) ===
                          Option.getOrUndefined(other.failure)),
                  ),
                  Stream.map((read) => (read === null ? null : liveOf(read))),
                ),
              ),
            );
          }),
          Stream.runForEach(state.set),
        );
        return { state, work };
      }),
      refresh: Effect.fn(function* (input) {
        const { ref } = yield* on(input);
        yield* Effect.all(
          [
            prLane.refreshDetail(ref),
            prLane.refresh(ref, "now").pipe(Effect.ignore),
            prLane.refreshShown(ref),
          ],
          { concurrency: 3, discard: true },
        );
      }),
      diff: Effect.fn(function* (input) {
        const { ref } = yield* on(input);
        const state = yield* State.memory(prService.diff, EMPTY_PART);
        const work = code
          .diffShown({ ...input, ref })
          .pipe(Stream.runForEach((part) => state.set(part)));
        return { state, work };
      }),
      viewed: Effect.fn(function* (input) {
        const { ref } = yield* on(input);
        const state = yield* State.memory(prService.viewed, EMPTY_PART);
        const work = code.viewedShown(ref).pipe(Stream.runForEach((part) => state.set(part)));
        return { state, work };
      }),
      diffFile: (input) =>
        Effect.flatMap(on(input), ({ ref }) =>
          code.diffFile(ref, input.head, input.commit, input.path),
        ),
      unfold: (input) => Effect.flatMap(on(input), ({ ref }) => code.unfold({ ...input, ref })),
      markViewed: (input) =>
        Effect.flatMap(on(input), ({ ref }) => code.markViewed(ref, input.files, asIs)),
      review: (input) =>
        Effect.flatMap(on(input), ({ ref }) =>
          code.review({ ...input, ref }, asIs).pipe(Effect.asVoid),
        ),
      reply: (input) =>
        Effect.flatMap(on(input), ({ ref }) =>
          code.reply({ ref, threadId: input.conversationId, body: input.body }, asIs),
        ),
      threadComments: (input) =>
        Effect.flatMap(on(input), ({ ref }) =>
          code.threadComments(ref, input.conversationId, input.cursor),
        ),
      mentions: (input) => Effect.flatMap(on(input), ({ ref }) => code.mentions(ref, input.search)),
      references: (input) =>
        Effect.flatMap(on(input), ({ ref }) => code.references(ref, input.search)),
      edit: (input) => Effect.flatMap(on(input), (at) => edit({ ...input, ...at }, asIs)),
      comment: (input) =>
        Effect.flatMap(on(input), (at) => Effect.asVoid(commentOn({ ...input, ...at }, asIs))),
      editComment: (input) =>
        Effect.flatMap(on(input), (at) => editComment({ ...input, ...at }, asIs)),
      react: (input) => Effect.flatMap(on(input), (at) => react({ ...input, ...at }, asIs)),
      resolve: (input) => Effect.flatMap(on(input), (at) => resolve({ ...input, ...at }, asIs)),
      reviewerCandidates: (input) =>
        Effect.flatMap(on(input), (at) => reviewerCandidates({ ...input, ...at })),
      requestReviewers: (input) =>
        Effect.flatMap(on(input), (at) => requestReviewers({ ...input, ...at }, asIs)),
      labelCandidates: (input) => Effect.flatMap(on(input), labelCandidates),
      setLabels: (input) => Effect.flatMap(on(input), (at) => setLabels({ ...input, ...at }, asIs)),
      merge: Effect.fn(function* (input) {
        const at = yield* locate(input);
        if (at._tag === "page") {
          const { ref } = yield* ours(at.ref);
          const outcome = yield* acting.merge(
            ref,
            {
              head: input.head,
              base: null,
              queue: null,
              method: input.method,
              auto: input.auto,
              dropAgentCredits: yield* acts.dropAgentCredits,
            },
            asIs,
          );
          return { outcome };
        }
        const { pr, status } = yield* acts.keptWhole(at);
        const { ref, head, base } = yield* acts.mergeable(pr, status, input.head);
        const done = yield* acts.merge(
          {
            threadId: at.threadId,
            membershipId: at.membershipId,
            head,
            base,
            queue: null,
            method: input.method,
            auto: input.auto,
          },
          ref,
          yield* acts.dropAgentCredits,
          asIs,
        );
        return { outcome: done };
      }),
      act: (input) =>
        Effect.flatMap(on(input), ({ ref }) => acting.simple(ref, input.action, asIs)),
      updateBranch: (input) =>
        Effect.flatMap(on(input), ({ ref }) =>
          Effect.flatMap(headNow(ref, input.head), (head) =>
            acting.updateBranch(ref, head, input.method, asIs),
          ),
        ),
      deleteBranch: (input) =>
        Effect.flatMap(on(input), ({ ref }) =>
          Effect.flatMap(headNow(ref, input.head), (head) =>
            acting.deleteBranch(ref, head, null, asIs),
          ),
        ),
      approveWorkflows: (input) =>
        Effect.flatMap(on(input), ({ ref }) =>
          Effect.flatMap(headNow(ref, input.head), (head) =>
            Effect.asVoid(acting.approveWorkflows(ref, head, null, asIs)),
          ),
        ),
      revert: (input) => Effect.flatMap(on(input), ({ ref }) => acting.revert(ref, asIs)),
      handedOff: handedOff,
      fixFindings: Effect.fn(function* (input) {
        const { ref, status } = yield* on(input);
        const detail = yield* detailOf(ref);
        yield* unforked(input, detail);
        const activity = yield* activityOf(ref, "paced");
        const found = gatherFindings(status?.checks ?? [], activity);
        const reports = yield* reportsOf(ref, detail.head, found.checks);
        return yield* handTo(
          input,
          ref,
          detail,
          fixFindingsHandOff({
            ref,
            detail,
            found,
            truncated: activity.threadsTruncated,
            reports,
          }),
          true,
        );
      }),
      fixFinding: Effect.fn(function* (input) {
        const { ref, status } = yield* on(input);
        const detail = yield* detailOf(ref);
        yield* unforked(input, detail);
        const finding = yield* findingOf(ref, status?.checks ?? [], input.finding);
        const report =
          finding.kind !== "check"
            ? undefined
            : yield* Effect.map(reportsOf(ref, detail.head, [finding.check]), (reports) =>
                reports === null ? null : reports.find((each) => each.name === finding.check.name),
              );
        return yield* handTo(
          input,
          ref,
          detail,
          fixFindingHandOff({
            ref,
            detail,
            finding,
            ...(report === undefined ? {} : { report }),
          }),
          true,
        );
      }),
      resolveConflicts: Effect.fn(function* (input) {
        const { ref } = yield* on(input);
        const detail = yield* detailOf(ref);
        return yield* handTo(input, ref, detail, resolveConflictsHandOff({ ref, detail }), true);
      }),
      explain: Effect.fn(function* (input) {
        const { ref } = yield* on(input);
        const detail = yield* detailOf(ref);
        return yield* handTo(input, ref, detail, explainHandOff({ ref, detail }), false);
      }),
    });

    /** Says it to the agent, with the thread's gluon on the answer where a thread holds it. */
    const done = <A extends { readonly nextStep: string }>(at: PrNamed["at"], answer: A) =>
      at === null
        ? Effect.succeed(answer)
        : Effect.as(attachThreads(threads, [at.threadId]), answer);
    /** Posts a checked review as the person and answers what acts on it next. */
    const posting = Effect.fn(function* (
      at: PrNamed["at"],
      ref: PrRef,
      head: string,
      verdict: PrVerdict,
      summary: string,
      comments: readonly PrReviewComment[],
      /** The head its card's act read and checked, where a card asked. */
      checkedAt?: ReadHead,
    ) {
      const posted = yield* code.review(
        { ref, head, verdict, body: summary, comments },
        asAgent,
        checkedAt,
      );
      // Taken: its comments' ids are a read after, never part of the write.
      const listed = yield* code.postedComments(ref, posted, comments);
      return yield* done(at, {
        review: posted.review,
        untrusted: { comments: listed },
        nextStep:
          listed === null
            ? "read_pull_request_activity has its comments and their conversations' ids, for comment_on_pull_request's reply and resolve_pull_request_thread."
            : "comment_on_pull_request with edit and react_on_pull_request act on a comment by its id; read_pull_request_activity gives each its conversation's id, for comment_on_pull_request's reply and resolve_pull_request_thread.",
      });
    });
    const READ_IT = "read_pull_request_activity shows it as the host has it now.";
    const ITS_ID =
      "comment_on_pull_request with edit and react_on_pull_request act on it by this id; read_pull_request_activity shows it as the host has it now.";

    /** The pull request a call names, as the person reads it on its card: `#12 Title`. */
    const nameOf = (
      input: {
        readonly threadId?: ThreadId;
        readonly membershipId?: MembershipId;
        readonly url?: string;
      },
      ownAgent: Parameters<typeof threadForDescription>[2],
    ) =>
      Effect.gen(function* () {
        if (input.url !== undefined && input.membershipId === undefined) {
          const ref = prOfUrl(input.url);
          return ref === null ? undefined : `${repoSlug(ref.repo)}#${ref.number}`;
        }
        const thread = yield* threadForDescription(threads, input.threadId, ownAgent);
        if (thread === undefined) return undefined;
        const members = thread.repositories.filter(
          (each) => input.membershipId === undefined || each.id === input.membershipId,
        );
        const kept = (yield* Effect.forEach(members, (each) => pulls.of(each.id))).filter(
          (each) => each !== null,
        );
        const [pr] = kept;
        if (pr === undefined || kept.length > 1) return undefined;
        return `#${pr.ref.number}${pr.summary === undefined ? "" : ` ${pr.summary.title}`}`;
      }).pipe(Effect.orElseSucceed(() => undefined));
    const line =
      <
        I extends {
          readonly threadId?: ThreadId;
          readonly membershipId?: MembershipId;
          readonly url?: string;
        },
      >(
        say: (name: string, input: I) => ReturnType<typeof callLine>,
      ) =>
      (
        input: I,
        { ownAgent }: { readonly ownAgent?: Parameters<typeof threadForDescription>[2] },
      ) =>
        Effect.map(nameOf(input, ownAgent), (name) =>
          name === undefined ? undefined : say(name, input),
        );

    const _shortHead = (head: string) => head.slice(0, 12);
    const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
    const firstLine = (text: string) => (text.split(/\r?\n/, 1)[0] ?? "").slice(0, 200);
    /** The first method the repository allows, in T3's order, when an agent names none. */
    const _firstMethod = (detail: PrDetail): MergeMethod =>
      detail.capabilities.mergeMethods.find((method) => detail.viewer.mergeMethods[method]) ??
      "merge";
    /** Auto-merge on at `head`: as the thread's merge where a thread holds it,
     * else by its reference alone. Answers whether it merged at once. */
    const autoMerge = (
      at: PrNamed["at"],
      pr: PrNamed["pr"],
      shown: AutoMergeFacts["decide"],
      /** The read after the yes, checked: the write reads nothing more. */
      now: { readonly narrow: PullRead },
    ) =>
      at === null
        ? acting.merge(
            pr.ref,
            {
              head: shown.head,
              base: shown.base,
              queue: shown.queue,
              method: shown.method,
              auto: true,
              dropAgentCredits: shown.credits,
            },
            asAgent,
            {
              pull: now.narrow.pull,
              standing: {
                standing: now.narrow.standing,
                pull: {
                  ...now.narrow.pull,
                  open: now.narrow.pull.state === "open" || now.narrow.pull.state === "draft",
                },
              },
            },
          )
        : Effect.gen(function* () {
            const { status } = yield* acts.keptWhole(at);
            const { ref, head: read } = yield* acts.mergeable(pr, status, shown.head);
            const done = yield* acts.merge(
              {
                ...at,
                head: read,
                base: shown.base,
                queue: shown.queue,
                method: shown.method,
                auto: true,
              },
              ref,
              shown.credits,
              asAgent,
              {
                standing: now.narrow.standing,
                pull: {
                  ...now.narrow.pull,
                  open: now.narrow.pull.state === "open" || now.narrow.pull.state === "draft",
                },
              },
            );
            return done;
          });

    const tools = implement(
      prToolsService,
      {
        readPullRequestDiff: Effect.fn(function* (given) {
          const { at, pr } = yield* named(given);
          const commit = given.commit ?? null;
          if (commit !== null) {
            const { commits } = yield* activityOf(pr.ref, "paced");
            if (!commits.some((each) => sameHead(each.oid, commit)))
              return yield* new PrCommitNotInPr();
          }
          const { page, offset } = cursorOf(given.after ?? null);
          const detail = yield* detailOf(pr.ref);
          const head = detail.head;
          const read = yield* prLane.kept(
            "diff",
            `${prKey(pr.ref)}|${head}|${commit ?? ""}|${page ?? ""}`,
            pr.ref.repo.host,
            hosts.diff(pr.ref, { commit, page }),
            "paced",
            () => (commit === null ? READ_GAP : COMMIT_DIFF_GAP),
          );
          const viewed = yield* prLane
            .kept(
              "viewed",
              prKey(pr.ref),
              pr.ref.repo.host,
              code.viewedRead(pr.ref),
              "paced",
              () => VIEWED_GAP,
            )
            .pipe(
              Effect.map(
                ({ value }) => new Map(value.files.map((file) => [file.path, file.state])),
              ),
              Effect.orElseSucceed(() => null),
            );
          const { files, next } = agentPage(read.value, page, offset, viewed);
          const open = detail.state === "open" || detail.state === "draft";
          return yield* done(at, {
            head,
            commit,
            readAt: read.readAt,
            untrusted: { files },
            next,
            nextStep:
              next !== null
                ? "More files with after: next."
                : !open
                  ? "It is closed: nothing more to review."
                  : commit !== null
                    ? "These are one commit's lines: comment_on_pull_request_lines and review_pull_request take the lines of the whole diff, read without commit."
                    : "comment_on_pull_request_lines comments on these lines with this head, and review_pull_request approves or requests changes; comment_on_pull_request with reply answers a review thread.",
          });
        }, refusedForAgents),
        reviewPullRequest: Effect.fn(function* (given) {
          const summary = given.summary ?? "";
          const lines = given.comments ?? [];
          // What the input alone refuses costs no request.
          if (given.verdict === "request-changes" && summary.trim() === "" && lines.length === 0)
            return yield* new PrReviewEmpty();
          // The card shows all that is sent, or nothing is sent.
          if (!reviewFits(summary, lines)) return yield* new PrReviewTooLarge();
          const { at, pr } = yield* named(given);
          const read = <E>(standing: Effect.Effect<StandingRead, E>) =>
            Effect.map(narrowly(pr.ref, standing), (narrow) => ({
              ...reviewFacts(narrow),
              standing: narrow.standing,
            }));
          const shown = yield* read(acts.permitRead(pr.ref, "review"));
          if (headNamed(shown.decide.head, given.head) === null) return yield* new PrHeadMoved();
          const comments = positioned(lines);
          // What the host or the viewer would refuse is refused before any card.
          if (comments.length > 0) {
            yield* acts.support(pr.ref, "line-comment");
            if (comments.some((comment) => comment.start !== undefined))
              yield* acts.support(pr.ref, "range-comment");
            if (!shown.standing.permissions.comment)
              return yield* new PrNotAllowed({ action: "review" });
          }
          if (
            !capabilitiesOf(pr.ref.repo.host).review.verdicts.includes(given.verdict) ||
            !shown.standing.permissions.verdicts.includes(given.verdict)
          )
            return yield* new PrVerdictNotAllowed({ verdict: given.verdict });
          yield* code.onLines(pr.ref, shown.decide.head, comments);
          // A verdict is always the person's own: the tool declares `asks`,
          // and the mode asks nothing more.
          yield* Person.confirm(reviewCard(pr.ref, shown, given.verdict, summary, lines));
          yield* stillAsShown(shown, read(hosts.standing(pr.ref)));
          return yield* posting(
            at,
            pr.ref,
            shown.decide.head,
            given.verdict,
            summary,
            comments,
            shown.decide.head,
          );
        }, refusedForAgents),
        // A review of comments alone follows the agent's mode: no card.
        commentOnPullRequestLines: Effect.fn(function* (given) {
          const { at, pr } = yield* named(given);
          const { detail, comments } = yield* reviewing(pr.ref, given.head, given.comments);
          return yield* posting(
            at,
            pr.ref,
            detail.head,
            "comment",
            given.summary ?? "",
            comments,
            detail.head,
          );
        }, refusedForAgents),
        markPullRequestFilesViewed: Effect.fn(function* (given) {
          const paths = [...new Set(given.files)];
          const NAMED = 4;
          const every = paths.join("\n");
          const listed =
            paths.length > NAMED
              ? `${paths.slice(0, NAMED).join(", ")}, and ${paths.length - NAMED} more`
              : paths.join(", ");
          // The card shows every path it marks, or nothing is marked; what the
          // input alone refuses costs no request.
          if (codePoints(every) > CARD_TEXT || codePoints(listed) > CARD_TEXT)
            return yield* new PrMarksTooLarge();
          const { at, pr } = yield* named(given);
          yield* acts.support(pr.ref, "viewed");
          const read = Effect.map(narrowly(pr.ref, hosts.standing(pr.ref)), marksFacts);
          // The marks are for the head the agent read, as the host has it now.
          const shown = yield* read;
          if (headNamed(shown.decide.head, given.head) === null) return yield* new PrHeadMoved();
          const files = yield* code.allFiles(pr.ref, shown.decide.head);
          const presses = [];
          for (const path of paths) {
            const file = files.find((each) => each.path === path);
            if (file === undefined) return yield* new PrFileNotInDiff({ path });
            // Bitbucket's mark keeps the revision read at the head the card
            // shows, none for a deleted file: never one read again after it.
            presses.push({
              path,
              viewed: given.viewed,
              ...(given.viewed ? { revision: file.revision } : {}),
            });
          }
          yield* Person.confirm(marksCard(pr.ref, shown, paths, given.viewed));
          // GitHub's mark names no commit: the facts are read once more, just
          // before the marks are set, and any that differs refuses them.
          yield* stillAsShown(shown, read);
          yield* code.markViewed(pr.ref, presses, asAgent);
          return yield* done(at, {
            nextStep: "read_pull_request_diff shows each file's mark as the host has it now.",
          });
        }, refusedForAgents),
        // A comment, a reply in a review thread, or an edit of one's own:
        // each follows the agent's mode, as one tool.
        commentOnPullRequest: Effect.fn(function* (given) {
          // Each act takes its own ids and no other's: checked before anything is read.
          const fits =
            given.act === "comment"
              ? given.conversationId === undefined && given.commentId === undefined
              : given.act === "reply"
                ? given.conversationId !== undefined && given.commentId === undefined
                : given.commentId !== undefined && given.conversationId === undefined;
          if (!fits) return yield* new PrCommentFields();
          const { at, pr } = yield* named(given);
          if (given.act === "reply") {
            if (given.conversationId === undefined) return yield* new PrCommentFields();
            const waits = yield* limitWaits;
            const id = yield* waits(
              code.reply(
                { ref: pr.ref, threadId: given.conversationId, body: given.body },
                asAgent,
              ),
            );
            return yield* done(at, {
              id,
              nextStep:
                "resolve_pull_request_thread resolves the conversation once its finding is fixed and pushed; comment_on_pull_request with edit edits the reply by this id.",
            });
          }
          if (given.act === "edit") {
            if (given.commentId === undefined) return yield* new PrCommentFields();
            yield* editComment(
              { ref: pr.ref, commentId: given.commentId, body: given.body },
              asAgent,
            );
            return yield* done(at, { id: given.commentId, nextStep: READ_IT });
          }
          const waits = yield* limitWaits;
          const id = yield* waits(commentOn({ ref: pr.ref, body: given.body }, asAgent));
          return yield* done(at, { id, nextStep: ITS_ID });
        }, refusedForAgents),
        // A title or description follows the agent's mode: no card.
        editPullRequest: Effect.fn(function* (given) {
          if (given.title === undefined && given.body === undefined)
            return yield* new PrEditEmpty();
          const { at, pr } = yield* named(given);
          const waits = yield* limitWaits;
          yield* waits(
            edit(
              {
                ref: pr.ref,
                ...(given.title === undefined ? {} : { title: given.title }),
                ...(given.body === undefined ? {} : { body: given.body }),
              },
              asAgent,
            ),
          );
          return yield* done(at, {
            nextStep: "read_pull_request shows its title and description as the host has them now.",
          });
        }, refusedForAgents),
        // Maintainers' pushes can reach a fork's secrets: always the person's
        // card, and never for what would be refused.
        setPullRequestMaintainerEdits: Effect.fn(function* (given) {
          const { at, pr } = yield* named(given);
          // Read now, in one request: the card names the pull request and its
          // fork as the host has them, and the yes is for exactly those.
          const shown = yield* maintainerEligible(pr.ref);
          yield* Person.confirm(maintainerCard(pr.ref, shown, given.allowed));
          // Each attempt, a retry after the host's limit too, reads the facts
          // again and compares them whole with the card's before the write.
          const waits = yield* limitWaits;
          yield* waits(
            Effect.andThen(
              stillAsShown(
                shown,
                Effect.map(maintainerRead(pr.ref, hosts.standing(pr.ref)), ({ facts }) => facts),
              ),
              edit({ ref: pr.ref, maintainerEdits: given.allowed, factsRead: true }, asAgent),
            ),
          );
          return yield* done(at, {
            nextStep:
              "read_pull_request shows whether maintainers may push as the host has it now.",
          });
        }, refusedForAgents),
        reactOnPullRequest: Effect.fn(function* (given) {
          const { at, pr } = yield* named(given);
          yield* react(
            { ref: pr.ref, commentId: given.commentId, content: given.reaction, on: given.on },
            asAgent,
          );
          return yield* done(at, { nextStep: READ_IT });
        }, refusedForAgents),
        resolvePullRequestThread: Effect.fn(function* (given) {
          const { at, pr } = yield* named(given);
          yield* resolve(
            { ref: pr.ref, conversationId: given.conversationId, resolved: given.resolved },
            asAgent,
          );
          return yield* done(at, { nextStep: READ_IT });
        }, refusedForAgents),
        requestPullRequestReviewers: Effect.fn(function* (given) {
          const { at, pr } = yield* named(given);
          const waits = yield* limitWaits;
          const reviewers = yield* namedReviewers(
            pr.ref.repo,
            given.reviewers,
            Effect.map(waits(reviewerCandidates({ ref: pr.ref })), (each) => each.candidates),
          );
          yield* waits(
            requestReviewers({ ref: pr.ref, reviewers, requested: given.requested }, asAgent),
          );
          return yield* done(at, { nextStep: "read_pull_request shows who is asked now." });
        }, refusedForAgents),
        setPullRequestLabels: Effect.fn(function* (given) {
          const { at, pr } = yield* named(given);
          const waits = yield* limitWaits;
          const { candidates } = yield* waits(labelCandidates({ ref: pr.ref }));
          const names = given.labels.map(
            (name) =>
              candidates.find((each) => each.name.toLowerCase() === name.trim().toLowerCase())
                ?.name,
          );
          const unknown = given.labels.filter((_, index) => names[index] === undefined);
          if (unknown.length > 0) return yield* new PrLabelsUnknown({ names: unknown });
          yield* waits(
            setLabels({ ref: pr.ref, names: names as string[], applied: given.applied }, asAgent),
          );
          return yield* done(at, { nextStep: "read_pull_request shows its labels now." });
        }, refusedForAgents),
        // Each act on its state follows the agent's mode: no card.
        setPullRequestState: Effect.fn(function* (given) {
          const { at, pr } = yield* named(given);
          yield* acting.simple(pr.ref, given.act, asAgent);
          const byUrl = given.url !== undefined && given.membershipId === undefined;
          return yield* done(at, {
            nextStep:
              given.act === "draft"
                ? byUrl
                  ? "It is a draft. Check read_pull_request with its URL."
                  : "It is a draft. Use mark_pull_request_ready with its thread and repository to ask for reviews again."
                : given.act === "close"
                  ? pr.ref.repo.host === "github.com"
                    ? "It is closed. set_pull_request_state with reopen opens it again; delete_pull_request_branch deletes its branch."
                    : "It is declined: Bitbucket can't open it again."
                  : given.act === "reopen"
                    ? "It is open. read_pull_request shows it now."
                    : "Auto-merge is off: it merges only when someone merges it.",
          });
        }, refusedForAgents),
        // On can merge later pushes unseen: always the person's card.
        enablePullRequestAutoMerge: Effect.fn(function* (given) {
          const { at, pr } = yield* named(given);
          // Its card's facts, one narrow read on each side of the card: the
          // viewer's standing with the pull request (`acts.permitRead` before,
          // which refuses what the viewer may not; `hosts.standing` after,
          // which only reads).
          const read = <E>(standing: Effect.Effect<StandingRead, E>) =>
            Effect.gen(function* () {
              const narrow = yield* narrowly(pr.ref, standing);
              const credits = yield* acts.dropAgentCredits;
              return { ...autoMergeFacts(pr.ref, narrow, given.method, credits), narrow };
            });
          const shown = yield* read(acts.permitRead(pr.ref, "enable-auto-merge"));
          if (headNamed(shown.decide.head, given.head) === null) return yield* new PrHeadMoved();
          // Nothing is asked of the person for an act that would be refused.
          const method = shown.decide.method;
          if (!capabilitiesOf(pr.ref.repo.host).mergeMethods.includes(method))
            return yield* new PrHostCannot({ action: "enable-auto-merge" });
          if (!shown.narrow.standing.mergeMethods[method])
            return yield* new PrMethodNotAllowed({ method });
          yield* acts.untaken("enable-auto-merge", { state: shown.decide.state });
          yield* Person.confirm(autoMergeCard(pr.ref, shown));
          const now = yield* stillAsShown(shown, read(hosts.standing(pr.ref)));
          // Written from what the card showed, never from the read since.
          const outcome = yield* autoMerge(at, pr, shown.decide, now);
          return yield* done(at, {
            nextStep:
              outcome === "merged"
                ? "It could merge already, so it merged."
                : outcome === "queued"
                  ? "It could merge already, so it waits in its base's merge queue at this head."
                  : "GitHub merges it once checks and reviews pass, including later pushes.",
          });
        }, refusedForAgents),
        updatePullRequestBranch: Effect.fn(function* (given) {
          const { at, pr } = yield* named(given);
          const head = yield* headNow(pr.ref, given.head);
          yield* acting.updateBranch(pr.ref, head, given.method, asAgent);
          return yield* done(at, {
            nextStep:
              given.method === "rebase"
                ? "Its branch was rebased on the host: update the worktree from origin before pushing to it."
                : "The base is merged into its branch on the host: update the worktree from origin before pushing to it.",
          });
        }, refusedForAgents),
        revertPullRequest: Effect.fn(function* (given) {
          const { at, pr } = yield* named(given);
          const opened = yield* acting.revert(pr.ref, asAgent);
          return yield* done(at, {
            number: opened.number,
            url: prPage(opened),
            nextStep: "read_pull_request with its url reads the revert.",
          });
        }, refusedForAgents),
        deletePullRequestBranch: Effect.fn(function* (given) {
          const { at, pr } = yield* named(given);
          const read = <E>(standing: Effect.Effect<StandingRead, E>) =>
            Effect.map(narrowly(pr.ref, standing), (narrow) => branchFacts(narrow, pr.ref));
          const shown = yield* read(acts.permitRead(pr.ref, "delete-branch"));
          if (headNamed(shown.decide.head, given.head) === null) return yield* new PrHeadMoved();
          yield* acts.untaken("delete-branch", { state: shown.decide.state });
          yield* Person.confirm(branchCard(pr.ref, shown));
          yield* stillAsShown(shown, read(hosts.standing(pr.ref)));
          // The head, the branch and its repository the card showed: the
          // host's last read compares them once more as it deletes.
          yield* acting.deleteBranch(
            pr.ref,
            shown.decide.head,
            { branch: shown.decide.branch, repository: shown.decide.repository },
            asAgent,
            true,
          );
          return yield* done(at, { nextStep: "Its branch is gone from the host." });
        }, refusedForAgents),
        approvePullRequestWorkflows: Effect.fn(function* (given) {
          const { at, pr } = yield* named(given);
          const github = yield* githubOnly(pr.ref, "approve-workflows");
          // One read on each side of the card: the viewer's standing (with the
          // pull request's head and fork) and the runs that wait at that head.
          const read = <E>(standing: Effect.Effect<StandingRead, E>) =>
            Effect.gen(function* () {
              const narrow = yield* narrowly(pr.ref, standing);
              const runs =
                narrow.pull.fork === null
                  ? []
                  : yield* hosts.pendingRuns(github, narrow.pull.head, narrow.pull.headBranch);
              return workflowFacts(narrow, runs);
            });
          const shown = yield* read(acts.permitRead(pr.ref, "approve-workflows"));
          if (headNamed(shown.decide.head, given.head) === null) return yield* new PrHeadMoved();
          if (shown.decide.fork === null || shown.show.runs.length === 0)
            return yield* new PrNoWorkflowsWaiting();
          yield* acts.untaken("approve-workflows", {
            state: shown.decide.state,
            workflowApprovals: shown.show.runs.length,
          });
          yield* Person.confirm(workflowCard(pr.ref, shown));
          const now = yield* stillAsShown(shown, read(hosts.standing(pr.ref)));
          // The yes approves the shown runs that still wait, never another:
          // one approved elsewhere is skipped, one started since isn't shown.
          const waiting = new Set(now.show.runs.map((run) => run.id));
          const still = shown.show.runs.filter((run) => waiting.has(run.id));
          const listRuns = (runs: readonly { name: string; number: number }[]) =>
            runs.map((run) => `${run.name} #${run.number}`).join(", ");
          if (still.length === 0)
            return yield* new PrChanged({
              fact: "waiting workflow runs",
              which: `${listRuns(shown.show.runs)} no longer ${shown.show.runs.length === 1 ? "waits" : "wait"}`,
            });
          const { skipped } = yield* acting.approveWorkflows(
            pr.ref,
            shown.decide.head,
            still.map((run) => run.id),
            asAgent,
            true,
          );
          const gone = shown.show.runs.filter(
            (run) => !waiting.has(run.id) || skipped.includes(run.id),
          );
          return yield* done(at, {
            nextStep:
              gone.length === 0
                ? "Its checks run now; read_pull_request shows them."
                : `${listRuns(gone)} no longer waited, so ${gone.length === 1 ? "it was" : "they were"} skipped; the rest run now, and read_pull_request shows them.`,
          });
        }, refusedForAgents),
      },
      {
        describe: {
          setPullRequestState: line((name, input) =>
            input.act === "draft"
              ? callLine`Convert ${name} to a draft`
              : input.act === "reopen"
                ? callLine`Reopen ${name}`
                : input.act === "disable-auto-merge"
                  ? callLine`Turn off auto-merge for ${name}`
                  : input.url?.includes("bitbucket.org") === true
                    ? callLine`Decline ${name}`
                    : callLine`Close ${name}`,
          ),
          enablePullRequestAutoMerge: line(
            (name) => callLine`Merge ${name} on its own once it may`,
          ),
          updatePullRequestBranch: line((name, input) =>
            input.method === "rebase"
              ? callLine`Rebase ${name} on its base`
              : callLine`Merge its base into ${name}`,
          ),
          revertPullRequest: line((name) => callLine`Open a revert of ${name}`),
          deletePullRequestBranch: line((name) => callLine`Delete the branch of ${name}`),
          approvePullRequestWorkflows: line(
            (name) => callLine`Approve the fork's workflows on ${name}`,
          ),
          reviewPullRequest: line((name, input) =>
            input.verdict === "approve"
              ? callLine`Approve ${name}`
              : callLine`Request changes on ${name}`,
          ),
          commentOnPullRequestLines: line(
            (name, input) =>
              callLine`Comment on ${plural(input.comments.length, "line")} of ${name}`,
          ),
          markPullRequestFilesViewed: line((name, input) =>
            input.viewed
              ? callLine`Mark ${plural(input.files.length, "file")} of ${name} viewed`
              : callLine`Mark ${plural(input.files.length, "file")} of ${name} not viewed`,
          ),
          commentOnPullRequest: line((name, input) =>
            input.act === "edit"
              ? callLine`Edit your comment on ${name}`
              : input.act === "reply"
                ? callLine`Reply on ${name}: ${firstLine(input.body)}`
                : callLine`Comment on ${name}: ${firstLine(input.body)}`,
          ),
          editPullRequest: line((name, input) =>
            input.title === undefined
              ? callLine`Change the description of ${name}`
              : input.body === undefined
                ? callLine`Rename ${name} to ${input.title}`
                : callLine`Rename ${name} to ${input.title} and change its description`,
          ),
          setPullRequestMaintainerEdits: line((name, input) =>
            input.allowed
              ? callLine`Let maintainers push to ${name}'s branch`
              : callLine`Stop maintainers pushing to ${name}'s branch`,
          ),
          reactOnPullRequest: line((name, input) =>
            input.on
              ? callLine`React ${input.reaction} on a comment of ${name}`
              : callLine`Take back ${input.reaction} on a comment of ${name}`,
          ),
          resolvePullRequestThread: line((name, input) =>
            input.resolved
              ? callLine`Resolve a conversation on ${name}`
              : callLine`Reopen a conversation on ${name}`,
          ),
          requestPullRequestReviewers: line((name, input) =>
            input.requested
              ? callLine`Ask ${input.reviewers.join(", ")} to review ${name}`
              : callLine`Take back the review request to ${input.reviewers.join(", ")} on ${name}`,
          ),
          setPullRequestLabels: line((name, input) =>
            input.applied
              ? callLine`Label ${name} ${input.labels.join(", ")}`
              : callLine`Take ${input.labels.join(", ")} off ${name}`,
          ),
        },
      },
    );

    return [window, tools] as const;
  });
