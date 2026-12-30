// Threads as the window and Matter meet them: the first send's thread, its
// agent and its first message, several targets at once, its name, a
// repository added later, and its agent across restarts.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { AgentEngine, AgentEngineChoice } from "@matter/sdk";
import Database from "better-sqlite3";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { threadListService } from "../src/list/service.ts";
import { repositoriesService } from "../src/repositories/service.ts";
import type { RepositoryId } from "../src/stored/ids.ts";
import { STORE_FILE } from "../src/stored/store.ts";
import { threadsService } from "../src/threads/service.ts";
import { tempDir } from "./domain/testing.ts";
import { storedJson } from "./stored.ts";
import {
  cloned,
  commit,
  folderOf,
  git,
  inStore,
  libAdded,
  membershipOf,
  named,
  originRepo,
  portOf,
  settled,
  setupEnded,
  start,
  startedIn,
  startedThread,
  threadOf,
  withCode,
  withRepository,
} from "./threads-testing.ts";

describe("Starting a thread", () => {
  it.effect(
    "starts on several repositories at once: a worktree of each, one branch name, the message once all are made",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository({}, { generate: named("Fix login") });
        const other = yield* cloned(quark, yield* originRepo({ "api.txt": "api\n" }));
        const [id] = startedIn(
          yield* quark.call(threadsService.begin, {
            repositoryId: repository.id,
            message: { id: crypto.randomUUID(), text: "Fix login on both" },
            targets: [{ engine: "claude" }],
            more: [other.id, repository.id],
          }),
        );
        if (id === undefined) throw new Error("the thread didn't start");
        const started = yield* threadOf(quark, id);
        assert.deepStrictEqual(
          started.repositories.map((each) => each.repositoryId),
          [repository.id, other.id],
        );
        for (const membership of started.repositories) {
          const made = yield* setupEnded(quark, id, membership.id);
          if (made.worktree._tag !== "present") throw new Error("no worktree");
          assert.strictEqual(
            git(folderOf(quark, id, made), "branch", "--show-current"),
            "code/fix-login",
          );
        }
        yield* quark.until(threadsService.threads, (all) =>
          all.some((each) => each.id === id && each.held === null),
        );
        assert.lengthOf(
          quark.agents.messages.filter(
            (each) => each.kind === "quark" && each.key === started.agentKey,
          ),
          1,
        );
      }),
  );

  it.effect(
    "the first send makes the thread, its agent and its membership, then the worktree, then sends",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository({}, { generate: named("Fix login") });
        const message = "The login page throws when the password is empty. Fix it.";
        const id = yield* start(quark, repository.id, message);
        const thread = yield* threadOf(quark, id);
        const membership = yield* setupEnded(quark, id, (yield* membershipOf(quark, id)).id);
        if (membership.worktree._tag !== "present") throw new Error("no worktree");
        assert.deepStrictEqual(membership.setup, { _tag: "done", command: "none", notes: [] });
        // The agent works in the thread's own folder, its worktree inside it.
        const worktree = folderOf(quark, id, membership);
        assert.strictEqual(
          quark.agents.opened.find((agent) => agent.key === thread.agentKey)?.folder,
          join(quark.dataDir, "t", id),
        );
        assert.strictEqual(git(worktree, "branch", "--show-current"), "code/fix-login");
        assert.strictEqual(readFileSync(join(worktree, "README.md"), "utf8"), "hello\n");
        assert.strictEqual(membership.worktree.branch, "code/fix-login");
        assert.strictEqual(membership.worktree.base, git(worktree, "rev-parse", "HEAD"));
        // The message reached the agent once, and nothing is held any more.
        yield* quark.until(
          threadsService.threads,
          (threads) => threads.find((each) => each.id === id)?.held === null,
        );
        assert.deepStrictEqual(quark.agents.messages, [
          { kind: "quark", key: thread.agentKey, text: message, person: true },
        ]);
        assert.strictEqual((yield* threadOf(quark, id)).title, "Fix login");
        // Its agent is told the port once the worktree holds it.
        assert.include(
          quark.agents.opened.findLast((agent) => agent.key === thread.agentKey)?.instructions,
          `${worktree}, PORT ${membership.worktree.port}`,
        );
        // And how a server it starts ends, and that a detached one doesn't.
        assert.include(
          quark.agents.opened.findLast((agent) => agent.key === thread.agentKey)?.instructions,
          "One started with `&`, `nohup` or `setsid` keeps running after Matter quits",
        );
      }),
  );

  it.effect("a scratch thread's message goes at once, to an agent told it has no repository", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const id = yield* start(quark, null, "Sketch a plan");
      const thread = yield* threadOf(quark, id);
      assert.deepStrictEqual(thread.repositories, []);
      assert.isNull(thread.held);
      assert.deepStrictEqual(quark.agents.messages, [
        { kind: "quark", key: thread.agentKey, text: "Sketch a plan", person: true },
      ]);
      assert.isTrue(existsSync(join(quark.dataDir, "t", id)));
      const agent = quark.agents.opened.find((each) => each.key === thread.agentKey);
      // Matter opens its conversation there, before any window has drawn it.
      assert.deepStrictEqual(agent?.opens, { kind: "place", view: "thread", params: { id } });
      assert.include(agent?.instructions, "It has no Git repository");
      // Another agent's message, which Matter names, is the person's request in effect.
      assert.include(agent?.instructions, "a request from an agent working for the same person");
      assert.deepStrictEqual(yield* quark.read(threadsService.settingUp), {});
    }),
  );

  it.effect("the first message is written with the thread, and gone once it is delivered", () =>
    Effect.gen(function* () {
      const making = yield* Deferred.make<void>();
      const { quark, repository } = yield* withRepository(
        {},
        {},
        {
          gitWaits: (args) =>
            args[0] === "worktree" && args[1] === "add" ? Deferred.await(making) : undefined,
        },
      );
      const id = yield* start(quark, repository.id, "Wait for the worktree");
      const membership = yield* membershipOf(quark, id);
      // Held in Code's database before the worktree is there.
      assert.isFalse(existsSync(folderOf(quark, id, membership)));
      // Its agent is told of no folder nothing has made yet.
      const told = quark.agents.opened.find((agent) => agent.key === id)?.instructions;
      assert.include(told, "its worktree is being made");
      assert.notInclude(told, folderOf(quark, id, membership));
      const held = inStore(quark, (db) =>
        db.prepare("SELECT thread_id, message, failure FROM sends").all(),
      ) as { thread_id: string; message: string; failure: string | null }[];
      assert.deepStrictEqual(
        held.map((row) => [row.thread_id, JSON.parse(row.message).text, row.failure]),
        [[id, "Wait for the worktree", null]],
      );
      assert.deepStrictEqual(quark.agents.messages, []);
      yield* Deferred.succeed(making, undefined);
      yield* quark.until(
        threadsService.threads,
        (threads) => threads.find((each) => each.id === id)?.held === null,
      );
      assert.deepStrictEqual(
        quark.agents.messages.map((each) => each.text),
        ["Wait for the worktree"],
      );
      assert.deepStrictEqual(
        inStore(quark, (db) => db.prepare("SELECT * FROM sends").all()),
        [],
      );
    }),
  );

  it.effect("joins the fetch asked for while its message was written, from origin as it is", () =>
    Effect.gen(function* () {
      const fetching = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let fetches = 0;
      const { quark, repository, origin, sentTimes } = yield* withRepository(
        {},
        {},
        {
          gitWaits: (args) => {
            if (args[0] !== "fetch") return undefined;
            fetches += 1;
            return Effect.andThen(Deferred.succeed(fetching, undefined), Deferred.await(release));
          },
        },
      );
      const made = yield* quark.call(repositoriesService.create, { title: "Notes" });
      const ahead = (...ids: RepositoryId[]) => quark.call(repositoriesService.fetchAhead, { ids });
      // Cloned just now, made here, or no longer in Code: nothing to fetch.
      yield* ahead(repository.id, made.id, "rnothere0000" as RepositoryId);
      yield* TestClock.adjust("2 minutes");
      yield* commit(origin, { "later.txt": "later\n" });
      yield* ahead(repository.id);
      yield* Deferred.await(fetching);
      const id = yield* start(quark, repository.id);
      yield* Deferred.succeed(release, undefined);
      yield* sentTimes(1);
      const { folder } = yield* setupEnded(quark, id, (yield* membershipOf(quark, id)).id);
      assert.isTrue(existsSync(join(quark.dataDir, "t", id, folder, "later.txt")));
      assert.strictEqual(fetches, 1);
    }),
  );

  it.effect("in a repository not cloned yet is refused", () =>
    Effect.gen(function* () {
      const origin = yield* originRepo();
      const cloning = yield* Deferred.make<void>();
      const { quark } = yield* withCode(
        { permissions: { "start-threads": true } },
        { gitWaits: (args) => (args[0] === "clone" ? Deferred.await(cloning) : undefined) },
      );
      const repository = yield* quark.call(repositoriesService.clone, { source: origin });
      const refused = yield* Effect.flip(
        quark.call(threadListService.startThread, {
          repositoryId: repository.id,
          message: "Too soon",
        }),
      );
      assert.strictEqual(refused._tag, "REPOSITORY_NOT_CLONED");
      assert.deepStrictEqual(yield* quark.read(threadsService.threads), []);
      assert.deepStrictEqual(quark.agents.opened, []);
      yield* Deferred.succeed(cloning, undefined);
      yield* quark.until(repositoriesService.progress, (progress) => progress.length === 0);
    }),
  );
});

