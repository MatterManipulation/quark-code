// A worktree's setup as the thread shows it: the repository's command run
// only once trusted, a failure kept until Try again, a first message held for
// a setup the repository waits for, and a setup Code was stopped in.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { threadListService } from "../src/list/service.ts";
import { repositoriesService } from "../src/repositories/service.ts";
import { WAIT_MS } from "../src/threads/conversation.ts";
import { threadsService } from "../src/threads/service.ts";
import { write } from "./domain/testing.ts";
import {
  cloned,
  commit,
  FOREVER,
  folderOf,
  inStore,
  membershipOf,
  originRepo,
  portOf,
  refetching,
  setupEnded,
  start,
  startedIn,
  startedThread,
  threadOf,
  v,
  withRepository,
} from "./threads-testing.ts";

const commands = (file: Record<string, unknown>) => ({ ".matter/code.json": JSON.stringify(file) });

describe("An agent's project scripts", () => {
  it.effect("requires change-threads and runs only the trusted default-branch script", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        commands({
          scripts: [
            { name: "Port", command: `echo ${v("PORT")} > script-port.txt && echo told && exit 7` },
          ],
        }),
        { answer: () => "confirmed" },
      );
      const { id, membership } = yield* startedThread(quark, repository.id);
      const folder = folderOf(quark, id, membership);
      const marker = join(folder, "script-port.txt");
      const run = () =>
        quark.agent.call(threadsService.runProjectScript, { threadId: id, name: "Port" });

      assert.strictEqual((yield* Effect.flip(run()))._tag, "PERMISSION_OFF");
      yield* quark.permit("change-threads", true);
      assert.strictEqual((yield* Effect.flip(run()))._tag, "SCRIPT_UNAVAILABLE");
      assert.isFalse(existsSync(marker));

      yield* quark.call(repositoriesService.trust, { id: repository.id });
      yield* write(folder, commands({ scripts: [{ name: "Port", command: "exit 9" }] }));
      const ran = yield* run();
      assert.deepInclude(ran, { name: "Port", running: false, code: 7, failure: null });
      assert.strictEqual(ran.output.trim(), "told");
      assert.isUndefined(ran.note);
      assert.strictEqual(readFileSync(marker, "utf8").trim(), String(portOf(membership)));
    }),
  );

  it.effect(
    "a server left running answers after five seconds, and the header reads the same run",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
        const scripts = yield* cloned(
          quark,
          yield* originRepo(
            commands({ scripts: [{ name: "Hold", command: `echo up && ${FOREVER}` }] }),
          ),
        );
        yield* quark.call(repositoriesService.trust, { id: scripts.id });
        yield* quark.permit("change-threads", true);
        const [id] = startedIn(
          yield* quark.call(threadsService.begin, {
            repositoryId: repository.id,
            more: [scripts.id],
            message: { id: crypto.randomUUID(), text: "Run the project script" },
            targets: [{ engine: "claude" }],
          }),
        );
        if (id === undefined) throw new Error("the thread didn't start");
        const membership = yield* setupEnded(quark, id, (yield* membershipOf(quark, id, 1)).id);
        const request = { threadId: id, name: "Hold" };
        const unpicked = yield* Effect.flip(
          quark.agent.call(threadsService.runProjectScript, request),
        );
        assert.strictEqual(unpicked._tag, "SCRIPT_REPOSITORY_REQUIRED");

        const input = { ...request, repositoryId: scripts.id };
        const starting = yield* quark.agent
          .call(threadsService.runProjectScript, { ...input, background: true })
          .pipe(Effect.forkScoped);
        yield* quark.until(threadsService.scriptRuns, (runs) =>
          Boolean(runs[membership.id]?.output.includes("up")),
        );
        yield* TestClock.adjust("5 seconds");
        const started = yield* Fiber.join(starting);
        assert.deepInclude(started, { name: "Hold", running: true, code: null });
        assert.include(started.output, "up");
        assert.include(started.note, "scriptRun");
        const read = () => quark.agent.call(threadListService.readThread, { threadId: id });
        const working = yield* read();
        assert.isUndefined(working.worktrees[0]?.scriptRun);
        assert.deepInclude(working.worktrees[1]?.scriptRun, { name: "Hold", running: true });
        const busy = yield* Effect.flip(
          quark.call(threadsService.runScript, { membershipId: membership.id, name: "Hold" }),
        );
        assert.strictEqual(busy._tag, "SCRIPT_RUNNING");
        assert.isTrue((yield* quark.agent.call(threadsService.stopProjectScript, input)).stopped);
        assert.deepInclude((yield* read()).worktrees[1]?.scriptRun, {
          name: "Hold",
          running: false,
        });
      }),
  );

  /** An agent waiting for a script that goes on until it is stopped, after an
   * earlier one failed in the same worktree. */
  const waiting = Effect.gen(function* () {
    const { quark, repository } = yield* withRepository(
      commands({
        scripts: [
          { name: "Fails", command: "exit 3" },
          { name: "Hold", command: `echo up && ${FOREVER}` },
        ],
      }),
      { answer: () => "confirmed" },
    );
    yield* quark.call(repositoriesService.trust, { id: repository.id });
    yield* quark.permit("change-threads", true);
    const { id, membership } = yield* startedThread(quark, repository.id);
    yield* quark.call(threadsService.runScript, { membershipId: membership.id, name: "Fails" });
    yield* quark.until(threadsService.scriptRuns, (all) => all[membership.id]?.code === 3);
    const wait = yield* quark.agent
      .call(threadsService.runProjectScript, { threadId: id, name: "Hold" })
      .pipe(Effect.forkScoped);
    const runs = (running: boolean) =>
      quark.until(threadsService.scriptRuns, (all) => {
        const run = all[membership.id];
        return run?.running === running && run.output.includes("up");
      });
    yield* runs(true);
    return { quark, membershipId: membership.id, wait, runs };
  });

  it.effect(
    "ends the wait as stopped when the person stops the script, not as the run before it",
    () =>
      Effect.gen(function* () {
        const { quark, membershipId, wait } = yield* waiting;
        // A wait cut off before the hour would have answered that it still runs.
        yield* TestClock.adjust(WAIT_MS - 1);
        yield* quark.call(threadsService.stopScript, { membershipId });
        const stopped = yield* Fiber.join(wait);
        assert.deepInclude(stopped, { name: "Hold", running: false, code: null, failure: null });
        assert.include(stopped.note, "stopped");
      }),
  );

  it.effect("says why a script didn't start, not that it was stopped", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        commands({ scripts: [{ name: "Port", command: "echo told" }] }),
        { answer: () => "confirmed" },
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      yield* quark.permit("change-threads", true);
      const { id, membership } = yield* startedThread(quark, repository.id);
      // No program starts in a folder that is gone.
      rmSync(folderOf(quark, id, membership), { recursive: true, force: true });
      const ran = yield* quark.agent.call(threadsService.runProjectScript, {
        threadId: id,
        name: "Port",
      });
      assert.deepInclude(ran, { running: false, code: null });
      assert.include(ran.failure, "start");
      assert.isUndefined(ran.note);
    }),
  );

  it.effect("answers at the hour that the script still runs; a cancelled wait leaves it too", () =>
    Effect.gen(function* () {
      const { quark, membershipId, wait, runs } = yield* waiting;
      yield* TestClock.adjust(WAIT_MS);
      const still = yield* Fiber.join(wait);
      assert.deepInclude(still, { running: true, code: null });
      assert.include(still.note, "read_thread");
      yield* quark.call(threadsService.stopScript, { membershipId });

      const again = yield* waiting;
      yield* Fiber.interrupt(again.wait);
      yield* again.runs(true);
      yield* again.quark.call(threadsService.stopScript, { membershipId: again.membershipId });
      yield* again.runs(false);
      yield* runs(false);
    }),
  );
});

