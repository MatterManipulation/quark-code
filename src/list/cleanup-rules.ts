// Settings → Storage: the person's cleanup rules, what a cleanup run did,
// and the rules' decisions and words, as pure functions. Adapted from T3
// Code's `StorageCleanupSettings` and `StorageCleanupReport`
// (packages/contracts/src/settings.ts), with Code's two rules: settling
// already does T3's others. The window imports this file: no Node here.
import * as Schema from "effect/Schema";
import { ThreadId } from "../stored/ids.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long a thread is quiet before its merged subagents' worktrees go, so
 * one its starter messages again soon needn't be made and set up again. */
export const COPY_QUIET_MS = 60 * 60 * 1000;
/** The most days a kept worktree waits (T3's bound). */
const MOST_DAYS = 3650;
/** The entries a report keeps; the rest are counted. */
export const ENTRIES_KEPT = 200;

/** What keeps a worktree under the kept rule: uncommitted changes (edits
 * and new files), or edited tracked files alone. Commits on no branch
 * always keep it. */
export const KeepWhen = Schema.Literals(["uncommitted", "tracked"]);
export type KeepWhen = typeof KeepWhen.Type;

/** `storage.json`, version 1. */
export const StorageRules = Schema.Struct({
  /** A subagent's worktree goes once its branch is in its thread's. */
  mergedCopies: Schema.Boolean,
  /** Days after its thread settled that a worktree settling kept goes;
   * none: never. */
  keptAfterDays: Schema.NullOr(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MOST_DAYS })),
  ),
  keepWhen: KeepWhen,
});
export type StorageRules = typeof StorageRules.Type;

/** Merged subagents' worktrees go; kept ones stay (T3's rules are all off;
 * Code's settling already removes what T3's others would). */
export const DEFAULT_RULES: StorageRules = {
  mergedCopies: true,
  keptAfterDays: null,
  keepWhen: "uncommitted",
};

export const CleanupEntry = Schema.Struct({
  outcome: Schema.Literals(["removed", "kept", "failed"]),
  /** Why, in a short sentence. */
  why: Schema.String,
  threadId: ThreadId,
  title: Schema.String,
  repository: Schema.String,
  branch: Schema.String,
  /** The subagent's name, for one of a subagent's own. */
  subagent: Schema.optionalKey(Schema.String),
  /** What its removal freed; none for one kept or failed. */
  bytes: Schema.NullOr(Schema.Finite),
});
export type CleanupEntry = typeof CleanupEntry.Type;

/** What the last cleanup run did: T3's `StorageCleanupReport`. */
export const CleanupReport = Schema.Struct({
  trigger: Schema.Literals(["automatic", "manual"]),
  finishedAt: Schema.Finite,
  entries: Schema.Array(CleanupEntry),
  /** Entries past `ENTRIES_KEPT`, counted only. */
  omitted: Schema.Int,
  counts: Schema.Struct({ removed: Schema.Int, kept: Schema.Int, failed: Schema.Int }),
  bytesFreed: Schema.Finite,
});
export type CleanupReport = typeof CleanupReport.Type;

/** A report of what a run found, its counts from its entries. */
export const reportOf = (
  trigger: CleanupReport["trigger"],
  finishedAt: number,
  entries: readonly CleanupEntry[],
): CleanupReport => ({
  trigger,
  finishedAt,
  entries: entries.slice(0, ENTRIES_KEPT),
  omitted: Math.max(0, entries.length - ENTRIES_KEPT),
  counts: {
    removed: entries.filter((each) => each.outcome === "removed").length,
    kept: entries.filter((each) => each.outcome === "kept").length,
    failed: entries.filter((each) => each.outcome === "failed").length,
  },
  bytesFreed: entries.reduce((sum, each) => sum + (each.bytes ?? 0), 0),
});

/** Whether any rule can remove something. */
export const anyRule = (rules: StorageRules) => rules.mergedCopies || rules.keptAfterDays !== null;

/** What a run with these rules removes, as the agent's card says it. */
export const rulesWords = (rules: StorageRules): string => {
  const days = rules.keptAfterDays;
  const kept =
    days === null
      ? ""
      : `worktrees settling kept${days === 0 ? "" : ` ${days} ${days === 1 ? "day" : "days"} after their thread settled`}, unless they have ${rules.keepWhen === "uncommitted" ? "uncommitted changes" : "edited tracked files"} or commits on no branch`;
  const parts = [
    rules.mergedCopies
      ? "subagents' worktrees merged into their thread's branch once the thread is quiet an hour, unless they have uncommitted changes or commits on no branch"
      : "",
    kept,
  ].filter(Boolean);
  return `Removes ${parts.join(", and ")}. Branches and thread history stay.`;
};

/** A subagent's worktree in a thread not settled is due once the thread has
 * been quiet for an hour. */
export const copyDue = (rules: StorageRules, activeAt: number, now: number) =>
  rules.mergedCopies && now - activeAt >= COPY_QUIET_MS;

/** A worktree settling kept is due this many days after its thread settled. */
export const keptDue = (rules: StorageRules, settledAt: number, now: number) =>
  rules.keptAfterDays !== null && now - settledAt >= rules.keptAfterDays * DAY_MS;

interface Work {
  readonly changed: number;
  readonly untracked: number;
  readonly loose: number;
}

/** What keeps a worktree under the kept rule, in words; none when it may go. */
export const keptBy = (keepWhen: KeepWhen, { changed, untracked, loose }: Work): string | null =>
  loose > 0
    ? "Kept: commits on no branch."
    : keepWhen === "uncommitted" && changed + untracked > 0
      ? "Kept: uncommitted changes."
      : keepWhen === "tracked" && changed > 0
        ? "Kept: edited tracked files."
        : null;

export const WHY = {
  merged: "Merged into its thread's branch.",
  notMerged: "Kept: not merged into its thread's branch.",
  changes: "Kept: uncommitted changes.",
  working: "Kept: its thread is working.",
  settingUp: "Kept: its setup runs.",
  script: "Kept: a script runs.",
  settled: (days: number) =>
    days < 1 ? "Settled today." : `Settled ${days} ${days === 1 ? "day" : "days"} ago.`,
} as const;

export const daysSince = (at: number, now: number) => Math.floor((now - at) / DAY_MS);

/** What cleanup will do with a worktree of the Worktrees list, for its
 * details; none when no rule takes it. */
export const cleanupWords = (
  rules: StorageRules,
  item: {
    /** A subagent's own, and its thread isn't settled. */
    readonly activeCopy: boolean;
    /** Kept by its thread's settling: when that thread settled. */
    readonly keptSince: number | null;
  },
  facts: Work | null,
  now: number,
): string | null => {
  if (item.activeCopy)
    return rules.mergedCopies
      ? "Cleanup removes it once merged into its thread's branch, with the thread quiet an hour and no uncommitted changes or commits on no branch."
      : null;
  if (item.keptSince === null || rules.keptAfterDays === null) return null;
  if (facts !== null && keptBy(rules.keepWhen, facts) !== null) return null;
  const left = Math.ceil((item.keptSince + rules.keptAfterDays * DAY_MS - now) / DAY_MS);
  return left > 0
    ? `Cleanup removes it in ${left} ${left === 1 ? "day" : "days"}.`
    : "Cleanup removes it at its next run.";
};
