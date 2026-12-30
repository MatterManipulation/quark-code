// What an agent outside a thread asks Code: its threads, one thread's state,
// and a new thread, which acts as the person and so waits for its allowed
// action. Calls go as an agent's, through the tools' own names.
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import Database from "better-sqlite3";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { statusLine, ThreadGluon } from "../../src/list/gluons.ts";
import { type ThreadDiff, threadListService } from "../../src/list/service.ts";
import { STORE_FILE } from "../../src/stored/store.ts";
import { threadsService } from "../../src/threads/service.ts";
import { write } from "../domain/testing.ts";
import {
  folderOf,
  libAdded,
  start,
  startedIn,
  startedThread,
  threadOf,
  withCode,
  withRepository,
} from "../threads-testing.ts";

describe("An agent's tools", () => {
  it.effect("list the threads not settled with their status, or the settled ones", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const working = yield* startedThread(quark, repository.id, "Fix the login");
      const scratch = yield* start(quark, null, "Notes");
      yield* quark.call(threadListService.settle, { threadId: scratch });
      const { engines, ...listed } = yield* quark.call(threadListService.listThreads, {});
      assert.isDefined(engines);
      assert.deepStrictEqual(listed, {
        threads: [
          {
            id: working.id,
            title: "Fix the login",
            place: "active",
            status: null,
            repositories: [repository.title],
          },
        ],
        repositories: [{ id: repository.id, title: repository.title }],
        next: null,
        more: 0,
      });
      const settled = yield* quark.call(threadListService.listThreads, { settled: true });
      assert.deepStrictEqual(
        settled.threads.map((each) => [each.id, each.place, each.repositories]),
        [[scratch, "settled", []]],
      );
    }),
  );

  it.effect("read a thread's worktrees, and a scratch thread's folder with no Git", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id, "Fix the login");
      const read = yield* quark.call(threadListService.readThread, { threadId: id });
      assert.deepStrictEqual(read, {
        title: "Fix the login",
        place: "active",
        status: null,
        problem: null,
        waitingFor: [],
        needed: null,
        devServers: { servers: [], looked: false },
        pullRequests: [],
        folder: join(quark.dataDir, "t", id),
        firstMessage: null,
        worktrees: [
          {
            membershipId: membership.id,
            repositoryId: repository.id,
            port: membership.worktree._tag === "present" ? membership.worktree.port : null,
            start: null,
            setupStep: null,
            setupCommand: "none",
            setupOutput: "",
            setupOutputTruncated: false,
            setupNotes: [],
            repository: repository.title,
            branch: "code/fix-the-login",
            path: folderOf(quark, id, membership),
            setup: "done",
            setupFailure: null,
          },
        ],
      });
      const scratch = yield* start(quark, null, "Notes");
      const notes = yield* quark.call(threadListService.readThread, { threadId: scratch });
      assert.deepStrictEqual(
        [notes.folder, notes.worktrees],
        [join(quark.dataDir, "t", scratch), []],
      );
    }),
  );

  it.effect("start a thread whose first message reaches its agent as the person's", () =>
    Effect.gen(function* () {
      const { quark, repository, told, sentTimes } = yield* withRepository();
      yield* quark.permit("start-threads", true);
      const started = yield* quark.agent.call(threadListService.startThread, {
        repositoryId: repository.id,
        message: "Fix the login",
      });
      const [id] = startedIn(started);
      if (id === undefined) throw new Error("the thread didn't start");
      yield* sentTimes(1);
      const { agentKey } = yield* threadOf(quark, id);
      assert.deepStrictEqual(
        told.map((each) => [each.key, each.text]),
        [[agentKey, "Fix the login"]],
      );
      // The same thread the window would have started: listed for the person.
      assert.isTrue((yield* quark.read(threadsService.threads)).some((thread) => thread.id === id));
    }),
  );
});

