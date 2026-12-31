// A thread's turns as Code keeps their checkpoints: a point as each ends, one
// of the person's edits as one starts when there are some, a point that
// couldn't be taken kept with why, and what each view compares.
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { Comparison } from "../../src/domain/diffs/shapes.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { edgesOf } from "../../src/review/points.ts";
import { reviewService, type Section } from "../../src/review/service.ts";
import { turnMessages } from "../../src/review/turn-messages.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import { threadsService } from "../../src/threads/service.ts";
import { tempDir } from "../domain/testing.ts";
import {
  type Code,
  cloned,
  commit,
  folderOf,
  git,
  membershipOf,
  originRepo,
  settledWorktrees,
  setupEnded,
  start,
  startedThread,
  threadOf,
  withCode,
  withRepository,
} from "../threads-testing.ts";

/** Waits until Code has checked the thread's worktrees at `count` turn starts and ends. */
const checked = (quark: Code, id: ThreadId, count: number) =>
  quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= count);

/** The files a section compares, by path. */
const filesOf = (quark: Code, id: ThreadId, section: Section | undefined) =>
  Effect.gen(function* () {
    if (section?.shown._tag !== "compared") throw new Error(`it is ${section?.shown._tag}`);
    const { files } = yield* quark.call(reviewService.files, {
      threadId: id,
      comparison: section.shown.comparison,
      whitespace: "hidden",
    });
    return files.map((file) => file.path);
  });

/** Points of the thread, one for each of `trees`, as Code keeps them. */
const pointsOf = (clone: string, id: ThreadId, repository: string, trees: readonly string[]) => {
  for (const [index, tree] of trees.entries()) {
    const point = { kind: "turn", agent: "one", turn: `turn-${index}` };
    const subject = `code checkpoint ${JSON.stringify({ point, repositories: [repository] })}`;
    const by = ["-c", "user.name=Code", "-c", "user.email=code@matter.invalid"];
    const commit = git(clone, ...by, "commit-tree", tree, "-m", subject);
    git(clone, "update-ref", `refs/code/checkpoints/${id}/${index + 1}`, commit);
  }
};

/** A tree of `files` in `clone`: each its mode and its text, or a nested repository's commit. */
const treeOf = (clone: string, files: Readonly<Record<string, readonly [string, string]>>) => {
  const write = (args: readonly string[], input: string) =>
    execFileSync("git", args, { cwd: clone, encoding: "utf8", input }).trim();
  const entries = Object.entries(files).map(([path, [mode, text]]) =>
    mode === "160000"
      ? `160000 commit ${text}\t${path}\0`
      : `${mode} blob ${write(["hash-object", "-w", "--stdin"], text)}\t${path}\0`,
  );
  return write(["mktree", "-z", "--missing"], entries.join(""));
};

