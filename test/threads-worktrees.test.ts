// A thread's worktrees and the Worktrees list: ports held while a worktree is
// there, one gone missing made again by a look, what Git says of each, Delete
// now bound to what was shown, and Restore.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import Database from "better-sqlite3";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { SETTLE_UNDO_MS, threadListService } from "../src/list/service.ts";
import type { MembershipId } from "../src/stored/ids.ts";
import { STORE_FILE } from "../src/stored/store.ts";
import { threadsService, type WorktreeRow } from "../src/threads/service.ts";
import { write } from "./domain/testing.ts";
import {
  type Code,
  commit,
  folderOf,
  git,
  inStore,
  membershipOf,
  portOf,
  settled,
  settledWorktrees,
  setupEnded,
  start,
  startedThread,
  threadOf,
  withRepository,
} from "./threads-testing.ts";

/** The list's row for a membership, read from Git now. */
const rowOf = (quark: Code, membership: MembershipId) =>
  Effect.map(quark.call(threadsService.worktrees), (rows) =>
    rows.find((row) => row.membershipId === membership),
  );

const revisionOf = (row: WorktreeRow | undefined) => {
  if (row?.facts._tag !== "read" || row.facts.revision === undefined)
    throw new Error("no revision read");
  return row.facts.revision;
};

describe("The Worktrees list", () => {
  it.effect("lists the worktrees that are there with Git's counts and what settling will do", () =>
    Effect.gen(function* () {
      let statusFails = false;
      const { quark, repository } = yield* withRepository(
        { ".gitignore": "build/\n" },
        {},
        {
          gitFails: (args) =>
            statusFails && args[0] === "status" ? "fatal: index file corrupt" : undefined,
        },
      );
      const busy = yield* startedThread(quark, repository.id, "Busy one");
      const clean = yield* startedThread(quark, repository.id, "Clean one");
      const gone = yield* startedThread(quark, repository.id, "Gone one");
      // Each holds a port of its own while it is there.
      assert.strictEqual(
        new Set([busy, clean, gone].map((each) => portOf(each.membership))).size,
        3,
      );
      const worktree = folderOf(quark, busy.id, busy.membership);
      yield* write(worktree, {
        "README.md": "changed\n",
        "notes.txt": "mine\n",
        "build/out.txt": "built\n",
      });
      rmSync(folderOf(quark, gone.id, gone.membership), { recursive: true, force: true });
      const rows = yield* quark.call(threadsService.worktrees);
      const facts = (row: WorktreeRow | undefined) =>
        row?.facts._tag === "read"
          ? [row.facts.changed, row.facts.untracked, row.facts.ignored, row.facts.settling]
          : row?.facts._tag;
      assert.deepStrictEqual(
        rows.map((row) => row.membershipId).sort(),
        [busy.membership.id, clean.membership.id].sort(),
      );
      const busyRow = rows.find((row) => row.membershipId === busy.membership.id);
      assert.deepStrictEqual(facts(busyRow), [1, 1, 1, "keeps"]);
      // Each row names its thread and repository, for a thread past the windows' copy.
      assert.deepInclude(busyRow, { title: "Busy one", repository: repository.title });
      assert.deepStrictEqual(facts(rows.find((row) => row.membershipId === clean.membership.id)), [
        0,
        0,
        0,
        "removes",
      ]);
      assert.strictEqual(busyRow?.branch, "code/busy-one");
      assert.isFalse(busyRow?.kept);
      // One Git can't read keeps its row, with why.
      statusFails = true;
      const unread = yield* rowOf(quark, busy.membership.id);
      assert.strictEqual(unread?.facts._tag, "unread");
      assert.include(
        unread?.facts._tag === "unread" ? unread.facts.failure.reason : "",
        "index file corrupt",
      );
    }),
  );

  it.effect(
    "reads a worktree's Git settings once a look for all its commands, and again at the next",
    () =>
      Effect.gen(function* () {
        let counting = false;
        let listings = 0;
        const commands: string[] = [];
        const { quark, repository } = yield* withRepository(
          {},
          { answer: () => "confirmed" },
          {
            gitWaits: (args) => {
              if (counting && args[0] === "config" && args.includes("--list")) listings++;
              else if (counting) commands.push(args[0] ?? "");
              return undefined;
            },
          },
        );
        const { id, membership } = yield* startedThread(quark, repository.id, "Look");
        counting = true;
        const first = yield* rowOf(quark, membership.id);
        counting = false;
        assert.strictEqual(first?.facts._tag, "read");
        // No snapshot: only a row Delete now is for needs one.
        assert.sameMembers(commands, ["status", "rev-list"]);
        assert.strictEqual(listings, 1);
        // A setting added since is seen at the next look: no listing outlives one.
        git(folderOf(quark, id, membership), "config", "core.fsmonitor", "./watch");
        const second = yield* rowOf(quark, membership.id);
        assert.strictEqual(
          second?.facts._tag === "unread" && second.facts.failure.code,
          "GIT_SETTINGS_UNTRUSTED",
        );
      }),
  );

  it.effect("answers a worktree's size while it is there, and none once it isn't", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
      const { id, membership } = yield* startedThread(quark, repository.id);
      yield* write(folderOf(quark, id, membership), { "big.bin": "x".repeat(100_000) });
      const size = yield* quark.call(threadsService.worktreeSize, { membershipId: membership.id });
      assert.isTrue((size?.bytes ?? 0) > 100_000);
      assert.isTrue(size?.complete);
      rmSync(folderOf(quark, id, membership), { recursive: true, force: true });
      assert.isNull(
        yield* quark.call(threadsService.worktreeSize, { membershipId: membership.id }),
      );
    }),
  );
});

