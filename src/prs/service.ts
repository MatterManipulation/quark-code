// A pull request as its PR tab or the Pull requests page shows it whole, and
// the acts on its words and people: the title and description, a comment and
// its edit, a reaction, a conversation resolved, reviewers asked, labels.
// Each names it by the thread and membership whose pull request it is, as
// the git service's do, or (the page's) by its reference, in a repository
// Code has. These are the window's own; agents reach the same acts through
// `tools-service.ts`. The window imports this file: no Node here.
import { CodedError, defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { Whitespace } from "../domain/diffs/shapes.ts";
import {
  PrActivity,
  PrBreakdown,
  PrDetail,
  PrLabelCandidates,
  PrReactionContent,
  PrReviewerCandidates,
  PrThreadComment,
  PrUpdateMethod,
  type PrVerdict,
  PrVerdict as PrVerdictSchema,
} from "../domain/prs/detail.ts";
import {
  PrDiffFile,
  PrDiffPage,
  PrFilesViewed,
  PrMention,
  PrReference,
  PrReviewComment,
  PrViewedPress,
  REVIEW_COMMENTS,
  VIEWED_PRESSES,
} from "../domain/prs/diff.ts";
import {
  PrBaseMoved,
  PrChanged,
  PrHeadMoved,
  PrHostCannot,
  PrNotAllowed,
  PrRefreshWait,
  PrReviewCut,
} from "../domain/prs/failures.ts";
import { HeadCommit, MergeMethodSchema, PrRef } from "../domain/prs/model.ts";
import { PrReadCache, readRevision } from "../domain/prs/read-cache.ts";
import { NoPr, PrLive, PrNotOpen, PrReplaced, prFailures, prStateChecks } from "../git/service.ts";

// What a pull request doesn't take now: Git's acts refuse it too.
export { PrNotNow, PrNoWorkflowsWaiting } from "../git/service.ts";

import { gitFailures } from "../repositories/service.ts";
import { StoreFailed } from "../stored/failures.ts";
import { MembershipId, ThreadId } from "../stored/ids.ts";
import { Failure } from "../stored/repositories.ts";
import { MembershipNotFound, ThreadNotFound } from "../threads/service.ts";
import { PrNotInCode } from "./name.ts";

/** T3's `VERDICT_LABELS`, in its refusal. */
const VERDICT_WORDS: Readonly<Record<PrVerdict, string>> = {
  comment: "review",
  approve: "approve",
  "request-changes": "request changes on",
};

export class PrVerdictNotAllowed extends CodedError<PrVerdictNotAllowed>()(
  "PR_VERDICT_NOT_ALLOWED",
  {
    fields: { verdict: PrVerdictSchema },
    // T3's words, with why an author is refused too: GitHub takes only comments from them.
    message: ({ verdict }) =>
      `This account may not ${VERDICT_WORDS[verdict]} this pull request: that needs write access on the repository, and GitHub takes only comments from its author.`,
    agentGuidance: "read_pull_request says which verdicts the viewer may give.",
  },
) {}

export class PrReviewEmpty extends CodedError<PrReviewEmpty>()("PR_REVIEW_EMPTY", {
  message: "A review needs a summary or at least one comment.",
  agentGuidance: "Give a summary or line comments, or approve.",
}) {}

export class PrLineNotInDiff extends CodedError<PrLineNotInDiff>()("PR_LINE_NOT_IN_DIFF", {
  fields: { path: Schema.String, line: Schema.Int },
  message: ({ path, line }) =>
    `Line ${line} of ${path} isn't on the pull request's diff; nothing was sent.`,
  agentGuidance:
    "read_pull_request_diff shows each file's lines; a comment goes on a line of a hunk, its side right for new lines and left for removed ones, and a range stays in one hunk.",
}) {}

export class PrCommitNotInPr extends CodedError<PrCommitNotInPr>()("PR_COMMIT_NOT_IN_PR", {
  message: "That commit isn't one of the pull request's.",
  agentGuidance: "read_pull_request_activity lists its commits.",
}) {}

export class PrFileNotInDiff extends CodedError<PrFileNotInDiff>()("PR_FILE_NOT_IN_DIFF", {
  fields: { path: Schema.String },
  message: ({ path }) => `${path} isn't one of the pull request's changed files.`,
  agentGuidance: "read_pull_request_diff lists its changed files.",
}) {}

export class PrCommentNotFound extends CodedError<PrCommentNotFound>()("PR_COMMENT_NOT_FOUND", {
  message: "No comment on the pull request has that id.",
  agentGuidance: "read_pull_request_activity names each comment and conversation by its id.",
}) {}

export class PrLabelsUnknown extends CodedError<PrLabelsUnknown>()("PR_LABELS_UNKNOWN", {
  fields: { names: Schema.Array(Schema.String) },
  message: ({ names }) => `The repository has no label named ${names.join(", ")}; nothing changed.`,
  agentGuidance: "Use labels the repository has; the person makes new ones on the host.",
}) {}

export class PrTeamsElsewhere extends CodedError<PrTeamsElsewhere>()("PR_TEAMS_ELSEWHERE", {
  fields: { teams: Schema.Array(Schema.String) },
  message: ({ teams }) =>
    `Teams must be from the repository's organization: ${teams.join(", ")} isn't; nothing changed.`,
  agentGuidance: "Name a team as the repository's org/slug.",
}) {}

export class PrReviewersUnknown extends CodedError<PrReviewersUnknown>()("PR_REVIEWERS_UNKNOWN", {
  fields: { names: Schema.Array(Schema.String) },
  message: ({ names }) =>
    `Nobody who can be asked for a review is called ${names.join(", ")}; nothing changed.`,
  agentGuidance: "Ask the person who they mean, by the name the host shows.",
}) {}

/** The pull request a window shows: a thread's tab names the membership,
 * whose own it is while its worktree is on its branch; the Pull requests
 * page names the pull request itself (`pr`). One of the two, refused
 * otherwise (`MembershipNotFound`). */
const at = {
  threadId: Schema.optionalKey(ThreadId),
  membershipId: Schema.optionalKey(MembershipId),
  pr: Schema.optionalKey(PrRef),
};
/** How the window names the pull request it shows. */
export const PrAt = Schema.Struct(at);
export type PrAt = typeof PrAt.Type;
export class PrMaintainerEditsNotAllowed extends CodedError<PrMaintainerEditsNotAllowed>()(
  "PR_MAINTAINER_EDITS_NOT_ALLOWED",
  {
    message:
      "Only the author of an open pull request from their own fork chooses whether maintainers may push to it.",
    agentGuidance: "This pull request isn't such a one, or this account didn't open it.",
  },
) {}

/** From the page, a hand-off that pushes refused for a fork's pull request. */
export class PrFromFork extends CodedError<PrFromFork>()("PR_FROM_FORK", {
  message: "This pull request comes from a fork, which Code can't push to.",
  agentGuidance: "Explain is still offered; fixes go to the fork's own repository.",
}) {}

/** From the page, the thread a hand-off starts couldn't be made. */
export class ThreadNotStarted extends CodedError<ThreadNotStarted>()("THREAD_NOT_STARTED", {
  fields: { reason: Schema.String },
  message: ({ reason }) => `The thread for it couldn't start: ${reason}`,
}) {}

/** One of the tab's reads: the last that worked, when, and why the latest failed. */
const Part = <A, I>(value: Schema.Codec<A, I>) =>
  Schema.Struct({
    value: Schema.NullOr(value),
    readAt: Schema.NullOr(Schema.Finite),
    failure: Schema.NullOr(Failure),
  });

/** The pull request as its tab shows it: never stored. */
export const PrShown = Schema.Struct({
  ref: PrRef,
  page: Schema.String,
  detail: Part(PrDetail),
  activity: Part(PrActivity),
  breakdown: Part(PrBreakdown),
});
export type PrShown = typeof PrShown.Type;

/** How the acts are refused before they reach the host, and as they do. */
export const prWriteFailures = [
  MembershipNotFound,
  ThreadNotFound,
  StoreFailed,
  NoPr,
  PrNotInCode,
  PrHostCannot,
  PrNotAllowed,
  ...prFailures,
  ...gitFailures,
];

const Body = Schema.String.check(Schema.isMaxCodePoints(65_536));
const Head = HeadCommit;

/** How a hand-off to the thread's agent is refused: reading what it hands, or its agent. */
const handOffFailures = [...prWriteFailures, PrRefreshWait, PrFromFork, ThreadNotStarted];
/** Where a hand-off went: the window's thread, or from the page the thread
 * on the pull request's branch, `started` for it. */
export const HandedTo = Schema.Struct({ threadId: ThreadId, started: Schema.Boolean });

/** How the acts on a pull request itself are refused, before the host and by it. */
export const prActFailures = [
  ...prWriteFailures,
  ...prStateChecks,
  PrHeadMoved,
  PrBaseMoved,
  PrChanged,
  PrRefreshWait,
];

/** A commit as the Code tab's scope names it: one of the pull request's. */
export const PrCommitId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,64}$/));
/** Where a page of the diff starts: the cursor the page before answered. */
const Cursor = Schema.String.check(Schema.isMaxCodePoints(64));

