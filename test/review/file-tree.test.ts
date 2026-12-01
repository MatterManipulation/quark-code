import { expect, test } from "vitest";
import { treeMove, treeRows } from "../../ui/review/file-tree.ts";

const paths = ["README.md", "src/review/a.ts", "src/review/b.ts", "src/x.ts", "test/a.test.ts"];
const drawn = (closed: readonly string[] = []) =>
  treeRows(paths, new Set(closed)).map(
    (row) => `${"  ".repeat(row.depth)}${row.kind === "folder" ? `${row.name}/` : row.name}`,
  );

test("the tree reads in the diff's order, one-folder chains drawn as one row", () => {
  expect(drawn()).toEqual([
    "README.md",
    "src/",
    "  review/",
    "    a.ts",
    "    b.ts",
    "  x.ts",
    "test/",
    "  a.test.ts",
  ]);
  expect(treeRows(["a/b/c/d.ts"], new Set()).map((row) => row.name)).toEqual(["a/b/c", "d.ts"]);
  expect(drawn(["src/review/"])).toEqual([
    "README.md",
    "src/",
    "  review/",
    "  x.ts",
    "test/",
    "  a.test.ts",
  ]);
});

test("arrows move through the rows, open and close folders, and go up to the parent", () => {
  const rows = treeRows(paths, new Set());
  expect(treeMove(rows, 0, "ArrowDown")).toEqual({ kind: "focus", at: 1 });
  expect(treeMove(rows, 0, "ArrowUp")).toEqual({ kind: "none" });
  expect(treeMove(rows, 1, "ArrowLeft")).toEqual({ kind: "toggle", path: "src/" });
  expect(treeMove(rows, 3, "ArrowLeft")).toEqual({ kind: "focus", at: 2 });
  expect(treeMove(rows, 1, "ArrowRight")).toEqual({ kind: "focus", at: 2 });
  expect(treeMove(rows, 3, "Enter")).toEqual({ kind: "pick", path: "src/review/a.ts" });
  expect(treeMove(rows, 0, "End")).toEqual({ kind: "focus", at: rows.length - 1 });
  const closed = treeRows(paths, new Set(["src/"]));
  expect(treeMove(closed, 1, "ArrowRight")).toEqual({ kind: "toggle", path: "src/" });
});