describe("Delete now", () => {
  it.effect("is only for a settled thread's worktree, and only its row has a revision", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
      const { id, membership } = yield* startedThread(quark, repository.id);
      const refused = yield* Effect.flip(
        quark.call(threadsService.removeKeptWorktree, {
          membershipId: membership.id,
          revision: "any",
        }),
      );
      assert.strictEqual(refused._tag, "WORKTREE_NOT_KEPT");
      assert.isTrue(existsSync(folderOf(quark, id, membership)));
      assert.strictEqual((yield* membershipOf(quark, id)).worktree._tag, "present");
      yield* write(folderOf(quark, id, membership), { "notes.txt": "mine\n" });
      const active = yield* rowOf(quark, membership.id);
      assert.isFalse(active?.kept);
      assert.notProperty(active?.facts, "revision");
      // Kept while the list showed it active: only a row read since can delete it.
      yield* settledWorktrees(quark, id);
      const unseen = yield* Effect.flip(
        quark.call(threadsService.removeKeptWorktree, {
          membershipId: membership.id,
          revision: "any",
        }),
      );
      assert.strictEqual(unseen._tag, "WORKTREE_CHANGED");
      const [listed] = (yield* quark.agent.call(threadsService.listWorktrees, {})).worktrees;
      assert.strictEqual(revisionOf(listed), revisionOf(yield* rowOf(quark, membership.id)));
    }),
  );

  it.effect(
    "deletes a kept worktree as shown, changes and all; its port goes to the next, its branch stays",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
        const kept = yield* startedThread(quark, repository.id, "Keep this");
        const other = yield* startedThread(quark, repository.id, "Other work");
        const worktree = folderOf(quark, kept.id, kept.membership);
        yield* write(worktree, { "notes.txt": "mine\n" });
        yield* settledWorktrees(quark, kept.id);
        const shown = yield* rowOf(quark, kept.membership.id);
        assert.isTrue(shown?.kept);
        // Changed since it was shown: nothing is deleted.
        yield* write(worktree, { "more.txt": "later\n" });
        const stale = yield* Effect.flip(
          quark.call(threadsService.removeKeptWorktree, {
            membershipId: kept.membership.id,
            revision: revisionOf(shown),
          }),
        );
        assert.strictEqual(stale._tag, "WORKTREE_CHANGED");
        assert.isTrue(existsSync(join(worktree, "notes.txt")));
        assert.strictEqual((yield* membershipOf(quark, kept.id)).worktree._tag, "present");
        // As shown now, it goes.
        yield* quark.call(threadsService.removeKeptWorktree, {
          membershipId: kept.membership.id,
          revision: revisionOf(yield* rowOf(quark, kept.membership.id)),
        });
        assert.isFalse(existsSync(worktree));
        const removed = yield* membershipOf(quark, kept.id);
        const branch = "code/keep-this";
        assert.deepStrictEqual(removed.worktree, {
          _tag: "removed",
          branch,
          base: kept.membership.worktree._tag === "present" ? kept.membership.worktree.base : "",
        });
        assert.deepStrictEqual(
          inStore(quark, (db) =>
            db.prepare("SELECT port FROM thread_repositories WHERE id = ?").get(kept.membership.id),
          ),
          { port: null },
        );
        assert.isUndefined(yield* rowOf(quark, kept.membership.id));
        assert.include(git(join(quark.dataDir, "c", repository.id), "branch", "--list"), branch);
        assert.isNull(
          yield* quark.call(threadsService.worktreeSize, { membershipId: kept.membership.id }),
        );
        // The next worktree made takes the port it gave back.
        const next = yield* startedThread(quark, repository.id, "Next work");
        assert.strictEqual(portOf(next.membership), portOf(kept.membership));
        assert.notStrictEqual(portOf(next.membership), portOf(other.membership));
      }),
  );

  it.effect(
    "takes turns with a setup asked for meanwhile: the setup waits, then makes it again",
    () =>
      Effect.gen(function* () {
        const reached = yield* Deferred.make<void>();
        const deleting = yield* Deferred.make<void>();
        let holds = false;
        const { quark, repository } = yield* withRepository(
          {},
          { answer: () => "confirmed" },
          {
            // The delete's first step of Git's is held, and nothing after it.
            gitWaits: (args) => {
              if (!holds || args[0] !== "worktree" || args[1] !== "remove") return undefined;
              holds = false;
              return Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(deleting));
            },
          },
        );
        const { id, membership } = yield* startedThread(quark, repository.id);
        yield* write(folderOf(quark, id, membership), { "keep.txt": "work" });
        yield* settledWorktrees(quark, id);
        const revision = revisionOf(yield* rowOf(quark, membership.id));
        holds = true;
        const deleted = yield* Effect.forkChild(
          quark.call(threadsService.removeKeptWorktree, { membershipId: membership.id, revision }),
        );
        yield* Deferred.await(reached);
        // Asked while the delete holds the thread's lane: it waits for its turn.
        const again = yield* Effect.forkChild(
          quark.call(threadsService.runSetup, { membershipId: membership.id }),
        );
        assert.isTrue(existsSync(folderOf(quark, id, membership)));
        yield* Deferred.succeed(deleting, undefined);
        yield* Fiber.join(deleted);
        yield* Fiber.join(again);
        // Deleted first, then made again on its branch by the setup that waited.
        const made = yield* setupEnded(quark, id, membership.id);
        assert.strictEqual(made.worktree._tag, "present");
        assert.isTrue(existsSync(folderOf(quark, id, membership)));
      }),
  );

  it.effect("is refused while that worktree's setup runs", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const running = yield* Deferred.make<void>();
      let holds = false;
      const { quark, repository } = yield* withRepository(
        {},
        { answer: () => "confirmed" },
        {
          // The setup's first step of Git's is held, and nothing after it.
          gitWaits: () => {
            if (!holds) return undefined;
            holds = false;
            return Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(running));
          },
        },
      );
      const { id, membership } = yield* startedThread(quark, repository.id);
      yield* write(folderOf(quark, id, membership), { "keep.txt": "work" });
      yield* settledWorktrees(quark, id);
      const revision = revisionOf(yield* rowOf(quark, membership.id));
      holds = true;
      yield* quark.call(threadsService.runSetup, { membershipId: membership.id });
      yield* Deferred.await(reached);
      const refused = yield* Effect.flip(
        quark.call(threadsService.removeKeptWorktree, { membershipId: membership.id, revision }),
      );
      assert.strictEqual(refused._tag, "SETUP_RUNNING");
      yield* Deferred.succeed(running, undefined);
      yield* setupEnded(quark, id, membership.id);
      assert.isTrue(existsSync(folderOf(quark, id, membership)));
    }),
  );
});

