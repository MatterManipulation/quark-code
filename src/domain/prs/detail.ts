// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/contracts/src/pullRequest.ts (PullRequestCapabilities, PullRequestViewerPermissions, the detail and activity shapes), packages/source-control-github/src/server/GitHubPullRequestProvider.ts (CAPABILITIES, gitHubViewerPermissions), packages/source-control-github/src/server/gitHubPullRequestJson.ts (toCanWrite, toCanTriage, IMMEDIATELY_MERGEABLE), packages/source-control-bitbucket/src/server/BitbucketPullRequestProvider.ts (CAPABILITIES, bitbucketViewerPermissions) and apps/server/src/pullRequest/PullRequestService.ts (ACTION_ACCESS_REFUSALS).
//
// What a host can do with a pull request (`PrCapabilities`, per host) and
// what its viewer may (`PrViewerPermissions`, per pull request): a control
// shows, and an act runs, only where both include it (`can`). Then a pull
// request's detail and activity as both hosts read into one shape. Stacks
// are out of scope, so T3's stack flags are left out. The window
// imports this file: no Node here.
import * as Schema from "effect/Schema";
import type { Host } from "../hosts/repo.ts";
import { Account, MergeMethodSchema, PrRef, PrState, ReadHead } from "./model.ts";

export const PrAction = Schema.Literals([
  "merge",
  "ready",
  "draft",
  "close",
  "reopen",
  "delete-branch",
  "update-branch",
  "enable-auto-merge",
  "disable-auto-merge",
  "revert",
  "approve-workflows",
]);
export type PrAction = typeof PrAction.Type;

export const PrAct = Schema.Literals([
  ...PrAction.literals,
  "edit",
  "comment",
  "edit-comment",
  "react",
  "resolve",
  "request-reviewers",
  "labels",
  "review",
  "line-comment",
  "range-comment",
  "reply",
  "viewed",
]);
export type PrAct = typeof PrAct.Type;

export const isPrAction = (act: PrAct): act is PrAction =>
  PrAction.literals.some((action) => action === act);

export const PrUpdateMethod = Schema.Literals(["merge", "rebase"]);
export const PrVerdict = Schema.Literals(["comment", "approve", "request-changes"]);
export type PrVerdict = typeof PrVerdict.Type;