describe("A thread's first message", () => {
  it.effect("tried twice at once is sent once: the second finds it gone", () =>
    Effect.gen(function* () {
      const making = yield* Deferred.make<void>();
      const taken = yield* Deferred.make<void>();
      const { quark, repository, told, sentTimes } = yield* withRepository(
        {},
        // The agent stays with the first while the second is asked for.
        { permissions: { "start-threads": true }, onAgentMessage: () => Deferred.await(taken) },
        {
          gitWaits: (args) =>
            args[0] === "worktree" && args[1] === "add" ? Deferred.await(making) : undefined,
        },
      );
      const id = yield* start(quark, repository.id, "Only once");
      const written = (yield* threadOf(quark, id)).held?.message.id;
      assert.isString(written);
      const first = yield* Effect.forkChild(quark.call(threadsService.sendHeld, { threadId: id }));
      yield* sentTimes(1);
      // Asked again while the first is with the agent: it takes its turn after it.
      const second = yield* Effect.forkChild(
        Effect.exit(quark.call(threadsService.sendHeld, { threadId: id })),
      );
      yield* Deferred.succeed(taken, undefined);
      yield* Fiber.join(first);
      const again = yield* Fiber.join(second);
      assert.include(String(again), "NOTHING_TO_SEND");
      assert.deepStrictEqual(
        told.map((each) => each.id),
        [written],
      );
      assert.deepStrictEqual(quark.agents.messages, [
        { kind: "quark", key: id, text: "Only once", person: true },
      ]);
      assert.isNull((yield* threadOf(quark, id)).held);
      // Its worktree made after it went sends nothing more.
      yield* Deferred.succeed(making, undefined);
      yield* setupEnded(quark, id, (yield* membershipOf(quark, id)).id);
      assert.strictEqual(told.length, 1);
    }),
  );

  it.effect(
    "the agent had as Code was stopped is sent again when Code starts, by the same id",
    () =>
      Effect.gen(function* () {
        const reached = yield* Deferred.make<void>();
        let stopped = false;
        const { quark, told } = yield* withCode({
          permissions: { "start-threads": true },
          // The agent takes it, and Code is stopped before it writes that down.
          onAgentMessage: () =>
            stopped
              ? Effect.void
              : Effect.andThen(Deferred.succeed(reached, undefined), Effect.never),
        });
        const starting = yield* Effect.forkChild(
          quark.call(threadListService.startThread, {
            repositoryId: null,
            message: "Before the stop",
          }),
        );
        yield* Deferred.await(reached);
        yield* Fiber.interrupt(starting);
        stopped = true;
        yield* quark.restart;
        const [thread] = yield* quark.until(
          threadsService.threads,
          (threads) => threads.length === 1 && threads[0]?.held === null,
        );
        assert.strictEqual(thread?.title, "Before the stop");
        assert.strictEqual(told.length, 2);
        assert.isString(told[0]?.id);
        assert.strictEqual(told[1]?.id, told[0]?.id);
      }),
  );
});

