import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { JsonValue } from "@matter/sdk";
import { runQuark } from "@matter/testing";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { threadListService as list } from "../../src/list/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import { threadsService as threads } from "../../src/threads/service.ts";
import { write } from "../domain/testing.ts";
import {
  folderOf,
  membershipOf,
  settledWorktrees,
  setupEnded,
  start,
  startedThread,
  withCode,
  withRepository,
} from "../threads-testing.ts";

const folder = resolve(import.meta.dirname, "../..");

describe("Code's thread tools through Matter", () => {
  it.live(
    "an undecided action leaves every thread write undone: Matter's card goes unanswered, and nothing of Code runs",
    () =>
      Effect.gen(function* () {
        const quark = yield* runQuark({ folder });
        const calls: readonly [string, Record<string, JsonValue>][] = [
          ["matter_code_stop_thread", { threadId: "t00000000000" }],
          ["matter_code_run_thread_on", { threadId: "t00000000000", engine: "codex" }],
          ["matter_code_send_now", { threadId: "t00000000000" }],
          ["matter_code_move_thread", { threadId: "t00000000000", to: { _tag: "pinned" } }],
          ["matter_code_rename_thread", { threadId: "t00000000000", title: "New name" }],
          ["matter_code_delete_thread", { threadId: "t00000000000" }],
          ["matter_code_set_up_worktree", { membershipId: "m00000000000" }],
          ["matter_code_delete_worktree", { membershipId: "m00000000000", revision: "before" }],
        ];
        for (const [name, input] of calls)
          assert.include(JSON.stringify(yield* quark.agent.mcp(name, input)), "PERMISSION_OFF");
        // Each call met Matter's card turning its action on, and no card of Code's.
        assert.lengthOf(quark.asked, calls.length);
        for (const card of quark.asked) assert.match(card.input.title, /^Turn on “.+” for Code\?$/);
        assert.isEmpty(quark.agents.messages);
        assert.isEmpty(quark.agents.stopped);
        assert.isEmpty(yield* quark.read(threads.threads));
        assert.deepStrictEqual((yield* quark.agent.call(threads.listWorktrees, {})).worktrees, []);
      }).pipe(Effect.scoped),
  );

  it.live(
    "own and outside agents stop, name and arrange the same thread; wrong ids never substitute it",
    () =>
      Effect.gen(function* () {
        const quark = yield* runQuark({
          folder,
          permissions: { "start-threads": true, "message-threads": true, "change-threads": true },
        });
        const [started] = yield* quark.agent.call(list.startThread, {
          repositoryId: null,
          message: "Notes",
        });
        if (started?._tag !== "started") throw new Error("No thread");
        const id = started.threadId;
        const { agentKey } = yield* quark.call(list.thread, { threadId: id });
        const own = quark.ownAgent(agentKey);
        const wrong = yield* own.mcp("matter_code_stop_thread", { threadId: "t00000000000" });
        assert.include(JSON.stringify(wrong), "THREAD_NOT_FOUND");
        assert.isEmpty(quark.agents.stopped);
        // Stopped by its own agent, which is in it: no copy of the thread.
        assert.notInclude(
          JSON.stringify(yield* own.mcp("matter_code_stop_thread", {})),
          "thread-gluon",
        );
        assert.deepStrictEqual(quark.agents.stopped, [agentKey]);
        yield* quark.until(
          threads.agents,
          (all) => all[agentKey]?._tag === "open" && !all[agentKey]?.running,
        );
        yield* own.call(list.renameThread, { title: "Named by the caller" });
        assert.strictEqual(
          (yield* quark.call(list.thread, { threadId: id })).title,
          "Named by the caller",
        );
        const places: readonly (
          | { _tag: "pinned" }
          | { _tag: "active" }
          | { _tag: "snoozed"; until: number }
          | { _tag: "settled" }
        )[] = [
          { _tag: "pinned" },
          { _tag: "active" },
          { _tag: "snoozed", until: Date.now() + 600_000 },
          { _tag: "settled" },
          { _tag: "active" },
        ];
        for (const to of places) {
          const answer = yield* own.mcp("matter_code_move_thread", { to });
          assert.notInclude(JSON.stringify(answer), '"isError":true');
          assert.notInclude(JSON.stringify(answer), "thread-gluon");
          assert.strictEqual(
            (yield* quark.call(list.thread, { threadId: id })).place._tag,
            to._tag,
          );
        }
        yield* quark.agent.call(list.renameThread, { threadId: id, title: "Named from elsewhere" });
        yield* quark.agent.call(list.sendToThread, { threadId: id, text: "Continue" });
        assert.strictEqual(quark.agents.messages.at(-1)?.text, "Continue");
        const refused = yield* own.mcp("matter_code_move_thread", { to: { _tag: "settled" } });
        assert.include(JSON.stringify(refused), "AGENT_WORKING");
        assert.include(JSON.stringify(refused), "Stop");
        const already = yield* own.mcp("matter_code_send_now", {});
        assert.include(JSON.stringify(already), "NOTHING_TO_SEND");
        assert.include(JSON.stringify(already), "send_to_thread");
      }).pipe(Effect.scoped),
  );

  it.live("thread deletion uses the window's exact card and refuses folder drift at the yes", () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>();
      const answer = yield* Deferred.make<"confirmed">();
      const quark = yield* runQuark({
        folder,
        permissions: { "start-threads": true, "message-threads": true, "change-threads": true },
        answer: () => Effect.andThen(Deferred.succeed(asked, undefined), Deferred.await(answer)),
      });
      const [started] = yield* quark.agent.call(list.startThread, {
        repositoryId: null,
        message: "Keep notes",
      });
      if (started?._tag !== "started") throw new Error("No thread");
      const id = started.threadId;
      const { agentKey } = yield* quark.call(list.thread, { threadId: id });
      yield* quark.agent.call(list.stopThread, { threadId: id });
      yield* quark.until(
        threads.agents,
        (all) => all[agentKey]?._tag === "open" && !all[agentKey]?.running,
      );
      const path = join(quark.dataDir, "t", id);
      yield* write(path, { "keep.txt": "first" });
      const deleting = yield* Effect.flip(
        quark.agent.call(list.deleteThread, { threadId: id }),
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(asked);
      assert.strictEqual(quark.asked[0]?.input.title, "Delete Keep notes?");
      assert.include(JSON.stringify(quark.asked[0]?.input), "keep.txt");
      yield* write(path, { "keep.txt": "changed while deciding" });
      yield* Deferred.succeed(answer, "confirmed");
      const failure = yield* Fiber.join(deleting);
      assert.strictEqual(failure._tag, "THREAD_CHANGED");
      assert.isEmpty(quark.agents.deleted);
      assert.isTrue(existsSync(join(path, "keep.txt")));
      yield* quark.ownAgent(agentKey).call(list.deleteThread, {});
      assert.isFalse(existsSync(path));
      assert.deepStrictEqual(quark.agents.deleted, [agentKey]);
    }).pipe(Effect.scoped),
  );

  it.live("an agent deletes several threads on one card, as the window does", () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({
        folder,
        permissions: { "start-threads": true, "message-threads": true, "change-threads": true },
        answer: () => "confirmed",
      });
      const ids: ThreadId[] = [];
      for (const message of ["First notes", "Second notes"]) {
        const [started] = yield* quark.agent.call(list.startThread, {
          repositoryId: null,
          message,
        });
        if (started?._tag !== "started") throw new Error("No thread");
        const { agentKey } = yield* quark.call(list.thread, { threadId: started.threadId });
        yield* quark.agent.call(list.stopThread, { threadId: started.threadId });
        yield* quark.until(
          threads.agents,
          (all) => all[agentKey]?._tag === "open" && !all[agentKey]?.running,
        );
        ids.push(started.threadId);
      }
      yield* quark.agent.call(list.deleteThread, { threadIds: ids });
      assert.lengthOf(quark.asked, 1);
      assert.strictEqual(quark.asked[0]?.input.title, "Delete 2 threads?");
      for (const id of ids) assert.isFalse(existsSync(join(quark.dataDir, "t", id)));
    }).pipe(Effect.scoped),
  );
});