export const PrCapabilities = Schema.Struct({
  diff: Schema.Boolean,
  comment: Schema.Boolean,
  actions: Schema.Array(PrAction),
  mergeMethods: Schema.Array(MergeMethodSchema),
  deleteBranch: Schema.optionalKey(Schema.Boolean),
  /** Absent where it cannot at all. */
  updateMethods: Schema.optionalKey(Schema.Array(PrUpdateMethod)),
  search: Schema.Boolean,
  reactions: Schema.optionalKey(Schema.Boolean),
  /** Where viewed marks live: on the host, or kept by Code. */
  viewedFiles: Schema.optionalKey(Schema.Literals(["host", "environment"])),
  review: Schema.Struct({
    inlineComment: Schema.Boolean,
    /** A line comment can cover a range; absent means one line. */
    rangeComment: Schema.optionalKey(Schema.Boolean),
    reply: Schema.Boolean,
    resolve: Schema.Boolean,
    verdicts: Schema.Array(PrVerdict),
  }),
  reviewers: Schema.Struct({
    request: Schema.Boolean,
    listCandidates: Schema.Boolean,
    searchCandidates: Schema.optionalKey(Schema.Boolean),
  }),
  edit: Schema.optionalKey(
    Schema.Struct({
      changeRequest: Schema.Boolean,
      comment: Schema.Boolean,
      maintainerEdits: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  labels: Schema.optionalKey(Schema.Boolean),
  /** The host searches the repository's users, so `@login` completes. */
  mentions: Schema.optionalKey(Schema.Boolean),
  referenceSigils: Schema.optionalKey(Schema.Array(Schema.Literals(["#", "!"]))),
  /** Every head gets at least one check: none for a while means none reported. */
  checksAlwaysReport: Schema.optionalKey(Schema.Boolean),
  /** One file the paged diff withheld as too large can be read alone. */
  withheldFileDiff: Schema.optionalKey(Schema.Boolean),
});
export type PrCapabilities = typeof PrCapabilities.Type;

/** What the viewer may do with one pull request. Unreported host permissions are granted. */
export const PrViewerPermissions = Schema.Struct({
  actions: Schema.Array(PrAction),
  comment: Schema.Boolean,
  resolve: Schema.Boolean,
  verdicts: Schema.Array(PrVerdict),
  requestReviewers: Schema.Boolean,
  updateMethods: Schema.optionalKey(Schema.Array(PrUpdateMethod)),
  labels: Schema.optionalKey(Schema.Boolean),
  maintainerEdits: Schema.optionalKey(Schema.Boolean),
  /** May change the title and description; absent where the host doesn't say. */
  editChangeRequest: Schema.optionalKey(Schema.Boolean),
});
export type PrViewerPermissions = typeof PrViewerPermissions.Type;

const GITHUB: PrCapabilities = {
  diff: true,
  comment: true,
  actions: [
    "merge",
    "ready",
    "draft",
    "close",
    "reopen",
    "delete-branch",
    "update-branch",
    "enable-auto-merge",
    "disable-auto-merge",
    "revert",
    "approve-workflows",
  ],
  mergeMethods: ["merge", "squash", "rebase"],
  deleteBranch: true,
  updateMethods: ["merge", "rebase"],
  search: true,
  reactions: true,
  mentions: true,
  referenceSigils: ["#"],
  viewedFiles: "host",
  review: {
    inlineComment: true,
    rangeComment: true,
    reply: true,
    resolve: true,
    verdicts: ["comment", "approve", "request-changes"],
  },
  reviewers: { request: true, listCandidates: true, searchCandidates: true },
  edit: { changeRequest: true, comment: true, maintainerEdits: true },
  labels: true,
  // Statuses and check runs land on the head commit itself and are read whole, so an empty list
  // after a push is CI that never started rather than a read that saw nothing.
  checksAlwaysReport: true,
  withheldFileDiff: true,
};

/** No endpoint reopens a declined pull request, and nothing documented moves
 * one in or out of draft, so neither is offered rather than failing when pressed. */
const BITBUCKET: PrCapabilities = {
  diff: true,
  comment: true,
  actions: ["merge", "close"],
  mergeMethods: ["merge", "squash", "rebase"],
  search: true,
  reactions: false,
  mentions: false,
  referenceSigils: [],
  review: {
    inlineComment: true,
    reply: true,
    resolve: true,
    verdicts: ["comment", "approve", "request-changes"],
  },
  reviewers: { request: true, listCandidates: true, searchCandidates: false },
  edit: { changeRequest: true, comment: true },
  // Bitbucket PR properties are shared, not per-reader viewed marks.
  viewedFiles: "environment",
};

/** What a host can do with a pull request. */
export const capabilitiesOf = (host: Host): PrCapabilities =>
  host === "github.com" ? GITHUB : BITBUCKET;

/** States in which `gh pr merge --auto` merges at once instead of arming auto-merge. */
export const IMMEDIATELY_MERGEABLE: ReadonlySet<string> = new Set([
  "CLEAN",
  "HAS_HOOKS",
  "UNSTABLE",
]);

/**
 * GitHub answers null only to a GitHub App installation, and no API says what an installation
 * may do, so null is granted and GitHub refuses whatever the app was not given.
 */
export const toCanWrite = (viewerPermission: string | null | undefined): boolean => {
  if (viewerPermission === null) return true;
  switch (viewerPermission?.trim().toUpperCase()) {
    case "ADMIN":
    case "MAINTAIN":
    case "WRITE":
      return true;
    default:
      return false;
  }
};

export const toCanTriage = (viewerPermission: string | null | undefined): boolean =>
  viewerPermission?.trim().toUpperCase() === "TRIAGE" || toCanWrite(viewerPermission);

export interface GitHubViewerAccess {
  readonly canWrite: boolean;
  readonly canDeleteBranch?: boolean;
  readonly canTriage: boolean;
  readonly canUpdate: boolean;
  readonly didAuthor: boolean;
  /** Permitted and update needed; false also covers current branches. Absent if unread. */
  readonly canUpdateBranch?: boolean;
  /** Detail-only readiness; omitted by the lightweight action permission read. */
  readonly canMergeNow?: boolean;
  readonly autoMergeAllowed: boolean;
}

/**
 * Asking somebody else for a review needs write access, which is the one thing here an author
 * cannot do on their own pull request: GitHub shows an outside contributor the reviewer control
 * and refuses the request behind it.
 */
export const gitHubViewerPermissions = (
  access: GitHubViewerAccess & {
    /** T3's `canEditMaintainerEdits`: an open fork's own author, the fork a person's. */
    readonly canEditMaintainerEdits?: boolean;
  },
): PrViewerPermissions => ({
  actions: [
    ...(access.canDeleteBranch === true ? (["delete-branch"] as const) : []),
    // Keep disabling available if the repository has since turned auto-merge off.
    ...(access.canWrite
      ? ([
          "merge",
          ...(access.autoMergeAllowed && access.canMergeNow !== true
            ? (["enable-auto-merge"] as const)
            : []),
          "disable-auto-merge",
          "revert",
          "approve-workflows",
        ] as const)
      : []),
    ...(access.canUpdate ? (["ready", "draft", "close", "reopen"] as const) : []),
    ...(access.canUpdateBranch === true ? (["update-branch"] as const) : []),
  ],
  comment: true,
  resolve: access.canWrite || access.didAuthor,
  // Authors may comment on their own PRs, but GitHub rejects their approvals and change requests.
  verdicts: access.didAuthor ? ["comment"] : GITHUB.review.verdicts,
  requestReviewers: access.canWrite,
  ...(access.canUpdateBranch === true ? { updateMethods: GITHUB.updateMethods ?? [] } : {}),
  labels: access.canTriage,
  ...(access.canEditMaintainerEdits === undefined
    ? {}
    : { maintainerEdits: access.canEditMaintainerEdits }),
  editChangeRequest: access.canUpdate,
});

/** Whether the viewer may turn maintainers' edits on or off: T3's
 * `canEditPullRequestMaintainerEdits`. */
export const canEditMaintainerEdits = (
  detail: Pick<PrDetail, "state" | "capabilities" | "viewer" | "fork">,
): boolean =>
  (detail.state === "open" || detail.state === "draft") &&
  detail.capabilities.edit?.maintainerEdits === true &&
  detail.viewer.permissions.maintainerEdits === true &&
  detail.fork !== null;

/** Whether the branch may be deleted: T3's `canDeletePullRequestBranch`. */
export const canDeleteBranch = (
  detail: Pick<PrDetail, "state" | "capabilities" | "viewer">,
): boolean =>
  detail.state !== "open" &&
  detail.state !== "draft" &&
  detail.capabilities.deleteBranch === true &&
  can(detail.capabilities, detail.viewer.permissions, "delete-branch");

/**
 * Bitbucket lets the author of a pull request decline their own with no more than read access,
 * and the permission response says nothing about who opened this one — so withholding the
 * control from the one person entitled to it is the worse of the two mistakes.
 */
export const bitbucketViewerPermissions = (input: {
  readonly canWrite: boolean;
}): PrViewerPermissions => ({
  actions: BITBUCKET.actions.filter((action) => action !== "merge" || input.canWrite),
  comment: true,
  resolve: true,
  verdicts: BITBUCKET.review.verdicts,
  requestReviewers: true,
});

/** Whether the host can do `action` and the viewer may: T3's `can(action)`. */
export const can = (
  capabilities: PrCapabilities,
  viewer: PrViewerPermissions,
  action: PrAction,
): boolean => capabilities.actions.includes(action) && viewer.actions.includes(action);

/** The states each act takes a pull request in: T3's menu offers it only there. */
export const ACTION_STATES: Readonly<Record<PrAction, readonly PrState[]>> = {
  merge: ["open"],
  "enable-auto-merge": ["open"],
  ready: ["draft"],
  draft: ["open"],
  close: ["open", "draft"],
  reopen: ["closed"],
  "disable-auto-merge": ["open", "draft"],
  "update-branch": ["open", "draft"],
  revert: ["merged"],
  "delete-branch": ["merged", "closed"],
  "approve-workflows": ["open", "draft"],
};

/** Whether the pull request, as read, takes `action` now: the states T3
 * offers it in and, to approve workflows, a run waiting. The one rule for
 * what read_pull_request offers, what an agent's card asks and what a
 * write sends; the window's controls follow it too. */
export const takes = (
  action: PrAction,
  pr: { readonly state: PrState; readonly workflowApprovals?: number },
): boolean =>
  ACTION_STATES[action].includes(pr.state) &&
  (action !== "approve-workflows" || (pr.workflowApprovals ?? 0) > 0);

/** Why the viewer may not do `action`, in T3's words. */
export const ACTION_ACCESS_REFUSALS: Readonly<Record<PrAction, string>> = {
  merge: "You need write access on this repository to merge.",
  ready:
    "You need write access on this repository, or to have opened this change request, to mark it ready for review.",
  draft:
    "You need write access on this repository, or to have opened this change request, to return it to a draft.",
  close:
    "You need write access on this repository, or to have opened this change request, to close it.",
  // T3's words, with what GitHub also asks: its own setting for updating branches.
  "update-branch":
    "You need write access on this repository, or to have opened this change request, to update its branch, and the repository has to allow updating branches.",
  reopen:
    "You need write access on this repository, or to have opened this change request, to reopen it.",
  "enable-auto-merge":
    "Auto-merge needs write access on this repository, and the repository has to allow it.",
  "disable-auto-merge":
    "You need write access on this repository to stop it being merged for you once it is ready.",
  revert: "You need write access on this repository to open a revert pull request.",
  "delete-branch": "You need write access on the source repository to delete its branch.",
  "approve-workflows":
    "You need write access on this repository to approve workflows from a fork pull request.",
};

/** What the viewer's account may do with the pull request, and which
 * merge methods its repository allows. */
export const PrStanding = Schema.Struct({
  permissions: PrViewerPermissions,
  mergeMethods: Schema.Struct({
    merge: Schema.Boolean,
    squash: Schema.Boolean,
    rebase: Schema.Boolean,
  }),
});
export type PrStanding = typeof PrStanding.Type;

/** One of a fork's workflow runs that waits for a maintainer, as its card
 * names it: its id, which the approval takes, its workflow's name and its
 * run number. */
export interface PrWorkflowRun {
  readonly id: number;
  readonly name: string;
  readonly number: number;
}

/** The viewer's standing as a host's one read of it answers, and what
 * GitHub's same read says of the pull request: its title, whether it is
 * open, its fork, and whether its base merges through a queue. Bitbucket's
 * read names none of these. */
export interface StandingRead {
  readonly standing: PrStanding;
  readonly pull?: {
    readonly title: string;
    readonly open: boolean;
    /** Open, a draft, closed or merged: each its own. */
    readonly state: PrState;
    readonly head: ReadHead;
    readonly headBranch: string;
    readonly base: string;
    readonly fork: PrDetail["fork"];
    readonly mergeQueue: boolean;
  };
}

export const PrLabel = Schema.Struct({
  name: Schema.String,
  color: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
});

/** A verdict as a reviewer gave it. */
export const PrReviewState = Schema.Literals([
  "approved",
  "changes_requested",
  "commented",
  "dismissed",
]);

export const PrReviewer = Schema.Struct({
  account: Account,
  /** A team is asked as one; only GitHub has them. */
  kind: Schema.Literals(["user", "team"]),
  /** Asked for and not yet answered. */
  requested: Schema.Boolean,
  /** Their latest verdict, when, and on which head (Bitbucket says none). */
  verdict: Schema.NullOr(PrReviewState),
  at: Schema.NullOr(Schema.String),
  commit: Schema.NullOr(Schema.String),
});
export type PrReviewer = typeof PrReviewer.Type;

export const PrMergeability = Schema.Literals(["mergeable", "conflicting", "unknown"]);

/** The eight reactions GitHub takes, in T3's order (`PULL_REQUEST_REACTION_ORDER`). */
export const PrReactionContent = Schema.Literals([
  "thumbs-up",
  "thumbs-down",
  "laugh",
  "hooray",
  "confused",
  "heart",
  "rocket",
  "eyes",
]);
export type PrReactionContent = typeof PrReactionContent.Type;

/** One reaction on a comment: how many gave it, and whether the viewer did. */
export const PrReaction = Schema.Struct({
  content: PrReactionContent,
  count: Schema.Int,
  viewerHasReacted: Schema.Boolean,
});
export type PrReaction = typeof PrReaction.Type;

/** A pull request's detail, as both hosts read it. */
export const PrDetail = Schema.Struct({
  ref: PrRef,
  title: Schema.String,
  body: Schema.String,
  author: Schema.NullOr(Account),
  state: PrState,
  head: ReadHead,
  headBranch: Schema.String,
  base: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  mergedAt: Schema.NullOr(Schema.String),
  closedAt: Schema.NullOr(Schema.String),
  /** Line and file counts; Bitbucket's detail carries none. */
  additions: Schema.NullOr(Schema.Int),
  deletions: Schema.NullOr(Schema.Int),
  changedFiles: Schema.NullOr(Schema.Int),
  reviewers: Schema.Array(PrReviewer),
  labels: Schema.Array(PrLabel),
  mergeability: PrMergeability,
  /** Commits the base has that the head lacks, where the host says (GitHub). */
  behindBy: Schema.NullOr(Schema.Int),
  /** Auto-merge as the host has it now; null on a host that has none (Bitbucket). */
  autoMerge: Schema.NullOr(
    Schema.Union([
      Schema.TaggedStruct("off", {}),
      /** The host merges it once its requirements are met, by `method` where it says. */
      Schema.TaggedStruct("on", { method: Schema.NullOr(MergeMethodSchema) }),
    ]),
  ),
  /** Its base merges through a merge queue (GitHub): a merge enqueues it. */
  mergeQueue: Schema.Boolean,
  /** The head's own repository where it is another's, a fork (GitHub). */
  fork: Schema.NullOr(
    Schema.Struct({
      /** `owner/name`, where GitHub still has it. */
      repository: Schema.NullOr(Schema.String),
      /** Maintainers may push to its branch. */
      maintainerEdits: Schema.Boolean,
    }),
  ),
  /** The fork's workflow runs on the head that wait for a maintainer's approval (GitHub). */
  workflowApprovals: Schema.Int,
  capabilities: PrCapabilities,
  viewer: PrStanding,
  /** Who Code signs in to the host as. */
  me: Account,
});
export type PrDetail = typeof PrDetail.Type;
/** A detail as a host's reader makes it: who Code signs in as is the Hosts' to add. */
export type HostDetail = Omit<PrDetail, "me">;

/** A comment on the conversation, or a review's own words with its verdict.
 * `id` is the one an edit or a reaction names: GitHub's node id, Bitbucket's
 * comment number. */
export const PrComment = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["issue-comment", "review"]),
  author: Schema.NullOr(Account),
  body: Schema.String,
  at: Schema.String,
  url: Schema.NullOr(Schema.String),
  verdict: Schema.NullOr(PrReviewState),
  /** The head a review was given on; null for a comment, and on Bitbucket. */
  commit: Schema.NullOr(Schema.String),
  reactions: Schema.Array(PrReaction),
  /** The viewer may edit its words: a review's own never are. */
  canEdit: Schema.Boolean,
});
export type PrComment = typeof PrComment.Type;