describe("A thread being made", () => {
  it.effect("when a stop arrives is made whole: its folder, its agent and its rows", () =>
    Effect.gen(function* () {
      const opening = yield* Deferred.make<void>();
      const opened = yield* Deferred.make<void>();
      let holds = true;
      const { quark } = yield* withCode(
        { permissions: { "start-threads": true } },
        {
          openWaits: () => {
            if (!holds) return undefined;
            holds = false;
            return Effect.andThen(Deferred.succeed(opening, undefined), Deferred.await(opened));
          },
        },
      );
      const starting = yield* Effect.forkChild(
        quark.call(threadListService.startThread, {
          repositoryId: null,
          message: "Stopped mid-make",
        }),
      );
      yield* Deferred.await(opening);
      starting.interruptUnsafe();
      yield* Deferred.succeed(opened, undefined);
      yield* Fiber.await(starting);
      const [thread] = yield* quark.read(threadsService.threads);
      assert.strictEqual(thread?.title, "Stopped mid-make");
      assert.isTrue(existsSync(join(quark.dataDir, "t", thread?.id ?? "")));
      assert.deepStrictEqual(
        quark.agents.opened.map((agent) => agent.key),
        [thread?.agentKey],
      );
      // Its message is still its own, held for the next start or Send now.
      assert.strictEqual(thread?.held?.message.text, "Stopped mid-make");
    }),
  );
});

