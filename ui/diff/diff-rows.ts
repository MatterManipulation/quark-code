// A file's diff as the window draws it: its lines, the unchanged runs folded
// between hunks (or the lines the person unfolded there), where a replaced
// line changed, and the same rows side by side for the split layout.
import type { DiffLine, Hunk } from "../../src/domain/diffs/shapes.ts";

/** A text's lines with their numbers from `first`, which are who they are. */
export const numbered = (text: string, first = 1) =>
  text.split("\n").map((line, index) => ({ number: first + index, text: line }));

/** Characters `[start, end)` of a line that changed. */
export type Span = readonly [number, number];

export type Row =
  | {
      kind: "fold";
      /** The folded run's first and last line on the new side, and its first on the old. */
      from: number;
      to: number;
      oldFrom: number;
    }
  /** A line, and the hunk of the diff it is in; none for unchanged lines unfolded between. */
  | { kind: "line"; line: DiffLine; span: Span | null; hunk?: number };

/** Where a replaced line changed, widened to whole words: none when most of
 * it did, or nothing is shared at either end. */
export function changedSpans(before: string, after: string): { old: Span; new: Span } | null {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start])
    start += 1;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end += 1;
  if (start === 0 && end === 0) return null;
  const word = (char: string | undefined) => char !== undefined && /[\w$]/.test(char);
  while (start > 0 && word(before[start - 1]) && (word(before[start]) || word(after[start])))
    start -= 1;
  while (
    end > 0 &&
    word(before[before.length - end]) &&
    (word(before[before.length - 1 - end]) || word(after[after.length - 1 - end]))
  )
    end -= 1;
  const old: Span = [start, before.length - end];
  const next: Span = [start, after.length - end];
  const share = Math.max(
    (old[1] - old[0]) / Math.max(before.length, 1),
    (next[1] - next[0]) / Math.max(after.length, 1),
  );
  return share > 0.6 ? null : { old, new: next };
}

/** A run of removed lines followed by as many added ones reads as each line
 * replaced by its counterpart; other runs are whole removals and additions. */
function spansOf(lines: readonly DiffLine[]): (Span | null)[] {
  const spans: (Span | null)[] = lines.map(() => null);
  let at = 0;
  while (at < lines.length) {
    if (lines[at]?.kind !== "del") {
      at += 1;
      continue;
    }
    let dels = at;
    while (lines[dels]?.kind === "del") dels += 1;
    let adds = dels;
    while (lines[adds]?.kind === "add") adds += 1;
    const count = dels - at;
    if (count === adds - dels)
      for (let index = 0; index < count; index += 1) {
        const removed = lines[at + index] as DiffLine;
        const added = lines[dels + index] as DiffLine;
        const changed = changedSpans(removed.text, added.text);
        spans[at + index] = changed?.old ?? null;
        spans[dels + index] = changed?.new ?? null;
      }
    at = adds;
  }
  return spans;
}

/** The rows of a file's hunks; `unfolded` holds the lines fetched for a fold,
 * by its first new line, which then show as unchanged context. */
export function diffRows(
  hunks: readonly Hunk[],
  unfolded: Readonly<Record<number, readonly string[]>>,
): Row[] {
  const rows: Row[] = [];
  let lastOld = 0;
  let lastNew = 0;
  const context = Object.entries(unfolded)
    .map(([start, lines]) => [Number(start), lines] as const)
    .sort(([a], [b]) => a - b);
  for (const [index, hunk] of hunks.entries()) {
    if (hunk.folded > 0) {
      const from = lastNew + 1;
      const to = lastNew + hunk.folded;
      let next = from;
      for (const [start, lines] of context) {
        if (start + lines.length <= next || start > to) continue;
        const first = Math.max(start, next);
        if (first > next)
          rows.push({
            kind: "fold",
            from: next,
            to: first - 1,
            oldFrom: lastOld + 1 + next - from,
          });
        for (const [offset, text] of lines.slice(first - start, to - start + 1).entries())
          rows.push({
            kind: "line",
            line: {
              kind: "context",
              text,
              old: lastOld + 1 + first - from + offset,
              new: first + offset,
            },
            span: null,
          });
        next = Math.min(start + lines.length, to + 1);
      }
      if (next <= to)
        rows.push({ kind: "fold", from: next, to, oldFrom: lastOld + 1 + next - from });
      lastOld += hunk.folded;
      lastNew += hunk.folded;
    }
    const spans = spansOf(hunk.lines);
    hunk.lines.forEach((line, at) => {
      rows.push({ kind: "line", line, span: spans[at] ?? null, hunk: index });
      lastOld = line.old ?? lastOld;
      lastNew = line.new ?? lastNew;
    });
  }
  let tail = lastNew + 1;
  for (const [start, lines] of context) {
    if (start + lines.length <= tail) continue;
    const first = Math.max(start, tail);
    for (const [offset, text] of lines.slice(first - start).entries())
      rows.push({
        kind: "line",
        line: {
          kind: "context",
          text,
          old: lastOld + first - lastNew + offset,
          new: first + offset,
        },
        span: null,
      });
    tail = start + lines.length;
  }
  return rows;
}

