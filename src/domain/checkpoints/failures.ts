// How reading a worktree as Git would commit it fails, and how a restore
// does. No Node here: the window reads these too.
import * as Schema from "effect/Schema";
import { CodedError } from "../coded.ts";

export class WorktreeMoved extends CodedError<WorktreeMoved>()("WORKTREE_MOVED", {
  fields: { path: Schema.String },
  message: "The worktree committed or switched branch while Code read it.",
  guidance: "Try again once the agent has finished committing.",
}) {}

export class OperationUnfinished extends CodedError<OperationUnfinished>()(
  "GIT_OPERATION_UNFINISHED",
  {
    fields: { path: Schema.String, operation: Schema.String },
    message: ({ operation }) => `The worktree has a ${operation} left unfinished.`,
    guidance: "Finish or cancel it first.",
    agentGuidance: "Finish or abort it (git merge --abort, git rebase --abort and the like) first.",
  },
) {}

export class RestoreRefused extends CodedError<RestoreRefused>()("RESTORE_REFUSED", {
  fields: { reason: Schema.String },
  message: ({ reason }) => `${reason}.`,
  guidance: "Restore that file with Git itself, or leave it out.",
}) {}

export class FileChanged extends CodedError<FileChanged>()("FILE_CHANGED", {
  fields: { path: Schema.String },
  message: ({ path }) => `${path} changed since you looked at it.`,
  guidance: "Look at it again.",
}) {}

export class RestoreStale extends CodedError<RestoreStale>()("STATE_CHANGED", {
  message: "The files changed since you reviewed this; nothing was restored.",
  guidance: "Review it again.",
}) {}

export class NothingToRestore extends CodedError<NothingToRestore>()("NOTHING_TO_RESTORE", {
  message: "The files are already as they would be.",
}) {}

export class RestoreLandedElsewhere extends CodedError<RestoreLandedElsewhere>()(
  "RESTORE_LANDED_ELSEWHERE",
  {
    fields: {
      repository: Schema.String,
      branch: Schema.NullOr(Schema.String),
      expected: Schema.NullOr(Schema.String),
    },
    message: ({ repository, branch, expected }) =>
      `${repository}'s files were written while its worktree moved from ${expected ?? "a detached HEAD"} to ${branch ?? "a detached HEAD"}: they are on ${branch ?? "the detached HEAD"} now. Something outside Code moved it.`,
    guidance:
      "The point before this restore holds the files as they were: restore it to put them back, then look at the branch.",
  },
) {}

export class RestoreStopped extends CodedError<RestoreStopped>()("RESTORE_STOPPED", {
  fields: {
    restored: Schema.Array(Schema.String),
    stopped: Schema.String,
    cause: Schema.Defect(),
  },
  message: ({ restored, stopped }) =>
    `${restored.length ? `Restored ${restored.join(" and ")}; ` : ""}${stopped} stopped midway.`,
  guidance:
    "The point before this restore holds what was there: restore it to put everything back.",
}) {}
