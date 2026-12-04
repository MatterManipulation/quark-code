// How making, setting up and removing a worktree fail. No Node here: the
// window reads these too.
import * as Schema from "effect/Schema";
import { CodedError } from "../coded.ts";

export class BranchInvalid extends CodedError<BranchInvalid>()("BRANCH_INVALID", {
  fields: { branch: Schema.String },
  message: ({ branch }) => `${branch} isn't a branch name Git takes.`,
}) {}

export class BranchGone extends CodedError<BranchGone>()("BRANCH_GONE", {
  fields: { branch: Schema.String, repository: Schema.String },
  message: ({ branch, repository }) =>
    `${repository} has no branch ${branch} to make its worktree on.`,
}) {}

/** A pull request's head branch whose name the clone has already, on no
 * thread of Code's: kept from a thread deleted since. */
export class BranchTaken extends CodedError<BranchTaken>()("BRANCH_TAKEN", {
  fields: { branch: Schema.String },
  message: ({ branch }) => `Code's clone has a branch ${branch} already, from a thread gone since.`,
  guidance: "Delete that branch in the clone, or open the pull request on the host.",
}) {}

/** A new branch by the name asked for, which there is already: another name
 * is never taken in its place. */
export class BranchExists extends CodedError<BranchExists>()("BRANCH_EXISTS", {
  fields: { branch: Schema.String, repository: Schema.String },
  message: ({ branch, repository }) =>
    `${repository} has a branch ${branch} already, in Code's clone or on origin; no other name was taken.`,
  guidance: "Choose another name.",
  agentGuidance: "newBranch names a new branch; branch is where it starts.",
}) {}

/** Past this many, the branches a failure lists are cut short. */
export const BRANCHES_LISTED = 100;

export class StartBranchMissing extends CodedError<StartBranchMissing>()("START_BRANCH_MISSING", {
  fields: {
    branch: Schema.String,
    /** Origin's branches as last fetched, the default first: at most
     * `BRANCHES_LISTED`, with how many more there are. */
    branches: Schema.Array(Schema.String),
    more: Schema.Int,
  },
  message: ({ branch, branches, more }) =>
    branches.length === 0
      ? `Origin has no branch ${branch} to start from, and no branches as last fetched.`
      : `Origin has no branch ${branch} to start from; it has ${branches.length + more} as last fetched.`,
  guidance:
    "Start from one of origin's branches (branches lists them, the default first). One pushed since the last fetch is there once the repository is refreshed.",
}) {}

/** A worktree's start is chosen before it is made, and kept after. */
export class StartBranchKept extends CodedError<StartBranchKept>()("START_BRANCH_KEPT", {
  fields: { start: Schema.String },
  message: ({ start }) => `The worktree was made from ${start}, and keeps that start.`,
  guidance: "Set it up again without a branch, or start a new thread from the other branch.",
}) {}

export class DefaultBranchMissing extends CodedError<DefaultBranchMissing>()(
  "DEFAULT_BRANCH_MISSING",
  {
    fields: {},
    message:
      "The repository has no default branch to start from: it's empty, or its HEAD names a branch it doesn't have.",
    guidance:
      "Push a first commit to it, or point its default branch at one it has where it's hosted; Code takes that at its next fetch. Then try again.",
  },
) {}

export class FolderTaken extends CodedError<FolderTaken>()("FOLDER_TAKEN", {
  fields: { path: Schema.String },
  message: ({ path }) => `Something is already at ${path}, where the worktree goes.`,
  guidance: "Move it away, then try again.",
}) {}

export class FolderNotMade extends CodedError<FolderNotMade>()("FOLDER_NOT_MADE", {
  fields: { path: Schema.String, reason: Schema.String },
  message: ({ path, reason }) =>
    `Code couldn't make the folder for the worktree at ${path} (${reason}).`,
  guidance: "Check that the disk has room and that its folder can be written to, then try again.",
}) {}

export class PortsExhausted extends CodedError<PortsExhausted>()("PORTS_EXHAUSTED", {
  message: "Every port Code gives worktrees is taken.",
  guidance: "Delete worktrees you no longer need on the Worktrees page, then try again.",
}) {}

/** A script the thread's header names isn't one the repository's trusted
 * `.matter/code.json` has now. */
export class ScriptUnavailable extends CodedError<ScriptUnavailable>()("SCRIPT_UNAVAILABLE", {
  fields: { script: Schema.String },
  message: ({ script }) =>
    `${script} isn't a script of this repository's trusted .matter/code.json now.`,
  guidance: "Trust the repository's commands on Repositories, or pick another script.",
}) {}

export class TeardownFailed extends CodedError<TeardownFailed>()("TEARDOWN_FAILED", {
  /** `said`: the end of what the teardown printed. */
  fields: { path: Schema.String, said: Schema.String },
  message: ({ said }) =>
    said === ""
      ? "The repository's teardown failed, so the worktree wasn't deleted."
      : `The repository's teardown failed, so the worktree wasn't deleted. It said: ${said}`,
  guidance: "Fix what it says, then try again.",
}) {}

export class SettleFailed extends CodedError<SettleFailed>()("SETTLE_FAILED", {
  /** `said`: the end of what the settle command printed. */
  fields: { path: Schema.String, said: Schema.String },
  message: ({ said }) =>
    said === ""
      ? "The repository's settle command failed, so the worktree wasn't removed."
      : `The repository's settle command failed, so the worktree wasn't removed. It said: ${said}`,
  guidance: "Fix what it says, then clean up again.",
}) {}

export class FactsChanged extends CodedError<FactsChanged>()("WORKTREE_CHANGED", {
  fields: { path: Schema.String },
  message: "The worktree changed since you looked; nothing was deleted.",
  guidance: "Look at it again.",
  agentGuidance: "Use list_worktrees for a fresh revision before deleting it.",
}) {}

export class NoLoginShell extends CodedError<NoLoginShell>()("NO_LOGIN_SHELL", {
  message: "Code can't tell which shell is yours.",
  guidance: "Set SHELL to your shell's path in the environment Matter starts from.",
}) {}

export class CommandNotStarted extends CodedError<CommandNotStarted>()("COMMAND_NOT_STARTED", {
  fields: { shell: Schema.String, cause: Schema.Defect() },
  message: ({ shell }) => `${shell} didn't start to run the repository's command.`,
}) {}