describe("Several targets at once", () => {
  it.effect(
    "each starts a thread of its own; one Matter refuses fails alone and leaves nothing",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository(
          {},
          { permissions: { "start-threads": true }, generate: named("Tidy") },
          { refused: new Set(["codex"]), models: { claude: ["opus", "haiku"] } },
        );
        const rows = yield* quark.call(threadListService.startThread, {
          repositoryId: repository.id,
          message: "Tidy up",
          targets: [
            { engine: "claude", model: "opus" },
            { engine: "codex" },
            { engine: "claude", model: "haiku" },
          ],
        });
        assert.deepStrictEqual(
          rows.map((row) => row._tag),
          ["started", "failed", "started"],
        );
        const failed = rows[1];
        assert.deepStrictEqual(failed?._tag === "failed" && failed.target, { engine: "codex" });
        assert.strictEqual(failed?._tag === "failed" && failed.failure.code, "AGENT_ENGINE_DOWN");
        const ids = startedIn(rows);
        // The refused one left no thread row and no folder.
        assert.deepStrictEqual(
          (yield* quark.read(threadsService.threads)).map((each) => each.id).sort(),
          [...ids].sort(),
        );
        assert.deepStrictEqual(readdirSync(join(quark.dataDir, "t")).sort(), [...ids].sort());
        assert.deepStrictEqual(
          quark.agents.opened.map((agent) => [agent.engine, agent.choices]),
          [
            ["claude", { model: "opus" }],
            ["claude", { model: "haiku" }],
          ],
        );
        const memberships = yield* Effect.forEach(ids, (id) =>
          Effect.flatMap(membershipOf(quark, id), (membership) =>
            setupEnded(quark, id, membership.id),
          ),
        );
        assert.deepStrictEqual(
          memberships
            .map((each) => (each.worktree._tag === "present" ? each.worktree.branch : ""))
            .sort(),
          ["code/tidy", "code/tidy-2"],
        );
        yield* quark.until(threadsService.threads, (threads) =>
          threads.every((each) => each.held === null),
        );
        assert.deepStrictEqual(
          quark.agents.messages.map((message) => message.text),
          ["Tidy up", "Tidy up"],
        );
      }),
  );
});

