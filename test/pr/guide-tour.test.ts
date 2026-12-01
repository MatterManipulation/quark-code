// The tour's logic without a window: steps, what a stop names, its notes
// lettered by line, and an excerpt cut from the pull request's diff.
import { describe, expect, it } from "vitest";
import type { DiffLine } from "../../src/domain/diffs/shapes.ts";
import type { PrDiffFile } from "../../src/domain/prs/diff.ts";
import type { GuideStop } from "../../src/guides/shapes.ts";
import {
  excerptHunks,
  letterStopNotes,
  stepTourPosition,
  stopSubline,
} from "../../ui/pr/guide/tour.ts";

const stop = (over: Partial<GuideStop> = {}): GuideStop => ({
  title: "Stop",
  summary: "",
  attention: null,
  excerpts: [],
  files: [],
  notes: [],
  questions: [],
  ...over,
});

const line = (kind: DiffLine["kind"], old: number | null, now: number | null): DiffLine => ({
  kind,
  text: `${kind} ${old ?? "-"} ${now ?? "-"}`,
  old,
  new: now,
});

const file = (hunks: DiffLine[][]): PrDiffFile => ({
  path: "src/a.ts",
  from: null,
  status: "modified",
  kind: "text",
  additions: 0,
  deletions: 0,
  pair: "a",
  test: false,
  lines: {
    kind: "text",
    hunks: hunks.map((lines, index) => ({ id: `h${index}`, folded: 0, lines })),
  },
  withheld: false,
  revision: null,
});

describe("The tour", () => {
  it("steps within its stops", () => {
    expect(stepTourPosition(0, -1, 3)).toBe(0);
    expect(stepTourPosition(1, 1, 3)).toBe(2);
    expect(stepTourPosition(2, 1, 3)).toBe(2);
  });

  it("names a stop by its files, or as context", () => {
    expect(stopSubline(stop())).toBe("Context, no code");
    expect(
      stopSubline(
        stop({
          excerpts: [{ path: "a.ts", side: "new", start: 1, end: 2, caption: "" }],
          files: [{ path: "a.ts" }, { path: "b.ts" }],
        }),
      ),
    ).toBe("2 files");
  });

  it("letters notes in order, each on the line of its excerpt", () => {
    const { lettered, byExcerpt } = letterStopNotes(
      stop({
        excerpts: [
          { path: "a.ts", side: "new", start: 1, end: 5, caption: "" },
          { path: "b.ts", side: "new", start: 1, end: 5, caption: "" },
        ],
        notes: [
          { path: "a.ts", line: 2, title: "First", body: "" },
          { path: "b.ts", line: 3, title: "Second", body: "" },
          { path: "a.ts", line: 2, title: "Third", body: "" },
        ],
      }),
    );
    expect(lettered.map((each) => each.marker)).toEqual(["A", "B", "C"]);
    expect(byExcerpt).toEqual([
      [
        {
          line: 2,
          markers: [
            { marker: "A", title: "First" },
            { marker: "C", title: "Third" },
          ],
        },
      ],
      [{ line: 3, markers: [{ marker: "B", title: "Second" }] }],
    ]);
  });

  it("cuts an excerpt from the diff, with the lines an addition replaced", () => {
    const diff = file([
      [line("context", 9, 9), line("del", 10, null), line("add", null, 10), line("add", null, 11)],
      [line("context", 30, 31), line("add", null, 32)],
    ]);
    const hunks = excerptHunks(diff, {
      path: "src/a.ts",
      side: "new",
      start: 10,
      end: 11,
      caption: "",
    });
    expect(hunks?.map((hunk) => hunk.lines.map((each) => each.kind))).toEqual([
      ["del", "add", "add"],
    ]);
    // One that crosses two hunks keeps them apart.
    const across = excerptHunks(diff, {
      path: "src/a.ts",
      side: "new",
      start: 11,
      end: 32,
      caption: "",
    });
    expect(across?.map((hunk) => hunk.lines.length)).toEqual([1, 2]);
    expect(
      excerptHunks(diff, { path: "src/a.ts", side: "new", start: 50, end: 60, caption: "" }),
    ).toBeNull();
  });
});