describe("A worktree made for a membership deleted meanwhile", () => {
  it.effect("is removed again with its branch: no row keeps it", () =>
    Effect.gen(function* () {
      const adding = yield* Deferred.make<void>();
      const making = yield* Deferred.make<void>();
      const { quark, repository } = yield* withRepository(
        {},
        { answer: () => "confirmed" },
        {
          gitWaits: (args) =>
            args[0] === "worktree" && args[1] === "add"
              ? Effect.andThen(Deferred.succeed(adding, undefined), Deferred.await(making))
              : undefined,
        },
      );
      const id = yield* start(quark, repository.id, "Gone before it is made");
      const membership = yield* membershipOf(quark, id);
      yield* Deferred.await(adding);
      // Delete waits for a setup to end; here the rows go from under one, as a lost store's would.
      const db = new Database(join(quark.dataDir, STORE_FILE));
      try {
        db.pragma("foreign_keys = ON");
        db.prepare("DELETE FROM threads WHERE id = ?").run(id);
      } finally {
        db.close();
      }
      yield* Deferred.succeed(making, undefined);
      yield* quark.until(threadsService.settingUp, (now) => now[membership.id] === undefined);
      const clone = join(quark.dataDir, "c", repository.id);
      assert.isFalse(existsSync(folderOf(quark, id, membership)));
      assert.strictEqual(git(clone, "worktree", "list", "--porcelain").split("\n\n").length, 1);
      assert.strictEqual(git(clone, "branch", "--list", "code/*"), "");
      assert.deepStrictEqual(
        inStore(quark, (db) => db.prepare("SELECT * FROM setups").all()),
        [],
      );
    }),
  );
});

