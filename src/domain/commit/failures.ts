// How a commit of what the person was shown fails, and what was shown: the
// window imports this file, so no Node here.
import * as Schema from "effect/Schema";
import { CodedError } from "../coded.ts";
import { ObjectId } from "../thread.ts";

/** What the commit dialog showed: the worktree's HEAD, its branch and its captured tree
 * then, and the files the person picked (a rename by both its paths). */
export const Shown = Schema.Struct({
  head: ObjectId,
  branch: Schema.NullOr(Schema.String),
  tree: ObjectId,
  files: Schema.NonEmptyArray(Schema.String),
});
export type Shown = typeof Shown.Type;

/** What was shown moved since: `moved` is the picked file that changed, or
 * none when HEAD or the branch did; `branch` is the one the worktree is on. */
export class CommitStale extends CodedError<CommitStale>()("COMMIT_STALE", {
  fields: { moved: Schema.NullOr(Schema.String), branch: Schema.NullOr(Schema.String) },
  message: ({ moved, branch }) =>
    `${moved === null ? "The branch moved" : `${moved} changed`} since you looked; nothing was committed.${branch === null ? "" : ` The worktree is on ${branch}.`}`,
  guidance: "Read it again.",
}) {}

export class CommitSettingsChanged extends CodedError<CommitSettingsChanged>()(
  "COMMIT_SETTINGS_CHANGED",
  {
    fields: { keys: Schema.Array(Schema.String) },
    message: ({ keys }) =>
      `The repository's Git settings or hooks changed while Code committed (${keys.join(", ")}), so Git may have run under ones you didn't trust, and Code doesn't read the commit back under them.`,
    guidance:
      "Look at the worktree's branch in a terminal to see what Git made, then review the repository's Git settings before you commit again.",
  },
) {}

export class CommitLandedElsewhere extends CodedError<CommitLandedElsewhere>()(
  "COMMIT_LANDED_ELSEWHERE",
  {
    fields: {
      /** The commit Git made, from its own answer; none when Code can't tell. */
      commit: Schema.NullOr(Schema.String),
      branch: Schema.NullOr(Schema.String),
      expected: Schema.NullOr(Schema.String),
    },
    message: ({ commit, branch, expected }) =>
      commit === null
        ? `Git committed, but Code can't tell where: something outside Code moved the worktree while Git wrote. It is on ${branch ?? "no branch (a detached HEAD)"} now.`
        : `Git made the commit ${commit.slice(0, 12)} on ${branch ?? "no branch (a detached HEAD)"}, not on ${expected ?? "the commit you looked at"}: something outside Code moved the worktree just before Git wrote.`,
    guidance:
      "Code doesn't hold programs outside it. Look at both branches, then move the commit where it belongs.",
  },
) {}

export class CommitHeld extends CodedError<CommitHeld>()("COMMIT_HELD", {
  message: "The thread's agent began working just as Git was to commit, so nothing was committed.",
  guidance: "Let it finish or stop it, then commit again.",
}) {}

/** On the default branch, or (`started`) the branch the thread started
 * from, which its pull request goes into. */
export class CommitOnDefault extends CodedError<CommitOnDefault>()("COMMIT_ON_DEFAULT_BRANCH", {
  fields: { branch: Schema.String, started: Schema.optionalKey(Schema.Boolean) },
  message: ({ branch, started }) =>
    started === true
      ? `${branch} is the branch this thread started from.`
      : `${branch} is the default branch.`,
  guidance: "Commit on a new branch.",
}) {}

export class CommitDetached extends CodedError<CommitDetached>()("COMMIT_DETACHED", {
  message: "The worktree is on no branch.",
  guidance: "Commit on a new branch.",
}) {}

export class NothingToCommit extends CodedError<NothingToCommit>()("NOTHING_TO_COMMIT", {
  message: "The files you picked have no changes to commit.",
}) {}

export class CommitFailed extends CodedError<CommitFailed>()("COMMIT_FAILED", {
  fields: {
    output: Schema.String,
    /** The branch the worktree is on now: the new one, when the commit was on one. */
    branch: Schema.NullOr(Schema.String),
  },
  message: ({ branch }) =>
    branch === null
      ? "Git didn't commit; your picked files stay staged."
      : `Git didn't commit; your picked files stay staged on ${branch}.`,
  guidance:
    "Git's output says why, as a hook or signing printed it. Try again commits the same picked files.",
  agentGuidance:
    "Git's output (detail) says why. A prompt no one could answer (a signing passphrase) ran without a terminal. There is no command to run by hand: Code commits the picked files through an index of its own, and a commit in a terminal would take whatever else is staged. The person fixes the cause and presses Try again.",
}) {}

export class CommitTimedOut extends CodedError<CommitTimedOut>()("COMMIT_TIMED_OUT", {
  fields: { branch: Schema.NullOr(Schema.String) },
  message: ({ branch }) =>
    `Git was still running at its 10-minute deadline and was ended, so Code can't tell whether it committed${branch === null ? "." : `. The worktree is on ${branch}.`}`,
  guidance:
    "Look at the branch's last commit before committing again. A hook or a signing prompt may have been waiting.",
}) {}

/** Shared by everything that runs as the person (a commit, a push): the
 * person hasn't trusted the repository, so its hooks don't run as them: the window offers Trust for `hash` (`null`: it has no commands
 * file). An invalid commands file is fixed first: nothing trusts it. */
export class RepositoryUntrusted extends CodedError<RepositoryUntrusted>()("REPOSITORY_UNTRUSTED", {
  fields: {
    repository: Schema.String,
    branch: Schema.NullOr(Schema.String),
    hash: Schema.NullOr(Schema.String),
    commands: Schema.Literals(["none", "untrusted", "invalid"]),
  },
  message: ({ repository, commands, branch }) =>
    (commands === "invalid"
      ? `${repository}'s .matter/code.json is invalid, so Code can't run its hooks.`
      : `Read and trust ${repository}’s current commands; they may have changed since you trusted them.`) +
    (branch === null ? "" : ` The worktree is on ${branch}.`),
  guidance: "Trust the repository, then try again.",
}) {}
