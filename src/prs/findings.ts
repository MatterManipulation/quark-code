// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestDetail.logic.ts
//
// What a pull request still asks to fix, as T3's Fix findings gathers it:
// its failing checks, the review remarks no line holds and its unresolved
// review threads, at most twenty, checks first. And the keys a hand-off is
// sent once by, which the window shows as sent. The window imports this
// file: no Node here.
import type { PrActivity, PrComment, PrReviewThread } from "../domain/prs/detail.ts";
import { type Check, type PrRef, prKey } from "../domain/prs/model.ts";

/** T3's `FINDING_LIMIT`: findings one hand-off carries. */
export const FINDING_LIMIT = 20;

/** A body with words in it once HTML comments are left out (bots' bookkeeping), else none. */
export const readableBody = (body: string): string | null => {
  const readable = body.replace(/<!--[\s\S]*?(?:-->|$)/gu, "").trim();
  return readable === "" ? null : readable;
};

/** One finding Fix sends alone (T3's `PullRequestFinding`). */
export type Finding =
  | { readonly kind: "thread"; readonly thread: PrReviewThread }
  | { readonly kind: "comment"; readonly comment: PrComment }
  | { readonly kind: "check"; readonly check: Check };

/** T3's `pullRequestFindingKey`. */
export const findingKey = (finding: Finding): string => {
  switch (finding.kind) {
    case "thread":
      return `finding:thread:${finding.thread.id}`;
    case "comment":
      return `finding:comment:${finding.comment.id}`;
    case "check":
      return `finding:check:${finding.check.name}:${finding.check.url ?? ""}`;
  }
};

/** The failing checks, as Fix hands them. */
export const failingChecks = (checks: readonly Check[]): Check[] =>
  checks.filter((check) => check.state === "failed");

/** What Fix findings carries, T3's choice and order: the newest failing
 * checks first, then the newest remarks no thread holds, then the newest
 * unresolved threads, twenty in all, and how many it left out. */
export const gatherFindings = (checks: readonly Check[], activity: PrActivity) => {
  const threads = activity.threads.filter(
    (thread) => !thread.resolved && thread.comments.some((comment) => comment.body.trim() !== ""),
  );
  const attached = new Set(
    activity.threads.flatMap((thread) => thread.comments.map((comment) => comment.id)),
  );
  const remarks = activity.comments.filter(
    (comment) =>
      comment.kind === "review" && !attached.has(comment.id) && readableBody(comment.body) !== null,
  );
  const failing = failingChecks(checks);
  const includedChecks = failing.slice(-FINDING_LIMIT);
  const includedRemarks = remarks.slice(
    Math.max(0, remarks.length - (FINDING_LIMIT - includedChecks.length)),
  );
  const includedThreads = threads.slice(
    Math.max(0, threads.length - (FINDING_LIMIT - includedChecks.length - includedRemarks.length)),
  );
  return {
    checks: includedChecks,
    remarks: includedRemarks,
    threads: includedThreads,
    omitted:
      failing.length +
      remarks.length +
      threads.length -
      includedChecks.length -
      includedRemarks.length -
      includedThreads.length,
  };
};

/** The key a hand-off to the thread's agent goes once by: the pull request,
 * the head it was read at, and what it hands. The same again is the same
 * message; after a push it is another. */
export const handOffKey = (ref: PrRef, head: string, what: string): string =>
  `${prKey(ref)}|${head}|${what}`;

/** What a Fix of one finding hands, for its key: a thread with the comments it had then. */
export const findingWhat = (finding: Finding): string =>
  finding.kind === "thread"
    ? `${findingKey(finding)}:${finding.thread.comments.map((each) => each.id).join(",")}`
    : findingKey(finding);
