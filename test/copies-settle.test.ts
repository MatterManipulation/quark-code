// A subagent's own worktrees as their thread settles, comes back and goes: by
// the thread's own rules, never under a subagent's turn, and nothing that
// wasn't shown.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import Database from "better-sqlite3";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { SETTLE_UNDO_MS, threadListService } from "../src/list/service.ts";
import { repositoriesService } from "../src/repositories/service.ts";
import type { ThreadId } from "../src/stored/ids.ts";
import { STORE_FILE } from "../src/stored/store.ts";
import { threadsService } from "../src/threads/service.ts";
import { copyFolder, copyIn, eventually, opened, planned, rowOf } from "./copies-testing.ts";
import { write } from "./domain/testing.ts";
import type { Outside } from "./harness.ts";
import {
  type Code,
  commit,
  folderOf,
  git,
  inStore,
  settledWorktrees,
  setupEnded,
  startedThread,
  threadOf,
  withRepository,
} from "./threads-testing.ts";

const UNDO = `${SETTLE_UNDO_MS} millis` as const;

/** Settles the thread and waits until no copy of it waits to be settled. */
const settledCopies = (quark: Code, id: ThreadId) =>
  Effect.gen(function* () {
    yield* settledWorktrees(quark, id);
    yield* eventually(() =>
      inStore(
        quark,
        (db) =>
          db.prepare("SELECT 1 FROM subagent_copies WHERE settling = 'pending' LIMIT 1").get() ===
          undefined,
      ),
    );
  });

const changeStore = (quark: Code, sql: string) => {
  const db = new Database(join(quark.dataDir, STORE_FILE));
  db.exec(sql);
  db.close();
};

const running = (quark: Code, key: string, now: boolean) =>
  quark.until(threadsService.agents, (agents) => {
    const agent = agents[key];
    return agent?._tag === "open" && agent.running === now;
  });