it.effect("another repository becoming ready cannot release a failed required setup", () =>
  Effect.gen(function* () {
    const release = yield* Deferred.make<void>();
    const { quark, repository } = yield* withRepository(
      commands({ submodules: true }),
      { answer: () => "confirmed" },
      {
        gitWaits: (args) =>
          args[0] === "submodule" && args[1] === "update" ? Deferred.await(release) : undefined,
      },
    );
    const required = yield* cloned(
      quark,
      yield* originRepo(commands({ setup: "exit 7", waitForSetup: true })),
    );
    for (const { id } of [repository, required])
      yield* quark.call(repositoriesService.trust, { id });
    const [id] = startedIn(
      yield* quark.call(threadsService.begin, {
        repositoryId: repository.id,
        more: [required.id],
        message: { id: crypto.randomUUID(), text: "Wait for both" },
        targets: [{ engine: "claude" }],
      }),
    );
    if (id === undefined) throw new Error("the thread didn't start");
    const failed = yield* membershipOf(quark, id, 1);
    assert.strictEqual((yield* setupEnded(quark, id, failed.id)).setup?._tag, "failed");
    yield* Deferred.succeed(release, undefined);
    const optional = yield* membershipOf(quark, id);
    assert.strictEqual((yield* setupEnded(quark, id, optional.id)).setup?._tag, "done");
    assert.isEmpty(quark.agents.messages);
    yield* quark.call(threadsService.sendHeld, { threadId: id });
    assert.deepStrictEqual(
      quark.agents.messages.map((each) => each.text),
      ["Wait for both"],
    );
  }),
);

