// What Code's backend offers of a worktree's Git: where its branch stands
// (the one button's label, read from Git and never stored), what the commit
// dialog shows and the commit of it, a push, and a pull request. Each takes
// the thread and the membership the window shows: one of another thread is
// MEMBERSHIP_NOT_FOUND. These are the window's own: agents reach the same
// acts through `tools-service.ts`, behind their allowed actions. The window
// imports this file: no Node here.

import { CodedError, defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { OperationUnfinished, WorktreeMoved } from "../domain/checkpoints/failures.ts";
import {
  CommitDetached,
  CommitFailed,
  CommitHeld,
  CommitLandedElsewhere,
  CommitOnDefault,
  CommitSettingsChanged,
  CommitStale,
  CommitTimedOut,
  NothingToCommit,
  RepositoryUntrusted,
  Shown,
} from "../domain/commit/failures.ts";
import { DiffFile, FileDiff } from "../domain/diffs/shapes.ts";
import {
  HostAnswerUnreadable,
  HostRefused,
  HostUnreachable,
  NotOnHost,
  PrReadExpired,
  RateLimited,
  SignedOut,
  TokenPermissions,
  TokenUnreadable,
} from "../domain/hosts/failures.ts";
import { Host } from "../domain/hosts/repo.ts";
import { PrAction } from "../domain/prs/detail.ts";
import {
  PrHeadMoved,
  PrHostCannot,
  PrNotAllowed,
  PrRefreshWait,
  TemplateUnreadable,
} from "../domain/prs/failures.ts";
import {
  MERGE_METHOD_LABELS,
  MergeMethodSchema,
  PrBadge,
  PrState,
  PrStatus,
} from "../domain/prs/model.ts";
import {
  PushDiverged,
  PushFailed,
  PushForkHead,
  PushOnDefault,
  PushRedirected,
  PushRejected,
  PushSettingsChanged,
  PushStale,
} from "../domain/push/failures.ts";
import { GitInputInvalid, NoRemote, ObjectId } from "../domain/thread.ts";
import { BranchInvalid } from "../domain/worktrees/failures.ts";
import { gitFailures } from "../repositories/service.ts";
import { AgentWorking } from "../review/service.ts";
import { ChosenRepositories } from "../stored/chosen.ts";
import { StoreFailed } from "../stored/failures.ts";
import { MembershipId, ThreadId } from "../stored/ids.ts";
import { KeptPrs } from "../stored/prs.ts";
import { Failure } from "../stored/repositories.ts";
import { WatchFaces } from "../stored/watches.ts";
import { MembershipNotFound, ThreadNotFound } from "../threads/service.ts";
import { MergeOriginFailed, MergeOriginStale } from "./merge-origin-failures.ts";

export class NoWorktree extends CodedError<NoWorktree>()("NO_WORKTREE", {
  message: "That repository's worktree isn't there.",
  guidance: "Open the thread to make it again.",
}) {}

export class WorktreeBusy extends CodedError<WorktreeBusy>()("WORKTREE_BUSY", {
  message: "Code is still working in that worktree.",
  guidance: "Try again once it's done.",
}) {}

export class PrNotPushed extends CodedError<PrNotPushed>()("PR_NOT_PUSHED", {
  message: "Origin doesn't have this branch as you saw it; no pull request was made.",
  guidance: "Push it, or look at it again.",
}) {}

export class PrNoHost extends CodedError<PrNoHost>()("PR_NO_HOST", {
  message: "Code makes pull requests on GitHub and Bitbucket only.",
  guidance: "Open it on the repository's own host.",
}) {}

/** Where a worktree's branch stands, which names the one button: read from
 * Git each time, never stored. */
export const Standing = Schema.Union([
  /** The worktree's files differ from HEAD's: Commit. `unpushed`: HEAD has
   * commits origin's branch doesn't (a commit of part of the work), so Push
   * is offered too. */
  Schema.TaggedStruct("changes", {
    /** How many files differ from HEAD, counted as the review panel lists them. */
    files: Schema.Int,
    unpushed: Schema.NullOr(Schema.Struct({ head: ObjectId, branch: Schema.String })),
    pushed: Schema.optionalKey(
      Schema.Struct({ head: ObjectId, branch: Schema.String, host: Schema.NullOr(Host) }),
    ),
    /** The branch Git has the worktree on now; null on none. */
    branch: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  /** HEAD has commits origin's branch doesn't, or origin has no such branch: Push. */
  Schema.TaggedStruct("unpushed", {
    head: ObjectId,
    branch: Schema.String,
    /** How many commits go: those origin's branch lacks, or all ahead of the
     * default branch where origin has none. */
    commits: Schema.Int,
  }),
  /** Origin's branch has commits HEAD doesn't: nothing is pushed over them.
   * `command` is Git's own that merges them in, as the person would run it
   * (none where their shell can't take it whole); Code runs it never. */
  Schema.TaggedStruct("diverged", {
    head: Schema.optionalKey(ObjectId),
    remote: Schema.optionalKey(ObjectId),
    branch: Schema.String,
    command: Schema.NullOr(Schema.String),
  }),
  /** Origin's branch is HEAD, with no pull request Code knows: Create PR,
   * where the repository is on a host Code knows. */
  Schema.TaggedStruct("pushed", {
    head: ObjectId,
    branch: Schema.String,
    host: Schema.NullOr(Host),
  }),
  /** Its pull request, from the branch Git has the worktree on: View PR. */
  Schema.TaggedStruct("pr", {
    number: Schema.Int,
    page: Schema.String,
    branch: Schema.optionalKey(Schema.String),
  }),
  /** No change, and nothing ahead of the branch the worktree started from, on `branch`. */
  Schema.TaggedStruct("nothing", { branch: Schema.optionalKey(Schema.String) }),
  /** A repository made here, with no change: it has nowhere to push. */
  Schema.TaggedStruct("local", {}),
  /** On no branch, with no change. */
  Schema.TaggedStruct("detached", {}),
]);
export type Standing = typeof Standing.Type;

/** One repository's standing in a thread's read of them all, or why Git
 * couldn't read it. */
export const StandingRead = Schema.Union([
  Schema.TaggedStruct("read", { standing: Standing }),
  Schema.TaggedStruct("failed", { failure: Failure }),
]);
export type StandingRead = typeof StandingRead.Type;

/** What the commit dialog shows: the worktree as captured once, the files
 * that differ from HEAD, and the folder, for the same commit typed in a
 * terminal. */
export const Look = Schema.Struct({
  head: ObjectId,
  branch: Schema.NullOr(Schema.String),
  tree: ObjectId,
  /** In path order: a renamed file by both its paths. */
  files: Schema.Array(DiffFile),
  folder: Schema.String,
  /** The shell a terminal on this computer reads a command in: none Code
   * can quote for on Windows, whose PowerShell 5.1 mangles quotes. */
  shell: Schema.Literals(["posix", "windows"]),
  defaultBranch: Schema.optionalKey(Schema.String),
  /** The branch on origin the worktree started from, when not the default:
   * like the default branch, one Code commits onto only on a new branch. */
  startBranch: Schema.optionalKey(Schema.String),
  newBranch: Schema.optionalKey(Schema.String),
  remote: Schema.optionalKey(Schema.Boolean),
});
export type Look = typeof Look.Type;

/** A kept pull request as its host last answered, never stored: the last
 * read that worked, when, and why the latest failed, if it did. */
export const PrLive = Schema.Struct({
  status: Schema.NullOr(PrStatus),
  readAt: Schema.NullOr(Schema.Finite),
  failure: Schema.NullOr(Failure),
  retryAt: Schema.optionalKey(Schema.Finite),
  /** Its badge from a light read, only while `status` is null. */
  badge: Schema.optionalKey(PrBadge),
});
export type PrLive = typeof PrLive.Type;

export class NoPr extends CodedError<NoPr>()("NO_PR", {
  message: "Code knows no pull request from this branch yet.",
  agentGuidance:
    "Code looks for one on the host while the thread is shown. open_pull_request takes one already open there now, or opens one once the branch is pushed.",
}) {}

export class ReadyOnHost extends CodedError<ReadyOnHost>()("READY_ON_HOST", {
  message: "Mark this pull request ready on its host.",
  agentGuidance: "Give the person the pull request's page to mark it there.",
}) {}

export class PrNotOpen extends CodedError<PrNotOpen>()("PR_NOT_OPEN", {
  message: "That pull request isn't open, as its host last said.",
  agentGuidance: "read_pull_request says its state.",
}) {}

export class PrReplaced extends CodedError<PrReplaced>()("PR_REPLACED", {
  fields: { merged: Schema.Int, kept: Schema.NullOr(Schema.Int) },
  message: ({ merged, kept }) =>
    kept === null
      ? `Pull request #${merged} merged; this repository is no longer in the thread, so Code kept nothing of it.`
      : `Pull request #${merged} merged; this repository's pull request in Code is now #${kept}, which was left as it is.`,
}) {}

/** How each act reads in a refusal: "it can't be <verb> now". */
const ACT_WORDS: Readonly<Record<PrAction, string>> = {
  merge: "merged",
  ready: "marked ready for review",
  draft: "made a draft",
  close: "closed",
  reopen: "reopened",
  "delete-branch": "rid of its branch",
  "update-branch": "updated with its base",
  "enable-auto-merge": "set to merge on its own",
  "disable-auto-merge": "kept from merging on its own",
  revert: "reverted",
  "approve-workflows": "given workflows to approve",
};

export class PrNotNow extends CodedError<PrNotNow>()("PR_NOT_NOW", {
  fields: { action: PrAction, state: PrState },
  message: ({ action, state }) =>
    `This pull request is ${state === "open" ? "open" : state === "draft" ? "a draft" : state}: it can't be ${ACT_WORDS[action]} now.`,
  agentGuidance: "read_pull_request says its state and what the viewer may do.",
}) {}

export class PrNoWorkflowsWaiting extends CodedError<PrNoWorkflowsWaiting>()(
  "PR_NO_WORKFLOWS_WAITING",
  {
    message: "No workflow run of this pull request waits for approval: only a fork's do.",
    agentGuidance: "read_pull_request says how many wait (workflowApprovals).",
  },
) {}

/** The repository doesn't allow merging by `method`, as its host said just now. */
export class PrMethodNotAllowed extends CodedError<PrMethodNotAllowed>()("PR_METHOD_NOT_ALLOWED", {
  fields: { method: MergeMethodSchema },
  message: ({ method }) =>
    `This repository doesn't allow ${MERGE_METHOD_LABELS[method].toLowerCase()}.`,
  agentGuidance: "read_pull_request says the methods it allows (mergeMethods).",
}) {}

/** How a write is refused before it reaches the host: checked there and then,
 * against what the pull request takes (`takes`). */
export const prStateChecks = [PrMethodNotAllowed, PrNotNow, PrNoWorkflowsWaiting];
export const prWriteChecks = [PrHostCannot, PrNotAllowed, ...prStateChecks];

export class NothingToWatch extends CodedError<NothingToWatch>()("NOTHING_TO_WATCH", {
  message: "This thread has no open pull request for Watch PR to follow.",
  guidance: "Create a pull request from the Git button first.",
  agentGuidance: "Push, then open_pull_request, before turning Watch on.",
}) {}

const at = { threadId: ThreadId, membershipId: MembershipId };

export const captureFailures = [WorktreeMoved, OperationUnfinished];
export const prFailures = [
  SignedOut,
  NotOnHost,
  RateLimited,
  HostRefused,
  HostUnreachable,
  TokenPermissions,
  HostAnswerUnreadable,
  PrReadExpired,
  TokenUnreadable,
];
export const atFailures = [
  MembershipNotFound,
  NoWorktree,
  StoreFailed,
  GitInputInvalid,
  ...gitFailures,
];

/** How long the person's own commit, push and merge may take: Git gives their
 * hooks, signing and the network ten minutes, with checks on either side. */
export const OWN_GIT_WAITS = "15 minutes";

export const gitService = defineService("git", {
  /** The memberships whose commit or push Git has been on for over ten
   * seconds: a hook or a signing prompt may be waiting in another window. */
  stillWaiting: Schema.Array(MembershipId),
  /** Every membership's pull request, as Code keeps it. */
  pullRequests: KeptPrs,
  /** Each kept pull request as its host last answered, by its key
   * (`prKey`): one snapshot, read on Code's one pull request lane. */
  prStatuses: Schema.Record(Schema.String, PrLive),
  /** The repository each thread's details card has chosen, as the person left it;
   * a thread not in it acts on its first whose worktree is there. */
  chosen: ChosenRepositories,
  /** Keeps the membership as the one the thread's details card has chosen. */
  choose: { input: at, errors: [MembershipNotFound, StoreFailed] },
  /** Each watching thread's Watch PR: on, or paused after three wakes with
   * nothing from the person. A thread not in it isn't watched. */
  watches: WatchFaces,
  /** Turns the thread's Watch PR on or off: one switch over all its open
   * pull requests, which wakes its agent on failed or passing checks, new comments and reviews, and conflicts
   * from people who can write to the repository. */
  watch: {
    input: { threadId: ThreadId, on: Schema.Boolean },
    errors: [ThreadNotFound, NothingToWatch, StoreFailed],
  },
  /** Watches again after a pause, waking the agent for what waits. */
  resume: { input: { threadId: ThreadId }, errors: [ThreadNotFound, StoreFailed] },
  /** A count that moves when the thread's worktrees may have changed: a window reads its Git again. */
  localChanges: {
    input: { threadId: ThreadId },
    state: Schema.Finite,
    errors: [ThreadNotFound, StoreFailed],
  },
  /** Where the branch stands, read from Git. Unless `localOnly`, a pushed
   * branch with no pull request kept is looked up on its host through the
   * lane, held for its minute; `again` (the person's Try again) asks now. A
   * lookup that fails is its failure, never "no pull request". */
  standing: {
    input: {
      ...at,
      localOnly: Schema.optionalKey(Schema.Boolean),
      again: Schema.optionalKey(Schema.Boolean),
    },
    output: Standing,
    errors: [...atFailures, ...captureFailures, ...prFailures],
  },
  /** Looks for each of the thread's repositories that could have an open
   * pull request Code doesn't keep (a named branch other than its default,
   * by the branch its standing last read) on its host, through the lane at
   * its pace, and keeps one found; runs no Git. `again` (the person's Try
   * again) asks now; `membershipId`, that repository alone. Answers each
   * that couldn't be looked up, with why: never read as no pull request. */
  discoverPrs: {
    input: {
      threadId: ThreadId,
      membershipId: Schema.optionalKey(MembershipId),
      again: Schema.optionalKey(Schema.Boolean),
    },
    output: Schema.Record(MembershipId, Failure),
    errors: [ThreadNotFound, StoreFailed],
  },
  /** Where each of the thread's repositories whose worktree is there
   * stands, in one call: each read as `standing` reads it, or why it
   * couldn't be, by membership. */
  standings: {
    input: { threadId: ThreadId, localOnly: Schema.optionalKey(Schema.Boolean) },
    output: Schema.Record(MembershipId, StandingRead),
    errors: [ThreadNotFound, StoreFailed],
  },
  /** The worktree captured once, as the commit dialog shows it. */
  look: { input: at, output: Look, errors: [...atFailures, ...captureFailures, ThreadNotFound] },
  /** One file the dialog lists, drawn: between `from` and `to`, the capture
   * it showed or what a hook changed. */
  file: {
    input: { ...at, from: ObjectId, to: ObjectId, file: DiffFile },
    output: FileDiff,
    errors: atFailures,
  },
  /** A commit message for the picked files, in the person's writing style;
   * none when no model answered in time. */
  draftCommit: {
    input: { ...at, shown: Shown },
    output: Schema.NullOr(Schema.String),
    errors: atFailures,
  },
  /** Commits exactly what was shown, as the person's Git does: their hooks
   * and signing; refused if any of it moved. Answers what a hook changed. */
  commit: {
    timeout: OWN_GIT_WAITS,
    input: {
      ...at,
      shown: Shown,
      message: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxCodePoints(20_000)),
      newBranch: Schema.optionalKey(Schema.String.check(Schema.isMaxCodePoints(255))),
    },
    output: Schema.Struct({
      commit: ObjectId,
      branch: Schema.String,
      /** The tree Code handed Git, against which a hook's changes are drawn. */
      handed: ObjectId,
      /** The files a hook changed in the commit, against what Code handed Git. */
      hookChanged: Schema.Array(DiffFile),
    }),
    errors: [
      ...atFailures,
      ...captureFailures,
      WorktreeBusy,
      BranchInvalid,
      CommitStale,
      CommitOnDefault,
      CommitDetached,
      NothingToCommit,
      CommitFailed,
      RepositoryUntrusted,
      CommitTimedOut,
      CommitLandedElsewhere,
      CommitHeld,
      AgentWorking,
      ThreadNotFound,
      CommitSettingsChanged,
    ],
  },
  /** Merges origin's branch into the worktree at the two commits the
   * divergence read showed (`merge-origin.ts`); refused if either moved. */
  mergeOrigin: {
    timeout: OWN_GIT_WAITS,
    input: { ...at, head: ObjectId, remote: ObjectId, branch: Schema.String },
    errors: [
      ...atFailures,
      ...captureFailures,
      AgentWorking,
      ThreadNotFound,
      RepositoryUntrusted,
      MergeOriginFailed,
      MergeOriginStale,
      WorktreeBusy,
    ],
  },
  /** Pushes `head`, the commit the button showed, to the worktree's branch
   * on origin, as the person's Git does; never forced. */
  push: {
    timeout: OWN_GIT_WAITS,
    input: { ...at, head: ObjectId },
    output: Schema.Struct({ commit: ObjectId, branch: Schema.String }),
    errors: [
      ...atFailures,
      WorktreeBusy,
      RepositoryUntrusted,
      PushStale,
      PushForkHead,
      PushOnDefault,
      NoRemote,
      PushRedirected,
      PushSettingsChanged,
      PushDiverged,
      PushRejected,
      PushFailed,
      AgentWorking,
      ThreadNotFound,
    ],
  },
  /** The subject of the worktree's HEAD commit: Create PR's title until a
   * draft is there, and where none could be made. */
  prSubject: { input: at, output: Schema.String, errors: atFailures },
  /** A pull request's title and body from the branch's commits, following
   * the repository's template where the person said to; `drafted` is false
   * when no model answered in time, and then the title is HEAD's subject
   * and only the template is there. */
  draftPr: {
    input: at,
    output: Schema.Struct({
      title: Schema.String,
      body: Schema.String,
      drafted: Schema.Boolean,
      branch: Schema.optionalKey(Schema.String),
      base: Schema.optionalKey(Schema.String),
      commits: Schema.optionalKey(Schema.Int),
    }),
    errors: [...atFailures, TemplateUnreadable],
  },
  /** Marks a draft pull request ready for review, on a host Code does it on. */
  markReady: {
    input: at,
    errors: [
      MembershipNotFound,
      StoreFailed,
      NoPr,
      PrNotOpen,
      ReadyOnHost,
      ...prWriteChecks,
      PrHeadMoved,
      ...prFailures,
      ...gitFailures,
    ],
  },
  refreshPr: {
    input: at,
    errors: [MembershipNotFound, StoreFailed, NoPr, PrRefreshWait, ...prFailures, ...gitFailures],
  },
  /** The pull request from the worktree's branch, pushed at `head`, into
   * the branch it started from: one the host already has is taken, never a second
   * made. */
  createPr: {
    input: {
      ...at,
      head: ObjectId,
      title: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxCodePoints(256)),
      body: Schema.String.check(Schema.isMaxCodePoints(60_000)),
      draft: Schema.Boolean,
    },
    output: Schema.Struct({ number: Schema.Int, page: Schema.String, made: Schema.Boolean }),
    errors: [...atFailures, PrNotPushed, PrNoHost, PushForkHead, ...prFailures],
  },
});