describe("Settling a thread whose subagents have copies", () => {
  it.effect("removes each or keeps it by the thread's own rule, and lists what it kept", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        {
          ".gitignore": "build/\n",
          ".matter/code.json": JSON.stringify({
            teardown: `node -e "if (require('fs').existsSync('../stuck')) process.exit(3)"`,
          }),
        },
        { answer: () => "confirmed" },
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const { id } = yield* startedThread(quark, repository.id);
      const made = (name: string) =>
        Effect.map(copyIn(quark, id, name), ({ copy }) => ({
          copy,
          folder: copyFolder(quark, copy),
        }));
      // Committed, with an ignored file; then changed, staged, untracked;
      // detached with commits on no branch; its teardown failing.
      const clean = yield* made("Clean");
      git(clean.folder, "switch", "--quiet", "-c", "its-own");
      yield* commit(clean.folder, { "done.txt": "done\n" });
      yield* write(clean.folder, { "build/out.txt": "out\n" });
      const dirty = yield* made("Dirty");
      yield* write(dirty.folder, { "README.md": "changed\n", "new.txt": "new\n" });
      const loose = yield* made("Loose");
      git(loose.folder, "checkout", "--quiet", "--detach");
      yield* commit(loose.folder, { "loose.txt": "loose\n" });
      const stuck = yield* made("Stuck");
      writeFileSync(join(stuck.folder, "..", "stuck"), "");
      const clone = join(quark.dataDir, "c", repository.id);
      yield* settledCopies(quark, id);
      assert.isFalse(existsSync(clean.folder));
      assert.isTrue(existsSync(join(clean.folder, "..")));
      // Where its next turn goes on: the branch it was on.
      assert.deepInclude(rowOf(quark, clean.copy), { branch: "its-own", port: null });
      assert.include(git(clone, "show", "its-own:done.txt"), "done");
      for (const [{ copy, folder }, file] of [
        [dirty, "new.txt"],
        [loose, "loose.txt"],
        [stuck, "README.md"],
      ] as const) {
        assert.deepInclude(rowOf(quark, copy), { worktree: "present", settling: "kept" });
        assert.isTrue(existsSync(join(folder, file)));
      }
      const rows = yield* quark.call(threadsService.worktrees);
      assert.deepStrictEqual(
        rows.map(({ membershipId, kept }) => [membershipId, kept]),
        [dirty, loose, stuck].map(({ copy }) => [rowOf(quark, copy).id, true]),
      );
      const row = rows[0];
      if (row?.facts._tag !== "read") throw new Error("No worktree facts");
      const asked = { membershipId: row.membershipId, revision: row.facts.revision };
      assert.isAbove((yield* quark.call(threadsService.worktreeSize, asked))?.bytes ?? 0, 0);
      // Changed since it was shown: nothing goes.
      yield* write(dirty.folder, { "later.txt": "later\n" });
      const refused = yield* Effect.flip(quark.call(threadsService.removeKeptWorktree, asked));
      assert.strictEqual(refused._tag, "WORKTREE_CHANGED");
      const [again] = yield* quark.call(threadsService.worktrees);
      if (again?.facts._tag !== "read") throw new Error("No worktree facts");
      yield* quark.call(threadsService.removeKeptWorktree, {
        membershipId: again.membershipId,
        revision: again.facts.revision,
      });
      assert.deepInclude(quark.asked.at(-1)?.input.rows ?? [], {
        label: "Subagent",
        value: "Dirty",
      });
      assert.isFalse(existsSync(dirty.folder));
      assert.deepInclude(rowOf(quark, dirty.copy), { worktree: "removed", settling: null });
      assert.include(git(clone, "branch", "--list"), "code/dirty");
    }),
  );

  it.effect("leaves one with a rebase under way, and what isn't it, and settles the rest", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id } = yield* startedThread(quark, repository.id);
      const rebasing = yield* copyIn(quark, id, "Rebasing");
      const folder = copyFolder(quark, rebasing.copy);
      git(folder, "switch", "--quiet", "-c", "other");
      yield* commit(folder, { "README.md": "other\n" });
      git(folder, "switch", "--quiet", "code/rebasing");
      yield* commit(folder, { "README.md": "mine\n" });
      assert.throws(() => git(folder, "rebase", "other"));
      // Another worktree's, with changes: Git reads it there, and it isn't this one.
      const dirty = yield* copyIn(quark, id, "Dirty");
      yield* write(copyFolder(quark, dirty.copy), { "new.txt": "new\n" });
      const foreign = yield* copyIn(quark, id, "Foreign");
      yield* write(copyFolder(quark, foreign.copy), { "theirs.txt": "theirs\n" });
      const link = join(copyFolder(quark, foreign.copy), ".git");
      writeFileSync(link, readFileSync(join(copyFolder(quark, dirty.copy), ".git"), "utf8"));
      const clean = yield* copyIn(quark, id, "Clean");
      yield* settledWorktrees(quark, id);
      yield* eventually(() => rowOf(quark, clean.copy).worktree === "removed");
      assert.isTrue(existsSync(join(folder, "README.md")));
      assert.isTrue(existsSync(link));
      for (const { copy } of [rebasing, foreign])
        assert.deepInclude(rowOf(quark, copy), { worktree: "present", settling: "pending" });
    }),
  );

  it.effect("stays while a subagent works, and is undone by Unsettle", () =>
    Effect.gen(function* () {
      const { quark, repository, turn } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id);
      const { copy } = yield* copyIn(quark, id);
      const { agentKey } = yield* threadOf(quark, id);
      yield* quark.call(threadListService.settle, { threadId: id });
      assert.strictEqual(rowOf(quark, copy).settling, "pending");
      // Matter lists a working subagent as its thread's agent running.
      yield* turn(agentKey, true);
      yield* running(quark, agentKey, true);
      yield* TestClock.adjust(UNDO);
      // In its lane, after the settle's look.
      yield* quark.call(threadsService.runSetup, { membershipId: membership.id });
      assert.isTrue(existsSync(copyFolder(quark, copy)));
      assert.deepInclude(rowOf(quark, copy), { worktree: "present", settling: "pending" });
      yield* quark.call(threadListService.unsettle, { threadId: id });
      assert.deepInclude(rowOf(quark, copy), { worktree: "present", settling: null });
    }),
  );

  it.effect("a stop before its Undo passed goes on at the next start, for a copy alone too", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id);
      yield* write(folderOf(quark, id, membership), { "mine.txt": "mine\n" });
      yield* settledCopies(quark, id);
      // The thread's own is kept; what is still to do is the copy's.
      const { copy } = yield* copyIn(quark, id);
      changeStore(quark, `UPDATE subagent_copies SET settling = 'pending'`);
      yield* quark.restart;
      yield* eventually(() => rowOf(quark, copy).worktree === "removed");
    }),
  );

  it.effect("a turn asked during a removal waits for it, is made again, and waits no more", () =>
    Effect.gen(function* () {
      const at = yield* Deferred.make<void>();
      const go = yield* Deferred.make<void>();
      let hold = false;
      const outside: Outside = {
        gitWaits: (args) =>
          hold && args.includes("worktree") && args.includes("remove")
            ? Effect.andThen(Deferred.succeed(at, undefined), Deferred.await(go))
            : undefined,
      };
      const { quark, repository } = yield* withRepository({}, {}, outside);
      const { id, membership } = yield* startedThread(quark, repository.id);
      // Its own is kept, so the removal held is the copy's.
      yield* write(folderOf(quark, id, membership), { "mine.txt": "mine\n" });
      const { copy, label } = yield* copyIn(quark, id);
      hold = true;
      yield* quark.call(threadListService.settle, { threadId: id });
      yield* TestClock.adjust(UNDO);
      yield* Deferred.await(at);
      const ask = yield* Effect.forkChild(opened(quark, copy));
      yield* Effect.yieldNow;
      hold = false;
      yield* Deferred.succeed(go, undefined);
      yield* Fiber.join(ask);
      assert.deepInclude(rowOf(quark, copy), { worktree: "present", settling: null });
      assert.strictEqual(git(copyFolder(quark, copy), "branch", "--show-current"), label);
    }),
  );

  it.effect("a turn after its removal makes it again first, its engine idle or ended", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id);
      for (const name of ["Idle", "Ended"]) {
        const { copy, label } = yield* copyIn(quark, id, name);
        const folder = copyFolder(quark, copy);
        yield* commit(folder, { "work.txt": `${name}\n` });
        yield* settledCopies(quark, id);
        assert.isFalse(existsSync(folder));
        if (name === "Ended") yield* quark.restart;
        yield* opened(quark, copy);
        assert.strictEqual(readFileSync(join(folder, "work.txt"), "utf8"), `${name}\n`);
        assert.strictEqual(git(folder, "branch", "--show-current"), label);
        yield* quark.call(threadListService.unsettle, { threadId: id });
        yield* setupEnded(quark, id, membership.id);
      }
    }),
  );
});

