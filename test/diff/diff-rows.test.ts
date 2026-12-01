import { expect, test } from "vitest";
import { changedSpans, diffRows, lineAt, picked } from "../../ui/diff/diff-rows.ts";
import { highlight, languageOf } from "../../ui/diff/highlight.ts";

test("a replaced line marks the words that changed, and nothing when most of it did", () => {
  const before = "  return hits(doc.text, terms);";
  const after = "  return hits(doc.title, terms);";
  const spans = changedSpans(before, after);
  expect(spans && before.slice(...spans.old)).toBe("text");
  expect(spans && after.slice(...spans.new)).toBe("title");
  expect(changedSpans("const a = 1;", "export default function main() {}")).toBeNull();
});

test("folded context sits between hunks with both sides' numbers, and unfolds as context", () => {
  const hunks = [
    {
      id: "h0",
      folded: 4,
      lines: [
        { kind: "del" as const, text: "old five", old: 5, new: null },
        { kind: "add" as const, text: "new five", old: null, new: 5 },
        { kind: "add" as const, text: "new six", old: null, new: 6 },
      ],
    },
    { id: "h1", folded: 3, lines: [{ kind: "context" as const, text: "ten", old: 9, new: 10 }] },
  ];
  const folds = diffRows(hunks, {}).filter((row) => row.kind === "fold");
  expect(folds).toEqual([
    { kind: "fold", from: 1, to: 4, oldFrom: 1 },
    { kind: "fold", from: 7, to: 9, oldFrom: 6 },
  ]);
  const unfolded = diffRows(hunks, { 7: ["seven", "eight", "nine"] });
  expect(unfolded.filter((row) => row.kind === "fold")).toHaveLength(1);
  expect(
    unfolded.flatMap((row) =>
      row.kind === "line" && row.line.kind === "context" ? [[row.line.old, row.line.new]] : [],
    ),
  ).toEqual([
    [6, 7],
    [7, 8],
    [8, 9],
    [9, 10],
  ]);
});

test("a line's syntax follows its file's language, and an unknown one stays plain", () => {
  const kinds = highlight('const name = "Ada"; // who', languageOf("src/a.ts")).map(
    (token) => token.kind,
  );
  expect(kinds).toEqual(["keyword", "plain", "string", "plain", "comment"]);
  expect(highlight("# Title", languageOf("README.md"))).toEqual([
    { text: "# Title", kind: "plain" },
  ]);
});

test("a removed line is picked on the old side, and extending stays on one side within the limit", () => {
  expect(lineAt({ kind: "del", text: "x", old: 4, new: null })).toEqual({ side: "old", line: 4 });
  expect(lineAt({ kind: "context", text: "x", old: 4, new: 5 })).toEqual({ side: "new", line: 5 });
  expect(lineAt({ kind: "context", text: "x", old: 4, new: 5 }, "old")).toEqual({
    side: "old",
    line: 4,
  });
  const first = picked(null, { side: "new", line: 10 }, true, 3);
  expect(first).toEqual({ side: "new", from: 10, to: 10 });
  expect(picked(first, { side: "new", line: 20 }, true, 3)).toEqual({
    side: "new",
    from: 18,
    to: 20,
  });
  expect(picked(first, { side: "new", line: 8 }, true, 3)).toEqual({
    side: "new",
    from: 8,
    to: 10,
  });
  expect(picked(first, { side: "old", line: 8 }, true, 3)).toEqual({ side: "old", from: 8, to: 8 });
  expect(picked(first, { side: "new", line: 12 }, false, 3)).toEqual({
    side: "new",
    from: 12,
    to: 12,
  });
});

test("a requested line reveals bounded context in a fold and after the last hunk", () => {
  const hunks = [
    {
      id: "h",
      folded: 1000,
      lines: [{ kind: "context" as const, text: "last", old: 1001, new: 1001 }],
    },
  ];
  const rows = diffRows(hunks, { 499: ["near", "target", "after"], 1500: ["tail"] });
  expect(rows.filter((row) => row.kind === "fold")).toEqual([
    { kind: "fold", from: 1, to: 498, oldFrom: 1 },
    { kind: "fold", from: 502, to: 1000, oldFrom: 502 },
  ]);
  expect(rows.filter((row) => row.kind === "line").map((row) => row.line)).toEqual([
    { kind: "context", text: "near", old: 499, new: 499 },
    { kind: "context", text: "target", old: 500, new: 500 },
    { kind: "context", text: "after", old: 501, new: 501 },
    { kind: "context", text: "last", old: 1001, new: 1001 },
    { kind: "context", text: "tail", old: 1500, new: 1500 },
  ]);
});

test("overlapping context reads reveal the remaining lines once", () => {
  const hunks = [
    { id: "h", folded: 10, lines: [{ kind: "context" as const, text: "last", old: 11, new: 11 }] },
  ];
  const rows = diffRows(hunks, {
    3: ["3", "4", "5"],
    5: ["5", "6", "7"],
    20: ["20", "21"],
    21: ["21", "22"],
  });
  expect(rows.flatMap((row) => (row.kind === "line" ? [row.line.new] : []))).toEqual([
    3, 4, 5, 6, 7, 11, 20, 21, 22,
  ]);
});