export const PrThreadComment = Schema.Struct({
  id: Schema.String,
  author: Schema.NullOr(Account),
  body: Schema.String,
  at: Schema.String,
  url: Schema.NullOr(Schema.String),
  reactions: Schema.Array(PrReaction),
  canEdit: Schema.Boolean,
});
export type PrThreadComment = typeof PrThreadComment.Type;

/** A review conversation on a line, its `id` the one a reply or resolve names. */
export const PrReviewThread = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  /** Null once its line left the diff. */
  line: Schema.NullOr(Schema.Int),
  side: Schema.Literals(["left", "right"]),
  resolved: Schema.Boolean,
  outdated: Schema.Boolean,
  comments: Schema.Array(PrThreadComment),
  /** All its comments, those read or not. */
  commentCount: Schema.Int,
  /** Where the comments past those read start, on a host that pages them (GitHub). */
  moreComments: Schema.NullOr(Schema.String),
});
export type PrReviewThread = typeof PrReviewThread.Type;

export const PrCommit = Schema.Struct({
  oid: Schema.String,
  headline: Schema.String,
  at: Schema.String,
  author: Schema.NullOr(Schema.String),
});
export type PrCommit = typeof PrCommit.Type;

/** Lines added and removed in one kind of file. */
const KindLines = Schema.Struct({ additions: Schema.Int, deletions: Schema.Int });

