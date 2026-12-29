// The one button's logic, tested without a window: what it says and does for
// where a branch stands, which failures wait for the person's trust, the
// words for a push Git couldn't sign in for, the commit as a terminal
// command, and what stays picked when the dialog reads the worktree again.

import type { IconName } from "@matter/ui";
import { type Check, type PrBrief, type PrStatus, prPage } from "../../src/domain/prs/model.ts";
import { lastSaidOf, type PrLive, type Standing } from "../../src/git/service.ts";
import { type KeptPr, onBranch } from "../../src/stored/prs.ts";
import type { WatchFace } from "../../src/stored/watches.ts";
import { waitsForTrust } from "../trust.ts";

export type Action = "mergeOrigin" | "commit" | "push" | "createPr" | "viewPr";

/** The button: its label, what pressing it does (none: it is off), and a
 * line beside it when the label alone doesn't say why. */
export interface Face {
  readonly label: string;
  readonly sign: IconName;
  readonly action: Action | null;
  readonly hint: string | null;
  /** A second act it offers beside the first: Push, where commits wait to
   * go while there are also changes to commit. */
  readonly also: {
    readonly action: "push" | "createPr";
    readonly head: string;
    readonly branch: string;
  } | null;
}

export const faceOf = (standing: Standing): Face => ({ also: null, ...firstOf(standing) });

const firstOf = (standing: Standing): Omit<Face, "also"> & Partial<Pick<Face, "also">> => {
  switch (standing._tag) {
    case "changes":
      return {
        label: "Commit",
        sign: "check",
        action: "commit",
        hint: null,
        also:
          standing.unpushed !== null
            ? { action: "push", ...standing.unpushed }
            : standing.pushed?.host != null
              ? { action: "createPr", head: standing.pushed.head, branch: standing.pushed.branch }
              : null,
      };
    case "unpushed":
      return { label: "Push", sign: "arrowUp", action: "push", hint: null };
    case "diverged":
      return {
        label: "Merge origin",
        sign: "arrowDown",
        action: "mergeOrigin",
        hint: `Origin’s ${standing.branch} has commits this branch doesn’t. Merge them before pushing.`,
      };
    case "pushed":
      return standing.host === null
        ? {
            label: "Pushed",
            sign: "arrowUp",
            action: null,
            hint: "Code makes pull requests on GitHub and Bitbucket only.",
          }
        : { label: "Create PR", sign: "share", action: "createPr", hint: null };
    case "pr":
      return { label: `View PR #${standing.number}`, sign: "show", action: "viewPr", hint: null };
    case "nothing":
      return { label: "Commit", sign: "check", action: null, hint: "Nothing to commit" };
    case "local":
      return {
        label: "Commit",
        sign: "check",
        action: null,
        hint: "Made here: it has nowhere to push.",
      };
    case "detached":
      return { label: "On no branch", sign: "pending", action: null, hint: null };
  }
};

const REPOSITORY_UNTRUSTED = "REPOSITORY_UNTRUSTED";

/** A failure whose way on is the person's trust: in the repository's
 * commands (its hooks run as them), or in its clone's own Git settings. */
export const asksTrust = (code: string): boolean =>
  code === REPOSITORY_UNTRUSTED || waitsForTrust(code);

const GIT_AUTH = "GIT_AUTH";

/** What a push Git couldn't sign in for says to do: Code pushes with the
 * person's own Git sign-in, never with the token they gave Code. */
export const signInWords = (code: string, signsInWithGh: boolean): string | null =>
  code !== GIT_AUTH
    ? null
    : signsInWithGh
      ? "Code pushes with your own Git sign-in. Run gh auth setup-git in a terminal, then push again."
      : "Code pushes with your own Git sign-in. Set one up for this host in a terminal (an SSH key or a credential helper), then push again.";

/** The branch a standing says Git has the worktree on: null on none,
 * undefined where it doesn't say. */
