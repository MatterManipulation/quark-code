import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  blobId,
  hunkRanges,
  hunksOf,
  kindOf,
  parseNumstat,
  parseRaw,
  parseRawAndNumstat,
  revertHunk,
} from "../../../src/domain/diffs/parse.ts";
import { isTestPath } from "../../../src/domain/prs/file-kind.ts";

const temporary = <A>(run: (dir: string) => A): A => {
  const dir = mkdtempSync(join(tmpdir(), "code-diffs-"));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const git = (dir: string, args: string[], input?: Uint8Array): string => {
  try {
    return execFileSync(
      "git",
      ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", ...args],
      {
        cwd: dir,
        env: { ...process.env, LC_ALL: "C" },
        ...(input === undefined ? {} : { input }),
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
  } catch (error) {
    const failed = error as { status?: number; stdout?: string };
    if (args.includes("--no-index") && failed.status === 1) return failed.stdout ?? "";
    throw error;
  }
};

const patch = (dir: string, then: string, now: string, context = 3) => {
  writeFileSync(join(dir, "then"), then);
  writeFileSync(join(dir, "now"), now);
  return git(dir, ["diff", "--no-index", `-U${context}`, "--no-color", "--", "then", "now"]);
};

const firstRange = (text: string) => {
  const range = hunkRanges(text)[0];
  assert.ok(range);
  return range;
};

describe("raw entries and numstat", () => {
  it("reads real renamed, deleted, added, binary, symlink and mode changes", () =>
    temporary((dir) => {
      git(dir, ["init", "-q"]);
      git(dir, ["config", "user.name", "Diff tests"]);
      git(dir, ["config", "user.email", "diff@example.invalid"]);
      git(dir, ["config", "core.filemode", "true"]);
      const original = {
        "old\tname\n.txt": "rename me\nkeep me\n",
        deleted: "gone\n",
        binary: Buffer.from([0, 1, 2]),
        executable: "#!/bin/sh\n",
        typed: "plain\n",
        modified: "before\n",
      };
      for (const [path, content] of Object.entries(original))
        writeFileSync(join(dir, path), content);
      symlinkSync("deleted", join(dir, "link"));
      git(dir, ["add", "--all"]);
      git(dir, ["commit", "-qm", "before"]);
      renameSync(join(dir, "old\tname\n.txt"), join(dir, "new\tname\n.txt"));
      rmSync(join(dir, "deleted"));
      writeFileSync(join(dir, "added\tfile\n.txt"), "one\ntwo\n");
      writeFileSync(join(dir, "binary"), Buffer.from([0, 3, 4]));
      chmodSync(join(dir, "executable"), 0o755);
      rmSync(join(dir, "typed"));
      symlinkSync("binary", join(dir, "typed"));
      rmSync(join(dir, "link"));
      symlinkSync("modified", join(dir, "link"));
      writeFileSync(join(dir, "modified"), "after\nlast");
      git(dir, ["add", "--all"]);
      const commit = git(dir, ["rev-parse", "HEAD"]).trim();
      git(dir, ["update-index", "--add", "--cacheinfo", `160000,${commit},module`]);
      const raw = git(dir, ["diff", "--cached", "--raw", "-z", "--no-abbrev", "-M"]);
      const entries = parseRaw(raw);
      const counts = parseNumstat(git(dir, ["diff", "--cached", "--numstat", "-z", "-M"]));
      const combined = parseRawAndNumstat(
        git(dir, ["diff", "--cached", "--raw", "--numstat", "-z", "--no-abbrev", "-M"]),
      );
      assert.deepEqual(combined.entries, entries);
      assert.deepEqual(combined.counts, counts);
      const entry = (path: string) => {
        const found = entries.find((each) => each.path === path);
        assert.ok(found);
        return found;
      };
      assert.lengthOf(entries, 9);
      assert.strictEqual(entry("new\tname\n.txt").from, "old\tname\n.txt");
      assert.strictEqual(entry("new\tname\n.txt").status, "renamed");
      assert.deepEqual(counts.get("new\tname\n.txt"), { additions: 0, deletions: 0 });
      assert.isFalse(counts.has("old\tname\n.txt"));
      assert.strictEqual(entry("deleted").status, "deleted");
      assert.isNull(entry("deleted").newBlob);
      assert.deepEqual(counts.get("deleted"), { additions: 0, deletions: 1 });
      const added = entry("added\tfile\n.txt");
      assert.strictEqual(added.status, "added");
      assert.isNull(added.oldBlob);
      assert.isNull(added.from);
      assert.strictEqual(added.newBlob, blobId(Buffer.from("one\ntwo\n"), "sha1"));
      assert.deepEqual(counts.get(added.path), { additions: 2, deletions: 0 });
      assert.isNull(counts.get("binary"));
      assert.strictEqual(kindOf(entry("binary"), counts.get("binary")), "binary");
      assert.strictEqual(kindOf(entry("link"), null), "symlink");
      assert.strictEqual(kindOf(entry("module"), null), "submodule");
      assert.strictEqual(entry("typed").status, "type_changed");
      assert.strictEqual(kindOf(entry("typed"), undefined), "symlink");
      const mode = entry("executable");
      assert.strictEqual(mode.oldMode, "100644");
      assert.strictEqual(mode.newMode, "100755");
      assert.strictEqual(mode.oldBlob, mode.newBlob);
      assert.strictEqual(mode.status, "modified");
      assert.strictEqual(kindOf(mode, undefined), "text");
      assert.strictEqual(entry("modified").status, "modified");
      assert.deepEqual(counts.get("modified"), { additions: 2, deletions: 1 });
      writeFileSync(join(dir, "copied"), original.executable);
      git(dir, ["add", "copied"]);
      const copied = parseRaw(
        git(dir, ["diff", "--cached", "--raw", "-z", "--no-abbrev", "-C", "--find-copies-harder"]),
      ).find((each) => each.path === "copied");
      assert.strictEqual(copied?.status, "added");
      assert.strictEqual(copied?.from, "executable");
      assert.strictEqual(
        parseRaw(raw.replace("R100", "X100")).find((each) => each.path === "old\tname\n.txt")
          ?.status,
        "modified",
      );
      assert.deepEqual(parseRaw(""), []);
      assert.strictEqual(parseNumstat("").size, 0);
      assert.deepEqual(parseRawAndNumstat(""), { entries: [], counts: new Map() });
    }));
});

/** Hunks as their lines read them, their ids aside. */
const withoutIds = (hunks: readonly { readonly id: string }[]) =>
  hunks.map(({ id: _id, ...hunk }) => hunk);

describe("hunks", () => {
  it("names each hunk by its place and its lines, so the same lines elsewhere are another", () =>
    temporary((dir) => {
      const lines = Array.from({ length: 30 }, (_, n) => `line ${n + 1}`);
      const twice = lines.map((line, n) => (n === 2 || n === 22 ? "same change" : line));
      const [first, second] = hunksOf(patch(dir, lines.join("\n"), twice.join("\n")));
      assert.match(first?.id ?? "", /^[0-9a-f]{32}$/);
      assert.notStrictEqual(first?.id, second?.id);
      const [again] = hunksOf(patch(dir, lines.join("\n"), twice.join("\n")));
      assert.strictEqual(again?.id, first?.id);
    }));

  it("numbers context and changes without counting the missing-newline marker", () =>
    temporary((dir) => {
      const then = "same\nbefore\nlast";
      const now = "same\nafter\nlast";
      const text = patch(dir, then, now);
      assert.deepEqual(withoutIds(hunksOf(text)), [
        {
          folded: 0,
          lines: [
            { kind: "context", text: "same", old: 1, new: 1 },
            { kind: "del", text: "before", old: 2, new: null },
            { kind: "add", text: "after", old: null, new: 2 },
            { kind: "context", text: "last", old: 3, new: 3 },
          ],
        },
      ]);
      assert.deepEqual(hunkRanges(text), [{ oldStart: 1, oldCount: 3, newStart: 1, newCount: 3 }]);
      assert.strictEqual(revertHunk(then, now, firstRange(text)), then);
    }));

  it("reads empty-side and implicit single-line ranges", () =>
    temporary((dir) => {
      const text = patch(dir, "", "first");
      assert.deepEqual(hunkRanges(text), [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: 1 }]);
      assert.deepEqual(withoutIds(hunksOf(text)), [
        { folded: 0, lines: [{ kind: "add", text: "first", old: null, new: 1 }] },
      ]);
      assert.strictEqual(revertHunk("", "first", firstRange(text)), "");
      const deleted = patch(dir, "first", "");
      assert.deepEqual(hunkRanges(deleted), [
        { oldStart: 1, oldCount: 1, newStart: 0, newCount: 0 },
      ]);
      assert.strictEqual(revertHunk("first", "", firstRange(deleted)), "first");
      assert.deepEqual(hunksOf(""), []);
      assert.deepEqual(hunkRanges(""), []);
    }));

  it("counts folded lines between separated hunks", () =>
    temporary((dir) => {
      const then = Array.from({ length: 24 }, (_, i) => `${i}\n`).join("");
      const text = patch(dir, then, then.replace("5\n", "five\n").replace("20\n", "twenty\n"), 0);
      assert.deepEqual(
        hunksOf(text).map((hunk) => hunk.folded),
        [5, 14],
      );
      assert.deepEqual(hunkRanges(text), [
        { oldStart: 6, oldCount: 1, newStart: 6, newCount: 1 },
        { oldStart: 21, oldCount: 1, newStart: 21, newCount: 1 },
      ]);
    }));

  const lines = Arbitrary.array(
    Arbitrary.schema(Schema.Literals(["a", "b", "", "é", "\r", "@@", "+"])),
    { maxLength: 8 },
  );
  it.effect.prop(
    "reverting every hunk restores the exact old bytes",
    {
      before: lines,
      after: lines,
      oldNewline: Schema.Boolean,
      newNewline: Schema.Boolean,
    },
    ({ before, after, oldNewline, newNewline }) =>
      Effect.sync(() =>
        temporary((dir) => {
          const then = before.join("\n") + (oldNewline ? "\n" : "");
          const now = after.join("\n") + (newNewline ? "\n" : "");
          const ranges = hunkRanges(patch(dir, then, now, 0));
          let restored = now;
          for (const range of ranges.toReversed()) restored = revertHunk(then, restored, range);
          assert.strictEqual(restored, then);
        }),
      ),
    { arbitrary: { runs: 30 } },
  );
});

it("hashes the blob header and arbitrary bytes exactly as Git does", () =>
  temporary((dir) => {
    for (const format of ["sha1", "sha256"] as const) {
      const repo = join(dir, format);
      git(dir, ["init", "-q", `--object-format=${format}`, repo]);
      for (const bytes of [
        new Uint8Array(),
        Buffer.from("héllo\n"),
        new Uint8Array([0, 255, 1, 13, 10]),
      ]) {
        assert.strictEqual(
          blobId(bytes, format),
          git(repo, ["hash-object", "--stdin"], bytes).trim(),
        );
      }
    }
  }));

it("uses T3's test and support conventions with generated files taking precedence", () => {
  for (const path of [
    "tests/a.ts",
    "src/__tests__/a.ts",
    "spec/a.rb",
    "src/a.test.ts",
    "a.spec.js",
    "a_test.go",
    "test_a.py",
    "a_test.py",
    "FooTest.java",
    "a.e2e.ts",
    "src/Button.stories.tsx",
    "conftest.py",
    "jest.setup.js",
    "src\\TESTS\\a.ts",
    "fixtures/a.json",
    "a.snap",
  ])
    assert.isTrue(isTestPath(path), path);
  for (const path of [
    "src/a.ts",
    "Latest.java",
    "contest/a.ts",
    "testimony.ts",
    "tests/package-lock.json",
    "tests/a.generated.ts",
    "generated/a.test.ts",
    "",
  ])
    assert.isFalse(isTestPath(path), path);
});
