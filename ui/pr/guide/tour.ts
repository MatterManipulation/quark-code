// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/client-runtime/src/reviewGuideTour.ts (`stepTourPosition`, `stopFilePaths`, `stopSubline`, `letterStopNotes`, `excerptRows`).
//
// The tour's logic, tested without a window: where a step goes, what a stop
// names, its notes lettered by line, and an excerpt's lines cut from the
// pull request's diff as Code reads it (`PrDiffFile`). T3 reads its excerpt
// rows from its own diff library; Code's hunks carry the same lines.
import type { DiffLine, Hunk } from "../../../src/domain/diffs/shapes.ts";
import type { PrDiffFile } from "../../../src/domain/prs/diff.ts";
import type { GuideExcerpt, GuideStop } from "../../../src/guides/shapes.ts";

export function stepTourPosition(current: number, delta: 1 | -1, stopCount: number): number {
  return Math.max(Math.min(current + delta, stopCount - 1), 0);
}

export function stopFilePaths(stop: GuideStop): ReadonlyArray<string> {
  return [
    ...new Set([
      ...stop.excerpts.map((excerpt) => excerpt.path),
      ...stop.files.map((file) => file.path),
    ]),
  ];
}

export function stopSubline(stop: GuideStop): string {
  const count = stopFilePaths(stop).length;
  if (count === 0) return "Context, no code";
  return count === 1 ? "1 file" : `${count} files`;
}

function noteMarker(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

export function letterStopNotes(stop: GuideStop) {
  const lettered = stop.notes.map((note, index) => ({ marker: noteMarker(index), note }));
  const byExcerpt = stop.excerpts.map((excerpt) => {
    const lines = new Map<number, Array<{ marker: string; title: string }>>();
    for (const { marker, note } of lettered) {
      if (note.path !== excerpt.path || note.line < excerpt.start || note.line > excerpt.end) {
        continue;
      }
      const entry = { marker, title: note.title };
      const list = lines.get(note.line);
      if (list === undefined) lines.set(note.line, [entry]);
      else list.push(entry);
    }
    return [...lines].map(([line, markers]) => ({ line, markers }));
  });
  return { lettered, byExcerpt };
}

interface Row {
  readonly line: DiffLine;
  readonly hunk: number;
}

/** The excerpt's lines, a hunk for each of `file`'s hunks it crosses, or
 * none where the diff doesn't hold them: T3's `excerptRows`, which takes in
 * the removed lines an added excerpt replaced, and the added lines a removed
 * one gave way to. */
export function excerptHunks(file: PrDiffFile, excerpt: GuideExcerpt): readonly Hunk[] | null {
  if (file.lines.kind !== "text") return null;
  const rows: Row[] = file.lines.hunks.flatMap((hunk, index) =>
    hunk.lines.map((line) => ({ line, hunk: index })),
  );
  const lineOf = (row: Row) => (excerpt.side === "new" ? row.line.new : row.line.old);
  const inRange = (row: Row) => {
    const line = lineOf(row);
    return line !== null && line >= excerpt.start && line <= excerpt.end;
  };
  let first = rows.findIndex(inRange);
  if (first === -1) return null;
  let last = rows.findLastIndex(inRange);
  const sameHunk = (index: number, anchor: number) => rows[index]?.hunk === rows[anchor]?.hunk;
  if (excerpt.side === "new" && rows[first]?.line.kind === "add") {
    while (first > 0 && rows[first - 1]?.line.kind === "del" && sameHunk(first - 1, first)) {
      first -= 1;
    }
  }
  if (excerpt.side === "old" && rows[last]?.line.kind === "del") {
    while (
      last < rows.length - 1 &&
      rows[last + 1]?.line.kind === "add" &&
      sameHunk(last + 1, last)
    ) {
      last += 1;
    }
  }
  const hunks: Hunk[] = [];
  let current: { hunk: number; lines: DiffLine[] } | null = null;
  for (const row of rows.slice(first, last + 1)) {
    if (current === null || current.hunk !== row.hunk) {
      current = { hunk: row.hunk, lines: [] };
      hunks.push({
        id: `excerpt:${excerpt.side}:${excerpt.start}:${row.hunk}`,
        folded: 0,
        lines: current.lines,
      });
    }
    current.lines.push(row.line);
  }
  return hunks;
}
