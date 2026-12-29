import { assert, describe, it } from "vitest";
import { type Hunk, LINE_SHOWN, lineCut } from "../../../src/domain/diffs/shapes.ts";
import type { HostDiff } from "../../../src/domain/hosts/github.ts";
import { orderDiffFiles, orderLikeTree } from "../../../src/domain/prs/file-order.ts";
import { fileOfListed, filesOfPatch, withoutWhitespace } from "../../../src/domain/prs/patch.ts";
import { agentPage, pageOf } from "../../../src/prs/code.ts";
import { fixture } from "../testing.ts";

describe("A host's patch read into files", () => {
  it("reads GitHub's whole diff of a pull request, each file with its blob at the head", () => {
    const files = filesOfPatch(fixture("github/diff-12.diff"));
    assert.deepStrictEqual(
      files.map((file) => [file.path, file.status, file.additions, file.deletions, file.test]),
      [
        ["README.md", "modified", 4, 1, false],
        ["docs/guide.md", "added", 8, 0, false],
        ["package-lock.json", "added", 8, 0, false],
        ["src/greet.test.ts", "added", 8, 0, true],
        ["src/greet.ts", "added", 15, 0, false],
        ["src/words.ts", "added", 6, 0, false],
      ],
    );
    const readme = files[0];
    assert.strictEqual(readme?.revision, "c2ff726");
    assert.strictEqual(readme?.pair, "936b8ee..c2ff726");
    assert.isFalse(readme?.withheld);
    const lines = readme?.lines.kind === "text" ? readme.lines.hunks[0]?.lines : [];
    assert.deepStrictEqual(
      lines?.map((line) => [line.kind, line.old, line.new]),
      [
        ["context", 1, 1],
        ["del", 2, null],
        ["add", null, 2],
        ["add", null, 3],
        ["add", null, 4],
        ["add", null, 5],
      ],
    );
  });

  it("reads renames, deletions, binaries, modes and quoted paths", () => {
    const patch = [
      "diff --git a/old name.txt b/new name.txt",
      "similarity index 90%",
      "rename from old name.txt",
      "rename to new name.txt",
      "index 1111111..2222222 100644",
      "--- a/old name.txt",
      "+++ b/new name.txt",
      "@@ -1 +1 @@",
      "-one",
      "+two",
      "diff --git a/gone.ts b/gone.ts",
      "deleted file mode 100644",
      "index 3333333..0000000",
      "--- a/gone.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-bye",
      "diff --git a/logo.png b/logo.png",
      "index 4444444..5555555 100644",
      "Binary files a/logo.png and b/logo.png differ",
      'diff --git "a/caf\\303\\251🙂\\t.md" "b/caf\\303\\251🙂\\t.md"',
      "new file mode 120000",
      "index 0000000..6666666",
      "--- /dev/null",
      '+++ "b/caf\\303\\251🙂\\t.md"',
      "@@ -0,0 +1 @@",
      "+target",
      "",
    ].join("\n");
    const files = filesOfPatch(patch);
    assert.deepStrictEqual(
      files.map((file) => [file.path, file.from, file.status, file.kind, file.revision]),
      [
        ["new name.txt", "old name.txt", "renamed", "text", "2222222"],
        ["gone.ts", null, "deleted", "text", null],
        ["logo.png", null, "modified", "binary", "5555555"],
        ["café🙂\t.md", null, "added", "symlink", "6666666"],
      ],
    );
  });

  it("shows a patch cut at its limit with its last file's lines left out", () => {
    const whole = fixture("github/diff-12.diff");
    const files = filesOfPatch(whole.slice(0, whole.indexOf("+++ b/src/words.ts") + 40), true);
    const last = files.at(-1);
    assert.strictEqual(last?.path, "src/words.ts");
    assert.isTrue(last?.withheld);
    assert.deepStrictEqual(last?.lines, { kind: "text", hunks: [] });
    assert.isFalse(files[0]?.withheld);
  });

  it("reads GitHub's file list, a file without lines withheld when it has counts", () => {
    const listed = JSON.parse(fixture("github/files-12-p1.json"));
    const files = listed.map(fileOfListed);
    assert.deepStrictEqual(
      files.map((file: ReturnType<typeof fileOfListed>) => [
        file.path,
        file.additions,
        file.withheld,
      ]),
      [
        ["README.md", 4, false],
        ["docs/guide.md", 8, false],
        ["package-lock.json", 8, false],
        ["src/greet.test.ts", 8, false],
        ["src/greet.ts", 15, false],
        ["src/words.ts", 6, false],
      ],
    );
    const big = fileOfListed({
      filename: "dist/app.js",
      status: "modified",
      additions: 9000,
      deletions: 12,
    });
    assert.isTrue(big.withheld);
    assert.strictEqual(big.additions, 9000);
    const image = fileOfListed({
      filename: "logo.png",
      status: "added",
      additions: 0,
      deletions: 0,
    });
    assert.strictEqual(image.kind, "binary");
    const moved = fileOfListed({
      filename: "b.ts",
      previous_filename: "a.ts",
      status: "renamed",
      additions: 0,
      deletions: 0,
    });
    assert.deepStrictEqual([moved.kind, moved.from, moved.withheld], ["text", "a.ts", false]);
  });

  it("cuts a line before a character of two halves, not through it", () => {
    const start = "x".repeat(LINE_SHOWN - 1);
    assert.strictEqual(lineCut(`${start}😀yz`), `${start} … 4 more characters`);
  });

  it("cuts a very long line for the window, saying how much, and gives an agent the whole", () => {
    const long = "y ".repeat(LINE_SHOWN);
    const diff: HostDiff = {
      files: filesOfPatch(
        [
          "diff --git a/x.js b/x.js",
          "--- a/x.js",
          "+++ b/x.js",
          "@@ -1,2 +1,2 @@",
          "-a",
          `-${long}`,
          `+b${"z".repeat(LINE_SHOWN - 1)}`,
          // Its one change is past the cut, and only whitespace.
          `+${long} `,
          "",
        ].join("\n"),
      ),
      next: null,
      withheldReadable: true,
    };
    const shown = (whitespace: "shown" | "hidden") => {
      const lines = pageOf(diff, null, 0, whitespace).files[0]?.lines;
      return lines?.kind === "text" ? lines.hunks.flatMap((each) => each.lines) : [];
    };
    const [, cut, whole] = shown("shown");
    assert.strictEqual(cut?.text, `${long.slice(0, LINE_SHOWN)} … 5,000 more characters`);
    assert.strictEqual(whole?.text.length, LINE_SHOWN);
    // Whitespace is compared on the whole lines, before the cut.
    assert.deepStrictEqual(
      shown("hidden").map((line) => line.kind),
      ["del", "add", "context"],
    );
    assert.include(agentPage(diff, null, 0, null).files[0]?.patch ?? "", `-${long}\n`);
  });
});

