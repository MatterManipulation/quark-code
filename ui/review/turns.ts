// The review panel's logic, tested without a window: a thread's turns as the
// panel lists them, and when the whole thread's diff is read again.
import type { HistoryPoint, Turn } from "../../src/review/service.ts";
import type { Failure } from "../../src/stored/repositories.ts";

/** A turn as the panel lists it: its number among the thread's turns, its
 * point or why it has none, and why no point was taken before it, which
 * leaves the person's edits from then in its diff. */
export interface TurnRow {
  readonly number: number;
  readonly shown: { readonly point: number } | { readonly missed: Failure };
  readonly before: Failure | null;
  readonly prompt?: string;
}

/** Each turn's end, taken or missed, is a turn; a missed start is a note on
 * the turn it began. A start missed with no end after it yet belongs to the
 * turn running now, which isn't listed. */
export function turnRows(turns: readonly Turn[]): TurnRow[] {
  const rows: TurnRow[] = [];
  let before: Failure | null = null;
  for (const turn of turns) {
    if (turn._tag === "missed" && turn.edge === "start") {
      before = turn.failure;
      continue;
    }
    rows.push({
      number: rows.length + 1,
      shown: turn._tag === "taken" ? { point: turn.point } : { missed: turn.failure },
      before,
      ...(turn._tag === "taken" && turn.prompt ? { prompt: turn.prompt } : {}),
    });
    before = null;
  }
  return rows;
}

/** Whether the whole thread's diff is read again: the news it was last read
 * at is behind, and no read runs, so a burst of news is one more read and
 * two never run at once. */
export const readsAgain = (readAt: string, news: string, reading: boolean): boolean =>
  !reading && readAt !== news;

/** A point as History lists it: what it was, by the panel's turn numbers;
 * or a turn's end that kept none (`point` null), with why. */
export interface HistoryRow {
  readonly point: number | null;
  /** Why the turn's end kept no checkpoint; null for a point. */
  readonly missed: string | null;
  readonly at: number;
  readonly label: string;
  /** What a turn changed, as "2 files +18 −1"; null where it says nothing. */
  readonly facts: string | null;
  readonly repositories: readonly string[];
  /** Edit from here can start at it. */
  readonly edit: boolean;
  readonly now?: boolean;
}

const KIND_LABEL: Record<Exclude<HistoryPoint["kind"], "turn">, string> = {
  edits: "Your edits",
  "before restore": "Before a restore",
};

/** The thread's points, newest first, each named: a turn by its number in
 * This turn's list, the person's edits, or what a restore replaced. */
export function historyRows(points: readonly HistoryPoint[], turns: readonly Turn[]): HistoryRow[] {
  const rows = turnRows(turns);
  const numbers = new Map(
    rows.flatMap((row) => ("point" in row.shown ? [[row.shown.point, row.number]] : [])),
  );
  const kept: HistoryRow[] = points.map((point) => {
    const number = numbers.get(point.point);
    return {
      point: point.point,
      missed: null,
      at: point.at,
      repositories: point.repositories,
      edit: point.edit,
      now: point.now,
      label:
        point.kind !== "turn"
          ? point.kind === "before restore" && point.target !== undefined
            ? `Before restoring to ${numbers.has(point.target) ? `turn ${numbers.get(point.target)}` : `checkpoint ${point.target}`}`
            : `${point.kind === "edits" && point.afterRestore ? "Files after a restore" : KIND_LABEL[point.kind]} · checkpoint ${point.point}`
          : number === undefined
            ? `Earlier conversation · checkpoint ${point.point}`
            : `Turn ${number}${point.prompt ? ` · ${point.prompt}` : ""}`,
      facts:
        point.kind === "turn" && number !== undefined && point.counts && point.counts.files > 0
          ? `${point.counts.files} ${point.counts.files === 1 ? "file" : "files"} +${point.counts.additions} −${point.counts.deletions}`
          : null,
    };
  });
  const none: HistoryRow[] = rows.flatMap((row) =>
    "missed" in row.shown
      ? [
          {
            point: null,
            missed: row.shown.missed.reason,
            at: row.shown.missed.at,
            repositories: [],
            edit: false,
            label: `End of turn ${row.number}`,
            facts: null,
          },
        ]
      : [],
  );
  return [...kept, ...none].sort((a, b) => b.at - a.at);
}

/** The files a view draws, and how many test files it leaves out: with
 * Hide tests on, those the one rule takes for tests, mocks and fixtures
 * (`DiffFile.test`, set by `isTestPath` from the path alone). */
export function shownFiles<F extends { readonly test: boolean; readonly path?: string }>(
  files: readonly F[],
  hideTests: boolean,
  requested?: string,
): { readonly shown: readonly F[]; readonly hidden: number } {
  if (!hideTests) return { shown: files, hidden: 0 };
  const shown = files.filter(
    (file) => !file.test || (requested !== undefined && file.path === requested),
  );
  return { shown, hidden: files.length - shown.length };
}

/** What a view of the thread is read again at, as one key: each check of
 * its worktrees (a turn's start or end, a commit, a push) and each change
 * of where a worktree stands (made, removed, made again). */
export const movesKey = (
  checked: number,
  memberships: readonly { readonly id: string; readonly worktree: { readonly _tag: string } }[],
) => `${checked}|${memberships.map((each) => `${each.id}:${each.worktree._tag}`).join(",")}`;
