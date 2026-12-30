// What a listed thread says beside its status, so an agent asked which
// threads need the person needn't open each: why it failed, what it asks,
// what isn't on origin yet, and the end of its last message.
import { assert, describe, it } from "@effect/vitest";
import type { AgentState } from "@matter/sdk";
import * as Effect from "effect/Effect";
import { threadListService as list } from "../../src/list/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import { threadsService } from "../../src/threads/service.ts";
import { write } from "../domain/testing.ts";
import { theirs } from "../git/git-testing.ts";
import {
  type Code,
  commit,
  folderOf,
  git,
  libAdded,
  running,
  start,
  startedThread,
  threadOf,
  withCode,
  withRepository,
} from "../threads-testing.ts";

const rowOf = (quark: Code, id: ThreadId) =>
  Effect.map(quark.call(list.listThreads, {}), ({ threads }) => {
    const row = threads.find((each) => each.id === id);
    if (row === undefined) throw new Error("not listed");
    return row;
  });

describe("A listed thread", () => {
  // Fails if work that is only here goes unsaid, or a thread with none says something.
  it.effect("says what isn't on origin, by repository where it has several", () =>
    Effect.gen(function* () {
      const { quark, origin, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id, "Fix the login");
      const folder = folderOf(quark, id, membership);
      assert.notProperty(yield* rowOf(quark, id), "notPushed");
      yield* write(folder, { "a.txt": "a\n", "b.txt": "b\n" });
      assert.deepStrictEqual((yield* rowOf(quark, id)).notPushed, ["2 files not committed"]);
      yield* commit(folder, {});
      assert.deepStrictEqual((yield* rowOf(quark, id)).notPushed, ["1 commit not pushed"]);
      yield* write(folder, { "c.txt": "c\n" });
      const both = "1 file not committed, and commits not pushed";
      assert.deepStrictEqual((yield* rowOf(quark, id)).notPushed, [both]);
      const { lib, membership: second } = yield* libAdded(quark, id);
      yield* commit(folderOf(quark, id, second), { "d.txt": "d\n" });
      assert.deepStrictEqual((yield* rowOf(quark, id)).notPushed, [
        `${repository.title}: ${both}`,
        `${lib.title}: 1 commit not pushed`,
      ]);
      yield* commit(folder, {});
      const branch = git(folder, "branch", "--show-current");
      git(origin, "branch", branch);
      theirs(origin, branch, "e.txt");
      git(folder, "fetch", "--quiet", "origin");
      assert.deepStrictEqual((yield* rowOf(quark, id)).notPushed, [
        `${repository.title}: diverged from origin`,
        `${lib.title}: 1 commit not pushed`,
      ]);
    }),
  );

  // Fails if a repository with no origin hides its changes, or its commits
  // are said to wait for a push that can't be.
  it.effect("in a repository made in Code, says files not committed and never a push", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const { id: made } = yield* quark.call(repositoriesService.create, { title: "Notes" });
      const { id, membership } = yield* startedThread(quark, made, "Write notes");
      const folder = folderOf(quark, id, membership);
      yield* write(folder, { "a.txt": "a\n" });
      assert.deepStrictEqual((yield* rowOf(quark, id)).notPushed, ["1 file not committed"]);
      yield* commit(folder, {});
      assert.notProperty(yield* rowOf(quark, id), "notPushed");
    }),
  );

  // Fails if a worktree Git can't read fails the list, or reads as having nothing.
  it.effect("says so when its Git state can't be read, and the others are listed", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id, "Merge it");
      const other = yield* start(quark, null, "Notes");
      const folder = folderOf(quark, id, membership);
      const head = git(folder, "rev-parse", "HEAD");
      yield* write(git(folder, "rev-parse", "--absolute-git-dir"), { MERGE_HEAD: `${head}\n` });
      const { threads } = yield* quark.call(list.listThreads, {});
      assert.deepStrictEqual(
        threads.map((each) => [each.id, each.notPushed]),
        [
          [other, undefined],
          [id, ["unknown: The worktree has a merge left unfinished."]],
        ],
      );
    }),
  );

  // Fails if an agent has to open the thread for either, if a cut message
  // doesn't show it is cut, if one from the turn before stands as the last, if
  // it goes once the person saw it, or if one agent that can't be read fails the list.
  it.effect("says what it asks or why it failed, and the end of its last message", () =>
    Effect.gen(function* () {
      const refused = new Set<string>();
      const code = yield* withCode({}, { refused });
      const { quark } = code;
      const id = yield* start(quark, null, "Set up the build");
      const { agentKey } = yield* threadOf(quark, id);
      const said = `${"Long ago. ".repeat(60)}The lockfile is converted.`;
      yield* code.turn(agentKey, true);
      yield* quark.agents.news(agentKey, {
        entries: [
          {
            kind: "reply",
            id: "r1",
            agent: { id: "claude", name: "Claude" },
            at: 1,
            turn: null,
            text: said,
          },
        ],
      });
      yield* code.turn(agentKey, false);
      yield* quark.until(list.turns, (turns) => turns[agentKey]?._tag === "done");
      yield* running(quark, agentKey, false);
      const ended = yield* rowOf(quark, id);
      assert.strictEqual([...(ended.lastSaid ?? "")].length, 240);
      assert.match(ended.lastSaid ?? "", /^….*Long ago\. The lockfile is converted\.$/);
      assert.notProperty(ended, "waitingFor");
      yield* quark.call(list.seen, { threadId: id });
      const atRest = yield* rowOf(quark, id);
      assert.deepStrictEqual([atRest.status, atRest.lastSaid], [null, ended.lastSaid]);

      const waiting: AgentState["waiting"] = [
        { id: "a1", kind: "approval", title: "Run npm install" },
      ];
      const { state } = quark.agents.journal(agentKey);
      yield* quark.agents.news(agentKey, { state: { ...state, running: true, waiting } });
      yield* quark.until(threadsService.agents, (all) => {
        const agent = all[agentKey];
        return agent?._tag === "open" && agent.standing === "approval";
      });
      const asks = yield* rowOf(quark, id);
      assert.deepStrictEqual(asks.waitingFor, ["Run npm install"]);
      assert.notProperty(asks, "lastSaid");
      refused.add(agentKey);
      const unread = yield* rowOf(quark, id);
      assert.strictEqual(unread.status, "approval");
      assert.notProperty(unread, "waitingFor");
      refused.clear();

      yield* quark.agents.news(agentKey, { state: { ...state, problem: "Claude is signed out." } });
      yield* quark.until(threadsService.agents, (all) => {
        const agent = all[agentKey];
        return agent?._tag === "open" && agent.problem !== null;
      });
      const failed = yield* rowOf(quark, id);
      assert.deepStrictEqual([failed.status, failed.problem], ["failed", "Claude is signed out."]);
    }),
  );

  // Fails if a page carries more threads than Matter takes gluons, or skips one.
  it.effect("is on one page of ten or the next", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const ids: ThreadId[] = [];
      for (let n = 0; n < 11; n += 1) ids.unshift(yield* start(quark, null, `Task ${n}`));
      const first = yield* quark.agent.call(list.listThreads, {});
      const rest = yield* quark.agent.call(list.listThreads, { cursor: first.next ?? "" });
      assert.deepStrictEqual([first.threads.length, first.more, rest.next], [10, 1, null]);
      assert.notProperty(rest, "repositories");
      assert.deepStrictEqual(
        [...first.threads, ...rest.threads].map((each) => each.id),
        ids,
      );
    }),
  );
});