const hunk = (folded: number, lines: Hunk["lines"]): Hunk => ({ id: "h", folded, lines });

describe("Whitespace changes hidden", () => {
  it("makes a removed and an added line that differ only in whitespace one unchanged line", () => {
    const [after] = withoutWhitespace([
      hunk(0, [
        { kind: "context", text: "a", old: 1, new: 1 },
        { kind: "del", text: "  b", old: 2, new: null },
        { kind: "del", text: "c", old: 3, new: null },
        { kind: "add", text: "    b", old: null, new: 2 },
        { kind: "add", text: "C", old: null, new: 3 },
      ]),
    ]);
    assert.deepStrictEqual(
      after?.lines.map((line) => [line.kind, line.text, line.old, line.new]),
      [
        ["context", "a", 1, 1],
        ["context", "    b", 2, 2],
        ["del", "c", 3, null],
        ["add", "C", null, 3],
      ],
    );
  });

  it("drops a hunk left with no change, its lines counted as folded before the next", () => {
    const after = withoutWhitespace([
      hunk(3, [
        { kind: "del", text: "x ", old: 4, new: null },
        { kind: "add", text: "x", old: null, new: 4 },
        { kind: "context", text: "y", old: 5, new: 5 },
      ]),
      hunk(10, [{ kind: "add", text: "z", old: null, new: 16 }]),
    ]);
    assert.strictEqual(after.length, 1);
    assert.strictEqual(after[0]?.folded, 3 + 2 + 10);
  });
});

describe("T3's file order", () => {
  const file = (path: string, changed: readonly string[] = []) => ({ path, changed });
  it("puts source after what it imports, tests by the source they cover, generated last", () => {
    const ordered = orderLikeTree(
      orderDiffFiles([
        file("package-lock.json"),
        file("src/greet.test.ts", ['import { greet } from "./greet";']),
        file("src/greet.ts", ['import { titleCase } from "./words";']),
        file("src/words.ts"),
        file("README.md"),
      ]),
    ).map((each) => each.path);
    assert.deepStrictEqual(ordered, [
      "README.md",
      "src/words.ts",
      "src/greet.ts",
      "src/greet.test.ts",
      "package-lock.json",
    ]);
  });

  it("keeps each folder together as the tree lays it out", () => {
    const ordered = orderLikeTree([file("a/one.ts"), file("b/two.ts"), file("a/three.ts")]).map(
      (each) => each.path,
    );
    assert.deepStrictEqual(ordered, ["a/one.ts", "a/three.ts", "b/two.ts"]);
  });
});