describe("A thread's name", () => {
  it.effect("removes inline code marks from a model's title", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        {},
        {
          generate: named("Add `total(items)`"),
        },
      );
      const { id } = yield* startedThread(quark, repository.id, "Add `total(items)`");
      assert.strictEqual((yield* threadOf(quark, id)).title, "Add total(items)");
    }),
  );
  it.effect("is asked for once a send, however many threads it starts", () =>
    Effect.gen(function* () {
      let asked = 0;
      const { quark, repository } = yield* withRepository(
        {},
        {
          permissions: { "start-threads": true },
          generate: () =>
            Effect.sync(() => {
              asked += 1;
              return { name: "Tidy" };
            }),
        },
      );
      const rows = yield* quark.call(threadListService.startThread, {
        repositoryId: repository.id,
        message: "Tidy up",
        targets: [{ engine: "claude" }, { engine: "codex" }],
      });
      const ids = startedIn(rows);
      assert.strictEqual(ids.length, 2);
      yield* Effect.forEach(ids, (id) =>
        Effect.flatMap(membershipOf(quark, id), (membership) =>
          setupEnded(quark, id, membership.id),
        ),
      );
      yield* quark.until(threadsService.threads, (threads) =>
        threads.every((each) => each.title === "Tidy"),
      );
      assert.strictEqual(asked, 1);
    }),
  );

  // Fails if the send waits for the model: the test's clock never moves.
  it.effect("the first message goes while no model has answered, on its own words", () =>
    Effect.gen(function* () {
      const { quark, repository, sentTimes } = yield* withRepository(
        {},
        { generate: () => Effect.never },
      );
      const { id, membership } = yield* startedThread(
        quark,
        repository.id,
        "Add dark mode to settings",
      );
      yield* sentTimes(1);
      assert.strictEqual(
        membership.worktree._tag === "present" && membership.worktree.branch,
        "code/add-dark-mode-to",
      );
      assert.strictEqual((yield* threadOf(quark, id)).title, "Add dark mode to settings");
    }),
  );

  // Fails if the branch's name is settled before the fetch ends.
  it.effect("a name that comes during a slow fetch is the branch's, in every repository", () =>
    Effect.gen(function* () {
      const [fetching, fetched] = [yield* Deferred.make<void>(), yield* Deferred.make<void>()];
      const { quark, repository } = yield* withRepository(
        {},
        { generate: () => Effect.as(Effect.sleep("2 seconds"), { name: "Dark mode" }) },
        {
          gitWaits: (args) =>
            args[0] === "fetch"
              ? Effect.andThen(Deferred.succeed(fetching, undefined), Deferred.await(fetched))
              : undefined,
        },
      );
      const other = yield* cloned(quark, yield* originRepo({ "api.txt": "api\n" }));
      // Past the minute a fetch stays fresh, so the start fetches again.
      yield* TestClock.adjust("61 seconds");
      const [id] = startedIn(
        yield* quark.call(threadsService.begin, {
          repositoryId: repository.id,
          message: { id: crypto.randomUUID(), text: "Add dark mode to settings" },
          targets: [{ engine: "claude" }],
          more: [other.id],
        }),
      );
      if (id === undefined) throw new Error("the thread didn't start");
      yield* Deferred.await(fetching);
      yield* TestClock.adjust("2 seconds");
      yield* quark.until(threadsService.threads, (all) =>
        all.some((each) => each.id === id && each.title === "Dark mode"),
      );
      yield* Deferred.succeed(fetched, undefined);
      for (const { id: membership } of (yield* threadOf(quark, id)).repositories) {
        const { worktree } = yield* setupEnded(quark, id, membership);
        assert.strictEqual(worktree._tag === "present" && worktree.branch, "code/dark-mode");
      }
    }),
  );

  /** A model that names a thread `name` twenty seconds after it is asked. */
  const late = (name: string, asked: { interrupted: boolean }) => () =>
    Effect.sleep("20 seconds").pipe(
      Effect.as({ name }),
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          asked.interrupted = true;
        }),
      ),
    );

  // Fails if a late name is dropped (the first message stays the title for
  // good) or reaches the branch, which is never renamed.
  it.effect("a name that comes late lands on the title, never on the branch", () =>
    Effect.gen(function* () {
      const asked = { interrupted: false };
      const { quark, repository } = yield* withRepository(
        {},
        { generate: late("Dark mode in settings", asked) },
      );
      const id = yield* start(quark, repository.id, "Add dark mode to settings");
      const membership = yield* membershipOf(quark, id);
      const made = yield* setupEnded(quark, id, membership.id);
      assert.strictEqual((yield* threadOf(quark, id)).title, "Add dark mode to settings");
      yield* TestClock.adjust("20 seconds");
      yield* quark.until(threadsService.threads, (all) =>
        all.some((each) => each.id === id && each.title === "Dark mode in settings"),
      );
      const now = yield* membershipOf(quark, id);
      assert.strictEqual(
        now.worktree._tag === "present" && now.worktree.branch,
        made.worktree._tag === "present" && made.worktree.branch,
      );
      assert.strictEqual(
        made.worktree._tag === "present" && made.worktree.branch,
        "code/add-dark-mode-to",
      );
      assert.strictEqual(
        git(folderOf(quark, id, now), "branch", "--show-current"),
        "code/add-dark-mode-to",
      );
    }),
  );

  // Fails if a rename reaches only Code's list: Matter's cards and stamps
  // name the agent from what Code last opened it with.
  it.effect(
    "the thread's agent takes its name from the title it has now, either way it got it",
    () =>
      Effect.gen(function* () {
        const asked = { interrupted: false };
        const { quark } = yield* withCode({ generate: late("Dark mode in settings", asked) });
        const id = yield* start(quark, null, "Add dark mode to settings");
        const nameOf = () => quark.agents.opened.findLast((agent) => agent.key === id)?.name;
        assert.strictEqual(nameOf(), "Add dark mode to settings");
        yield* TestClock.adjust("20 seconds");
        yield* quark.agents.until(() => nameOf() === "Dark mode in settings");
        yield* quark.call(threadListService.rename, { threadId: id, title: "Quarterly rainfall" });
        assert.strictEqual(nameOf(), "Quarterly rainfall");
      }),
  );

  // Fails if the late name compares by title text: a rename away and back
  // (or a keep of the same words) would lose to it.
  it.effect("any rename ends that thread's late name; a thread sharing the request keeps it", () =>
    Effect.gen(function* () {
      const asked = { interrupted: false };
      const { quark } = yield* withCode({ generate: late("Dark mode in settings", asked) });
      const rows = yield* quark.call(threadsService.begin, {
        repositoryId: null,
        message: { id: "box-1", text: "Add dark mode to settings" },
        targets: [{ engine: "claude" }, { engine: "codex" }],
      });
      const [renamed, other] = startedIn(rows);
      if (renamed === undefined || other === undefined) throw new Error("Two threads");
      yield* TestClock.adjust("5 seconds");
      yield* quark.call(threadListService.rename, { threadId: renamed, title: "Something else" });
      yield* quark.call(threadListService.rename, {
        threadId: renamed,
        title: "Add dark mode to settings",
      });
      yield* TestClock.adjust("15 seconds");
      yield* quark.until(threadsService.threads, (all) =>
        all.some((each) => each.id === other && each.title === "Dark mode in settings"),
      );
      assert.strictEqual((yield* threadOf(quark, renamed)).title, "Add dark mode to settings");
    }),
  );

  // Fails if the request outlives the thread, or its answer reaches anything.
  it.effect("a thread deleted before its name comes takes nothing, and its request ends", () =>
    Effect.gen(function* () {
      const asked = { interrupted: false };
      const { quark } = yield* withCode({
        generate: late("Dark mode in settings", asked),
        answer: () => "confirmed",
      });
      const id = yield* start(quark, null, "Add dark mode to settings");
      yield* TestClock.adjust("10 seconds");
      yield* quark.call(threadListService.delete, { threadIds: [id] });
      yield* TestClock.adjust("10 seconds");
      assert.isTrue(asked.interrupted);
      assert.deepStrictEqual(yield* quark.read(threadsService.threads), []);
    }),
  );

  it.effect("with no model to name it, is the message's first line and first four words", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(
        quark,
        repository.id,
        "Add dark mode to the settings page please.\nand more",
      );
      // Its closing full stop goes: a card asks "Delete <title>?".
      assert.strictEqual(
        (yield* threadOf(quark, id)).title,
        "Add dark mode to the settings page please",
      );
      assert.strictEqual(
        membership.worktree._tag === "present" && membership.worktree.branch,
        "code/add-dark-mode-to",
      );
      assert.deepStrictEqual(membership.setup?.notes, []);
    }),
  );

  it.effect("a branch already taken gets the next free one, and the setup says so", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, { generate: named("Tidy") });
      const first = yield* startedThread(quark, repository.id, "Tidy up");
      const second = yield* startedThread(quark, repository.id, "Tidy up");
      assert.deepStrictEqual(first.membership.setup?.notes, []);
      assert.deepStrictEqual(second.membership.setup?.notes, [
        { _tag: "branchTaken", wanted: "code/tidy", branch: "code/tidy-2" },
      ]);
      assert.strictEqual(
        git(folderOf(quark, second.id, second.membership), "branch", "--show-current"),
        "code/tidy-2",
      );
    }),
  );
});