describe("One set of thread facts for the window and tools", () => {
  it.effect(
    "the first list page offers the start box's named engines and models, never guesses",
    () =>
      Effect.gen(function* () {
        const { quark } = yield* withCode({}, { models: { claude: ["default", "a-model"] } });
        for (let n = 0; n < 11; n++) yield* start(quark, null, `Thread ${n}`);
        const first = yield* quark.call(list.listThreads, {});
        assert.deepStrictEqual(first.engines, yield* quark.call(threads.engines));
        assert.isTrue(
          first.engines?.some((engine) => engine.models.some((model) => model.value === "a-model")),
        );
        assert.lengthOf(first.threads, 10);
        assert.isNotNull(first.next);
        const rest = yield* quark.call(list.listThreads, { cursor: first.next ?? "" });
        assert.isUndefined(rest.engines);
        assert.lengthOf(rest.threads, 1);
      }),
  );

  it.effect("find pages contain every window search match and keep whole matches", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      for (let n = 0; n < 17; n++) yield* start(quark, null, `Findable ${n}`);
      const expected = yield* quark.call(list.search, { query: "Findable" });
      const first = yield* quark.call(list.findThreads, { query: "Findable" });
      assert.lengthOf(first.found, 10);
      const rest = yield* quark.call(list.findThreads, {
        query: "Findable",
        cursor: first.next ?? "",
      });
      assert.deepStrictEqual([...first.found, ...rest.found], expected);
      assert.isNull(rest.next);
    }),
  );

  it.effect(
    "worktree pages keep the window's facts, add sizes and recreate a deleted copy through the same setup",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
        const { id, membership } = yield* startedThread(quark, repository.id, "A copy");
        const path = folderOf(quark, id, membership);
        yield* write(path, { "work.txt": "keep" });
        yield* settledWorktrees(quark, id);
        const [row] = (yield* quark.call(threads.listWorktrees, {})).worktrees;
        if (row === undefined || row.facts._tag !== "read") throw new Error("No copy");
        const { size, ...facts } = row;
        assert.deepStrictEqual([facts], yield* quark.call(threads.worktrees));
        assert.isAbove(size.bytes, 0);
        yield* quark.permit("change-threads", true);
        yield* quark.call(threads.deleteWorktree, {
          membershipId: membership.id,
          revision: row.facts.revision,
        });
        assert.include(quark.asked[0]?.input.summary ?? "", "untracked file");
        assert.include(quark.asked[0]?.input.summary ?? "", row.branch);
        assert.isFalse(existsSync(path));
        yield* quark.call(threads.setUpWorktree, { membershipId: membership.id });
        const restored = yield* setupEnded(quark, id, membership.id);
        assert.strictEqual(restored.worktree._tag, "present");
      }),
  );

  it.effect("a kept worktree's card refuses changes made while the person decides", () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>();
      const yes = yield* Deferred.make<"confirmed">();
      const { quark, repository } = yield* withRepository(
        {},
        {
          answer: () => Effect.andThen(Deferred.succeed(asked, undefined), Deferred.await(yes)),
        },
      );
      const { id, membership } = yield* startedThread(quark, repository.id, "A copy");
      const path = folderOf(quark, id, membership);
      yield* write(path, { "work.txt": "keep" });
      yield* settledWorktrees(quark, id);
      const [row] = yield* quark.call(threads.worktrees);
      if (row?.facts._tag !== "read") throw new Error("No copy");
      const deleting = yield* Effect.flip(
        quark.call(threads.removeKeptWorktree, {
          membershipId: membership.id,
          revision: row.facts.revision,
        }),
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(asked);
      yield* write(path, { "work.txt": "later" });
      yield* Deferred.succeed(yes, "confirmed");
      const failure = yield* Fiber.join(deleting);
      assert.strictEqual(failure._tag, "WORKTREE_CHANGED");
      assert.isTrue(existsSync(path));
      assert.strictEqual((yield* membershipOf(quark, id)).worktree._tag, "present");
    }),
  );
});