describe("An agent reading a thread's diff and messaging it", () => {
  it.effect("reads a file's changes past the first page of the thread's files", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id, "Many files");
      const files: Record<string, string> = {};
      for (let n = 0; n < 201; n += 1) files[`f${String(n).padStart(3, "0")}.txt`] = `line ${n}\n`;
      yield* write(folderOf(quark, id, membership), files);
      const last = yield* quark.call(threadListService.readThreadDiff, {
        threadId: id,
        repositoryId: repository.id,
        path: "f200.txt",
      });
      assert.include(last._tag === "file" ? last.diff : "", "+line 200");
    }),
  );

  it.effect(
    "reads each repository's changed files, one file's changes, and a scratch thread's lack of Git",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository();
        const { id, membership } = yield* startedThread(quark, repository.id, "Fix the login");
        yield* write(folderOf(quark, id, membership), { "README.md": "hello again\n" });
        const files = yield* quark.agent.call(threadListService.readThreadDiff, { threadId: id });
        assert.strictEqual(files._tag, "files");
        if (files._tag !== "files") throw new Error("no files");
        const listed = files.repositories[0];
        assert.strictEqual(listed?.repositoryId, repository.id);
        assert.deepStrictEqual(
          listed?.files?.map(({ path, status, additions, deletions }) => ({
            path,
            status,
            additions,
            deletions,
          })),
          [{ path: "README.md", status: "modified", additions: 1, deletions: 1 }],
        );
        assert.isNotNull(listed?.comparison);
        assert.isNotEmpty(listed?.files?.[0]?.pair);
        const one = yield* quark.agent.call(threadListService.readThreadDiff, {
          threadId: id,
          repositoryId: repository.id,
          path: "README.md",
        });
        assert.strictEqual(one._tag, "file");
        assert.include(one._tag === "file" ? one.diff : "", "-hello\n+hello again");
        const scratch = yield* start(quark, null, "Notes");
        assert.deepStrictEqual(
          yield* quark.call(threadListService.readThreadDiff, { threadId: scratch }),
          { _tag: "noGit", folder: join(quark.dataDir, "t", scratch) },
        );
      }),
  );

  // Fails if a small file must be read on its own, one left out isn't null, or
  // the list's diff isn't what its path answers.
  it.effect("lists small files with their diff, as their paths answer, and leaves long ones", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({ "run.sh": "echo\n" });
      const { id, membership } = yield* startedThread(quark, repository.id, "Fix the login");
      const folder = folderOf(quark, id, membership);
      yield* write(folder, {
        "README.md": "hello again\n",
        "icon.bin": "\u0000\u0001",
        "long.txt": "line\n".repeat(81),
        "small.txt": "line\n".repeat(80),
      });
      chmodSync(join(folder, "run.sh"), 0o755);
      const read = yield* quark.agent.call(threadListService.readThreadDiff, { threadId: id });
      const files = (read._tag === "files" ? read.repositories[0]?.files : null) ?? [];
      const left = files.filter((file) => file.diff === null).map((file) => file.path);
      assert.deepStrictEqual(left, ["long.txt"]);
      assert.include(files.map((file) => file.path).join(), "README.md,icon.bin,long.txt");
      for (const file of files) {
        const one = yield* quark.agent.call(threadListService.readThreadDiff, {
          threadId: id,
          repositoryId: repository.id,
          path: file.path,
        });
        if (file.diff !== null)
          assert.strictEqual(file.diff, one._tag === "file" ? one.diff : null, file.path);
      }
    }),
  );

  // Fails if diffs pass their room, one too large ends the rest, or a second
  // repository has no room of its own.
  it.effect("gives diffs while they fit, in each repository", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id, "Two repositories");
      const { lib, membership: second } = yield* libAdded(quark, id);
      const wide = `${"w".repeat(100)}\n`.repeat(50);
      const files = { "a.txt": wide, "b.txt": wide, "c.txt": wide, "d.txt": "small\n" };
      yield* write(folderOf(quark, id, membership), files);
      yield* write(folderOf(quark, id, second), files);
      const given = (read: ThreadDiff) =>
        read._tag !== "files"
          ? []
          : read.repositories.map((each) =>
              each.files?.filter((file) => file.diff !== null).map((file) => file.path),
            );
      const both = yield* quark.call(threadListService.readThreadDiff, { threadId: id });
      assert.deepStrictEqual(given(both), [
        ["a.txt", "b.txt", "d.txt"],
        ["a.txt", "b.txt", "d.txt"],
      ]);
      const one = yield* quark.call(threadListService.readThreadDiff, {
        threadId: id,
        repositoryId: lib.id,
      });
      assert.deepStrictEqual(given(one), [["a.txt", "b.txt", "c.txt", "d.txt"]]);
    }),
  );

  it.effect(
    "reads a repository's changed files past one answer, after the last path read, to the last",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository();
        const { id, membership } = yield* startedThread(quark, repository.id, "Many files");
        const names = Array.from(
          { length: 205 },
          (_, at) => `folder-${"n".repeat(60)}/f${String(at).padStart(3, "0")}.txt`,
        );
        yield* write(
          folderOf(quark, id, membership),
          Object.fromEntries(names.map((name) => [name, "x\n"])),
        );
        const first = yield* quark.call(threadListService.readThreadDiff, { threadId: id });
        const page = first._tag === "files" ? first.repositories[0] : undefined;
        const read = [...(page?.files ?? []).map((file) => file.path)];
        assert.isAbove(page?.more ?? 0, 0);
        let more = page?.more ?? 0;
        while (more > 0) {
          const rest = yield* quark.call(threadListService.readThreadDiff, {
            threadId: id,
            repositoryId: repository.id,
            after: read.at(-1) ?? "",
          });
          const next = rest._tag === "files" ? rest.repositories[0] : undefined;
          read.push(...(next?.files ?? []).map((file) => file.path));
          assert.strictEqual(next?.more, names.length - read.length);
          more = next?.more ?? 0;
        }
        assert.deepStrictEqual(read, names);
      }),
  );

  // Fails if Code names the writer in its own text, or doesn't pass it on as
  // `from`: Matter names it to the person and the thread's agent.
  it.effect(
    "messages a thread's agent with the caller's words alone, its writer passed on, a settled thread too",
    () =>
      Effect.gen(function* () {
        const { quark, quarkTold } = yield* withCode({});
        const id = yield* start(quark, null, "Notes");
        const other = yield* start(quark, null, "Tests");
        yield* quark.permit("message-threads", true);
        const { agentKey } = yield* threadOf(quark, id);
        // An agent outside Matter, then another thread's agent (a quark's).
        yield* quark.agent.call(threadListService.sendToThread, {
          threadId: id,
          text: "The build is red on main.",
        });
        yield* quark
          .ownAgent((yield* threadOf(quark, other)).agentKey)
          .call(threadListService.sendToThread, { threadId: id, text: "Look at the tests." });
        const told = quarkTold.filter((each) => each.key === agentKey);
        assert.deepStrictEqual(
          told.map(({ text, from }) => [text, from?.kind, from?.name]),
          [
            ["The build is red on main.", "outside", "Test client"],
            // The runner names a quark's agent by its key.
            ["Look at the tests.", "quark", (yield* threadOf(quark, other)).agentKey],
          ],
        );
        // As the person's box does: it reaches the agent, and the thread stays settled.
        yield* quark.call(threadListService.settle, { threadId: id });
        assert.deepStrictEqual(
          yield* quark.agent.call(threadListService.sendToThread, { threadId: id, text: "Again" }),
          { place: "settled" },
        );
        assert.strictEqual(quarkTold.filter((each) => each.key === agentKey).at(-1)?.text, "Again");
        assert.strictEqual((yield* threadOf(quark, id)).place._tag, "settled");
      }),
  );
});

