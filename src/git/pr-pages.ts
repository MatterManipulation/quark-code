// A pull request as an agent reads it, a page at a time, in one reply within
// what Matter takes. `read_pull_request`: its status, what its viewer may do,
// and its checks and comments, newest first by their own time, each list's
// cursor bound to the status it was cut from. `read_pull_request_activity`:
// its comments, verdicts and review threads, newest first, its cursor bound to
// the activity it was cut from. A page of an older read is refused
// (`PageStale`). Whatever the host's users wrote sits under `untrusted`.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { can, type PrActivity, type PrDetail, takes } from "../domain/prs/detail.ts";
import type { Held } from "../domain/prs/lane.ts";
import { PrStatus, prKey, prPage } from "../domain/prs/model.ts";
import { cursorOf, digestOf, startOf } from "../list/pages.ts";
import type { KeptPr } from "../stored/prs.ts";
import type { Failure } from "../stored/repositories.ts";
import type { WatchFace } from "../stored/watches.ts";
import { ActivityItem, forAgents } from "./pr-answers.ts";
import type { PrLive } from "./service.ts";

/** The most one reply takes, as JSON: under Matter's 65,536 bytes for an
 * agent's answer (`QUARK_LIMITS.agentResultBytes`), with room for the
 * cursors and the answer's own wrapping. */
export const REPLY_BYTES = 60_000;
/** Room kept for the two cursors a page may end with. */
const CURSORS_BYTES = 400;
/** A description's part in one answer, in UTF-16 units: the rest follows its cursor. */
const DESCRIPTION_CHARS = 8_000;

/** Where a part of `text` from `from` ends within `most` units, never inside a surrogate pair. */
const cutAt = (text: string, from: number, most: number) => {
  const end = Math.min(text.length, from + most);
  const code = text.charCodeAt(end - 1);
  return end < text.length && code >= 0xd800 && code <= 0xdbff ? end - 1 : end;
};
const CUT_NOTE = "\n[Cut here to fit; the rest is at its url.]";
const statusText = Schema.encodeSync(Schema.fromJsonString(PrStatus));
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

/** When something was written, for the newest first: one the host gave no
 * readable time sorts last. */
const timeOf = (at: string) => {
  const time = Date.parse(at);
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
};

/** `text` cut at a code point so `item(cut)` is at most `room` bytes, saying so. */
const cutToFit = <A>(text: string, room: number, item: (text: string) => A): A => {
  const points = [...text];
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (bytes(item(points.slice(0, mid).join("") + CUT_NOTE)) <= room) low = mid;
    else high = mid - 1;
  }
  return item(points.slice(0, low).join("") + CUT_NOTE);
};

/** Whole items from `start` while they fit in `room` bytes; the first, when
 * alone it doesn't fit the page's whole room, cut to fit by `cut`. */
const pageOf = <A>(
  items: readonly A[],
  start: number,
  room: number,
  whole: boolean,
  cut: (item: A, room: number) => A,
) => {
  const taken: A[] = [];
  let used = 2;
  for (let at = start; at < items.length; at += 1) {
    const item = items[at] as A;
    const size = bytes(item) + 1;
    if (used + size <= room) {
      taken.push(item);
      used += size;
      continue;
    }
    // Too large for a page by itself: cut, so the list moves on.
    if (taken.length === 0 && whole) {
      taken.push(cut(item, room - used - 1));
      used = room;
    }
    break;
  }
  return { taken, end: start + taken.length, used };
};

const kept = (pr: KeptPr) => ({ ref: pr.ref, branch: pr.branch, mergedAt: pr.mergedAt });

