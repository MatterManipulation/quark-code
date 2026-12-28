// Deleting a thread: the person is asked with what goes as Git says it is
// then, the yes is bound to exactly that, and on it the agent, the worktrees,
// the checkpoints, the folder and the rows go, the branch staying; a delete
// cut short leaves a thread that deletes cleanly again.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { drawerService } from "../../src/around/drawer-service.ts";
import {
  SETTLE_UNDO_MS,
  type ThreadsNotDeleted,
  threadListService,
} from "../../src/list/service.ts";
import { reviewService } from "../../src/review/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import { threadsService } from "../../src/threads/service.ts";
import { write } from "../domain/testing.ts";
import {
  type Code,
  cloned,
  commit,
  folderOf,
  forksOf,
  git,
  inStore,
  membershipOf,
  originRepo,
  setupEnded,
  start,
  startedThread,
  threadOf,
  withRepository,
} from "../threads-testing.ts";

/** A checkpoint ref of the thread's, as the review lane writes them. */
const checkpoint = (clone: string, id: ThreadId, n: number) =>
  git(clone, "update-ref", `refs/code/checkpoints/${id}/${n}`, "HEAD");

const listed = (quark: Code, id: ThreadId) =>
  Effect.map(quark.read(threadsService.threads), (threads) =>
    threads.some((each) => each.id === id),
  );

