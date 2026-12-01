// How a push fails before Git starts and as the remote refuses it: the
// window imports this file, so no Node here.
import * as Schema from "effect/Schema";
import { CodedError } from "../coded.ts";

export class PushStale extends CodedError<PushStale>()("PUSH_STALE", {
  message: "The branch moved since you looked; nothing was pushed.",
  guidance: "Look at it again.",
}) {}

/** A fork's pull request read on a branch of Code's to explain it: its
 * commits are the fork's, never the base repository's. */
export class PushForkHead extends CodedError<PushForkHead>()("PUSH_FORK_HEAD", {
  fields: { branch: Schema.String },
  message: ({ branch }) =>
    `${branch} holds a fork's pull request, read to explain it: Code never pushes it.`,
  guidance: "A fix for it goes to the fork's own repository.",
}) {}

/** On the default branch, or (`started`) the branch the thread started
 * from, which its pull request goes into. */
export class PushOnDefault extends CodedError<PushOnDefault>()("PUSH_ON_DEFAULT_BRANCH", {
  fields: { branch: Schema.String, started: Schema.optionalKey(Schema.Boolean) },
  message: ({ branch, started }) =>
    started === true
      ? `The worktree is on ${branch}, the branch this thread started from, which Code never pushes.`
      : `The worktree is on ${branch}, the default branch, which Code never pushes.`,
  guidance: "Commit on a new branch.",
}) {}

export class PushRedirected extends CodedError<PushRedirected>()("PUSH_REDIRECTED", {
  fields: { key: Schema.String },
  message: ({ key }) =>
    `Code's clone has its own ${key}, which would send the push somewhere else; nothing was pushed.`,
  guidance: "Remove that setting from the clone, then push again.",
}) {}

export class PushSettingsChanged extends CodedError<PushSettingsChanged>()(
  "PUSH_SETTINGS_CHANGED",
  {
    fields: {
      address: Schema.String,
      commit: Schema.String,
      branch: Schema.String,
      keys: Schema.Array(Schema.String),
    },
    message: ({ address, keys }) =>
      `The repository's Git settings changed while Code pushed (${keys.join(", ")}), so the commit may have gone somewhere other than ${address}.`,
    guidance: ({ address, commit, branch }) =>
      `Code asked Git to push ${commit.slice(0, 12)} to ${branch} at ${address}. Check on the host where it went, then review the repository's Git settings before you push again.`,
  },
) {}

export class PushDiverged extends CodedError<PushDiverged>()("PUSH_DIVERGED", {
  fields: { branch: Schema.String, said: Schema.String },
  message: ({ branch }) =>
    `Origin's ${branch} has commits this branch doesn't; nothing was pushed.`,
  guidance: "Merge origin's branch into it first: Code never forces a push.",
}) {}

export class PushRejected extends CodedError<PushRejected>()("PUSH_REJECTED", {
  fields: { said: Schema.String, command: Schema.NullOr(Schema.String) },
  message: ({ said }) => `The remote refused the push: ${said}`,
}) {}

export class PushFailed extends CodedError<PushFailed>()("PUSH_FAILED", {
  /** `command`: Git's push as Code ran it, for the person's shell. */
  fields: { output: Schema.String, command: Schema.NullOr(Schema.String) },
  message: "Git didn't push.",
  guidance: "Git's output says why, as a pre-push hook printed it.",
}) {}