/** The diff stat split by kind of file (T3's `PullRequestChangeBreakdown`):
 * null where the host listed too many files to count them all. */
export const PrBreakdown = Schema.NullOr(
  Schema.Struct({
    code: KindLines,
    tests: KindLines,
    mocks: KindLines,
    generated: KindLines,
    docs: KindLines,
  }),
);
export type PrBreakdown = typeof PrBreakdown.Type;

/** Someone the viewer may ask for a review (T3's `PullRequestReviewerCandidate`):
 * `id` is what the host takes, a login or a team's slug on GitHub, an
 * account's uuid on Bitbucket. */
export const PrReviewerCandidate = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["user", "team"]),
  /** The name the host shows: a login, a team's org/slug, a display name. */
  name: Schema.String,
  requested: Schema.Boolean,
});
export type PrReviewerCandidate = typeof PrReviewerCandidate.Type;

export const PrReviewerCandidates = Schema.Struct({
  candidates: Schema.Array(PrReviewerCandidate),
  /** The host has more than it listed. */
  truncated: Schema.Boolean,
});
export type PrReviewerCandidates = typeof PrReviewerCandidates.Type;

/** A label the repository has, and whether this pull request has it. */
export const PrLabelCandidate = Schema.Struct({
  name: Schema.String,
  color: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  applied: Schema.Boolean,
});