describe("Deleting a thread", () => {
  it.effect("says its terminal stays open in Terminal, and lets go of it", () =>
    Effect.gen(function* () {
      const opened: string[] = [];
      const { quark, repository } = yield* withRepository(
        {},
        { answer: () => "confirmed" },
        {
          terminal: {
            availability: Stream.make("connected"),
            open: ({ cwd }) =>
              Effect.sync(() => {
                opened.push(cwd);
                return { id: "term1" };
              }),
          },
          gluons: {
            terminal: { title: "Terminal", kinds: { terminal: () => ({ title: "Code" }) } },
          },
        },
      );
      const { id } = yield* startedThread(quark, repository.id, "With a terminal");
      yield* quark.call(drawerService.showTerminal, { threadId: id });
      yield* quark.call(threadListService.delete, { threadIds: [id] });
      assert.deepInclude(quark.asked[0]?.input.rows ?? [], {
        label: "Terminal",
        value: "Stays open in Terminal",
      });
      // The row went with the thread: the drawers' copy follows.
      yield* quark.until(drawerService.drawers, (drawers) => drawers[id] === undefined);
      assert.lengthOf(opened, 1);
    }),
  );

  it.effect("asks with Git's counts now, then takes everything but the branch", () =>
    Effect.gen(function* () {
      const { quark, repository, turn } = yield* withRepository({}, { answer: () => "confirmed" });
      const { id, membership } = yield* startedThread(quark, repository.id, "Gone soon");
      const { agentKey } = yield* threadOf(quark, id);
      const clone = join(quark.dataDir, "c", repository.id);
      const worktree = folderOf(quark, id, membership);
      // Two turns, each ending in a point.
      for (const [n, file] of [
        [1, "first.txt"],
        [2, "second.txt"],
      ] as const) {
        yield* turn(agentKey, true);
        yield* quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= n * 2 - 1);
        yield* commit(worktree, { [file]: "the agent's\n" });
        yield* turn(agentKey, false);
        yield* quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= n * 2);
      }
      assert.strictEqual(
        git(clone, "for-each-ref", "--format=%(refname)", `refs/code/checkpoints/${id}/`).split(
          "\n",
        ).length,
        2,
      );
      yield* write(worktree, {
        "README.md": "changed\n",
        "a.txt": "new\n",
        "b.txt": "new\n",
      });
      yield* quark.call(threadListService.delete, { threadIds: [id] });
      assert.deepStrictEqual(quark.asked[0]?.input.rows, [
        { label: repository.title, value: "code/gone-soon: 1 changed, 2 untracked", warn: true },
        { label: "Checkpoints", value: "2 checkpoints" },
      ]);
      assert.isFalse(yield* listed(quark, id));
      assert.deepStrictEqual(
        inStore(quark, (db) => db.prepare("SELECT count(*) AS n FROM thread_repositories").get()),
        { n: 0 },
      );
      assert.isFalse(existsSync(join(quark.dataDir, "t", id)));
      assert.strictEqual(git(clone, "for-each-ref", `refs/code/checkpoints/${id}/`), "");
      assert.include(quark.agents.deleted, agentKey);
      assert.include(git(clone, "branch", "--list"), "code/gone-soon");
      assert.strictEqual(git(clone, "worktree", "list", "--porcelain").split("\n\n").length, 1);
    }),
  );

  it.effect("is refused when a repository joined the thread after the person was asked", () =>
    Effect.gen(function* () {
      let joining: Effect.Effect<void> = Effect.void;
      const { quark, repository } = yield* withRepository(
        {},
        // A repository is added, and worked in, while the person reads the card.
        {
          answer: () =>
            Effect.as(
              Effect.suspend(() => joining),
              "confirmed",
            ),
        },
      );
      const { id } = yield* startedThread(quark, repository.id);
      const lib = yield* cloned(quark, yield* originRepo({ "LIB.md": "lib\n" }));
      let added = "";
      joining = Effect.gen(function* () {
        const membership = yield* quark.call(threadsService.addRepository, {
          threadId: id,
          repositoryId: lib.id,
        });
        yield* setupEnded(quark, id, membership.id);
        added = folderOf(quark, id, membership);
        yield* write(added, { "mine.txt": "unshown\n" });
      }).pipe(Effect.orDie);
      const answered = yield* Effect.exit(
        quark.call(threadListService.delete, { threadIds: [id] }),
      );
      // What the card never showed is still there, and the delete says why it stopped.
      assert.isTrue(existsSync(join(added, "mine.txt")));
      assert.include(String(answered), "THREAD_CHANGED");
      assert.isTrue(yield* listed(quark, id));
      assert.deepStrictEqual(quark.agents.deleted, []);
    }),
  );

  it.effect("is refused when a missing worktree was made again while the card waited (A)", () =>
    Effect.gen(function* () {
      let reopening: Effect.Effect<void> = Effect.void;
      const { quark, repository } = yield* withRepository(
        {},
        // The thread is shown while the person reads the card: its missing
        // worktree is made again, and the person writes in it.
        {
          answer: () =>
            Effect.as(
              Effect.suspend(() => reopening),
              "confirmed",
            ),
        },
      );
      const { id, membership } = yield* startedThread(quark, repository.id);
      const folder = folderOf(quark, id, membership);
      rmSync(folder, { recursive: true, force: true });
      reopening = Effect.gen(function* () {
        yield* quark.call(threadsService.open, { threadId: id });
        yield* setupEnded(quark, id, membership.id);
        yield* write(folder, { "mine.txt": "unshown\n" });
      }).pipe(Effect.orDie);
      const answered = yield* Effect.exit(
        quark.call(threadListService.delete, { threadIds: [id] }),
      );
      assert.isTrue(existsSync(join(folder, "mine.txt")));
      assert.include(String(answered), "THREAD_CHANGED");
      assert.isTrue(yield* listed(quark, id));
      assert.deepStrictEqual(quark.agents.deleted, []);
    }),
  );

  it.effect("is not overtaken by an Edit from here answered while it deletes (C)", () =>
    Effect.gen(function* () {
      const editYes = yield* Deferred.make<void>();
      const editAsked = yield* Deferred.make<void>();
      const reached = yield* Deferred.make<void>();
      const removing = yield* Deferred.make<void>();
      let holding = false;
      const { quark, repository, turn } = yield* withRepository(
        {},
        {
          // The Edit's card waits for the test; the Delete's is answered at once.
          answer: (asked) =>
            asked.title.startsWith("Continue ")
              ? Effect.andThen(
                  Deferred.succeed(editAsked, undefined),
                  Deferred.await(editYes),
                ).pipe(Effect.as("confirmed" as const))
              : "confirmed",
        },
        {
          // The Delete is held as it removes the worktree, after its read in the lane.
          gitWaits: (args) =>
            holding && args[0] === "worktree" && args[1] === "remove"
              ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(removing))
              : undefined,
        },
      );
      const { id } = yield* startedThread(quark, repository.id);
      const { agentKey } = yield* threadOf(quark, id);
      yield* turn(agentKey, true);
      yield* quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= 1);
      yield* turn(agentKey, false);
      yield* quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= 2);
      const editing = yield* Effect.forkChild(
        Effect.exit(quark.call(reviewService.editFrom, { threadId: id, point: 1, files: false })),
      );
      yield* Deferred.await(editAsked);
      holding = true;
      const deleting = yield* Effect.forkChild(
        quark.call(threadListService.delete, { threadIds: [id] }),
      );
      yield* Deferred.await(reached);
      yield* Deferred.succeed(editYes, undefined);
      yield* Deferred.succeed(removing, undefined);
      yield* Fiber.join(deleting);
      const edited = yield* Fiber.join(editing);
      // The Edit waited for the Delete, then found no thread: no agent of the
      // deleted thread is left, none being made after its read.
      assert.include(String(edited), "THREAD_NOT_FOUND");
      assert.deepStrictEqual(forksOf(quark), []);
      assert.isFalse(yield* listed(quark, id));
    }),
  );

  it.effect("is refused when a worktree was made after the person was asked", () =>
    Effect.gen(function* () {
      const making = yield* Deferred.make<void>();
      let finishing: Effect.Effect<void> = Effect.void;
      const { quark, repository } = yield* withRepository(
        {},
        // The worktree, held as the card opens, is made while the person reads it.
        {
          answer: () =>
            Effect.as(
              Effect.suspend(() => finishing),
              "confirmed",
            ),
        },
        {
          gitWaits: (args) =>
            args[0] === "worktree" && args[1] === "add" ? Deferred.await(making) : undefined,
        },
      );
      const id = yield* start(quark, repository.id);
      const membership = yield* membershipOf(quark, id);
      finishing = Effect.gen(function* () {
        yield* Deferred.succeed(making, undefined);
        yield* setupEnded(quark, id, membership.id);
        yield* write(folderOf(quark, id, membership), { "mine.txt": "unshown\n" });
      });
      const answered = yield* Effect.exit(
        quark.call(threadListService.delete, { threadIds: [id] }),
      );
      assert.isTrue(existsSync(join(folderOf(quark, id, membership), "mine.txt")));
      assert.include(String(answered), "THREAD_CHANGED");
      assert.deepStrictEqual(quark.agents.deleted, []);
    }),
  );

  it.effect("is refused when a worktree moved to another branch, and shows that branch next", () =>
    Effect.gen(function* () {
      let worktree = "";
      let moving = true;
      const { quark, repository } = yield* withRepository(
        {},
        {
          // The agent moves the worktree to a branch of its own while the person reads.
          answer: () =>
            Effect.sync(() => {
              if (moving) git(worktree, "switch", "--quiet", "-c", "someone-else");
              moving = false;
              return "confirmed" as const;
            }),
        },
      );
      const { id, membership } = yield* startedThread(quark, repository.id, "Moved");
      worktree = folderOf(quark, id, membership);
      const answered = yield* Effect.exit(
        quark.call(threadListService.delete, { threadIds: [id] }),
      );
      assert.isTrue(existsSync(worktree));
      assert.include(String(answered), "THREAD_CHANGED");
      assert.deepStrictEqual(quark.agents.deleted, []);
      // Asked again, the card names the branch Git says it is on.
      yield* quark.call(threadListService.delete, { threadIds: [id] });
      assert.deepStrictEqual(quark.asked[1]?.input.rows, [
        { label: repository.title, value: "someone-else: Nothing uncommitted" },
      ]);
      assert.isFalse(existsSync(worktree));
    }),
  );

  it.effect("the card says what commits no branch holds, with a warning", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        {},
        { answer: () => Effect.succeed("confirmed" as const) },
      );
      const { id, membership } = yield* startedThread(quark, repository.id, "Detached");
      const worktree = folderOf(quark, id, membership);
      git(worktree, "switch", "--quiet", "--detach");
      git(worktree, "commit", "--quiet", "--allow-empty", "-m", "work");
      yield* quark.call(threadListService.delete, { threadIds: [id] });
      assert.deepStrictEqual(quark.asked[0]?.input.rows, [
        { label: repository.title, value: "No branch: 1 commit on no branch", warn: true },
      ]);
    }),
  );

  it.effect("is refused when a worktree changed after the person was asked", () =>
    Effect.gen(function* () {
      let worktree = "";
      const { quark, repository } = yield* withRepository(
        {},
        {
          // The agent writes while the person reads the card.
          answer: () => Effect.as(write(worktree, { "late.txt": "late\n" }), "confirmed"),
        },
      );
      const { id, membership } = yield* startedThread(quark, repository.id);
      worktree = folderOf(quark, id, membership);
      const refused = yield* Effect.flip(quark.call(threadListService.delete, { threadIds: [id] }));
      assert.strictEqual(refused._tag, "THREAD_CHANGED");
      assert.isTrue(yield* listed(quark, id));
      assert.isTrue(existsSync(join(worktree, "late.txt")));
      assert.deepStrictEqual(quark.agents.deleted, []);
    }),
  );

  it.effect("cut short after its agent and worktrees went, deletes cleanly the next time", () =>
    Effect.gen(function* () {
      let refsFail = false;
      const { quark, repository } = yield* withRepository(
        {},
        { answer: () => "confirmed" },
        {
          gitFails: (args) =>
            refsFail && args[0] === "update-ref" ? "fatal: cannot lock ref" : undefined,
        },
      );
      const { id, membership } = yield* startedThread(quark, repository.id);
      const clone = join(quark.dataDir, "c", repository.id);
      checkpoint(clone, id, 1);
      refsFail = true;
      yield* Effect.flip(quark.call(threadListService.delete, { threadIds: [id] }));
      // What went is gone, and the thread is still there to delete.
      assert.isFalse(existsSync(folderOf(quark, id, membership)));
      assert.lengthOf(quark.agents.deleted, 1);
      assert.isTrue(yield* listed(quark, id));
      refsFail = false;
      yield* quark.call(threadListService.delete, { threadIds: [id] });
      assert.isFalse(yield* listed(quark, id));
      assert.strictEqual(git(clone, "for-each-ref", `refs/code/checkpoints/${id}/`), "");
    }),
  );

  it.effect("of a scratch thread is refused when a file in its folder changed on the card", () =>
    Effect.gen(function* () {
      let folder = "";
      const { quark } = yield* withRepository(
        {},
        {
          // The person edits their notes while the card waits.
          answer: () => Effect.as(write(folder, { "notes.md": "edited\n" }), "confirmed"),
        },
      );
      const id = yield* start(quark, null, "Notes");
      folder = join(quark.dataDir, "t", id);
      yield* write(folder, { "notes.md": "mine\n" });
      const answered = yield* Effect.exit(
        quark.call(threadListService.delete, { threadIds: [id] }),
      );
      assert.strictEqual(readFileSync(join(folder, "notes.md"), "utf8"), "edited\n");
      assert.include(String(answered), "THREAD_CHANGED");
      assert.deepStrictEqual(quark.agents.deleted, []);
    }),
  );

  it.effect(
    "names a removed worktree made again by hand, and refuses when it changed on the card",
    () =>
      Effect.gen(function* () {
        let mine = "";
        const { quark, repository } = yield* withRepository(
          {},
          { answer: () => Effect.as(write(mine, { "mine.txt": "more\n" }), "confirmed") },
        );
        const { id, membership } = yield* startedThread(quark, repository.id, "Come back");
        const worktree = folderOf(quark, id, membership);
        yield* quark.call(threadListService.settle, { threadId: id });
        yield* TestClock.adjust(`${SETTLE_UNDO_MS} millis`);
        yield* quark.until(
          threadsService.threads,
          (threads) =>
            threads.find((each) => each.id === id)?.repositories[0]?.worktree._tag === "removed",
        );
        git(join(quark.dataDir, "c", repository.id), "worktree", "add", worktree, "code/come-back");
        yield* write(worktree, { "mine.txt": "mine\n" });
        mine = worktree;
        const answered = yield* Effect.exit(
          quark.call(threadListService.delete, { threadIds: [id] }),
        );
        assert.strictEqual(readFileSync(join(worktree, "mine.txt"), "utf8"), "more\n");
        assert.include(String(answered), "THREAD_CHANGED");
        assert.deepStrictEqual(quark.agents.deleted, []);
        assert.include(JSON.stringify(quark.asked[0]?.input.rows), `${repository.title}/mine.txt`);
      }),
  );

  it.effect("of a scratch thread takes its folder and everything in it", () =>
    Effect.gen(function* () {
      const { quark } = yield* withRepository({}, { answer: () => "confirmed" });
      yield* quark.permit("start-threads", true);
      const [started] = yield* quark.call(threadListService.startThread, {
        repositoryId: null,
        message: "Notes",
      });
      const id = started?._tag === "started" ? started.threadId : undefined;
      if (id === undefined) throw new Error("the thread didn't start");
      yield* write(join(quark.dataDir, "t", id), { "notes.md": "mine\n" });
      yield* quark.call(threadListService.delete, { threadIds: [id] });
      assert.deepStrictEqual(quark.asked[0]?.input.rows, [
        { label: "Its folder", value: '"notes.md"', warn: true },
      ]);
      assert.isFalse(existsSync(join(quark.dataDir, "t", id)));
      assert.isFalse(yield* listed(quark, id));
      assert.lengthOf(quark.agents.deleted, 1);
    }),
  );
  it.effect("is refused while its agent works, before asking, and nothing goes", () =>
    Effect.gen(function* () {
      const { quark, turn } = yield* withRepository({}, { answer: () => "confirmed" });
      const id = yield* start(quark, null, "Notes");
      const folder = join(quark.dataDir, "t", id);
      yield* write(folder, { "notes.md": "mine\n" });
      const { agentKey } = yield* threadOf(quark, id);
      yield* turn(agentKey, true);
      yield* quark.until(threadsService.agents, (agents) => {
        const agent = agents[agentKey];
        return agent?._tag === "open" && agent.running;
      });
      const refused = yield* Effect.flip(quark.call(threadListService.delete, { threadIds: [id] }));
      assert.strictEqual(refused._tag, "AGENT_WORKING");
      assert.lengthOf(quark.asked, 0);
      assert.deepStrictEqual(quark.agents.deleted, []);
      assert.isTrue(existsSync(join(folder, "notes.md")));
      assert.isTrue(yield* listed(quark, id));
    }),
  );

  it.effect("is refused when a turn starts while the card waits, and nothing goes", () =>
    Effect.gen(function* () {
      // A turn of the thread's agent begins while the person reads the card.
      let begins: Effect.Effect<unknown> = Effect.void;
      const { quark, turn } = yield* withRepository(
        {},
        {
          answer: () =>
            Effect.as(
              Effect.suspend(() => begins),
              "confirmed" as const,
            ),
        },
      );
      const id = yield* start(quark, null, "Notes");
      const folder = join(quark.dataDir, "t", id);
      yield* write(folder, { "notes.md": "mine\n" });
      const { agentKey } = yield* threadOf(quark, id);
      begins = Effect.orDie(
        Effect.andThen(
          turn(agentKey, true),
          quark.until(threadsService.agents, (agents) => {
            const agent = agents[agentKey];
            return agent?._tag === "open" && agent.running;
          }),
        ),
      );
      const refused = yield* Effect.flip(quark.call(threadListService.delete, { threadIds: [id] }));
      assert.strictEqual(refused._tag, "AGENT_WORKING");
      assert.lengthOf(quark.asked, 1);
      assert.deepStrictEqual(quark.agents.deleted, []);
      assert.isTrue(existsSync(join(folder, "notes.md")));
      assert.isTrue(yield* listed(quark, id));
    }),
  );

  // Permissions don't hold back root, nor exist as such on Windows.
  const asPlainUser = process.platform !== "win32" && process.getuid?.() !== 0;

  it.effect.skipIf(!asPlainUser)(
    "is refused when a folder in the thread's can't be listed, and nothing goes",
    () =>
      Effect.gen(function* () {
        const { quark } = yield* withRepository({}, { answer: () => "confirmed" });
        const id = yield* start(quark, null, "Notes");
        const locked = join(quark.dataDir, "t", id, "locked");
        yield* write(locked, { "inside.md": "unread\n" });
        // Anyone can go into it; no one can list it.
        chmodSync(locked, 0o111);
        const refused = yield* Effect.flip(
          quark.call(threadListService.delete, { threadIds: [id] }),
        ).pipe(Effect.ensuring(Effect.sync(() => chmodSync(locked, 0o755))));
        assert.strictEqual(refused._tag, "STORE_FAILED");
        assert.lengthOf(quark.asked, 0);
        assert.deepStrictEqual(quark.agents.deleted, []);
        assert.isTrue(existsSync(join(locked, "inside.md")));
        assert.isTrue(yield* listed(quark, id));
      }),
  );

  it.effect.skipIf(process.platform === "win32")(
    "names a FIFO in the thread's folder without reading it, and takes it",
    () =>
      Effect.gen(function* () {
        const { quark } = yield* withRepository({}, { answer: () => "confirmed" });
        const id = yield* start(quark, null, "Notes");
        const folder = join(quark.dataDir, "t", id);
        mkdirSync(folder, { recursive: true });
        // Reading a FIFO waits for a writer that never comes.
        execFileSync("mkfifo", [join(folder, "pipe")]);
        yield* quark.call(threadListService.delete, { threadIds: [id] });
        assert.deepStrictEqual(quark.asked[0]?.input.rows, [
          { label: "Its folder", value: '"pipe"', warn: true },
        ]);
        assert.isFalse(existsSync(folder));
        assert.lengthOf(quark.agents.deleted, 1);
      }),
  );
});