describe("A worktree's folder", () => {
  it.effect(
    "is named after its repository, the next number where the thread has that name or something is at its path",
    () =>
      Effect.gen(function* () {
        // Two repositories titled alike, from two folders named bakery.
        const at = yield* tempDir;
        const sources = [join(at, "one", "bakery"), join(at, "two", "bakery")];
        for (const source of sources) {
          mkdirSync(source, { recursive: true });
          git(source, "init", "--quiet", "--initial-branch=main");
          yield* commit(source, { "README.md": "hello\n" }, "first");
        }
        const { quark } = yield* withCode();
        const [one, two] = [
          yield* cloned(quark, sources[0] ?? ""),
          yield* cloned(quark, sources[1] ?? ""),
        ];
        assert.deepStrictEqual([one.title, two.title], ["bakery", "bakery"]);
        const { id, membership } = yield* startedThread(quark, one.id, "Bake");
        assert.strictEqual(membership.folder, "bakery");
        assert.isTrue(existsSync(join(quark.dataDir, "t", id, "bakery", "README.md")));
        // The agent wrote something where the next name would go.
        writeFileSync(join(quark.dataDir, "t", id, "bakery-2"), "mine\n");
        const added = yield* quark.call(threadsService.addRepository, {
          threadId: id,
          repositoryId: two.id,
        });
        assert.strictEqual(added.folder, "bakery-3");
        yield* setupEnded(quark, id, added.id);
        const worktree = join(quark.dataDir, "t", id, "bakery-3");
        assert.isTrue(existsSync(join(worktree, "README.md")));
        assert.strictEqual(
          readFileSync(join(quark.dataDir, "t", id, "bakery-2"), "utf8"),
          "mine\n",
        );
        // What its agent is told names the folder so.
        const { agentKey } = yield* threadOf(quark, id);
        assert.include(
          quark.agents.opened.findLast((each) => each.key === agentKey)?.instructions,
          `${worktree}, PORT `,
        );
      }),
  );
});