export const branchOf = (standing: Standing | undefined): string | null | undefined => {
  if (standing === undefined) return undefined;
  switch (standing._tag) {
    case "detached":
    case "local":
      return null;
    default:
      return standing.branch;
  }
};

/** The membership's kept pull request while it is the branch Git has now:
 * the one Code last read a name of (`onBranch`), and the one its latest
 * standing says, which a detached worktree says it has none of. The last
 * name is kept for making the worktree again, not for this. */
export const prOnBranchNow = (
  kept: KeptPr | null | undefined,
  worktree: { readonly _tag: string; readonly branch?: string },
  standing: Standing | undefined,
): KeptPr | undefined => {
  const on = onBranch(kept, worktree);
  if (on === null) return undefined;
  const now = branchOf(standing);
  return now === undefined || now === on.branch ? on : undefined;
};

/** The standing with the pull request kept for its branch, as Code reads
 * it once it keeps one (`standingOf`, `git/handlers.ts`): a pushed branch's
 * is View PR, never Create PR beside its link, though the look that found it
 * ended after Git's read. A closed one leaves the standing as it is. */
export const withKeptPr = (
  standing: Standing | undefined,
  kept: KeptPr | undefined,
  live: PrLive | undefined,
): Standing | undefined => {
  if (standing === undefined || kept === undefined || lastSaidOf(live)?.state === "closed")
    return standing;
  if (standing._tag === "pushed" && kept.branch === standing.branch)
    return { _tag: "pr", number: kept.ref.number, page: prPage(kept.ref), branch: kept.branch };
  if (
    standing._tag === "changes" &&
    "pushed" in standing &&
    standing.pushed?.branch === kept.branch
  ) {
    const { pushed: _pushed, ...changes } = standing;
    return changes;
  }
  return standing;
};

/** How a host fails Code: a lookup of the branch's pull request that ends
 * in one of these is said where the button is, never read as no pull request. */
const HOST_FAILURES: ReadonlySet<string> = new Set([
  "SIGNED_OUT",
  "NOT_ON_HOST",
  "RATE_LIMITED",
  "HOST_REFUSED",
  "HOST_UNREACHABLE",
  "HOST_ANSWER_UNREADABLE",
  "TOKEN_UNREADABLE",
  "TOKEN_PERMISSIONS",
]);

/** What a failed lookup of the branch's pull request says, or null for a
 * failure that isn't the host's (Git's own is said by the read). */
export const lookupWords = (problem: {
  readonly _tag: string;
  readonly message: string;
  readonly guidance?: string;
}): { readonly message: string; readonly guidance?: string } | null =>
  HOST_FAILURES.has(problem._tag)
    ? {
        message: `Code couldn't look for this branch's pull request. ${problem.message}`,
        ...(problem.guidance === undefined ? {} : { guidance: problem.guidance }),
      }
    : null;

/** What is picked once the worktree is read again: what was picked and is
 * still there, and every file new since, as all are at first. */
export const pickedAfter = (
  picked: ReadonlySet<string>,
  before: readonly string[],
  now: readonly string[],
): ReadonlySet<string> => {
  const known = new Set(before);
  return new Set(now.filter((path) => picked.has(path) || !known.has(path)));
};

/** The paths a commit of `files` names: a renamed file by both its paths,
 * so its old one goes as its new one comes. */
export const shownPaths = (
  files: readonly { readonly path: string; readonly from: string | null }[],
): string[] => files.flatMap(({ path, from }) => (from === null ? [path] : [path, from]));

/** A kept pull request as its button's line says it: a word, the dot's tone
 * (none: nothing to do), and whether it may merge now. */
export interface PrWords {
  readonly word: string;
  readonly tone: "ok" | "warn" | "danger" | null;
  readonly pulse: boolean;
  readonly comments: number;
  readonly reason: string | null;
  readonly failed: readonly Check[];
  readonly canMerge: boolean;
}