describe("A worktree made again", () => {
  it.effect("keeps a dirty worktree someone made at its path just before Code's add (A)", () =>
    Effect.gen(function* () {
      let armed = false;
      let clone = "";
      let worktree = "";
      const { quark, repository } = yield* withRepository(
        {},
        { answer: () => "confirmed" },
        {
          // Between Code's look at the path and its add, the person adds one there and works in it.
          gitWaits: (args) =>
            armed && args[0] === "worktree" && args[1] === "add"
              ? Effect.sync(() => {
                  armed = false;
                  git(clone, "worktree", "add", worktree, "code/come-back");
                  writeFileSync(join(worktree, "mine.txt"), "mine\n");
                })
              : undefined,
        },
      );
      const { id, membership } = yield* startedThread(quark, repository.id, "Come back");
      clone = join(quark.dataDir, "c", repository.id);
      worktree = folderOf(quark, id, membership);
      yield* quark.call(threadListService.settle, { threadId: id });
      yield* TestClock.adjust(`${SETTLE_UNDO_MS} millis`);
      yield* quark.until(
        threadsService.threads,
        (threads) =>
          threads.find((each) => each.id === id)?.repositories[0]?.worktree._tag === "removed",
      );
      armed = true;
      yield* quark.call(threadsService.runSetup, { membershipId: membership.id });
      const ended = yield* setupEnded(quark, id, membership.id);
      assert.strictEqual(readFileSync(join(worktree, "mine.txt"), "utf8"), "mine\n");
      assert.include(git(clone, "worktree", "list", "--porcelain"), worktree);
      assert.deepInclude(ended.setup?._tag === "failed" ? ended.setup.failure : {}, {
        code: "FOLDER_TAKEN",
      });
      assert.strictEqual(ended.worktree._tag, "removed");
    }),
  );

  it.effect("by Restore refuses a folder someone made at its path, and touches nothing there", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
      const { id, membership } = yield* startedThread(quark, repository.id, "Come back");
      const worktree = folderOf(quark, id, membership);
      yield* quark.call(threadListService.settle, { threadId: id });
      yield* TestClock.adjust(`${SETTLE_UNDO_MS} millis`);
      yield* quark.until(
        threadsService.threads,
        (threads) =>
          threads.find((each) => each.id === id)?.repositories[0]?.worktree._tag === "removed",
      );
      // The person makes the worktree again by hand, on its branch, and works in it.
      git(join(quark.dataDir, "c", repository.id), "worktree", "add", worktree, "code/come-back");
      yield* write(worktree, { "mine.txt": "mine\n" });
      yield* quark.call(threadsService.runSetup, { membershipId: membership.id });
      const ended = yield* setupEnded(quark, id, membership.id);
      assert.strictEqual(readFileSync(join(worktree, "mine.txt"), "utf8"), "mine\n");
      // Kept with its next step, which the failure said as it happened.
      assert.deepInclude(ended.setup?._tag === "failed" ? ended.setup.failure : {}, {
        code: "FOLDER_TAKEN",
        guidance: "Move it away, then try again.",
      });
      assert.strictEqual(ended.worktree._tag, "removed");
    }),
  );

  it.effect("after Delete now, Restore makes it on its branch, holding a port", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
      const { id, membership } = yield* startedThread(quark, repository.id, "Come back");
      const worktree = folderOf(quark, id, membership);
      yield* commit(worktree, { "work.txt": "kept\n" });
      yield* write(worktree, { "uncommitted.txt": "work" });
      yield* settledWorktrees(quark, id);
      yield* quark.call(threadsService.removeKeptWorktree, {
        membershipId: membership.id,
        revision: revisionOf(yield* rowOf(quark, membership.id)),
      });
      assert.isFalse(existsSync(worktree));
      yield* quark.call(threadsService.runSetup, { membershipId: membership.id });
      const restored = yield* setupEnded(quark, id, membership.id);
      assert.strictEqual(restored.setup?._tag, "done");
      assert.strictEqual(
        restored.worktree._tag === "present" && restored.worktree.branch,
        "code/come-back",
      );
      assert.isTrue(portOf(restored) >= 4100 && portOf(restored) <= 4999);
      assert.strictEqual(git(worktree, "branch", "--show-current"), "code/come-back");
      assert.strictEqual(readFileSync(join(worktree, "work.txt"), "utf8"), "kept\n");
    }),
  );

  it.effect(
    "a turn in the thread makes its removed worktree again on its branch, as T3's does",
    () =>
      Effect.gen(function* () {
        const code = yield* withRepository({}, { answer: () => "confirmed" });
        const { quark, repository } = code;
        const { id, membership } = yield* startedThread(quark, repository.id, "Come back");
        const { agentKey } = yield* threadOf(quark, id);
        const worktree = folderOf(quark, id, membership);
        yield* commit(worktree, { "work.txt": "kept\n" });
        yield* write(worktree, { "uncommitted.txt": "work" });
        yield* settledWorktrees(quark, id);
        yield* quark.call(threadsService.removeKeptWorktree, {
          membershipId: membership.id,
          revision: revisionOf(yield* rowOf(quark, membership.id)),
        });
        assert.isFalse(existsSync(worktree));
        // The person or an agent writes to the thread, and its turn starts: no Restore pressed.
        yield* code.turn(agentKey, true);
        yield* quark.until(
          threadsService.threads,
          (threads) =>
            threads.find((each) => each.id === id)?.repositories[0]?.worktree._tag === "present",
        );
        const restored = yield* setupEnded(quark, id, membership.id);
        assert.strictEqual(
          restored.worktree._tag === "present" && restored.worktree.branch,
          "code/come-back",
        );
        assert.strictEqual(readFileSync(join(worktree, "work.txt"), "utf8"), "kept\n");
      }),
  );

  it.effect("an agent's message makes removed worktrees again only with change-threads on", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
      const { id, membership } = yield* startedThread(quark, repository.id, "Come back");
      const worktree = folderOf(quark, id, membership);
      yield* settledWorktrees(quark, id);
      yield* quark.permit("message-threads", true);
      const told = quark.agents.messages.length;
      const send = quark.agent.call(threadListService.sendToThread, {
        threadId: id,
        text: "Go on",
      });
      // Making it again changes the thread: refused, naming the action, and nothing sent.
      const refused = yield* Effect.flip(send);
      assert.strictEqual(refused._tag, "PERMISSION_OFF");
      assert.isFalse(existsSync(worktree));
      assert.strictEqual(quark.agents.messages.length, told);
      // With it on, the checkout is there before the message is.
      yield* quark.permit("change-threads", true);
      yield* send;
      assert.strictEqual(git(worktree, "branch", "--show-current"), "code/come-back");
      assert.strictEqual(quark.agents.messages.at(-1)?.text, "Go on");
    }),
  );

  it.effect(
    "an agent's message waits for the checkouts, and one that can't be made refuses it",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
        const { id } = yield* startedThread(quark, repository.id, "Come back");
        yield* settledWorktrees(quark, id);
        // Its branch went from Code's clone: there is nothing to make it on.
        git(join(quark.dataDir, "c", repository.id), "branch", "-D", "code/come-back");
        yield* quark.permit("message-threads", true);
        yield* quark.permit("change-threads", true);
        const told = quark.agents.messages.length;
        const refused = yield* Effect.flip(
          quark.agent.call(threadListService.sendToThread, { threadId: id, text: "Go on" }),
        );
        assert.strictEqual(refused._tag, "WORKTREE_NOT_RESTORED");
        assert.include(refused.message, "code/come-back");
        assert.strictEqual(quark.agents.messages.length, told);
      }),
  );

  it.effect("one gone missing is made again at its path when its thread is opened", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
      const { id, membership } = yield* startedThread(quark, repository.id);
      const worktree = folderOf(quark, id, membership);
      yield* commit(worktree, { "work.txt": "kept\n" });
      rmSync(worktree, { recursive: true, force: true });
      yield* quark.call(threadsService.open, { threadId: id });
      const remade = yield* setupEnded(quark, id, membership.id);
      assert.deepStrictEqual(remade.setup, {
        _tag: "done",
        command: "none",
        notes: [{ _tag: "remade" }],
      });
      assert.deepStrictEqual(remade.worktree, membership.worktree);
      assert.strictEqual(readFileSync(join(worktree, "work.txt"), "utf8"), "kept\n");
      assert.strictEqual(git(worktree, "branch", "--show-current"), "code/go");
      // Nothing is sent again.
      assert.strictEqual(quark.agents.messages.length, 1);
    }),
  );

  it.effect("is never made by a look at a settled thread", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
      const { id, membership } = yield* startedThread(quark, repository.id);
      yield* settled(quark, id);
      const before = yield* membershipOf(quark, id);
      const worktree = folderOf(quark, id, membership);
      rmSync(worktree, { recursive: true, force: true });
      yield* quark.call(threadsService.open, { threadId: id });
      assert.deepStrictEqual(yield* quark.read(threadsService.settingUp), {});
      assert.isFalse(existsSync(worktree));
      assert.deepStrictEqual(yield* membershipOf(quark, id), before);
    }),
  );
});