/** What the viewer may do and the reviewers' verdicts, from the detail read. */
const viewerOf = (detail: Held<PrDetail>) => {
  const { capabilities, viewer } = detail.value;
  const { permissions } = viewer;
  return {
    readAt: detail.readAt,
    mergeability: detail.value.mergeability,
    behindBy: detail.value.behindBy,
    autoMerge:
      detail.value.autoMerge === null
        ? null
        : detail.value.autoMerge._tag === "on"
          ? { on: true, method: detail.value.autoMerge.method }
          : { on: false, method: null },
    mergeQueue: detail.value.mergeQueue,
    workflowApprovals: detail.value.workflowApprovals,
    // What it may do now: the host can, the viewer may, and its state takes it.
    may: capabilities.actions.filter(
      (action) => can(capabilities, permissions, action) && takes(action, detail.value),
    ),
    mergeMethods: capabilities.mergeMethods.filter((method) => viewer.mergeMethods[method]),
    verdicts: capabilities.review.verdicts.filter((verdict) =>
      permissions.verdicts.includes(verdict),
    ),
    comment: capabilities.comment && permissions.comment,
    resolve: capabilities.review.resolve && permissions.resolve,
    requestReviewers: capabilities.reviewers.request && permissions.requestReviewers,
    labels: capabilities.labels === true && permissions.labels === true,
  };
};

/** The one next act a read of the pull request leads to, by what it says:
 * failing checks first, then what reviewers said, then a merge the viewer
 * may make, else Watch. None once it merged or closed, or before a read. */
export const nextStepOf = (
  status: PrStatus | null,
  may: readonly string[] | null,
): string | null => {
  if (status === null || (status.state !== "open" && status.state !== "draft")) return null;
  if (status.conflicting === true)
    return "It conflicts with its base: merge the base into its branch in the worktree, resolve the conflicts, commit and push.";
  if (status.checks.some((check) => check.state === "failed"))
    return "Fix the failing checks in the worktree, commit and push, then watch_pull_requests.";
  if (status.review === "changes_requested" || (status.unresolved ?? 0) > 0)
    return "read_pull_request_activity for its review threads and verdicts.";
  if (status.comments.length > 0 && status.review !== "approved")
    return "read_pull_request_activity for its conversation.";
  if (status.merge.can === true && may?.includes("merge") === true)
    return "merge_pull_request at this head, only if the person asked to merge.";
  return WATCH;
};

/** What Watch does, and no more: it wakes on checks that failed or all
 * passed, on conflicts, and on new comments and reviews from people who can
 * write to the repository. */
const WATCH =
  "watch_pull_requests to be woken when checks fail or pass, it conflicts, or people who can write to it comment or review.";

/** The one next act a read of its activity leads to. For the one working on
 * it, changes asked for by the current review verdict, or threads left open,
 * are addressed; else Watch. Another's, reached by its link, is reviewed.
 * Once it merged or closed, nothing is left to do, whatever its activity says. */
export const activityStepOf = (
  activity: PrActivity,
  status: Pick<PrStatus, "state" | "review"> | null,
  works = true,
): string => {
  if (status !== null && status.state !== "open" && status.state !== "draft")
    return `It is ${status.state}: nothing is left to do on it.`;
  if (!works)
    return "read_pull_request_diff for its changes, then comment_on_pull_request_lines or review_pull_request; comment_on_pull_request with reply answers a review thread by its id.";
  if (status?.review === "changes_requested")
    return "Address the changes asked for in the worktree, commit and push, then watch_pull_requests.";
  if (activity.threads.some((each) => !each.resolved && !each.outdated))
    return "Address its unresolved threads in the worktree, commit and push, then watch_pull_requests.";
  return WATCH;
};