describe("A repository's setup", () => {
  it.effect(
    "runs a named script from the header only once trusted, in the worktree with its PORT",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository(
          commands({ scripts: [{ name: "Port", command: `echo port ${v("PORT")}` }] }),
          { answer: () => "confirmed" },
        );
        const { membership } = yield* startedThread(quark, repository.id);
        const membershipId = membership.id;
        assert.deepStrictEqual(yield* quark.call(threadsService.scripts, { membershipId }), {
          trusted: false,
          names: ["Port"],
        });
        // Untrusted, it runs nothing and says why in the action's reply.
        const refused = yield* Effect.flip(
          quark.call(threadsService.runScript, { membershipId, name: "Port" }),
        );
        assert.strictEqual(refused._tag, "SCRIPT_UNAVAILABLE");
        yield* quark.call(repositoriesService.trust, { id: repository.id });
        yield* quark.call(threadsService.runScript, { membershipId, name: "Port" });
        const ran = yield* quark.until(
          threadsService.scriptRuns,
          (runs) => runs[membershipId]?.code === 0 && runs[membershipId]?.running === false,
        );
        assert.strictEqual(ran[membershipId]?.output.trim(), `port ${portOf(membership)}`);
      }),
  );

  it.effect("untrusted doesn't run, and runs on Run setup once the person trusts it", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        commands({ setup: `echo ${v("PORT")} > port.txt` }),
        { answer: () => "confirmed" },
      );
      const { id, membership } = yield* startedThread(quark, repository.id);
      assert.deepStrictEqual(membership.setup, { _tag: "done", command: "untrusted", notes: [] });
      const marker = join(folderOf(quark, id, membership), "port.txt");
      assert.isFalse(existsSync(marker));
      // The agent starts all the same.
      yield* quark.until(threadsService.threads, (rows) => rows[0]?.held === null);
      assert.strictEqual(quark.agents.messages.length, 1);
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      yield* quark.call(threadsService.runSetup, { membershipId: membership.id });
      const ran = yield* setupEnded(quark, id, membership.id);
      assert.deepStrictEqual(ran.setup, { _tag: "done", command: "ran", notes: [] });
      assert.strictEqual(readFileSync(marker, "utf8").trim(), String(portOf(ran)));
      // The first message isn't sent twice.
      assert.strictEqual(quark.agents.messages.length, 1);
    }),
  );

  it.effect(
    "that fails stays failed at its step with the end of its output, after a restart too, until Try again",
    () =>
      Effect.gen(function* () {
        const { outside, refetch } = refetching();
        const { quark, repository, origin } = yield* withRepository(
          commands({ setup: "echo broken-here && exit 3" }),
          { answer: () => "confirmed" },
          outside,
        );
        yield* quark.call(repositoriesService.trust, { id: repository.id });
        const { id, membership } = yield* startedThread(quark, repository.id);
        const failed = membership.setup;
        assert.strictEqual(failed?._tag, "failed");
        if (failed?._tag !== "failed") return;
        assert.strictEqual(failed.step, "setup");
        assert.strictEqual(failed.failure.code, "SETUP_FAILED");
        assert.include(failed.failure.reason, "exit code 3");
        assert.include(failed.output, "broken-here");
        yield* quark.restart;
        assert.deepStrictEqual((yield* membershipOf(quark, id)).setup, failed);
        // The repository fixes its command; the person trusts the new text and tries again.
        yield* commit(origin, commands({ setup: "echo fine" }));
        yield* refetch(quark, repository.id);
        yield* quark.call(repositoriesService.trust, { id: repository.id });
        yield* quark.call(threadsService.runSetup, { membershipId: membership.id });
        const again = yield* setupEnded(quark, id, membership.id);
        assert.deepStrictEqual(again.setup, { _tag: "done", command: "ran", notes: [] });
      }),
  );
});

