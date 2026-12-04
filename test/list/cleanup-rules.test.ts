// Cleanup's rules as pure decisions: when each takes a worktree, what keeps
// one, what a run's report counts, and what the person and agents read.
import { describe, expect, it } from "vitest";
import {
  type CleanupEntry,
  COPY_QUIET_MS,
  cleanupWords,
  copyDue,
  DEFAULT_RULES,
  ENTRIES_KEPT,
  keptBy,
  keptDue,
  reportOf,
  rulesWords,
  type StorageRules,
} from "../../src/list/cleanup-rules.ts";
import { dayChoiceOf, daysOf, lastRunWords } from "../../ui/settings/storage-words.ts";

const DAY = 24 * 60 * 60 * 1000;
const kept: StorageRules = { mergedCopies: false, keptAfterDays: 7, keepWhen: "uncommitted" };
const clean = { changed: 0, untracked: 0, loose: 0 };

const entry = (outcome: CleanupEntry["outcome"], bytes: number | null = null): CleanupEntry => ({
  outcome,
  why: outcome,
  threadId: "tthread00001",
  title: "Go",
  repository: "Atlas",
  branch: "code/go",
  bytes,
});

describe("The merged subagents rule", () => {
  it("is on by default and takes a copy once its thread has been quiet for an hour", () => {
    expect(DEFAULT_RULES).toEqual({
      mergedCopies: true,
      keptAfterDays: null,
      keepWhen: "uncommitted",
    });
    expect(copyDue(DEFAULT_RULES, 0, COPY_QUIET_MS - 1)).toBe(false);
    expect(copyDue(DEFAULT_RULES, 0, COPY_QUIET_MS)).toBe(true);
    expect(copyDue({ ...DEFAULT_RULES, mergedCopies: false }, 0, DAY)).toBe(false);
  });
});

describe("The kept worktrees rule", () => {
  it("takes one N days after its thread settled, 0 at the next run, never when off", () => {
    expect(keptDue(kept, 0, 7 * DAY - 1)).toBe(false);
    expect(keptDue(kept, 0, 7 * DAY)).toBe(true);
    expect(keptDue({ ...kept, keptAfterDays: 0 }, 5, 5)).toBe(true);
    expect(keptDue(DEFAULT_RULES, 0, 3650 * DAY)).toBe(false);
  });

  it("keeps what the keep-when choice names, and commits on no branch always", () => {
    const untracked = { ...clean, untracked: 2 };
    const edited = { ...clean, changed: 1 };
    expect(keptBy("uncommitted", untracked)).toBe("Kept: uncommitted changes.");
    expect(keptBy("uncommitted", edited)).toBe("Kept: uncommitted changes.");
    expect(keptBy("tracked", untracked)).toBeNull();
    expect(keptBy("tracked", edited)).toBe("Kept: edited tracked files.");
    expect(keptBy("tracked", { ...clean, loose: 1 })).toBe("Kept: commits on no branch.");
    expect(keptBy("uncommitted", clean)).toBeNull();
  });
});

describe("What the Worktrees list says cleanup will do", () => {
  it("names the merged rule for an active thread's copy, and only while it is on", () => {
    const copy = { activeCopy: true, keptSince: null };
    expect(cleanupWords(DEFAULT_RULES, copy, clean, 0)).toBe(
      "Cleanup removes it once merged into its thread's branch, with the thread quiet an hour and no uncommitted changes or commits on no branch.",
    );
    expect(cleanupWords({ ...DEFAULT_RULES, mergedCopies: false }, copy, clean, 0)).toBeNull();
  });

  it("counts the days left for a kept one, and says nothing of one its choice keeps", () => {
    const item = { activeCopy: false, keptSince: 0 };
    expect(cleanupWords(kept, item, clean, 3 * DAY)).toBe("Cleanup removes it in 4 days.");
    expect(cleanupWords(kept, item, clean, 6.5 * DAY)).toBe("Cleanup removes it in 1 day.");
    expect(cleanupWords(kept, item, clean, 8 * DAY)).toBe("Cleanup removes it at its next run.");
    expect(cleanupWords(kept, item, { ...clean, untracked: 1 }, 8 * DAY)).toBeNull();
    expect(cleanupWords(kept, { activeCopy: false, keptSince: null }, clean, 8 * DAY)).toBeNull();
  });
});

describe("A run's report", () => {
  it("counts each outcome and adds up what its removals freed", () => {
    const report = reportOf("manual", 9, [entry("removed", 100), entry("kept"), entry("failed")]);
    expect(report.counts).toEqual({ removed: 1, kept: 1, failed: 1 });
    expect(report.bytesFreed).toBe(100);
    expect(report.omitted).toBe(0);
  });

  it("keeps the first entries and counts the rest", () => {
    const many = Array.from({ length: ENTRIES_KEPT + 3 }, () => entry("removed", 1));
    const report = reportOf("automatic", 0, many);
    expect(report.entries).toHaveLength(ENTRIES_KEPT);
    expect(report.omitted).toBe(3);
    expect(report.counts.removed).toBe(ENTRIES_KEPT + 3);
  });
});

describe("What the person reads", () => {
  it("says the last run in one line", () => {
    const at = 1_000_000;
    expect(lastRunWords(null, at)).toBe("Not run yet.");
    expect(lastRunWords(reportOf("automatic", at, []), at)).toMatch(/Nothing to clean up\.$/);
    const done = reportOf("manual", at, [
      entry("removed", 3.1 * 1024 ** 3),
      entry("kept"),
      entry("failed"),
    ]);
    expect(lastRunWords(done, at)).toMatch(/: 1 removed, 1 kept, 1 failed\. 3\.1 GB recovered\.$/);
    expect(lastRunWords(reportOf("manual", at, [entry("kept")]), at)).toMatch(
      /: 0 removed, 1 kept\.$/,
    );
  });

  it("offers the kept rule's days as a menu, a value between choices showing the one below", () => {
    expect(dayChoiceOf(null)).toBe("off");
    expect(dayChoiceOf(0)).toBe("0");
    expect(dayChoiceOf(10)).toBe("7");
    expect(daysOf("off")).toBeNull();
    expect(daysOf("14")).toBe(14);
  });

  it("tells the agent's card what a run removes", () => {
    expect(rulesWords(DEFAULT_RULES)).toBe(
      "Removes subagents' worktrees merged into their thread's branch once the thread is quiet an hour, unless they have uncommitted changes or commits on no branch. Branches and thread history stay.",
    );
    expect(rulesWords(kept)).toBe(
      "Removes worktrees settling kept 7 days after their thread settled, unless they have uncommitted changes or commits on no branch. Branches and thread history stay.",
    );
  });
});