export const pullRequestPage = (input: {
  readonly pr: KeptPr;
  readonly snapshot: PrLive | null;
  readonly detail: Held<PrDetail> | null;
  readonly detailFailure: Failure | null;
  readonly watch: WatchFace | null;
  readonly after?: string;
  readonly afterChecks?: string;
  readonly afterDescription?: string;
  /** Whether the caller works on it in its worktree: its thread's agent, or
   * one naming its thread. One reached by its link is another's to fix. */
  readonly works?: boolean;
}) =>
  Effect.gen(function* () {
    const { pr, snapshot, detail } = input;
    // The description, a part at a time: first, or alone after its cursor.
    const alone =
      input.afterDescription !== undefined &&
      input.after === undefined &&
      input.afterChecks === undefined;
    const body = detail?.value.body ?? null;
    const describing =
      body !== null &&
      (input.afterDescription !== undefined ||
        (input.after === undefined && input.afterChecks === undefined));
    const describedOf = body === null ? "" : digestOf([prKey(pr.ref), body]);
    const from = describing ? yield* startOf(input.afterDescription, describedOf, body.length) : 0;
    const to = describing ? cutAt(body, from, DESCRIPTION_CHARS) : from;
    const status = snapshot?.status ?? null;
    const head = status?.head ?? detail?.value.head ?? null;
    // One the lane holds no status of (merged, or not read yet): as its detail says.
    const fromDetail =
      status === null && detail !== null
        ? {
            state: detail.value.state,
            head: detail.value.head,
            base: detail.value.base,
            review: "none" as const,
            unresolved: null,
            merge:
              detail.value.state === "open"
                ? { can: null }
                : {
                    can: false as const,
                    why:
                      detail.value.state === "draft"
                        ? "It is a draft"
                        : `It is ${detail.value.state}`,
                  },
          }
        : null;
    const answer = {
      pullRequest: kept(pr),
      page: prPage(pr.ref),
      watch: input.watch,
      readAt: snapshot?.readAt ?? null,
      failure: snapshot?.failure == null ? null : forAgents(snapshot.failure),
      status:
        status === null
          ? fromDetail
          : {
              state: status.state,
              head: status.head,
              base: status.base,
              ...(status.commits === undefined ? {} : { commits: status.commits }),
              review: status.review,
              unresolved: status.unresolved,
              merge: status.merge,
            },
      viewer: detail === null ? null : viewerOf(detail),
      viewerFailure: input.detailFailure === null ? null : forAgents(input.detailFailure),
    };
    const step = {
      nextStep: input.works === false ? null : nextStepOf(status, answer.viewer?.may ?? null),
    };
    const said = {
      // The newer read's: a rename the detail read since the status shows.
      title:
        detail !== null && (status === null || (snapshot?.readAt ?? 0) <= detail.readAt)
          ? detail.value.title
          : (status?.title ?? null),
      description: describing ? body.slice(from, to) : null,
      reviewers: (detail?.value.reviewers ?? []).map((each) => ({
        name: each.account.name,
        kind: each.kind,
        requested: each.requested,
        verdict: each.verdict,
        onHead: each.commit === null || head === null ? null : each.commit === head,
      })),
      labels: (detail?.value.labels ?? []).map((each) => each.name),
    };
    const described = {
      nextDescription: describing && to < body.length ? cursorOf(to, describedOf) : null,
    };
    if (status === null || alone)
      return {
        ...answer,
        untrusted: { ...said, checks: [], comments: [] },
        ...described,
        next: null,
        more: 0,
        nextChecks: null,
        moreChecks: 0,
        ...step,
      };
    const of = digestOf([prKey(pr.ref), statusText(status)]);
    const comments = [...status.comments].sort((one, other) => timeOf(other.at) - timeOf(one.at));
    // A cursor for one list continues that list alone; none, or both, both.
    const wantChecks = input.after === undefined || input.afterChecks !== undefined;
    const wantComments = input.afterChecks === undefined || input.after !== undefined;
    const checkStart = wantChecks
      ? yield* startOf(input.afterChecks, of, status.checks.length)
      : status.checks.length;
    const start = wantComments ? yield* startOf(input.after, of, comments.length) : comments.length;
    // The answer's own room, its next step included, before the lists.
    const empty = {
      ...answer,
      untrusted: { ...said, checks: [], comments: [] },
      ...described,
      ...step,
    };
    const room = REPLY_BYTES - bytes(empty) - CURSORS_BYTES;
    const checks = pageOf(status.checks, checkStart, room, true, (check, fit) =>
      cutToFit(check.name, fit, (name) => ({ ...check, name })),
    );
    const page = pageOf(
      comments,
      start,
      room - checks.used,
      checks.taken.length === 0,
      (each, fit) => cutToFit(each.body, fit, (body) => ({ ...each, body })),
    );
    return {
      ...answer,
      untrusted: { ...said, checks: checks.taken, comments: page.taken },
      ...described,
      next: wantComments && page.end < comments.length ? cursorOf(page.end, of) : null,
      more: wantComments ? comments.length - page.end : 0,
      nextChecks: wantChecks && checks.end < status.checks.length ? cursorOf(checks.end, of) : null,
      moreChecks: wantChecks ? status.checks.length - checks.end : 0,
      ...step,
    };
  });