describe("A setup tried again", () => {
  it.effect("forgets how the last one ended as it begins, not when it ends", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const again = yield* Deferred.make<void>();
      let held = false;
      const { quark, repository } = yield* withRepository(
        commands({ setup: "exit 3" }),
        { answer: () => "confirmed" },
        {
          // The second run is held at its first step, Git's.
          gitWaits: () =>
            held
              ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(again))
              : undefined,
        },
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const { id, membership } = yield* startedThread(quark, repository.id);
      assert.strictEqual(membership.setup?._tag, "failed");
      held = true;
      yield* quark.call(threadsService.runSetup, { membershipId: membership.id });
      yield* Deferred.await(reached);
      // Under way, it has no end: a stop now leaves none, never the old failure.
      assert.isNull((yield* membershipOf(quark, id)).setup);
      assert.deepStrictEqual(
        inStore(quark, (db) => db.prepare("SELECT * FROM setups").all()),
        [],
      );
      held = false;
      yield* Deferred.succeed(again, undefined);
      assert.strictEqual((yield* setupEnded(quark, id, membership.id)).setup?._tag, "failed");
    }),
  );
});

describe("A thread's first message", () => {
  it.effect("reaches its agent before anything else sent to the thread meanwhile", () =>
    Effect.gen(function* () {
      const making = yield* Deferred.make<void>();
      const { quark, repository } = yield* withRepository(
        {},
        { answer: () => "confirmed" },
        {
          // Its worktree is made while the test sends.
          gitWaits: (args) =>
            args[0] === "worktree" && args[1] === "add" ? Deferred.await(making) : undefined,
        },
      );
      yield* quark.permit("message-threads", true);
      const id = yield* start(quark, repository.id, "Write a poem");
      const sent = () =>
        quark.agent.call(threadListService.sendToThread, { threadId: id, text: "Make it rhyme" });
      const early = yield* Effect.flip(sent());
      assert.strictEqual(early._tag, "FIRST_MESSAGE_WAITING");
      // With a file, the same.
      const withFile = yield* Effect.flip(
        quark.agent.call(threadListService.sendToThread, {
          threadId: id,
          text: "See this",
          files: ["/work/shot.png"],
        }),
      );
      assert.strictEqual(withFile._tag, "FIRST_MESSAGE_WAITING");
      yield* Deferred.succeed(making, undefined);
      yield* quark.until(threadsService.threads, (rows) => rows[0]?.held === null);
      yield* sent();
      assert.deepStrictEqual(
        quark.agents.messages.map((each) => each.text),
        ["Write a poem", "Make it rhyme"],
      );
    }),
  );
});

