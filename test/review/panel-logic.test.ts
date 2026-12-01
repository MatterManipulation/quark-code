import { expect, test } from "vitest";
import type { BranchCommits, Turn } from "../../src/review/service.ts";
import { shownCommit } from "../../ui/review/OneCommit.tsx";
import { historyRows, movesKey, readsAgain, shownFiles, turnRows } from "../../ui/review/turns.ts";

const failure = (code: string) => ({ code, reason: `${code} happened`, at: 0 });

test("each turn's end is a turn, taken or missed; a missed start notes the turn it began", () => {
  const turns: Turn[] = [
    { _tag: "taken", point: 1, at: 1 },
    { _tag: "missed", edge: "start", failure: failure("WORKTREE_MOVED") },
    { _tag: "taken", point: 2, at: 2 },
    { _tag: "missed", edge: "end", failure: failure("GIT_TIMEOUT") },
    // The turn running now: its start missed, no end yet.
    { _tag: "missed", edge: "start", failure: failure("GIT_LOCKED") },
  ];
  expect(turnRows(turns)).toEqual([
    { number: 1, shown: { point: 1 }, before: null },
    { number: 2, shown: { point: 2 }, before: failure("WORKTREE_MOVED") },
    { number: 3, shown: { missed: failure("GIT_TIMEOUT") }, before: null },
  ]);
});

test("the whole thread is read again once per burst of news, never while a read runs", () => {
  // News while reading waits; the read's end catches up with all of it at once.
  expect(readsAgain("0:3", "0:7", true)).toBe(false);
  expect(readsAgain("0:3", "0:7", false)).toBe(true);
  expect(readsAgain("0:7", "0:7", false)).toBe(false);
});

test("History lists the points newest first, a turn's by its number in This turn", () => {
  const turns: Turn[] = [
    { _tag: "missed", edge: "end", failure: failure("GIT_TIMEOUT") },
    { _tag: "taken", point: 2, at: 2 },
  ];
  const point = (n: number, kind: "turn" | "edits" | "before restore") => ({
    point: n,
    at: n,
    kind,
    repositories: ["r1"] as const,
    edit: false,
  });
  expect(
    historyRows([point(1, "edits"), point(2, "turn"), point(3, "before restore")], turns).map(
      (row) => row.label,
    ),
  ).toEqual([
    "Before a restore · checkpoint 3",
    "Turn 2",
    "Your edits · checkpoint 1",
    "End of turn 1",
  ]);
});

test("a History row names its turn and says what it changed apart, quietly", () => {
  const turns: Turn[] = [{ _tag: "taken", point: 2, at: 2 }];
  const [row] = historyRows(
    [
      {
        point: 2,
        at: 2,
        kind: "turn",
        repositories: [],
        edit: false,
        prompt: "Add lowest and mean",
        counts: { files: 2, additions: 18, deletions: 1 },
      },
    ],
    turns,
  );
  expect(row && { label: row.label, facts: row.facts }).toEqual({
    label: "Turn 1 · Add lowest and mean",
    facts: "2 files +18 −1",
  });
  const [quiet] = historyRows(
    [
      {
        point: 2,
        at: 2,
        kind: "turn",
        repositories: [],
        edit: false,
        counts: { files: 0, additions: 0, deletions: 0 },
      },
    ],
    turns,
  );
  // A turn that changed no file says nothing of it.
  expect(quiet?.facts).toBeNull();
});

test("History lists a turn that kept no checkpoint where it ended, with why and no action", () => {
  const turns: Turn[] = [
    { _tag: "missed", edge: "end", failure: { ...failure("GIT_TIMEOUT"), at: 1 } },
    { _tag: "taken", point: 2, at: 2 },
  ];
  const rows = historyRows(
    [{ point: 2, at: 2, kind: "turn", repositories: [], edit: false }],
    turns,
  );
  expect(rows.map(({ label, point, missed }) => ({ label, point, missed }))).toEqual([
    { label: "Turn 2", point: 2, missed: null },
    { label: "End of turn 1", point: null, missed: "GIT_TIMEOUT happened" },
  ]);
});

test("One commit shows the one picked while its list holds it, else the newest there is", () => {
  const sha = (n: number) => String(n).repeat(40);
  const lists: BranchCommits[] = [
    { membershipId: "mfailed00001", listed: { _tag: "failed", failure: failure("GIT_TIMEOUT") } },
    {
      membershipId: "mlisted00001",
      listed: {
        _tag: "listed",
        truncated: false,
        commits: [
          { sha: sha(2), subject: "Second", at: 2 },
          { sha: sha(1), subject: "First", at: 1 },
        ],
      },
    },
  ];
  expect(shownCommit(lists, null)).toEqual({ membershipId: "mlisted00001", sha: sha(2) });
  expect(shownCommit(lists, { membershipId: "mlisted00001", sha: sha(1) })).toEqual({
    membershipId: "mlisted00001",
    sha: sha(1),
  });
  // A commit rewritten away is no longer shown.
  expect(shownCommit(lists, { membershipId: "mlisted00001", sha: sha(3) })).toEqual({
    membershipId: "mlisted00001",
    sha: sha(2),
  });
  expect(shownCommit([], null)).toBeNull();
});

test("Hide tests leaves out the files the rule takes for tests, and counts them", () => {
  const files = [
    { path: "src/a.ts", test: false },
    { path: "src/a.test.ts", test: true },
    { path: "__mocks__/b.ts", test: true },
  ];
  expect(shownFiles(files, false)).toEqual({ shown: files, hidden: 0 });
  expect(shownFiles(files, true)).toEqual({ shown: [files[0]], hidden: 2 });
});

test("a view is read again when a worktree is made, not only at a check", () => {
  const planned = [{ id: "m1", worktree: { _tag: "planned" } }];
  const present = [{ id: "m1", worktree: { _tag: "present" } }];
  expect(movesKey(3, planned)).not.toBe(movesKey(3, present));
  expect(movesKey(3, present)).toBe(movesKey(3, present));
  expect(movesKey(4, present)).not.toBe(movesKey(3, present));
});