/** A row's key, unique in its file: a line's numbers, a fold's first line. */
export const rowKey = (row: Row) =>
  row.kind === "fold" ? `fold:${row.from}` : `${row.line.old ?? ""}:${row.line.new ?? ""}`;

type LineRow = Extract<Row, { kind: "line" }>;

/** A row of the split layout: a fold across both sides, or a line on each
 * side, one side empty where the other has a line it lacks. An unchanged
 * line is the same row on both. */
export type SplitRow =
  | Extract<Row, { kind: "fold" }>
  | { kind: "pair"; old: LineRow | null; new: LineRow | null };

/** The stacked rows side by side: within a hunk, a run of removed lines and
 * the added lines after it pair up line for line, the rest left alone. */
export function splitRows(rows: readonly Row[]): SplitRow[] {
  const split: SplitRow[] = [];
  let at = 0;
  while (at < rows.length) {
    const row = rows[at] as Row;
    if (row.kind === "fold" || row.line.kind === "context") {
      split.push(row.kind === "fold" ? row : { kind: "pair", old: row, new: row });
      at += 1;
      continue;
    }
    const removed: LineRow[] = [];
    const added: LineRow[] = [];
    for (let next = rows[at]; next?.kind === "line" && next.hunk === row.hunk; next = rows[at]) {
      if (next.line.kind === "del" && added.length === 0) removed.push(next);
      else if (next.line.kind === "add") added.push(next);
      else break;
      at += 1;
    }
    for (let index = 0; index < Math.max(removed.length, added.length); index += 1)
      split.push({ kind: "pair", old: removed[index] ?? null, new: added[index] ?? null });
  }
  return split;
}

/** A split row's key, unique in its file. */
export const splitKey = (row: SplitRow) =>
  row.kind === "fold"
    ? rowKey(row)
    : `${row.old ? rowKey(row.old) : ""}|${row.new ? rowKey(row.new) : ""}`;

/** A row's hunk: a line's, or either side's of a split row; none for a fold
 * or an unfolded line. */
const hunkOf = (row: Row | SplitRow): number | undefined =>
  row.kind === "fold"
    ? undefined
    : row.kind === "line"
      ? row.hunk
      : (row.old?.hunk ?? row.new?.hunk);

/** The changed lines of a row. */
const changedOf = (row: Row | SplitRow): DiffLine[] =>
  row.kind === "fold"
    ? []
    : (row.kind === "line" ? [row.line] : [row.old?.line, row.new?.line]).filter(
        (line, index, all): line is DiffLine =>
          line !== undefined && line.kind !== "context" && all.indexOf(line) === index,
      );

export type HunkRun<R> =
  | { readonly hunk: number; readonly rows: R[]; readonly lines: DiffLine[] }
  | { readonly hunk: undefined; readonly rows: R[] };

/** The rows in runs, one a hunk with its changed lines, so taking one back
 * is one place; the folds and unfolded lines between are runs of none. */
export function hunkRuns<R extends Row | SplitRow>(rows: readonly R[]): HunkRun<R>[] {
  const runs: HunkRun<R>[] = [];
  for (const row of rows) {
    const hunk = hunkOf(row);
    const last = runs.at(-1);
    if (last !== undefined && last.hunk === hunk) {
      last.rows.push(row);
      if (last.hunk !== undefined) last.lines.push(...changedOf(row));
    } else
      runs.push(
        hunk === undefined ? { hunk, rows: [row] } : { hunk, rows: [row], lines: changedOf(row) },
      );
  }
  return runs;
}

