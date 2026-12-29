// A pull request as Code knows it: which one (`PrRef`) and what its host said
// of it when last read (`PrStatus`), one shape for both hosts. Each host's
// reader (`hosts/github.ts`, `hosts/bitbucket.ts`) makes these and nothing
// else reads a host's own shapes.
import * as Schema from "effect/Schema";
import { HostRepo, repoSlug } from "../hosts/repo.ts";

export const PrRef = Schema.Struct({
  repo: HostRepo,
  number: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type PrRef = typeof PrRef.Type;

/** One key per pull request: the same repository and number are the same one. */
export const prKey = (ref: PrRef): string => `${ref.repo.host}/${repoSlug(ref.repo)}#${ref.number}`;

/** `owner/name#12`, as a wake and the person name a pull request. */
export const prName = (ref: PrRef): string => `${repoSlug(ref.repo)}#${ref.number}`;

/** A pull request's page, made from the host Code knows: never an address a host gave. */
export const prPage = (ref: PrRef): string => {
  const enc = encodeURIComponent;
  const { host, owner, name } = ref.repo;
  return `https://${host}/${enc(owner)}/${enc(name)}/${host === "github.com" ? "pull" : "pull-requests"}/${ref.number}`;
};

export const CheckState = Schema.Literals(["passed", "failed", "pending", "unknown"]);
export const Check = Schema.Struct({
  name: Schema.String,
  state: CheckState,
  /** Its job or report, on the host or the CI. */
  url: Schema.NullOr(Schema.String),
  /** GitHub says the base's rules require it to merge. Read only while
   * some of the head's checks run and others passed, which is all Watch
   * weighs it for; absent elsewhere and on Bitbucket. */
  required: Schema.optionalKey(Schema.Literal(true)),
});
export type Check = typeof Check.Type;

/** One of a failing check's annotations, as its host gives it. */
export interface CheckAnnotation {
  readonly path: string;
  readonly line: number | null;
  readonly message: string;
}

/** What a host says about one failing check, read when the person clicks
 * Fix: its own output and its annotations, never its log. */
export interface CheckReport {
  readonly name: string;
  readonly title: string | null;
  readonly summary: string | null;
  /** The ones read, at most `FIX_ANNOTATIONS`. */
  readonly annotations: readonly CheckAnnotation[];
  /** How many annotations the host has for it, read or not. */
  readonly annotationsTotal: number;
}

/** How many annotations Fix reads of a check, at most. */
export const FIX_ANNOTATIONS = 10;

/** Who wrote something on a host: `id` is the host's stable identity for the account. */
export const Account = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** The host says it is an app's account, not a person's. */
  bot: Schema.optionalKey(Schema.Boolean),
});
export type Account = typeof Account.Type;

export const Comment = Schema.Struct({
  /** The host's ID, prefixed by its feed (`issue:`, `inline:`, `review:` on GitHub). */
  id: Schema.String,
  author: Account,
  /** The author's write access to the repository; absent for anyone else, whose comments never wake. */
  standing: Schema.optionalKey(Schema.Literals(["maintainer", "collaborator", "member"])),
  body: Schema.String,
  url: Schema.String,
  at: Schema.String,
  /** Where an inline comment is. */
  path: Schema.NullOr(Schema.String),
  line: Schema.NullOr(Schema.Int),
  /** A review's verdict, its words (if any) the body: GitHub's reviews, Bitbucket's votes. */
  verdict: Schema.optionalKey(Schema.Literals(["approved", "changes_requested"])),
});
export type Comment = typeof Comment.Type;

export const PrState = Schema.Literals(["open", "draft", "merged", "closed"]);
export type PrState = typeof PrState.Type;

export const Review = Schema.Literals(["approved", "changes_requested", "waiting", "none"]);

/** Whether the host says it can merge now: yes, no with why, or it doesn't say. */
export const Mergeable = Schema.Union([
  Schema.Struct({ can: Schema.Literal(true) }),
  Schema.Struct({ can: Schema.Literal(false), why: Schema.String }),
  Schema.Struct({ can: Schema.Null }),
]);

/** A head as the host answered it, whole (Bitbucket's own short form): the
 * only head a host write bound to a head takes. A head a window or an agent
 * names (`HeadCommit`, perhaps a prefix) is a plain string, and stands for
 * this one only through `headNamed`. */
export const ReadHead = Schema.String.pipe(Schema.brand("ReadHead"));
export type ReadHead = typeof ReadHead.Type;

export const PrStatus = Schema.Struct({
  ref: PrRef,
  title: Schema.String,
  commits: Schema.optionalKey(Schema.Int),
  state: PrState,
  /** The commit it shows; Bitbucket gives it short. */
  head: ReadHead,
  base: Schema.String,
  checks: Schema.Array(Check),
  review: Review,
  comments: Schema.Array(Comment),
  /** Review threads or tasks left open, where the host says. */
  unresolved: Schema.NullOr(Schema.Int),
  merge: Mergeable,
  /** It conflicts with its base, as the host's merge check says. */
  conflicting: Schema.optionalKey(Schema.Boolean),
  /** Lines added and removed, where the host's read of it says (GitHub). */
  additions: Schema.optionalKey(Schema.Int),
  deletions: Schema.optionalKey(Schema.Int),
});
export type PrStatus = typeof PrStatus.Type;

/** What the light background read says of a pull request, for its badge and
 * its line. What it leaves out stays as `PrStatus` last said it, or unknown. */
export const PrBrief = Schema.Struct({
  title: Schema.String,
  state: PrState,
  head: ReadHead,
  base: Schema.String,
  /** Null where the host says nothing of them. */
  checks: Schema.NullOr(Schema.Literals(["passing", "failing", "pending"])),
  /** Null where none stands. */
  verdict: Schema.NullOr(Schema.Literals(["approved", "changes_requested"])),
  canMerge: Schema.Boolean,
});
export type PrBrief = typeof PrBrief.Type;

/** A pull request on GitHub. */
export type GitHubPrRef = PrRef & { readonly repo: { readonly host: "github.com" } };

export const isGitHub = (ref: PrRef): ref is GitHubPrRef => ref.repo.host === "github.com";

/** A pull request as Code asks a host to make it. */
export interface PrDraft {
  readonly title: string;
  readonly body: string;
  readonly branch: string;
  readonly base: string;
  readonly draft: boolean;
  /** The accounts asked as it is made, where the host takes them then (Bitbucket). */
  readonly reviewers?: readonly string[];
}

/** A head commit as a window or an agent names it, full or as Bitbucket gives it short. */
export const HeadCommit = Schema.String.check(
  Schema.isMinCodePoints(7),
  Schema.isMaxCodePoints(64),
);

export const MergeMethodSchema = Schema.Literals(["merge", "squash", "rebase"]);
export type MergeMethod = typeof MergeMethodSchema.Type;

/** T3's `PULL_REQUEST_MERGE_METHOD_LABELS`: the primary control's words for each. */
export const MERGE_METHOD_LABELS: Readonly<Record<MergeMethod, string>> = {
  merge: "Merge",
  squash: "Squash and merge",
  rebase: "Rebase and merge",
};

/** What a merge on Bitbucket can't promise, said where the person merges. */
export const BITBUCKET_MERGE_GAP =
  "Bitbucket can't tie a merge to a commit. Code checked the head just before merging; a push in that moment would still go in.";