describe("A turn's checkpoints", () => {
  it.effect("counts many turns by one Git, each as a diff of its own counts it", () =>
    Effect.gen(function* () {
      const settings = join(yield* tempDir, "gitconfig");
      // The person's own, which changes how many lines a diff says changed.
      writeFileSync(settings, "[diff]\n\talgorithm = histogram\n");
      const ran: string[] = [];
      const { quark, repository } = yield* withRepository(
        {},
        {},
        {
          gitConfig: settings,
          gitWaits: (args) => {
            ran.push(args[0] ?? "");
            return undefined;
          },
        },
      );
      const { id, membership } = yield* startedThread(quark, repository.id);
      const clone = join(quark.dataDir, "c", repository.id);
      const object = "0123456789".repeat(4);
      const moved = "moved\n".repeat(20);
      // Lines that histogram and Git's own way count differently.
      const code = (seed: number) =>
        Array.from({ length: 300 }, (_, line) => "{}\n;ab"[(line * line * seed + line) % 7]).join(
          "\n",
        );
      const plain = { "code.c": ["100644", code(3)], "old name": ["100644", moved] } as const;
      const trees = [
        plain,
        // Renamed to a name that reads as a pair of trees, a line break and all.
        { "code.c": ["100644", code(4)], [`${object} ${object}\n1\t2\tx`]: plain["old name"] },
        { "code.c": ["100644", code(5)], [`${object} ${object}`]: ["100755", "one\n"] },
        { "code.c": ["100644", code(5)], "a\tb\t": ["100644", "one\ntwo"] },
        { "code.c": ["100644", "\0binary"], "a\tb\t": ["120000", "code.c"] },
        { "code.c": ["100644", "\0binary"], nested: ["160000", object] },
        { "code.c": ["100644", "\0binary"], nested: ["160000", object.replaceAll("0", "a")] },
        plain,
        plain,
        {},
        plain,
      ].map((files) => treeOf(clone, files as Readonly<Record<string, readonly [string, string]>>));
      pointsOf(clone, id, repository.id, trees);
      if (membership.worktree._tag === "planned") throw new Error("no worktree was made");
      const pairs = [membership.worktree.base, ...trees];
      const expected = trees.map((tree, index) => {
        const lines = execFileSync(
          "git",
          ["diff", "--numstat", "-M", "--ignore-submodules=all", pairs[index] ?? "", tree],
          { cwd: clone, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: settings } },
        );
        const counts = lines
          .split("\n")
          .filter(Boolean)
          .map((line) => line.split("\t"));
        const total = (at: number) =>
          counts.reduce((sum, count) => sum + (Number(count[at]) || 0), 0);
        return { files: counts.length, additions: total(0), deletions: total(1) };
      });
      ran.length = 0;
      const history = yield* quark.call(reviewService.history, { threadId: id });
      assert.deepStrictEqual(
        history.map((point) => point.counts),
        expected,
      );
      // The first compares with a commit, the branch's base, by a Git of its own.
      assert.deepStrictEqual(
        ran.filter((command) => command.startsWith("diff")),
        ["diff-tree", "diff"],
      );
    }),
  );

  it.effect("says a turn whose files are gone can't be counted, never that it changed none", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id } = yield* startedThread(quark, repository.id);
      const clone = join(quark.dataDir, "c", repository.id);
      const trees = ["one", "two", "three", "four", "five"].map((text) =>
        treeOf(clone, { a: ["100644", text] }),
      );
      pointsOf(clone, id, repository.id, trees);
      const gone = trees[2] ?? "";
      rmSync(join(clone, ".git", "objects", gone.slice(0, 2), gone.slice(2)));
      const failure = yield* Effect.flip(quark.call(reviewService.history, { threadId: id }));
      assert.strictEqual(failure._tag, "GIT_FAILED");
    }),
  );

  it.effect("keeps turn names and real counts after its worktree is removed", () =>
    Effect.gen(function* () {
      const { quark, turn, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id);
      const { agentKey } = yield* threadOf(quark, id);
      yield* turn(agentKey, true);
      yield* checked(quark, id, 1);
      writeFileSync(join(folderOf(quark, id, membership), "first.txt"), "the agent’s first\n");
      yield* turn(agentKey, false);
      yield* checked(quark, id, 2);
      const turns = yield* quark.call(reviewService.turns, { threadId: id });
      const history = yield* quark.call(reviewService.history, { threadId: id });
      assert.deepStrictEqual(history[0]?.counts, { files: 1, additions: 1, deletions: 0 });
      const folder = folderOf(quark, id, membership);
      yield* commit(folder, {}, "Record the turn");
      yield* settledWorktrees(quark, id);
      assert.strictEqual((yield* membershipOf(quark, id)).worktree._tag, "removed");
      assert.deepStrictEqual(yield* quark.call(reviewService.turns, { threadId: id }), turns);
      assert.deepStrictEqual(
        (yield* quark.call(reviewService.history, { threadId: id }))[0]?.counts,
        history[0]?.counts,
      );
    }),
  );
  it.effect(
    "a point at its end, one at its start only for the person's edits, and each turn's diff its own",
    () =>
      Effect.gen(function* () {
        const { quark, turn, repository } = yield* withRepository();
        const { id, membership } = yield* startedThread(quark, repository.id);
        const { agentKey } = yield* threadOf(quark, id);
        const folder = folderOf(quark, id, membership);

        yield* turn(agentKey, true);
        yield* checked(quark, id, 1);
        writeFileSync(join(folder, "first.txt"), "the agent's first\n");
        yield* turn(agentKey, false);
        yield* checked(quark, id, 2);
        writeFileSync(join(folder, "mine.txt"), "the person's\n");
        yield* turn(agentKey, true);
        yield* checked(quark, id, 3);
        writeFileSync(join(folder, "second.txt"), "the agent's second\n");
        yield* turn(agentKey, false);
        yield* checked(quark, id, 4);

        // The person's edits took point 2, which is no turn.
        assert.deepStrictEqual(
          (yield* quark.call(reviewService.turns, { threadId: id })).map((each) =>
            each._tag === "taken" ? each.point : each._tag,
          ),
          [1, 3],
        );
        const [first] = yield* quark.call(reviewService.turn, { threadId: id, point: 1 });
        assert.deepStrictEqual(yield* filesOf(quark, id, first), ["first.txt"]);
        const [second] = yield* quark.call(reviewService.turn, { threadId: id, point: 3 });
        assert.deepStrictEqual(yield* filesOf(quark, id, second), ["second.txt"]);
        const [whole] = yield* quark.call(reviewService.thread, { threadId: id });
        assert.deepStrictEqual(yield* filesOf(quark, id, whole), [
          "first.txt",
          "mine.txt",
          "second.txt",
        ]);
      }),
  );

  it.effect("cover the worktrees that are there, and every one once the second is made", () =>
    Effect.gen(function* () {
      const adding = yield* Deferred.make<void>();
      const added = yield* Deferred.make<void>();
      let holding = false;
      const { quark, turn, repository } = yield* withRepository(
        {},
        {},
        {
          gitWaits: (args) =>
            holding && args[0] === "worktree" && args[1] === "add"
              ? Effect.andThen(Deferred.succeed(adding, undefined), Deferred.await(added))
              : undefined,
        },
      );
      const { id } = yield* startedThread(quark, repository.id);
      const { agentKey } = yield* threadOf(quark, id);
      const other = yield* cloned(quark, yield* originRepo({ "api.txt": "api\n" }));
      holding = true;
      const second = yield* quark.call(threadsService.addRepository, {
        threadId: id,
        repositoryId: other.id,
      });
      yield* Deferred.await(adding);

      yield* turn(agentKey, true);
      yield* turn(agentKey, false);
      yield* checked(quark, id, 2);
      assert.deepStrictEqual(
        (yield* quark.call(reviewService.turn, { threadId: id, point: 1 })).map(
          (section) => section.shown._tag,
        ),
        ["compared", "planned"],
      );

      yield* Deferred.succeed(added, undefined);
      yield* setupEnded(quark, id, second.id);
      writeFileSync(join(folderOf(quark, id, second), "new.txt"), "new\n");
      yield* turn(agentKey, true);
      yield* checked(quark, id, 3);
      yield* turn(agentKey, false);
      yield* checked(quark, id, 4);
      const both = yield* quark.call(reviewService.turn, { threadId: id, point: 3 });
      assert.deepStrictEqual(
        both.map((section) => section.shown._tag),
        ["compared", "compared"],
      );
      // The person's edit in the second worktree is no turn's.
      assert.deepStrictEqual(yield* filesOf(quark, id, both[1]), []);
      // The whole thread one repository at a time, as the panel reads it.
      const alone = yield* quark.call(reviewService.thread, {
        threadId: id,
        membershipId: second.id,
      });
      assert.deepStrictEqual(
        alone.map((section) => [section.membershipId, section.shown._tag]),
        [[second.id, "compared"]],
      );
      assert.deepStrictEqual(yield* filesOf(quark, id, alone[0]), ["new.txt"]);
      assert.lengthOf(yield* quark.call(reviewService.thread, { threadId: id }), 2);
    }),
  );

  it.effect("that Git refuses stay on the thread with why, and the next turn's is taken", () =>
    Effect.gen(function* () {
      const { quark, turn, repository } = yield* withRepository({}, { answer: () => "confirmed" });
      const { id } = yield* startedThread(quark, repository.id);
      const { agentKey } = yield* threadOf(quark, id);
      git(join(quark.dataDir, "c", repository.id), "config", "madeup.setting", "1");

      yield* turn(agentKey, true);
      yield* turn(agentKey, false);
      yield* checked(quark, id, 2);
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      // The yes reads the thread again too, then two more turn edges.
      yield* turn(agentKey, true);
      yield* turn(agentKey, false);
      yield* checked(quark, id, 5);

      assert.deepStrictEqual(
        (yield* quark.call(reviewService.turns, { threadId: id })).map((each) =>
          each._tag === "taken" ? `taken ${each.point}` : `${each.edge} ${each.failure.code}`,
        ),
        ["start GIT_SETTINGS_UNTRUSTED", "end GIT_SETTINGS_UNTRUSTED", "taken 1"],
      );
    }),
  );
});