export const prWordsOf = (kept: KeptPr, live: PrLive | undefined): PrWords => {
  const plain = {
    reason: null,
    failed: [],
    tone: null,
    pulse: false,
    comments: 0,
    canMerge: false,
  } as const;
  if (kept.mergedAt !== null) return { ...plain, word: "Merged", tone: "ok" };
  if (live?.failure)
    return { ...plain, word: `Couldn’t read its status: ${live.failure.reason}`, tone: "warn" };
  if (live?.brief) return { ...plain, ...briefWords(live.brief) };
  const status = live?.status ?? null;
  if (status === null)
    return live?.failure
      ? { ...plain, word: `Couldn't read it: ${live.failure.reason}`, tone: "warn" }
      : { ...plain, word: "Reading its status…" };
  if (status.state === "merged") return { ...plain, word: "Merged", tone: "ok" };
  if (status.state === "closed") return { ...plain, word: "Closed" };
  const canMerge = status.state === "open" && status.merge.can === true;
  const failed = status.checks.filter((check) => check.state === "failed");
  const common = {
    pulse: false,
    comments: status.comments.length,
    reason: mergeReasonOf(status),
    canMerge,
    failed,
  };
  if (failed.length > 0)
    return {
      ...common,
      word: `${failed.length} ${failed.length === 1 ? "check" : "checks"} failed`,
      tone: "danger",
    };
  if (status.review === "changes_requested")
    return { ...common, word: "Changes requested", tone: "warn" };
  if (status.checks.some((check) => check.state === "pending"))
    return { ...common, word: "Checks running", tone: "ok", pulse: true };
  if (status.state === "draft") return { ...common, word: "Draft", tone: null };
  if (status.review === "approved" && canMerge)
    return { ...common, word: "Ready to merge", tone: "ok" };
  return {
    ...common,
    word:
      status.checks.length > 0 && status.checks.every((c) => c.state === "passed")
        ? "Checks passed"
        : "Open",
    tone:
      status.checks.length > 0 && status.checks.every((c) => c.state === "passed") ? "ok" : null,
  };
};

/** The same words from a light read, which names no check and counts nothing. */
const briefWords = ({
  state,
  checks,
  verdict,
  canMerge,
}: PrBrief): Pick<PrWords, "word"> & Partial<PrWords> => {
  if (state === "merged") return { word: "Merged", tone: "ok" };
  if (state === "closed") return { word: "Closed" };
  if (checks === "failing") return { word: "Checks failed", tone: "danger", canMerge };
  if (verdict === "changes_requested") return { word: "Changes requested", tone: "warn", canMerge };
  if (checks === "pending") return { word: "Checks running", tone: "ok", pulse: true, canMerge };
  if (state === "draft") return { word: "Draft" };
  if (verdict === "approved" && canMerge) return { word: "Ready to merge", tone: "ok", canMerge };
  return checks === "passing"
    ? { word: "Checks passed", tone: "ok", canMerge }
    : { word: "Open", canMerge };
};

const mergeReasonOf = (status: PrStatus): string | null => {
  if (status.state === "draft") return "Draft";
  if (status.state !== "open" || status.merge.can === true) return null;
  return status.merge.can === false ? status.merge.why : "It can't be merged yet.";
};

/** The thread's Watch PR line: whether it is on, paused, and what it says;
 * none where there is nothing to watch and no Watch to turn off. */
export interface WatchLine {
  readonly on: boolean;
  readonly paused: boolean;
  readonly words: string | null;
}

export const watchLineOf = (face: WatchFace | undefined, openPrs: number): WatchLine | null => {
  if (face === undefined)
    return openPrs === 0
      ? null
      : {
          on: false,
          paused: false,
          words: "Wakes the agent on checks, comments, reviews and conflicts.",
        };
  return face === "paused"
    ? {
        on: true,
        paused: true,
        words: "Paused: it woke the agent three times with nothing from you between.",
      }
    : { on: true, paused: false, words: null };
};