describe("A repository added to a thread", () => {
  it.effect("is a scratch thread's first, made and told to its agent", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const id = yield* start(quark, null, "Think first");
      const added = yield* quark.call(threadsService.addRepository, {
        threadId: id,
        repositoryId: repository.id,
      });
      const membership = yield* setupEnded(quark, id, added.id);
      assert.strictEqual(membership.setup?._tag, "done");
      const worktree = folderOf(quark, id, added);
      assert.isTrue(existsSync(join(worktree, "README.md")));
      assert.strictEqual(git(worktree, "branch", "--show-current"), "code/think-first");
      // Its agent is told where the worktree is, once it is made and before its setup ends.
      const { agentKey } = yield* threadOf(quark, id);
      assert.include(
        quark.agents.opened.findLast((each) => each.key === agentKey)?.instructions,
        worktree,
      );
      // Its one message went when it started, and isn't sent again.
      assert.strictEqual(quark.agents.messages.length, 1);
    }),
  );

  it.effect("is a repository thread's second, with its own branch, worktree and port", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership: first } = yield* startedThread(quark, repository.id, "Use the lib");
      const { lib, membership: second } = yield* libAdded(quark, id);
      const worktree = folderOf(quark, id, second);
      assert.strictEqual(readFileSync(join(worktree, "LIB.md"), "utf8"), "lib\n");
      assert.strictEqual(git(worktree, "branch", "--show-current"), "code/use-the-lib");
      assert.notStrictEqual(portOf(second), portOf(first));
      const thread = yield* threadOf(quark, id);
      assert.deepStrictEqual(
        thread.repositories.map((each) => each.id),
        [first.id, second.id],
      );
      // The agent is told where both worktrees are, each with the port its
      // dev server is to be on.
      const told = quark.agents.opened.findLast((each) => each.key === thread.agentKey);
      assert.include(told?.instructions, `${worktree}, PORT ${portOf(second)}`);
      assert.include(told?.instructions, `${folderOf(quark, id, first)}, PORT ${portOf(first)}`);
      // What the port is for is said once, whatever they are.
      assert.lengthOf(told?.instructions?.split("start its dev server on that port") ?? [], 2);
      // The same repository twice is refused.
      for (const repositoryId of [repository.id, lib.id]) {
        const twice = yield* Effect.flip(
          quark.call(threadsService.addRepository, { threadId: id, repositoryId }),
        );
        assert.strictEqual(twice._tag, "REPOSITORY_IN_THREAD");
      }
      assert.strictEqual((yield* threadOf(quark, id)).repositories.length, 2);
    }),
  );
});

describe("The engines a thread can start on", () => {
  it.effect(
    "are the person's, as Matter lists and names them, each with the models it offers",
    () =>
      Effect.gen(function* () {
        const offered = (id: AgentEngine, name: string): AgentEngineChoice => ({
          id,
          name,
          fork: "anywhere",
          side: true,
          asksEveryTime: false,
          signIn: "none",
          account: "",
        });
        const { quark } = yield* withCode(
          { engines: [offered("claude", "Claude Code"), offered("pi", "Pi")] },
          { models: { claude: ["default", "opus"] } },
        );
        // The engine's own default is the engine chosen with no model.
        assert.deepStrictEqual(yield* quark.call(threadsService.engines), [
          { engine: "claude", name: "Claude Code", models: [{ value: "opus", name: "opus" }] },
          { engine: "pi", name: "Pi", models: [] },
        ]);
      }),
  );
});