describe("Delete now on a copy a settle kept", () => {
  /** A kept copy as the Worktrees page shows it, and a card that runs `during`. */
  const keptCopy = Effect.gen(function* () {
    let during: Effect.Effect<unknown> = Effect.void;
    const code = yield* withRepository(
      {},
      {
        answer: () =>
          Effect.as(
            Effect.suspend(() => during),
            "confirmed",
          ),
      },
    );
    const { quark, repository } = code;
    const { id } = yield* startedThread(quark, repository.id);
    const { copy, label } = yield* copyIn(quark, id);
    const folder = copyFolder(quark, copy);
    yield* write(folder, { "new.txt": "new\n" });
    yield* settledCopies(quark, id);
    const row = (yield* quark.call(threadsService.worktrees)).find(
      ({ membershipId }) => membershipId === rowOf(quark, copy).id,
    );
    if (row?.facts._tag !== "read") throw new Error("No worktree facts");
    const asked = { membershipId: row.membershipId, revision: row.facts.revision };
    return {
      ...code,
      id,
      copy,
      label,
      folder,
      remove: quark.call(threadsService.removeKeptWorktree, asked),
      whileAsked: (work: Effect.Effect<unknown>) => {
        during = work;
      },
      stays: () => {
        assert.isTrue(existsSync(join(folder, "new.txt")));
        assert.deepInclude(rowOf(quark, copy), { worktree: "present", settling: "kept" });
      },
    };
  });

  it.effect("goes at the revision shown, its branch staying", () =>
    Effect.gen(function* () {
      const { quark, repository, copy, label, folder, remove } = yield* keptCopy;
      yield* remove;
      assert.isFalse(existsSync(folder));
      assert.deepInclude(rowOf(quark, copy), { worktree: "removed", port: null });
      const clone = join(quark.dataDir, "c", repository.id);
      assert.include(git(clone, "branch", "--list"), label);
    }),
  );

  it.effect("is refused when it changed since it was shown, or while the card waited", () =>
    Effect.gen(function* () {
      const { quark, folder, remove, whileAsked, stays } = yield* keptCopy;
      whileAsked(write(folder, { "new.txt": "edited\n" }));
      assert.strictEqual((yield* Effect.flip(remove))._tag, "WORKTREE_CHANGED");
      assert.lengthOf(quark.asked, 1);
      stays();
      assert.strictEqual((yield* Effect.flip(remove))._tag, "WORKTREE_CHANGED");
      // Seen changed before the card, it asks nothing.
      assert.lengthOf(quark.asked, 1);
      stays();
    }),
  );

  it.effect("is refused while its subagent works, or once it took up a turn at the card", () =>
    Effect.gen(function* () {
      const { quark, id, copy, turn, remove, whileAsked, stays } = yield* keptCopy;
      const { agentKey } = yield* threadOf(quark, id);
      const works = Effect.andThen(turn(agentKey, true), running(quark, agentKey, true));
      whileAsked(works);
      assert.strictEqual((yield* Effect.flip(remove))._tag, "AGENT_WORKING");
      stays();
      assert.strictEqual((yield* Effect.flip(remove))._tag, "AGENT_WORKING");
      assert.lengthOf(quark.asked, 1);
      stays();
      yield* turn(agentKey, false);
      yield* running(quark, agentKey, false);
      // A turn that came and went meanwhile made it the subagent's again.
      whileAsked(Effect.orDie(opened(quark, copy)));
      assert.strictEqual((yield* Effect.flip(remove))._tag, "THREAD_CHANGED");
      assert.deepInclude(rowOf(quark, copy), { worktree: "present", settling: null });
    }),
  );
});