describe("Deleting several threads", () => {
  it.effect(
    "asks once, a row each, deletes those still as shown and names the one that changed",
    () =>
      Effect.gen(function* () {
        let changing: Effect.Effect<void> = Effect.void;
        const { quark, repository } = yield* withRepository(
          {},
          {
            answer: () =>
              Effect.as(
                Effect.suspend(() => changing),
                "confirmed",
              ),
          },
        );
        const kept = yield* startedThread(quark, repository.id, "Kept on");
        const gone = yield* startedThread(quark, repository.id, "Gone soon");
        const scratch = yield* start(quark, null, "Notes");
        const keptTitle = (yield* threadOf(quark, kept.id)).title;
        const goneTitle = (yield* threadOf(quark, gone.id)).title;
        // While the person reads the card, the first thread's worktree gets new work.
        changing = write(folderOf(quark, kept.id, kept.membership), { "late.txt": "unshown\n" });
        const answered = yield* Effect.flip(
          quark.call(threadListService.delete, { threadIds: [kept.id, gone.id, scratch] }),
        );
        assert.lengthOf(quark.asked, 1);
        assert.strictEqual(quark.asked[0]?.input.title, "Delete 3 threads?");
        assert.deepStrictEqual(quark.asked[0]?.input.rows, [
          { label: keptTitle, value: `${repository.title}: Nothing uncommitted` },
          { label: goneTitle, value: `${repository.title}: Nothing uncommitted` },
          { label: "Notes", value: "No repository, an empty folder" },
        ]);
        assert.strictEqual(answered._tag, "THREADS_NOT_DELETED");
        assert.deepStrictEqual(
          (answered as ThreadsNotDeleted).left.map((each) => [each.threadId, each.code]),
          [[kept.id, "THREAD_CHANGED"]],
        );
        assert.isTrue(existsSync(join(folderOf(quark, kept.id, kept.membership), "late.txt")));
        assert.isTrue(yield* listed(quark, kept.id));
        assert.isFalse(yield* listed(quark, gone.id));
        assert.isFalse(yield* listed(quark, scratch));
        assert.lengthOf(quark.agents.deleted, 2);
      }),
  );

  it.effect("a no deletes none of them", () =>
    Effect.gen(function* () {
      const { quark } = yield* withRepository({}, { answer: () => "cancelled" });
      const a = yield* start(quark, null, "One");
      const b = yield* start(quark, null, "Two");
      const answered = yield* Effect.flip(
        quark.call(threadListService.delete, { threadIds: [a, b] }),
      );
      assert.strictEqual(answered._tag, "DECLINED");
      assert.lengthOf(quark.asked, 1);
      assert.isTrue(yield* listed(quark, a));
      assert.isTrue(yield* listed(quark, b));
      assert.deepStrictEqual(quark.agents.deleted, []);
    }),
  );
});
