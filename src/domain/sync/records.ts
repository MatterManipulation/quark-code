// What sync keeps of each repository and how it fails, with no Node in it:
// the window reads these too.
import * as Schema from "effect/Schema";
import { CodedError } from "../coded.ts";
import { ObjectId } from "../thread.ts";
import { MAX_UNCHANGED } from "./interval.ts";

export const SyncFailure = Schema.Struct({
  /** The Git failure's code, such as GIT_AUTH. */
  code: Schema.String,
  /** Git's own words. */
  output: Schema.String,
  at: Schema.Finite,
  /** Failures in a row. */
  attempts: Schema.Int,
  /** When the background tries it again. */
  retryAt: Schema.Finite,
});

/** Where the clone's files stand against its last fetched default branch. */
export const CloneFiles = Schema.Struct({
  defaultBranch: Schema.NullOr(Schema.String),
  /** The remote's default-branch commit, as last fetched. */
  commit: Schema.NullOr(ObjectId),
  files: Schema.Union([
    Schema.TaggedStruct("current", {}),
    Schema.TaggedStruct("behind", {
      reason: Schema.String,
      /** The remote's branch was rewritten under a clone holding nothing of
       * its own: Clone again follows it, and is offered. */
      rewritten: Schema.optionalKey(Schema.Literal(true)),
    }),
    Schema.TaggedStruct("unread", { reason: Schema.String }),
  ]),
  /** The commit the clone's default branch was at when Code last saw it
   * inside the remote's default branch: Code writes it only from Git's own
   * answer that the clone's branch is the remote-tracking tip just fetched
   * or inside it, read with no replace ref or graft (`RAW_HISTORY`), so a
   * commit made only in the clone is never it. A read that fails keeps it.
   * A clone still at it once the remote's branch no longer holds it holds
   * nothing of its own: the remote's branch was rewritten. Absent until
   * first seen. */
  fromOrigin: Schema.optionalKey(ObjectId),
});
export type CloneFiles = typeof CloneFiles.Type;

/** What outlives a restart of each repository's sync. */
export const SyncRecord = Schema.Struct({
  /** When it was last fetched or cloned successfully, in epoch milliseconds. */
  fetchedAt: Schema.NullOr(Schema.Finite),
  failure: Schema.NullOr(SyncFailure),
  /** Absent on records from before clone files were followed. */
  files: Schema.optionalKey(CloneFiles),
  /** Consecutive unchanged background fetches, capped at the four-hour interval. */
  unchanged: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(MAX_UNCHANGED)),
  ),
});
export type SyncRecord = typeof SyncRecord.Type;

/** Every repository's record, by its id. */
export const SyncRecords = Schema.Record(Schema.String, SyncRecord);
export type SyncRecords = typeof SyncRecords.Type;

/** The repository asked for isn't one of Code's any more. */
export class RepoGone extends CodedError<RepoGone>()("REPO_GONE", {
  fields: { repository: Schema.String },
  message: ({ repository }) => `${repository} isn't one of Code's repositories any more.`,
}) {}

/** Clone again's new clone couldn't take the old one's place: the old one is as it was. */
export class CloneNotReplaced extends CodedError<CloneNotReplaced>()("CLONE_NOT_REPLACED", {
  fields: {
    dir: Schema.String,
    /** Where the old clone is when it couldn't be put back at `dir`. */
    kept: Schema.NullOr(Schema.String),
    /** Why a file `.worktreeinclude` names couldn't be taken along. */
    problem: Schema.optionalKey(Schema.String),
    cause: Schema.Defect(),
  },
  message: ({ dir, kept, problem }) =>
    problem !== undefined
      ? `Code couldn't replace the clone at ${dir}: ${problem}.`
      : kept === null
        ? `Code couldn't replace the clone at ${dir}.`
        : `Code couldn't replace the clone at ${dir}; the old one is at ${kept}.`,
  guidance: ({ problem }) =>
    problem === undefined
      ? "Close what has files open in it, then Clone again."
      : "Change that file or .worktreeinclude, then Clone again.",
}) {}

/** Clone again would lose threads' work: their worktrees, branches and points live in the clone. */
export class RepositoryInUse extends CodedError<RepositoryInUse>()("REPOSITORY_IN_USE", {
  fields: {
    repository: Schema.String,
    /** Worktrees made from the clone, by their folders. */
    worktrees: Schema.Array(Schema.String),
    /** Threads with points or other refs of Code's in the clone. */
    threads: Schema.Array(Schema.String),
    branches: Schema.optionalKey(Schema.Array(Schema.String)),
  },
  message: ({ repository }) =>
    `${repository}'s clone holds threads' work, which a fresh clone would lose.`,
  guidance:
    "Keep this clone until the listed work is saved or the branches are deliberately removed.",
}) {}