describe("Code's database", () => {
  it.effect("with a row Code can't read fails its start with a coded failure, not a crash", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { membership } = yield* startedThread(quark, repository.id);
      assert.strictEqual(membership.setup?._tag, "done");
      yield* quark.stop;
      const db = new Database(join(quark.dataDir, STORE_FILE));
      try {
        db.prepare("UPDATE setups SET ended = ? WHERE thread_repository_id = ?").run(
          JSON.stringify({ ...membership.setup, obsolete: true }),
          membership.id,
        );
      } finally {
        db.close();
      }
      const failed = Cause.squash((yield* Effect.flip(Effect.sandbox(quark.restart))) as never);
      assert.deepInclude(failed, { _tag: "STORE_FAILED", reason: "unreadable" });
    }),
  );
});

describe("A thread's agent", () => {
  it.effect("each unsettled thread's is opened again after a restart, as Matter says it is", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const working = yield* start(quark, null, "Keep going");
      const done = yield* start(quark, null, "All done");
      // Each run follows its agents anew: what `agents` says after a start is this run's.
      yield* settled(quark, done);
      yield* quark.restart;
      const agents = yield* quark.until(
        threadsService.agents,
        (now) => now[working]?._tag === "open",
      );
      assert.deepStrictEqual(Object.keys(agents), [working]);
      const live = (yield* quark.read(threadsService.agents))[working];
      assert.deepStrictEqual(live?._tag === "open" && [live.running, live.standing], [false, null]);
    }),
  );

  it.effect("each row comes from Matter's one list of agents, with no journal read", () =>
    Effect.gen(function* () {
      const { quark, journals } = yield* withCode();
      const ids = [
        yield* start(quark, null, "One"),
        yield* start(quark, null, "Two"),
        yield* start(quark, null, "Three"),
      ];
      yield* quark.until(threadsService.threads, (threads) =>
        threads.every((each) => each.held === null),
      );
      const before = journals.length;
      yield* quark.restart;
      yield* quark.until(threadsService.agents, (agents) =>
        ids.every((id) => agents[id]?._tag === "open"),
      );
      assert.deepStrictEqual(journals.slice(before), []);
    }),
  );

  it.effect(
    "one Matter can't open shows failed, and opening the thread opens it once Matter can",
    () =>
      Effect.gen(function* () {
        const refused = new Set<string>();
        const { quark } = yield* withCode({}, { refused });
        const id = yield* start(quark, null, "Hello");
        const { agentKey } = yield* threadOf(quark, id);
        refused.add(agentKey);
        yield* quark.restart;
        const failed = yield* quark.until(
          threadsService.agents,
          (agents) => agents[id]?._tag === "failed",
        );
        const live = failed[id];
        assert.strictEqual(live?._tag === "failed" && live.failure.code, "AGENT_ENGINE_DOWN");
        // Still failed while Matter can't: asking again doesn't pretend.
        yield* quark.call(threadsService.open, { threadId: id });
        yield* quark.until(threadsService.agents, (agents) => agents[id]?._tag === "failed");
        refused.delete(agentKey);
        yield* quark.call(threadsService.open, { threadId: id });
        yield* quark.until(threadsService.agents, (agents) => agents[id]?._tag === "open");
      }),
  );
});

it.effect.each([
  { file: "sync.json", text: storedJson({}, 2), newer: { saved: 2, reads: 1 } },
  { file: "sync.json", text: storedJson({ format: 0 }) },
  { file: "sync.json", text: storedJson({ format: 2 }) },
  { file: "last-target.json", text: storedJson({}) },
  { file: "tokens-to-delete.json", text: storedJson({}) },
])("refuses incompatible $file and preserves its data", ({ file, text, newer }) =>
  Effect.gen(function* () {
    const { quark: q } = yield* withCode();
    yield* q.stop;
    const path = join(q.dataDir, file);
    const before = Buffer.from(text);
    writeFileSync(path, before);
    const failure = Cause.squash(yield* Effect.flip(Effect.sandbox(q.restart)));
    assert.deepInclude(failure, {
      _tag: "STATE_UNREADABLE",
      file,
      ...(newer === undefined ? {} : { newer }),
    });
    assert.deepStrictEqual(readFileSync(path), before);
  }),
);
