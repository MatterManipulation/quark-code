// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/contracts/src/pullRequest.ts
// (PullRequestDiffResult, PullRequestFileViewedState, PullRequestReviewPosition,
// PullRequestReviewCommentDraft, PullRequestReferenceCandidate).
//
// A pull request's diff as its host has it, the reader's viewed marks on its
// files, and what a review sends: the shapes the hosts' readers make, the
// lane keeps and the Code tab and agents read. The window imports this file:
// no Node here.
import * as Schema from "effect/Schema";
import { DiffFile, FileDiff } from "../diffs/shapes.ts";
import type { ReadHead } from "./model.ts";

/** One changed file of a pull request's diff: Code's own diff shape, with
 * its revisions as the host names them. */
export const PrDiffFile = Schema.Struct({
  ...DiffFile.fields,
  lines: FileDiff,
  /** The host left its lines out: a large or binary file, said with its counts. */
  withheld: Schema.Boolean,
  /** Its blob at the head as the diff names it, or none where it says nothing
   * (a file deleted, a host's page without it). A Viewed mark Code keeps
   * holds for this revision. */
  revision: Schema.NullOr(Schema.String),
});
export type PrDiffFile = typeof PrDiffFile.Type;

/** A page of a diff's files, and the cursor of the next where there is one. */
export const PrDiffPage = Schema.Struct({
  files: Schema.Array(PrDiffFile),
  next: Schema.NullOr(Schema.String),
  /** The host withheld part of the diff: a binary file, or a change too large to inline. */
  withheldPart: Schema.Boolean,
  /** One withheld file's lines can be read alone (`diffFile`). */
  withheldReadable: Schema.Boolean,
});
export type PrDiffPage = typeof PrDiffPage.Type;

/** Whether two heads name one commit: Bitbucket's come short. */
export const sameHead = (one: string, other: string) =>
  one.length > 0 && other.length > 0 && (one.startsWith(other) || other.startsWith(one));

/** The head read from the host, where the head a window or an agent gave
 * names it; none where it names another. The one way from a given head to
 * what a write bound to the head sends: always the read one, whole. */
export const headNamed = (read: ReadHead, given: string): ReadHead | null =>
  // The given head is the read one or its start, never longer: a head with
  // more characters than the host's names a commit the host didn't.
  given.length > 0 && read.startsWith(given) ? read : null;

/** The hunk `line` on `side` is a line of: where a comment can go, the one
 * check for the + by a line and for a review's lines alike. A range stays in
 * one hunk, as GitHub takes it. */
export const hunkOf = (lines: FileDiff, line: number, side: "left" | "right"): number | null => {
  if (lines.kind !== "text") return null;
  const index = lines.hunks.findIndex((hunk) =>
    hunk.lines.some((each) =>
      side === "right" ? each.new === line : each.kind !== "add" && each.old === line,
    ),
  );
  return index < 0 ? null : index;
};

/** T3's `PullRequestFileViewedState`: `dismissed` is a file pushed to since
 * it was marked, which no longer counts as viewed. */
export const PrFileViewedState = Schema.Literals(["unviewed", "viewed", "dismissed"]);
export type PrFileViewedState = typeof PrFileViewedState.Type;

export const PrFilesViewed = Schema.Struct({
  files: Schema.Array(Schema.Struct({ path: Schema.String, state: PrFileViewedState })),
  /** More files than one read reports marks for: the rest start empty. */
  truncated: Schema.Boolean,
});
export type PrFilesViewed = typeof PrFilesViewed.Type;

/** Presses a viewed write carries at most: T3's `MAX_FILES_VIEWED_PRESSES`. */
export const VIEWED_PRESSES = 500;

/** One file ticked or unticked, with the revision it was ticked at where the diff named one. */
export const PrViewedPress = Schema.Struct({
  path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(4096)),
  viewed: Schema.Boolean,
  /** The file's revision as shown, null for a deleted file; left out, the
   * head's now. */
  revision: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxCodePoints(256)))),
});
export type PrViewedPress = typeof PrViewedPress.Type;

const Line = Schema.Int.check(Schema.isGreaterThan(0));

/** Where a line comment sits, T3's `PullRequestReviewPosition`: on a line
 * added, removed, or unchanged on either side. */
export const PrReviewPosition = Schema.Union([
  Schema.TaggedStruct("added", { newLine: Line }),
  Schema.TaggedStruct("deleted", { oldLine: Line }),
  Schema.TaggedStruct("context", {
    oldLine: Line,
    newLine: Line,
    side: Schema.Literals(["left", "right"]),
  }),
]);
export type PrReviewPosition = typeof PrReviewPosition.Type;

/** The line and side a position is on, as the host's threads say theirs. */
export const anchorOf = (
  position: PrReviewPosition,
): { readonly line: number; readonly side: "left" | "right" } =>
  position._tag === "added"
    ? { line: position.newLine, side: "right" }
    : position._tag === "deleted"
      ? { line: position.oldLine, side: "left" }
      : {
          line: position.side === "left" ? position.oldLine : position.newLine,
          side: position.side,
        };

const Body = Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(65_536));

/** A line comment a review carries, T3's `PullRequestReviewCommentDraft`.
 * `start` makes it a range, on hosts that take one (GitHub). */
export const PrReviewComment = Schema.Struct({
  path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(4096)),
  position: PrReviewPosition,
  start: Schema.optionalKey(PrReviewPosition),
  body: Body,
});
export type PrReviewComment = typeof PrReviewComment.Type;

/** Line comments one review carries at most: GitHub takes them in one request. */
export const REVIEW_COMMENTS = 100;

/** A review as it goes to the host: the verdict, the summary, the line
 * comments, and the head the person reviewed, which GitHub places the
 * comments on (Bitbucket's comments name no commit). */
export interface PrReviewSent {
  readonly verdict: "comment" | "approve" | "request-changes";
  readonly body: string;
  readonly comments: readonly PrReviewComment[];
  /** The head read for it: the host binds the review to it. */
  readonly head: ReadHead;
}

/** A line comment a review posted, by the id the host gave it. */
export interface PrPostedComment {
  readonly id: string;
  readonly path: string;
  readonly line: number | null;
}

/** What a host answered a review with: GitHub's review by its id, or on
 * Bitbucket its summary comment's, and its line comments where the answers
 * named them (Bitbucket's); GitHub's are read after, by `reviewNumber`. */
export interface PrReviewPosted {
  readonly review: string | null;
  readonly comments: readonly PrPostedComment[] | null;
  /** GitHub's number for the review, whose line comments a read names. */
  readonly reviewNumber?: number;
}

/** A line comment of a posted review as GitHub lists it: its id and path,
 * and its line where the list says one (it gives diff positions instead). */
export interface PrListedComment {
  readonly id: string;
  readonly path: string;
  readonly line: number | null;
}

/** Someone `@` completes: a GitHub login and the name they go by. */
export const PrMention = Schema.Struct({
  /** Their account's number, which their picture is found by. */
  id: Schema.NullOr(Schema.String),
  login: Schema.String,
  name: Schema.NullOr(Schema.String),
});
export type PrMention = typeof PrMention.Type;

/** An issue or pull request `#` completes, T3's `PullRequestReferenceCandidate`. */
export const PrReference = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  kind: Schema.Literals(["issue", "pull-request"]),
  state: Schema.Literals(["open", "closed", "merged"]),
});
export type PrReference = typeof PrReference.Type;