describe("A setup the repository waits for", () => {
  it.effect("holds the first message until it ended well", () =>
    Effect.gen(function* () {
      // Whether its setup's mark was on disk as the message reached the agent.
      const seen: boolean[] = [];
      let marker = "";
      const { quark, repository } = yield* withRepository(
        commands({ setup: "echo ready > ready.txt", waitForSetup: true }),
        {
          answer: () => "confirmed",
          onAgentMessage: () => Effect.sync(() => void seen.push(existsSync(marker))),
        },
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      marker = join(quark.dataDir, "nothing-yet");
      const id = yield* start(quark, repository.id, "Once it is set up");
      marker = join(folderOf(quark, id, yield* membershipOf(quark, id)), "ready.txt");
      yield* quark.until(threadsService.threads, (rows) => rows[0]?.held === null);
      assert.deepStrictEqual(seen, [true]);
      assert.deepStrictEqual(
        quark.agents.messages.map((each) => each.text),
        ["Once it is set up"],
      );
    }),
  );

  it.effect("that failed never sends; Send now does, once", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        commands({ setup: "exit 7", waitForSetup: true }),
        { answer: () => "confirmed" },
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const { id, membership } = yield* startedThread(quark, repository.id, "Only once set up");
      assert.strictEqual(membership.setup?._tag, "failed");
      // Tried again, and failing again, it still sends nothing.
      yield* quark.call(threadsService.runSetup, { membershipId: membership.id });
      assert.strictEqual((yield* setupEnded(quark, id, membership.id)).setup?._tag, "failed");
      assert.deepStrictEqual(quark.agents.messages, []);
      assert.strictEqual((yield* threadOf(quark, id)).held?.message.text, "Only once set up");
      yield* quark.call(threadsService.sendHeld, { threadId: id });
      assert.deepStrictEqual(
        quark.agents.messages.map((each) => each.text),
        ["Only once set up"],
      );
      assert.isNull((yield* threadOf(quark, id)).held);
      const again = yield* Effect.flip(quark.call(threadsService.sendHeld, { threadId: id }));
      assert.strictEqual(again._tag, "NOTHING_TO_SEND");
      assert.strictEqual(quark.agents.messages.length, 1);
    }),
  );

  it.effect("tried again and ending well sends the held message, once", () =>
    Effect.gen(function* () {
      const { outside, refetch } = refetching();
      const { quark, repository, origin } = yield* withRepository(
        commands({ setup: "exit 7", waitForSetup: true }),
        { answer: () => "confirmed" },
        outside,
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const { id, membership } = yield* startedThread(quark, repository.id, "Once fixed");
      assert.strictEqual(membership.setup?._tag, "failed");
      yield* commit(origin, commands({ setup: "echo fine", waitForSetup: true }));
      yield* refetch(quark, repository.id);
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      yield* quark.call(threadsService.runSetup, { membershipId: membership.id });
      const ran = yield* setupEnded(quark, id, membership.id);
      assert.deepStrictEqual(ran.setup, { _tag: "done", command: "ran", notes: [] });
      assert.deepStrictEqual(
        quark.agents.messages.map((each) => each.text),
        ["Once fixed"],
      );
      assert.isNull((yield* threadOf(quark, id)).held);
    }),
  );
});

describe("A setup Code was stopped in", () => {
  it.effect(
    "runs once at a time, and after a restart has no end, runs nowhere, and its message still waits",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository(
          commands({ setup: FOREVER, waitForSetup: true }),
          { answer: () => "confirmed" },
        );
        yield* quark.call(repositoriesService.trust, { id: repository.id });
        const id = yield* start(quark, repository.id, "Wait for me");
        const membership = yield* membershipOf(quark, id);
        yield* quark.until(
          threadsService.settingUp,
          (running) => running[membership.id]?.step === "setup",
        );
        const twice = yield* Effect.flip(
          quark.call(threadsService.runSetup, { membershipId: membership.id }),
        );
        assert.strictEqual(twice._tag, "SETUP_RUNNING");
        yield* quark.restart;
        // The worktree is there by its row; no setup of it runs or ended.
        const after = yield* membershipOf(quark, id);
        assert.strictEqual(after.worktree._tag, "present");
        assert.isNull(after.setup);
        assert.deepStrictEqual(yield* quark.read(threadsService.settingUp), {});
        assert.deepStrictEqual(
          inStore(quark, (db) => db.prepare("SELECT * FROM setups").all()),
          [],
        );
        // Nothing was sent, and the message is still the thread's.
        assert.deepStrictEqual(quark.agents.messages, []);
        assert.strictEqual((yield* threadOf(quark, id)).held?.message.text, "Wait for me");
      }),
  );
});