const Search = Schema.NullOr(Schema.String.check(Schema.isMaxCodePoints(100)));

export const prService = defineService("pull-requests", {
  readCache: PrReadCache,
  /** The membership's pull request whole, while a window shows it: its
   * detail, activity and diff stat by kind, read at T3's detail pace (a
   * minute, ten once merged). None while it has none. */
  shown: {
    input: { ...at, ...readRevision },
    state: Schema.NullOr(PrShown),
    errors: [ThreadNotFound, MembershipNotFound, StoreFailed, PrNotInCode],
  },
  /** A shown pull request's status, with checks on their own pace. */
  live: {
    input: { ...at, ...readRevision },
    state: Schema.NullOr(PrLive),
    errors: [ThreadNotFound, MembershipNotFound, StoreFailed, PrNotInCode],
  },
  /** Reads it all again now: the person's Refresh. */
  refresh: {
    input: at,
    errors: [MembershipNotFound, StoreFailed, NoPr, PrNotInCode, ...gitFailures],
  },
  /** A new title or description, or maintainers' edits on or off; only what is given changes. */
  edit: {
    input: {
      ...at,
      title: Schema.optionalKey(
        Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxCodePoints(256)),
      ),
      body: Schema.optionalKey(Body),
      /** Maintainers may push to its fork's branch (GitHub). */
      maintainerEdits: Schema.optionalKey(Schema.Boolean),
    },
    errors: [...prWriteFailures, PrMaintainerEditsNotAllowed],
  },
  /** A comment on the conversation. */
  comment: {
    input: { ...at, body: Body.check(Schema.isMinLength(1)) },
    errors: prWriteFailures,
  },
  /** One's own comment, said again. */
  editComment: {
    input: { ...at, commentId: Schema.String, body: Body.check(Schema.isMinLength(1)) },
    errors: [...prWriteFailures, PrCommentNotFound],
  },
  /** Gives or takes back a reaction on a comment. */
  react: {
    input: { ...at, commentId: Schema.String, content: PrReactionContent, on: Schema.Boolean },
    errors: [...prWriteFailures, PrCommentNotFound],
  },
  /** Resolves a conversation, or opens it again. */
  resolve: {
    input: { ...at, conversationId: Schema.String, resolved: Schema.Boolean },
    errors: [...prWriteFailures, PrCommentNotFound],
  },
  /** Who may be asked for a review; with `search`, the host's matches. */
  reviewerCandidates: {
    input: { ...at, search: Schema.optionalKey(Schema.String.check(Schema.isMaxCodePoints(100))) },
    output: PrReviewerCandidates,
    errors: prWriteFailures,
  },
  /** Asks people for a review, or takes it back. */
  requestReviewers: {
    input: {
      ...at,
      reviewers: Schema.Array(
        Schema.Struct({ id: Schema.String, kind: Schema.Literals(["user", "team"]) }),
      ).check(Schema.isMinLength(1), Schema.isMaxLength(25)),
      requested: Schema.Boolean,
    },
    errors: prWriteFailures,
  },
  /** One page of its diff, or of one commit's, as the Code tab shows it:
   * read at T3's pace (a minute, ten for a commit) while shown. `head` is
   * the head the tab shows, so a push reads a new diff. */
  diff: {
    input: {
      ...at,
      ...readRevision,
      head: Schema.String,
      commit: Schema.NullOr(PrCommitId),
      cursor: Schema.NullOr(Cursor),
      whitespace: Whitespace,
    },
    state: Part(PrDiffPage),
    errors: prWriteFailures,
  },
  /** One file the host withheld from the diff, read alone (GitHub). */
  diffFile: {
    input: {
      ...at,
      head: Schema.String,
      commit: Schema.NullOr(PrCommitId),
      path: Schema.String.check(Schema.isMaxCodePoints(4096)),
    },
    output: PrDiffFile,
    errors: [...prWriteFailures, PrFileNotInDiff],
  },
  /** A changed file's lines `from` to `to` at `revision` (the head, or the
   * commit shown): its unchanged lines unfolded. */
  unfold: {
    input: {
      ...at,
      head: Schema.String,
      commit: Schema.NullOr(PrCommitId),
      path: Schema.String.check(Schema.isMaxCodePoints(4096)),
      from: Schema.Int.check(Schema.isGreaterThan(0)),
      to: Schema.Int.check(Schema.isGreaterThan(0)),
    },
    output: Schema.Array(Schema.String),
    errors: [...prWriteFailures, PrFileNotInDiff],
  },
  /** The viewer's viewed marks on its files, read every 15 s while shown. */
  viewed: {
    input: { ...at, ...readRevision },
    state: Part(PrFilesViewed),
    errors: prWriteFailures,
  },
  /** Ticks files viewed or unticks them: the host's marks on GitHub, Code's
   * on Bitbucket, each with the revision the tab showed. */
  markViewed: {
    input: {
      ...at,
      files: Schema.Array(PrViewedPress).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(VIEWED_PRESSES),
      ),
    },
    errors: prWriteFailures,
  },
  /** A review: its verdict, summary and line comments, on the head shown. */
  review: {
    input: {
      ...at,
      head: Schema.String,
      verdict: PrVerdictSchema,
      body: Body,
      comments: Schema.Array(PrReviewComment).check(Schema.isMaxLength(REVIEW_COMMENTS)),
    },
    errors: [...prWriteFailures, PrVerdictNotAllowed, PrReviewEmpty, PrHeadMoved, PrReviewCut],
  },
  /** A reply in a review thread, answering its id. */
  reply: {
    input: { ...at, conversationId: Schema.String, body: Body.check(Schema.isMinLength(1)) },
    output: Schema.String,
    errors: [...prWriteFailures, PrCommentNotFound],
  },
  /** A thread's comments past those read, and the cursor past them (GitHub). */
  threadComments: {
    input: { ...at, conversationId: Schema.String, cursor: Schema.String },
    output: Schema.Struct({
      comments: Schema.Array(PrThreadComment),
      next: Schema.NullOr(Schema.String),
    }),
    errors: [...prWriteFailures, PrCommentNotFound],
  },
  /** Who `@` completes, matching `search` (GitHub). */
  mentions: {
    input: { ...at, search: Search },
    output: Schema.Array(PrMention),
    errors: prWriteFailures,
  },
  /** What `#` completes, matching `search` (GitHub). */
  references: {
    input: { ...at, search: Search },
    output: Schema.Array(PrReference),
    errors: prWriteFailures,
  },
  /** The repository's labels, each marked where the pull request has it. */
  labelCandidates: { input: at, output: PrLabelCandidates, errors: prWriteFailures },
  /** Puts labels on, or takes them off. */
  setLabels: {
    input: {
      ...at,
      names: Schema.Array(Schema.String.check(Schema.isMaxCodePoints(100))).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(25),
      ),
      applied: Schema.Boolean,
    },
    errors: prWriteFailures,
  },
  /** Merges it at `head`, the head the tab showed, by `method`; with
   * `auto`, sets it to merge on its own once its requirements are met
   * (GitHub), or now where it already may. A base with a merge queue
   * enqueues it. Answers whether it merged now. */
  merge: {
    input: { ...at, head: Head, method: MergeMethodSchema, auto: Schema.Boolean },
    /** Merged; queued at its head; or auto-merge on. */
    output: Schema.Struct({ outcome: Schema.Literals(["merged", "queued", "auto"]) }),
    errors: [...prActFailures, PrNotOpen, PrReplaced],
  },
  /** Ready for review, back to a draft, closed (declined on Bitbucket),
   * reopened, or auto-merge turned off. */
  act: {
    input: {
      ...at,
      action: Schema.Literals(["ready", "draft", "close", "reopen", "disable-auto-merge"]),
    },
    errors: prActFailures,
  },
  /** Brings the base into its branch, by a merge or a rebase, while its head is `head` (GitHub). */
  updateBranch: {
    input: { ...at, head: Head, method: PrUpdateMethod },
    errors: prActFailures,
  },
  /** Deletes a closed or merged pull request's branch, while it is at `head` (GitHub). */
  deleteBranch: { input: { ...at, head: Head }, errors: prActFailures },
  /** Lets a fork's workflow runs on `head` run (GitHub). */
  approveWorkflows: { input: { ...at, head: Head }, errors: prActFailures },
  /** Opens a pull request reverting this merged one, and answers it (GitHub). */
  revert: { input: at, output: PrRef, errors: prActFailures },
  /** The hand-offs to the thread's agent sent this run, by their keys
   * (`handOffKey`): the same one again isn't sent. */
  handedOff: Schema.Array(Schema.String),
  /** Hands the thread's agent T3's Fix findings: the failing checks, review
   * remarks no line holds and unresolved threads, twenty at most, checks
   * first, with what the host says about each failing check. */
  fixFindings: { input: at, output: HandedTo, errors: handOffFailures },
  /** Hands the thread's agent one finding to fix, in T3's prompt for its kind. */
  fixFinding: {
    input: {
      ...at,
      finding: Schema.Union([
        Schema.TaggedStruct("thread", { id: Schema.String }),
        Schema.TaggedStruct("comment", { id: Schema.String }),
        Schema.TaggedStruct("check", { name: Schema.String, url: Schema.NullOr(Schema.String) }),
      ]),
    },
    output: HandedTo,
    errors: [...handOffFailures, PrCommentNotFound],
  },
  /** Hands the thread's agent T3's Resolve conflicts. */
  resolveConflicts: { input: at, output: HandedTo, errors: handOffFailures },
  /** Hands the thread's agent T3's Explain this PR. */
  explain: { input: at, output: HandedTo, errors: handOffFailures },
});