describe("A message to a thread settled meanwhile", () => {
  it.effect("reaches the agent, and says the thread is settled, as the person's box would", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let armed = false;
      const { quark, quarkTold } = yield* withCode(
        {},
        {
          openWaits: () =>
            armed
              ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release))
              : undefined,
        },
      );
      const id = yield* start(quark, null, "Notes");
      const before = quarkTold.length;
      armed = true;
      yield* quark.permit("message-threads", true);
      const sending = yield* Effect.forkChild(
        quark.call(threadListService.sendToThread, { threadId: id, text: "Hi" }),
      );
      yield* Deferred.await(reached);
      armed = false;
      // Settled by a way that doesn't wait for the thread's lane.
      const db = new Database(join(quark.dataDir, STORE_FILE));
      try {
        db.prepare(
          "UPDATE threads SET place = 'settled', settled_at = 1, settled_reason = 'byHand' WHERE id = ?",
        ).run(id);
      } finally {
        db.close();
      }
      yield* Deferred.succeed(release, undefined);
      assert.deepStrictEqual(yield* Fiber.join(sending), { place: "settled" });
      assert.strictEqual(
        quarkTold
          .slice(before)
          .map((each) => each.text)
          .join(),
        "Hi",
      );
    }),
  );
});

describe("A thread held as a gluon", () => {
  it.effect("is found, and described by its title and its row's status, or gone", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const id = yield* start(quark, null, "Fix the login");
      const found = yield* quark.call(ThreadGluon.find, { limit: 10 });
      assert.deepStrictEqual(found, { items: [{ id, title: "Fix the login" }], more: false });
      const byQuery = yield* quark.call(ThreadGluon.find, { query: "login", limit: 10 });
      assert.deepStrictEqual(byQuery.items, [{ id, title: "Fix the login" }]);
      assert.deepStrictEqual(yield* quark.call(ThreadGluon.describe, { id }), {
        title: "Fix the login",
      });
      yield* quark.call(threadListService.settle, { threadId: id });
      assert.deepStrictEqual(yield* quark.call(ThreadGluon.describe, { id }), {
        title: "Fix the login",
        status: "Settled",
      });
      assert.deepStrictEqual(yield* quark.call(ThreadGluon.describe, { id: "t00000000000" }), {
        gone: true,
      });
    }),
  );

  it("cuts only where it works to fit a status, so its state stays whole", () => {
    const where = ["a", "b", "c"].map((letter) => letter.repeat(80)).join(", ");
    const line = statusLine(where, "Working");
    assert.strictEqual([...line].length, 200);
    assert.isTrue(line.endsWith("… · Working"));
    assert.strictEqual(statusLine("particles", "Done"), "particles · Done");
    assert.strictEqual(statusLine("", "Done"), "Done");
    assert.strictEqual(statusLine("particles", null), "particles");
  });

  it.effect("says where it works before its state, so two threads of one name tell apart", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id } = yield* startedThread(quark, repository.id, "Fix the login");
      assert.deepStrictEqual(yield* quark.call(ThreadGluon.describe, { id }), {
        title: "Fix the login",
        status: repository.title,
      });
      yield* quark.call(threadListService.settle, { threadId: id });
      assert.deepStrictEqual(yield* quark.call(ThreadGluon.describe, { id }), {
        title: "Fix the login",
        status: `${repository.title} · Settled`,
      });
    }),
  );
});