it("uses a Code news line without its attached context as a turn’s name", () => {
  const names = turnMessages([
    {
      kind: "message",
      id: "m1",
      at: 0,
      from: { kind: "quark" },
      delivery: { state: "accepted" },
      text: "Fix #2: 2 comments\n\nMatter adds what came with this message:\n<context>host feedback</context>",
    },
    { kind: "turn", id: "t1", at: 1, outcome: "completed" },
  ]);
  assert.strictEqual(names.get("t1"), "Fix #2: 2 comments");
});

describe("A yes to a repository's own Git settings", () => {
  it.effect("reads again what each of its threads shows, and no other thread's", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
      const first = yield* startedThread(quark, repository.id, "First");
      const second = yield* startedThread(quark, repository.id, "Second");
      const other = yield* start(quark, null, "Just talk");
      git(join(quark.dataDir, "c", repository.id), "config", "madeup.setting", "1");
      const before = yield* quark.read(reviewService.checked);
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const after = yield* quark.read(reviewService.checked);
      assert.strictEqual(after[first.id], (before[first.id] ?? 0) + 1);
      assert.strictEqual(after[second.id], (before[second.id] ?? 0) + 1);
      assert.strictEqual(after[other], before[other]);
    }),
  );
});

describe("A yes to the settings and a no to the repository after it", () => {
  it.effect("still reads its threads again: the settings were trusted", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        {},
        {
          answer: (card) => (card.title.includes("Git settings") ? "confirmed" : "cancelled"),
        },
      );
      const { id } = yield* startedThread(quark, repository.id);
      git(join(quark.dataDir, "c", repository.id), "config", "madeup.setting", "1");
      const before = (yield* quark.read(reviewService.checked))[id] ?? 0;
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      assert.strictEqual((yield* quark.read(reviewService.checked))[id], before + 1);
    }),
  );
});