describe("A settled thread's copies that are there", () => {
  const listed = (quark: Code) =>
    Effect.map(quark.call(threadsService.worktrees), (rows) =>
      rows.filter(({ subagent }) => subagent !== undefined),
    );
  const only = (quark: Code, copy: string) =>
    Effect.map(listed(quark), (rows) => {
      const row = rows.find(({ membershipId }) => membershipId === rowOf(quark, copy).id);
      if (row === undefined) throw new Error("It isn't listed");
      return row;
    });
  const removed = (quark: Code, copy: string) =>
    Effect.gen(function* () {
      const { facts, kept, membershipId } = yield* only(quark, copy);
      if (facts._tag !== "read") throw new Error("No worktree facts");
      assert.isTrue(kept);
      const asked = { membershipId, revision: facts.revision };
      const changed = yield* Effect.flip(
        quark.call(threadsService.removeKeptWorktree, { ...asked, revision: "another" }),
      );
      assert.strictEqual(changed._tag, "WORKTREE_CHANGED");
      yield* quark.call(threadsService.removeKeptWorktree, asked);
      assert.isFalse(existsSync(copyFolder(quark, copy)));
      assert.strictEqual(rowOf(quark, copy).worktree, "removed");
      return facts;
    });

  it.effect(
    "one a message made again is listed, clean, and removed; an active thread's has no Delete now",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
        const { id } = yield* startedThread(quark, repository.id);
        const { copy } = yield* copyIn(quark, id);
        assert.deepInclude(yield* only(quark, copy), { kept: false, subagent: "Row icons" });
        const refused = yield* Effect.flip(
          quark.call(threadsService.removeKeptWorktree, {
            membershipId: rowOf(quark, copy).id as never,
            revision: "any",
          }),
        );
        assert.strictEqual(refused._tag, "WORKTREE_NOT_KEPT");
        yield* settledCopies(quark, id);
        assert.lengthOf(yield* listed(quark), 0);
        yield* opened(quark, copy);
        assert.deepInclude(rowOf(quark, copy), { worktree: "present", settling: null });
        assert.strictEqual((yield* removed(quark, copy)).settling, "removes");
      }),
  );

  it.effect("one whose branch is gone is listed with what it holds, and removed", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
      const { id, membership } = yield* startedThread(quark, repository.id);
      const { copy, label } = yield* copyIn(quark, id);
      yield* write(copyFolder(quark, copy), { "new.txt": "new\n" });
      git(folderOf(quark, id, membership), "update-ref", "-d", `refs/heads/${label}`);
      yield* settledWorktrees(quark, id);
      assert.deepInclude(rowOf(quark, copy), { worktree: "present", settling: "pending" });
      const facts = yield* removed(quark, copy);
      assert.deepInclude(facts, { changed: 1, untracked: 1, settling: "keeps" });
    }),
  );

  it.effect("one its settle skipped as its subagent worked is listed, and goes at rest", () =>
    Effect.gen(function* () {
      const { quark, repository, turn } = yield* withRepository({}, { answer: () => "confirmed" });
      const { id, membership } = yield* startedThread(quark, repository.id);
      const { copy } = yield* copyIn(quark, id);
      const { agentKey } = yield* threadOf(quark, id);
      yield* quark.call(threadListService.settle, { threadId: id });
      // Listed from the settle on, before it has looked.
      assert.lengthOf(yield* listed(quark), 1);
      yield* turn(agentKey, true);
      yield* running(quark, agentKey, true);
      yield* TestClock.adjust(UNDO);
      yield* quark.call(threadsService.runSetup, { membershipId: membership.id });
      const { facts, membershipId } = yield* only(quark, copy);
      if (facts._tag !== "read") throw new Error("No worktree facts");
      const asked = { membershipId, revision: facts.revision };
      const working = yield* Effect.flip(quark.call(threadsService.removeKeptWorktree, asked));
      assert.strictEqual(working._tag, "AGENT_WORKING");
      yield* turn(agentKey, false);
      yield* running(quark, agentKey, false);
      yield* removed(quark, copy);
    }),
  );

  it.effect("what isn't it at its path is said, refused and left alone", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
      const { id } = yield* startedThread(quark, repository.id);
      const other = yield* copyIn(quark, id, "Other");
      const { copy } = yield* copyIn(quark, id);
      const folder = copyFolder(quark, copy);
      yield* settledCopies(quark, id);
      yield* opened(quark, copy);
      yield* opened(quark, other.copy);
      const { facts, membershipId } = yield* only(quark, copy);
      if (facts._tag !== "read") throw new Error("No worktree facts");
      const link = readFileSync(join(copyFolder(quark, other.copy), ".git"), "utf8");
      writeFileSync(join(folder, ".git"), link);
      const taken = yield* only(quark, copy);
      if (taken.facts._tag !== "unread") throw new Error("Read all the same");
      assert.strictEqual(taken.facts.failure.code, "FOLDER_TAKEN");
      const refused = yield* Effect.flip(
        quark.call(threadsService.removeKeptWorktree, { membershipId, revision: facts.revision }),
      );
      assert.strictEqual(refused._tag, "FOLDER_TAKEN");
      assert.strictEqual(readFileSync(join(folder, ".git"), "utf8"), link);
    }),
  );
});