/** A pull request's activity as one list, newest first by its own time: a
 * thread by its latest comment. `head` is the head read now. */
export const activityItems = (activity: PrActivity, head: string | null): ActivityItem[] =>
  [
    ...activity.comments.map(
      (each): ActivityItem =>
        each.kind === "review"
          ? {
              _tag: "verdict",
              id: each.id,
              author: each.author,
              verdict: each.verdict,
              body: each.body,
              at: each.at,
              url: each.url,
              onHead: each.commit === null || head === null ? null : each.commit === head,
            }
          : {
              _tag: "comment",
              id: each.id,
              author: each.author,
              body: each.body,
              at: each.at,
              url: each.url,
            },
    ),
    ...activity.threads.map(
      (thread): ActivityItem => ({
        _tag: "thread",
        id: thread.id,
        path: thread.path,
        line: thread.line,
        side: thread.side,
        resolved: thread.resolved,
        outdated: thread.outdated,
        at: thread.comments.reduce(
          (latest, each) => (timeOf(each.at) > timeOf(latest) ? each.at : latest),
          thread.comments[0]?.at ?? "",
        ),
        comments: thread.comments,
        more: Math.max(0, thread.commentCount - thread.comments.length),
      }),
    ),
  ].sort((one, other) => timeOf(other.at) - timeOf(one.at));

const activityText = Schema.encodeSync(Schema.fromJsonString(Schema.Array(ActivityItem)));

/** An item too large for a page by itself, cut to `room` bytes: a comment's
 * or verdict's body at a character, a thread's comments while they fit, the
 * first cut. */
const cutItem = (item: ActivityItem, room: number): ActivityItem => {
  if (item._tag !== "thread") return cutToFit(item.body, room, (body) => ({ ...item, body }));
  const shell = { ...item, comments: [] };
  const fits = pageOf(item.comments, 0, room - bytes(shell), true, (each, fit) =>
    cutToFit(each.body, fit, (body) => ({ ...each, body })),
  );
  return {
    ...item,
    comments: fits.taken,
    more: item.more + item.comments.length - fits.taken.length,
  };
};

export const activityPage = (input: {
  readonly pr: KeptPr;
  readonly activity: Held<PrActivity>;
  readonly head: string | null;
  /** Its state and review verdict as last read; none before a read. */
  readonly status: Pick<PrStatus, "state" | "review"> | null;
  readonly after?: string;
  /** As `pullRequestPage`'s. */
  readonly works?: boolean;
}) =>
  Effect.gen(function* () {
    const items = activityItems(input.activity.value, input.head);
    const of = digestOf([prKey(input.pr.ref), activityText(items)]);
    const start = yield* startOf(input.after, of, items.length);
    const empty = {
      pullRequest: kept(input.pr),
      page: prPage(input.pr.ref),
      readAt: input.activity.readAt,
      threadsTruncated: input.activity.value.threadsTruncated,
      untrusted: { items: [] },
      nextStep: activityStepOf(input.activity.value, input.status, input.works !== false),
    };
    const room = REPLY_BYTES - bytes(empty) - CURSORS_BYTES;
    const page = pageOf(items, start, room, true, cutItem);
    return {
      ...empty,
      untrusted: { items: page.taken },
      next: page.end < items.length ? cursorOf(page.end, of) : null,
      more: items.length - page.end,
    };
  });