/** Rows of one run drawn together. */
export interface Stretch<R> {
  readonly place: number;
  readonly rows: R[];
}

/** Each run's rows in stretches of `size` at most, by where a line is in the
 * diff (its two numbers), not by how many rows are above it: a line stays in
 * its stretch, with what is typed on it, as rows above it come and go. With
 * no end to `size`, a run is one stretch. */
export function stretchesOf<R extends Row | SplitRow>(
  runs: readonly HunkRun<R>[],
  size: number,
): Stretch<R>[][] {
  let old = 0;
  let next = 0;
  return runs.map((run) => {
    const stretches: Stretch<R>[] = [];
    for (const row of run.rows) {
      if (row.kind === "fold") {
        old = row.oldFrom + row.to - row.from;
        next = row.to;
      } else {
        old = lineOn(row, "old") ?? old;
        next = lineOn(row, "new") ?? next;
      }
      const place = Math.floor((old + next) / size);
      const last = stretches.at(-1);
      if (last?.place === place) last.rows.push(row);
      else stretches.push({ place, rows: [row] });
    }
    return stretches;
  });
}

/** A row's line number on a side; none for a fold, or a side it lacks. */
export const lineOn = (row: Row | SplitRow, side: LineAt["side"]): number | null =>
  row.kind === "fold" ? null : ((row.kind === "pair" ? row[side] : row)?.line[side] ?? null);

/** Where a hunk's change is, as a person reads it: the lines it adds, or
 * where it removes some when it adds none. */
export function changePlace(lines: readonly DiffLine[]): string {
  const added = lines.flatMap((line) =>
    line.kind === "add" && line.new !== null ? [line.new] : [],
  );
  const removed = lines.flatMap((line) =>
    line.kind === "del" && line.old !== null ? [line.old] : [],
  );
  const span = (numbers: readonly number[]) => {
    const first = numbers[0] ?? 0;
    const last = numbers.at(-1) ?? first;
    return first === last ? `line ${first}` : `lines ${first}–${last}`;
  };
  return added.length > 0
    ? span(added)
    : `the ${removed.length === 1 ? "line" : "lines"} removed at ${span(removed)}`;
}

/** A line by its side and its number there: a removed line is on the old
 * side, any other on the new. */
export interface LineAt {
  readonly side: "old" | "new";
  readonly line: number;
}

/** Where a stacked line is, or on the side a split half shows; none for a
 * line with no number there. */
export function lineAt(line: DiffLine, side?: "old" | "new"): LineAt | null {
  const on = side ?? (line.kind === "del" ? "old" : "new");
  const number = on === "old" ? line.old : line.new;
  return number === null ? null : { side: on, line: number };
}

/** A line's place as a key: what a conversation on it is drawn under. */
export const atKey = (at: LineAt) => `${at.side}:${at.line}`;

/** The places a file's rows draw a line at, in either layout: an unchanged
 * line at its new side, as both layouts take comments on it. */
export const drawnAts = (rows: readonly Row[]): ReadonlySet<string> =>
  new Set(
    rows.flatMap((row) => {
      const at = row.kind === "line" ? lineAt(row.line) : null;
      return at === null ? [] : [atKey(at)];
    }),
  );

/** Lines picked on one side, from `from` to `to`. */
export interface Picked {
  readonly side: "old" | "new";
  readonly from: number;
  readonly to: number;
}

/** Picking `at`: alone, or, extending, from the picked lines to it on the
 * same side, `most` lines at most counted from the end it reaches. */
export function picked(before: Picked | null, at: LineAt, extend: boolean, most: number): Picked {
  if (!extend || before === null || before.side !== at.side)
    return { side: at.side, from: at.line, to: at.line };
  const from = Math.min(before.from, at.line);
  const to = Math.max(before.to, at.line);
  return at.line >= before.to
    ? { side: at.side, from: Math.max(from, to - most + 1), to }
    : { side: at.side, from, to: Math.min(to, from + most - 1) };
}