export const PrLabelCandidates = Schema.Struct({
  candidates: Schema.Array(PrLabelCandidate),
  truncated: Schema.Boolean,
});
export type PrLabelCandidates = typeof PrLabelCandidates.Type;

/** What has been said and done on a pull request, oldest first. */
export const PrActivity = Schema.Struct({
  comments: Schema.Array(PrComment),
  threads: Schema.Array(PrReviewThread),
  commits: Schema.Array(PrCommit),
  /** More threads than one read holds: the rest are on the host. */
  threadsTruncated: Schema.Boolean,
});
export type PrActivity = typeof PrActivity.Type;

/** Whether the viewer may change the title and description: T3's
 * `canEditPullRequestChangeRequest`, where a host that doesn't say lets its
 * author and anyone who may merge. */
export const canEditChangeRequest = (
  detail: Pick<PrDetail, "author" | "capabilities" | "viewer" | "me">,
): boolean => {
  if (detail.capabilities.edit?.changeRequest !== true) return false;
  const said = detail.viewer.permissions.editChangeRequest;
  if (said !== undefined) return said;
  return (
    (detail.author !== null && detail.author.id === detail.me.id) ||
    detail.viewer.permissions.actions.includes("merge")
  );
};

/** Whether a host can do a write at all, as its capabilities say. */
export const supportsPrAct = (capabilities: PrCapabilities, act: PrAct): boolean => {
  switch (act) {
    case "edit":
      return capabilities.edit?.changeRequest === true;
    case "comment":
      return capabilities.comment;
    case "edit-comment":
      return capabilities.edit?.comment === true;
    case "react":
      return capabilities.reactions === true;
    case "resolve":
      return capabilities.review.resolve;
    case "request-reviewers":
      return capabilities.reviewers.request;
    case "labels":
      return capabilities.labels === true;
    case "review":
      return capabilities.review.verdicts.length > 0;
    case "line-comment":
      return capabilities.review.inlineComment;
    case "range-comment":
      return capabilities.review.inlineComment && capabilities.review.rangeComment === true;
    case "reply":
      return capabilities.review.reply;
    case "viewed":
      return capabilities.viewedFiles !== undefined;
    default:
      return capabilities.actions.includes(act);
  }
};