describe("Read again", () => {
  it.effect(
    "checks the thread again: what its header and its panels follow moves, for it alone",
    () =>
      Effect.gen(function* () {
        const { quark } = yield* withCode();
        const id = yield* start(quark, null, "Notes");
        const other = yield* start(quark, null, "Other");
        const before = yield* quark.read(reviewService.checked);
        yield* quark.call(reviewService.readAgain, { threadId: id });
        const after = yield* quark.until(
          reviewService.checked,
          (all) => (all[id] ?? 0) > (before[id] ?? 0),
        );
        assert.strictEqual(after[other] ?? 0, before[other] ?? 0);
      }),
  );
});

describe("A comparison from the window", () => {
  it.effect("is read only in a worktree its thread has there", () =>
    Effect.gen(function* () {
      const diffs: string[][] = [];
      const { quark, repository } = yield* withRepository(
        {},
        {},
        {
          gitWaits: (args) => {
            if (args[0] === "diff") diffs.push([...args]);
            return undefined;
          },
        },
      );
      const { id } = yield* startedThread(quark, repository.id);
      const other = yield* cloned(quark, yield* originRepo({ "api.txt": "api\n" }));
      const [section] = yield* quark.call(reviewService.thread, { threadId: id });
      if (section?.shown._tag !== "compared") throw new Error("not compared");

      const elsewhere = yield* Effect.flip(
        quark.call(reviewService.files, {
          threadId: id,
          comparison: new Comparison({ ...section.shown.comparison, repository: other.id }),
          whitespace: "shown",
        }),
      );
      assert.strictEqual(elsewhere._tag, "GIT_INPUT_INVALID");
      assert.deepStrictEqual(diffs, []);
    }),
  );
});

describe("Matter's list of agents", () => {
  it("starts a turn running to at rest and back, and an agent first seen running only ends one", () => {
    const status = (running: boolean) =>
      ({ engine: "claude", running, waiting: 0 }) as never as import("@matter/sdk").AgentStatus;
    const [seen, none] = edgesOf(
      new Map(),
      new Map([
        ["a", status(false)],
        ["b", status(true)],
      ]),
    );
    assert.deepStrictEqual(none, []);
    const [, edges] = edgesOf(
      seen,
      new Map([
        ["a", status(true)],
        ["b", status(false)],
      ]),
    );
    assert.deepStrictEqual(edges, [
      { key: "a", edge: "start" },
      { key: "b", edge: "end" },
    ]);
  });
});
