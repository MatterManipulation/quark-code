import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Checkpoints } from "../../../src/domain/checkpoints/checkpoints.ts";
import { branchCommitsOf, Diffs } from "../../../src/domain/diffs/diffs.ts";
import {
  type Comparison,
  Comparison as ComparisonClass,
} from "../../../src/domain/diffs/shapes.ts";
import { PORTS, type Worktree, Worktree as WorktreeClass } from "../../../src/domain/thread.ts";
import {
  gitLayer,
  IDENTITY,
  repo,
  sh,
  tempDir,
  trustedGitLayer,
  untrusted,
  worktreeOf,
  write,
} from "../testing.ts";

const layer = Diffs.layer.pipe(Layer.provideMerge([gitLayer, untrusted]));

const setup = (files: Readonly<Record<string, string>> = { "a.txt": "one\ntwo\nthree\n" }) =>
  Effect.gen(function* () {
    const origin = yield* repo(files);
    const folder = yield* tempDir;
    return { origin, worktree: yield* worktreeOf(origin, folder) };
  });

describe("Diffs.thread", () => {
  it.effect("in a repository made here, compares with its clone's own default branch", () =>
    Effect.gen(function* () {
      // A clone with no remote: its own HEAD's branch is the default one.
      const clone = yield* repo({ "a.txt": "one\n" });
      const path = join(yield* tempDir, "notes");
      yield* sh(clone, "worktree", "add", "--quiet", "-b", "code/notes", "--", path, "main");
      const base = (yield* sh(clone, "rev-parse", "main")).trim();
      const worktree = new WorktreeClass({
        repositoryId: "notes",
        repository: "notes",
        clone,
        path,
        branch: "code/notes",
        base,
        start: null,
        port: PORTS.from,
      });
      yield* write(path, { "a.txt": "two\n" });
      const comparison = yield* (yield* Diffs).thread(worktree);
      assert.strictEqual(comparison.from, base);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("lists what the thread did, committed or not, with counts and kinds", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup({ "a.txt": "one\n", "old.txt": "same\nlines\nhere\n" });
      yield* write(worktree.path, { "a.txt": "one\nmore\n", "src/a.test.ts": "test\n" });
      yield* sh(worktree.path, "mv", "old.txt", "new.txt");
      yield* sh(worktree.path, "commit", "--quiet", "-am", "work");
      yield* write(worktree.path, { "bin.dat": "\u0000\u0001\u0002" });
      const diffs = yield* Diffs;
      const comparison = yield* diffs.thread(worktree);
      const { files, next } = yield* diffs.files(worktree, comparison, "shown");
      assert.isNull(next);
      assert.deepStrictEqual(
        files.map((file) => [
          file.path,
          file.from,
          file.status,
          file.kind,
          file.additions,
          file.deletions,
          file.test,
        ]),
        [
          ["a.txt", null, "modified", "text", 1, 0, false],
          ["bin.dat", null, "added", "binary", 0, 0, false],
          ["new.txt", "old.txt", "renamed", "text", 0, 0, false],
          ["src/a.test.ts", null, "added", "text", 1, 0, true],
        ],
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("leaves out what came from the default branch through a merge", () =>
    Effect.gen(function* () {
      const { origin, worktree } = yield* setup();
      yield* write(origin, { "upstream.txt": "theirs\n" });
      yield* sh(origin, "add", "--all");
      yield* sh(origin, "commit", "--quiet", "-m", "upstream");
      yield* write(worktree.path, { "mine.txt": "mine\n" });
      yield* sh(worktree.path, "add", "--all");
      yield* sh(worktree.path, "commit", "--quiet", "-m", "mine");
      yield* sh(worktree.clone, "fetch", "--quiet", "origin");
      yield* sh(worktree.path, "merge", "--quiet", "--no-edit", "origin/main");
      const diffs = yield* Diffs;
      const { files } = yield* diffs.files(worktree, yield* diffs.thread(worktree), "shown");
      assert.deepStrictEqual(
        files.map((file) => file.path),
        ["mine.txt"],
      );
    }).pipe(Effect.provide(layer)),
  );
});

describe("Diffs.hunks", () => {
  const configured = Diffs.layer.pipe(Layer.provideMerge([trustedGitLayer, untrusted]));

  // Fails if a file's part of the one patch is put to another file or lost, or
  // its hunk ids differ from those an Undo looks for.
  it.effect("reads many files at once as each is read alone, however they are named", () =>
    Effect.gen(function* () {
      const body = "one\ntwo\nthree\nfour\nfive\n";
      const { worktree } = yield* setup({
        "b/sp ace.txt": body,
        "gone.txt": body.replace("one", "gone"),
        "old b/name.txt": body.replace("one", "moved"),
        'quoted "ü".txt': body,
        "unended.txt": "one\ntwo",
      });
      yield* sh(worktree.clone, "config", "diff.noprefix", "true");
      yield* sh(worktree.path, "rm", "--quiet", "gone.txt");
      yield* sh(worktree.path, "mv", "old b/name.txt", "old b/new name.txt");
      yield* write(worktree.path, {
        "b/sp ace.txt": `${body}six\n`,
        "old b/new name.txt": `${body.replace("one", "moved")}six\n`,
        'quoted "ü".txt': `zero\n${body}`,
        "unended.txt": "one\nTWO",
        "a patch.txt": "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n",
      });
      const diffs = yield* Diffs;
      const comparison = yield* diffs.thread(worktree);
      const files = yield* diffs.all(worktree, comparison, "shown");
      assert.lengthOf(files, 6);
      const alone = yield* Effect.forEach(files, (file) =>
        Effect.map(
          diffs.file(worktree, comparison, file, "shown"),
          (drawn) => [file.path, drawn.kind === "text" ? drawn.hunks : drawn.kind] as const,
        ),
      );
      assert.deepStrictEqual(
        yield* diffs.hunks(worktree, comparison, files),
        new Map(alone.map(([path, hunks]) => [path, typeof hunks === "string" ? [] : hunks])),
      );
    }).pipe(Effect.provide(configured)),
  );

  // Fails if a file over 1 MB on either side, whose hunks no read by path gives
  // and no Undo finds, is given them here, or its size is missed under an old name.
  it.effect("leaves out a file over 1 MB, as it isn't drawn alone", () =>
    Effect.gen(function* () {
      const big = "line\n".repeat(210_000);
      const { worktree } = yield* setup({
        "a.txt": "one\n",
        "grown.txt": big.slice(0, 1024 * 1024),
        "lock.json": big,
        "old [1].txt": `${big}moved\n`,
      });
      yield* sh(worktree.path, "mv", "old [1].txt", "new.txt");
      yield* write(worktree.path, {
        "a.txt": "two\n",
        "grown.txt": `${big.slice(0, 1024 * 1024)}+`,
        "lock.json": `${big}more\n`,
        // Over 1 MB under its old name alone.
        "new.txt": big.slice(0, 1024 * 1024),
      });
      const diffs = yield* Diffs;
      const comparison = yield* diffs.thread(worktree);
      const files = yield* diffs.all(worktree, comparison, "shown");
      const kinds = yield* Effect.forEach(files, (file) =>
        Effect.map(diffs.file(worktree, comparison, file, "shown"), ({ kind }) => [
          file.path,
          kind,
        ]),
      );
      assert.deepStrictEqual(kinds, [
        ["a.txt", "text"],
        ["grown.txt", "large"],
        ["lock.json", "large"],
        ["new.txt", "large"],
      ]);
      assert.deepStrictEqual(
        [...(yield* diffs.hunks(worktree, comparison, files)).keys()],
        ["a.txt"],
      );
    }).pipe(Effect.provide(configured)),
  );

  // Fails if a file the list calls added is given the hunks of a rename.
  it.effect("leaves out a file Git pairs with another only among those asked", () =>
    Effect.gen(function* () {
      const text = (name: string) => `${name}\n${`${name} line\n`.repeat(9)}`;
      const { worktree } = yield* setup({ "one.txt": text("one"), "two.txt": text("two") });
      // Past its limit Git pairs no renamed files that also changed.
      yield* sh(worktree.clone, "config", "diff.renameLimit", "1");
      yield* sh(worktree.path, "mv", "one.txt", "1.txt");
      yield* sh(worktree.path, "mv", "two.txt", "2.txt");
      yield* write(worktree.path, {
        "1.txt": `${text("one")}new\n`,
        "2.txt": `${text("two")}new\n`,
      });
      const diffs = yield* Diffs;
      const comparison = yield* diffs.thread(worktree);
      const files = yield* diffs.all(worktree, comparison, "shown");
      assert.deepStrictEqual(
        files.map((file) => file.status),
        ["added", "added", "deleted", "deleted"],
      );
      const pair = files.filter((file) => ["1.txt", "one.txt"].includes(file.path));
      assert.strictEqual((yield* diffs.hunks(worktree, comparison, pair)).size, 0);
    }).pipe(Effect.provide(configured)),
  );
});

/** A file as the comparison's list gives it. */
const listed = (worktree: Worktree, comparison: Comparison, path: string) =>
  Effect.gen(function* () {
    const { files } = yield* (yield* Diffs).files(worktree, comparison, "shown");
    const found = files.find((file) => file.path === path);
    if (found === undefined) throw new Error(`${path} isn't listed`);
    return found;
  });

describe("Diffs.file", () => {
  it.effect("reads a text file's hunks, a rename from its old path", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup();
      yield* sh(worktree.path, "mv", "a.txt", "b.txt");
      yield* write(worktree.path, { "b.txt": "one\nTWO\nthree\n" });
      const diffs = yield* Diffs;
      const comparison = yield* diffs.thread(worktree);
      const diff = yield* diffs.file(
        worktree,
        comparison,
        yield* listed(worktree, comparison, "b.txt"),
        "shown",
      );
      assert.strictEqual(diff.kind, "text");
      if (diff.kind === "text")
        assert.deepStrictEqual(
          diff.hunks[0]?.lines.map((line) => `${line.kind} ${line.text}`),
          ["context one", "del two", "add TWO", "context three"],
        );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("lists a file over 1 MB without drawing it", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup();
      yield* write(worktree.path, { "big.txt": "line\n".repeat(300_000) });
      const diffs = yield* Diffs;
      const comparison = yield* diffs.thread(worktree);
      const diff = yield* diffs.file(
        worktree,
        comparison,
        yield* listed(worktree, comparison, "big.txt"),
        "shown",
      );
      assert.deepStrictEqual(diff, { kind: "large", bytes: 1_500_000 });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("leaves whitespace out when it is hidden, and says when that is all that changed", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup();
      yield* write(worktree.path, { "a.txt": "one\n  two\nthree\n" });
      const diffs = yield* Diffs;
      const comparison = yield* diffs.thread(worktree);
      const file = yield* listed(worktree, comparison, "a.txt");
      const hidden = yield* diffs.files(worktree, comparison, "hidden");
      assert.deepStrictEqual(
        hidden.files.map((each) => [each.path, each.additions, each.deletions]),
        [["a.txt", 0, 0]],
      );
      assert.deepStrictEqual(yield* diffs.file(worktree, comparison, file, "hidden"), {
        kind: "whitespace",
      });
      assert.strictEqual((yield* diffs.file(worktree, comparison, file, "shown")).kind, "text");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("answers lines of either side, for unfolding or a comment", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup();
      yield* write(worktree.path, { "a.txt": "one\nTWO\nthree\nfour\n" });
      const diffs = yield* Diffs;
      const comparison = yield* diffs.thread(worktree);
      const at = (side: "old" | "new") => ({ side, path: "a.txt" });
      assert.deepStrictEqual(yield* diffs.lines(worktree, comparison, at("new"), 2, 3), [
        "TWO",
        "three",
      ]);
      assert.deepStrictEqual(yield* diffs.lines(worktree, comparison, at("old"), 2, 3), [
        "two",
        "three",
      ]);
    }).pipe(Effect.provide(layer)),
  );
});

describe("Diffs.files", () => {
  it.effect("refuses a side that isn't an object id, running no Git", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup();
      const diffs = yield* Diffs;
      const comparison = yield* diffs.thread(worktree);
      const written = join(yield* tempDir, "written");
      const refused = yield* Effect.flip(
        diffs.files(
          worktree,
          { ...comparison, from: `--output=${written}` } as Comparison,
          "shown",
        ),
      );
      assert.strictEqual(refused._tag, "GIT_INPUT_INVALID");
      assert.isFalse(existsSync(written));
    }).pipe(Effect.provide(layer)),
  );

  it.effect("pages a long list in path order", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup();
      const many: Record<string, string> = {};
      for (let n = 0; n < 205; n += 1)
        many[join("f", `${String(n).padStart(3, "0")}.txt`)] = `${n}\n`;
      yield* write(worktree.path, many);
      const diffs = yield* Diffs;
      const comparison = yield* diffs.thread(worktree);
      const first = yield* diffs.files(worktree, comparison, "shown");
      assert.lengthOf(first.files, 200);
      assert.strictEqual(first.next, "f/199.txt");
      const second = yield* diffs.files(worktree, comparison, "shown", first.next ?? undefined);
      assert.deepStrictEqual(
        second.files.map((file) => file.path),
        ["f/200.txt", "f/201.txt", "f/202.txt", "f/203.txt", "f/204.txt"],
      );
      assert.isNull(second.next);
    }).pipe(Effect.provide(layer)),
  );

  // Attributes change apart from the two sides, so no answer is kept for them.
  it.effect("reads which are text anew each time, as the folder's attributes change", () =>
    Effect.gen(function* () {
      const worktree = yield* worktreeOf(yield* repo({ "a.txt": "one\n" }), yield* tempDir);
      yield* write(worktree.path, { "b.txt": "new\n" });
      const diffs = yield* Diffs;
      const comparison = yield* diffs.thread(worktree);
      const kind = Effect.map(
        diffs.files(worktree, comparison, "shown"),
        ({ files }) => files.find((file) => file.path === "b.txt")?.kind,
      );
      assert.strictEqual(yield* kind, "text");
      yield* write(worktree.path, { ".gitattributes": "b.txt binary\n" });
      assert.strictEqual(yield* kind, "binary");
    }).pipe(Effect.provide(layer)),
  );
});

describe("A turn's files", () => {
  it.effect("leave out what a pull brought in, keeping what the turn wrote itself", () =>
    Effect.gen(function* () {
      const { origin, worktree } = yield* setup();
      // Someone's commit on origin's main, made before the turn began.
      writeFileSync(join(origin, "upstream.txt"), "theirs\n");
      const old = {
        ...process.env,
        ...IDENTITY,
        GIT_AUTHOR_DATE: "@1600000000 +0000",
        GIT_COMMITTER_DATE: "@1600000000 +0000",
      };
      execFileSync("git", ["add", "upstream.txt"], { cwd: origin, env: old });
      execFileSync("git", ["commit", "--quiet", "-m", "Theirs"], { cwd: origin, env: old });
      const checkpoints = yield* Checkpoints;
      const start = yield* checkpoints.take("t", [worktree], { kind: "turn", agent: "a" });
      // The turn: the agent pulls origin's main, and writes a file of its own.
      yield* sh(worktree.path, "fetch", "--quiet", "origin");
      yield* sh(worktree.path, "merge", "--quiet", "--ff-only", "origin/main");
      yield* write(worktree.path, { "mine.txt": "mine\n" });
      const end = yield* checkpoints.take("t", [worktree], { kind: "turn", agent: "a" });
      const sides = {
        repository: worktree.repositoryId,
        from: start.parts[0]?.commit ?? "",
        to: end.parts[0]?.commit ?? "",
      };
      const diffs = yield* Diffs;
      const listed = (comparison: Comparison) =>
        Effect.map(diffs.files(worktree, comparison, "shown"), ({ files }) =>
          files.map((file) => file.path),
        );
      assert.deepStrictEqual(yield* listed(new ComparisonClass({ ...sides, points: true })), [
        "mine.txt",
      ]);
      // Not two points: the comparison is Git's, everything in it.
      assert.deepStrictEqual(yield* listed(new ComparisonClass(sides)), [
        "mine.txt",
        "upstream.txt",
      ]);
    }).pipe(Effect.provide(Checkpoints.layer), Effect.provide(layer)),
  );
});

describe("Diffs.commits", () => {
  it.effect("lists the branch's own commits, newest first, none of the default branch's", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup();
      for (const [file, subject] of [
        ["b.txt", "Add b"],
        ["c.txt", "Add c\n\nWith a body"],
      ] as const) {
        yield* write(worktree.path, { [file]: `${file}\n` });
        yield* sh(worktree.path, "add", "--all");
        yield* sh(worktree.path, "commit", "--quiet", "-m", subject);
      }
      const { commits, truncated } = yield* (yield* Diffs).commits(worktree);
      assert.deepStrictEqual(
        commits.map((commit) => commit.subject),
        ["Add c", "Add b"],
      );
      assert.strictEqual(commits[0]?.sha, (yield* sh(worktree.path, "rev-parse", "HEAD")).trim());
      assert.isFalse(truncated);
    }).pipe(Effect.provide(layer)),
  );

  it("reads a subject with any characters, and stops at what isn't a commit", () => {
    const sha = "a".repeat(40);
    assert.deepStrictEqual(branchCommitsOf(`${sha}\u00001700000000\u0000Fix: a\tb\u0000junk`), [
      { sha, at: 1_700_000_000_000, subject: "Fix: a\tb" },
    ]);
  });
});

describe("Diffs.commit", () => {
  it.effect("compares a commit with its parent, and a first commit with nothing", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup();
      yield* write(worktree.path, { "b.txt": "b\n" });
      yield* sh(worktree.path, "add", "--all");
      yield* sh(worktree.path, "commit", "--quiet", "-m", "b");
      const diffs = yield* Diffs;
      const head = yield* diffs.files(
        worktree,
        yield* diffs.commit(worktree, (yield* sh(worktree.path, "rev-parse", "HEAD")).trim()),
        "shown",
      );
      assert.deepStrictEqual(
        head.files.map((file) => file.path),
        ["b.txt"],
      );
      const root = yield* diffs.files(
        worktree,
        yield* diffs.commit(worktree, worktree.base),
        "shown",
      );
      assert.deepStrictEqual(
        root.files.map((file) => [file.path, file.status]),
        [["a.txt", "added"]],
      );
    }).pipe(Effect.provide(layer)),
  );
});