describe("Deleting a thread whose subagents have copies", () => {
  it.effect("lists each, and files beside the worktrees, and takes all but the branches", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
      const { id } = yield* startedThread(quark, repository.id);
      const { copy, folder } = yield* copyIn(quark, id, "Row icons");
      yield* write(copyFolder(quark, copy), { "README.md": "changed\n", "new.txt": "new\n" });
      yield* write(folder, { "notes.txt": "beside\n" });
      const never = yield* planned(quark, id, "Never made");
      yield* quark.call(threadListService.delete, { threadIds: [id] });
      assert.deepStrictEqual(
        (quark.asked[0]?.input.rows ?? []).filter(({ label }) => label.startsWith("Subagent")),
        [
          {
            label: "Subagent · Row icons",
            value: `${repository.title}, code/row-icons: 1 changed, 1 untracked`,
            warn: true,
          },
          { label: "Subagent · Row icons", value: 'Its folder: "notes.txt"', warn: true },
        ],
      );
      assert.isFalse(existsSync(folder));
      assert.isFalse(existsSync(never.folder));
      assert.deepStrictEqual(
        inStore(quark, (db) => db.prepare("SELECT count(*) AS n FROM subagent_copies").get()),
        { n: 0 },
      );
      const clone = join(quark.dataDir, "c", repository.id);
      for (const { label } of [{ label: "code/row-icons" }, never])
        assert.include(git(clone, "branch", "--list"), label);
      assert.strictEqual(git(clone, "worktree", "list", "--porcelain").split("\n\n").length, 1);
    }),
  );

  it.effect("names those with something to lose first, and says how many more there are", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, { answer: () => "cancelled" });
      const { id } = yield* startedThread(quark, repository.id);
      const rows = () =>
        (quark.asked.at(-1)?.input.rows ?? []).filter(({ label }) => label.startsWith("Subagent"));
      for (let n = 0; n < 22; n += 1) yield* copyIn(quark, id, `One\n${n}`);
      const last = yield* copyIn(quark, id, "Last");
      yield* write(copyFolder(quark, last.copy), { "new.txt": "new\n" });
      yield* Effect.exit(quark.call(threadListService.delete, { threadIds: [id] }));
      assert.strictEqual(rows().length, 21);
      assert.deepInclude(rows()[0], { label: "Subagent · Last", warn: true });
      assert.deepInclude(rows()[1], { label: "Subagent · One 0" });
      assert.deepStrictEqual(rows()[20], { label: "Subagents", value: "3 more" });
      assert.isTrue(existsSync(copyFolder(quark, last.copy)));
    }),
  );

  it.effect.each([
    {
      what: "a copy's worktree changed",
      change: (quark: Code, _id: ThreadId, copy: string) =>
        write(copyFolder(quark, copy), { "README.md": "edited after\n" }),
    },
    {
      what: "a file came beside its worktrees",
      change: (quark: Code, _id: ThreadId, copy: string) =>
        write(join(quark.dataDir, "s", copy), { "late.txt": "late\n" }),
    },
    {
      what: "another subagent's copy was planned",
      change: (quark: Code, id: ThreadId) => Effect.orDie(planned(quark, id, "Another")),
    },
  ])("is refused when $what after the person was asked", ({ change }) =>
    Effect.gen(function* () {
      let changing: Effect.Effect<unknown> = Effect.void;
      const { quark, repository, deleted } = yield* withRepository(
        {},
        {
          answer: () =>
            Effect.as(
              Effect.suspend(() => changing),
              "confirmed",
            ),
        },
      );
      const { id } = yield* startedThread(quark, repository.id);
      const { copy } = yield* copyIn(quark, id);
      changing = Effect.orDie(change(quark, id, copy) as Effect.Effect<unknown, unknown>);
      const answered = yield* Effect.exit(
        quark.call(threadListService.delete, { threadIds: [id] }),
      );
      assert.include(String(answered), "THREAD_CHANGED");
      assert.isTrue(existsSync(copyFolder(quark, copy)));
      assert.deepStrictEqual(deleted, []);
    }),
  );

  it.effect("is refused while a copy is being made, and with several threads says each loss", () =>
    Effect.gen(function* () {
      const at = yield* Deferred.make<void>();
      const go = yield* Deferred.make<void>();
      let hold = false;
      const { quark, repository } = yield* withRepository(
        {},
        { answer: () => "confirmed" },
        {
          gitWaits: (args) =>
            hold && args[0] === "worktree" && args[1] === "add"
              ? Effect.andThen(Deferred.succeed(at, undefined), Deferred.await(go))
              : undefined,
        },
      );
      const { id } = yield* startedThread(quark, repository.id);
      const other = yield* startedThread(quark, repository.id, "Other");
      const plan = yield* planned(quark, id);
      hold = true;
      const ask = yield* Effect.forkChild(opened(quark, plan.copy));
      yield* Deferred.await(at);
      const refused = yield* Effect.flip(quark.call(threadListService.delete, { threadIds: [id] }));
      assert.strictEqual(refused._tag, "SETUP_RUNNING");
      hold = false;
      yield* Deferred.succeed(go, undefined);
      yield* Fiber.join(ask);
      yield* write(copyFolder(quark, plan.copy), { "new.txt": "new\n" });
      yield* quark.call(threadListService.delete, { threadIds: [id, other.id] });
      const [row] = quark.asked.at(-1)?.input.rows ?? [];
      assert.include(row?.value, "Subagent · Row icons: 1 untracked");
      assert.isTrue(row?.warn);
      assert.isFalse(existsSync(plan.folder));
    }),
  );
});
