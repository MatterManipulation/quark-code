// After the person's yes, Matter checks nothing more: an agent's act reads
// its allowed action itself, as the last thing before it runs. Each test
// turns the action off at the act's last await after the yes, and fails if
// the act still ran.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { PermissionKey } from "@matter/sdk";
import * as Effect from "effect/Effect";
import { threadListService as list } from "../src/list/service.ts";
import { reviewAgentService, reviewService } from "../src/review/service.ts";
import { threadsService as threads } from "../src/threads/service.ts";
import { write } from "./domain/testing.ts";
import type { Outside } from "./harness.ts";
import {
  folderOf,
  forksOf,
  settledWorktrees,
  startedThread,
  threadOf,
  withRepository,
} from "./threads-testing.ts";

/** Code whose `at` hook, once armed by the person's yes, turns `permission`
 * off: `at` picks the await, from Git's arguments or an agent's open. */
const offAt = (
  permission: PermissionKey,
  at: {
    readonly git?: (args: readonly string[], since: number) => boolean;
    readonly open?: true;
    readonly journal?: true;
  },
) =>
  Effect.gen(function* () {
    let armed = false;
    let seen = 0;
    let off: Effect.Effect<void> = Effect.void;
    const outside: Outside = {
      gitWaits: (args) => {
        if (!armed || at.git === undefined) return undefined;
        seen += 1;
        return at.git(args, seen) ? off : undefined;
      },
      openWaits: () => (armed && at.open ? off : undefined),
      journalView: (value) => (armed && at.journal ? Effect.as(off, value) : Effect.succeed(value)),
    };
    const code = yield* withRepository(
      { "a.txt": "first\n" },
      {
        answer: () => {
          armed = true;
          return "confirmed";
        },
      },
      outside,
    );
    off = Effect.orDie(code.quark.permit(permission, false));
    yield* code.quark.permit(permission, true);
    /** Arms the hook where no card does. */
    const arm = () => {
      armed = true;
    };
    return { ...code, arm };
  });

/** A thread whose agent wrote `a.txt` in two turns. */
const twoTurns = (code: Effect.Success<ReturnType<typeof offAt>>) =>
  Effect.gen(function* () {
    const { id, membership } = yield* startedThread(code.quark, code.repository.id);
    const { agentKey } = yield* threadOf(code.quark, id);
    const folder = folderOf(code.quark, id, membership);
    for (let n = 1; n <= 2; n++) {
      yield* code.turn(agentKey, true);
      yield* code.quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= n * 2 - 1);
      writeFileSync(join(folder, "a.txt"), `turn ${n}\n`);
      yield* code.turn(agentKey, false);
      yield* code.quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= n * 2);
    }
    return { id, membership, folder, agentKey };
  });

/** The re-read of the worktrees after the restore's own checkpoint: its last
 * await before the first file is written. */
const afterCheckpoint = () => {
  let checkpointed = false;
  return (args: readonly string[]) => {
    if (args[0] === "update-ref" && args.some((arg) => arg.includes("/checkpoints/")))
      checkpointed = true;
    return checkpointed && args[0] === "status";
  };
};

describe("An agent's act after the yes, its allowed action turned off at the last await", () => {
  it.effect("restore writes nothing", () =>
    Effect.gen(function* () {
      const code = yield* offAt("change-threads", { git: afterCheckpoint() });
      const { id, folder } = yield* twoTurns(code);
      const refused = yield* Effect.flip(
        code.quark.agent.call(reviewAgentService.restoreFiles, {
          threadId: id,
          target: { kind: "thread", point: 1 },
        }),
      );
      assert.strictEqual(refused._tag, "PERMISSION_OFF");
      assert.strictEqual(readFileSync(join(folder, "a.txt"), "utf8"), "turn 2\n");
    }),
  );

  it.effect("continue after a turn forks nothing and moves nothing", () =>
    Effect.gen(function* () {
      // Its card read the journal; after the yes it reads it once more, in the
      // agent's open, just before the fork.
      const code = yield* offAt("change-threads", { journal: true });
      const { id, agentKey } = yield* twoTurns(code);
      const refused = yield* Effect.flip(
        code.quark.agent.call(reviewAgentService.continueAfterTurn, {
          threadId: id,
          point: 2,
          files: false,
        }),
      );
      assert.strictEqual(refused._tag, "PERMISSION_OFF");
      assert.lengthOf(forksOf(code.quark), 0);
      assert.strictEqual((yield* threadOf(code.quark, id)).agentKey, agentKey);
    }),
  );

  it.effect("a review mark is not kept", () =>
    Effect.gen(function* () {
      const code = yield* offAt("change-threads", { git: (args) => args[0] === "for-each-ref" });
      const { id } = yield* twoTurns(code);
      const refused = yield* Effect.flip(
        code.quark.agent.call(reviewAgentService.markReviewed, {
          threadId: id,
          mark: { _tag: "thread", point: 2 },
        }),
      );
      assert.strictEqual(refused._tag, "PERMISSION_OFF");
      assert.isNull((yield* code.quark.call(reviewService.sinceReview, { threadId: id })).reviewed);
    }),
  );

  it.effect("a line comment is neither told nor kept", () =>
    Effect.gen(function* () {
      const code = yield* offAt("message-threads", { open: true });
      const { id } = yield* twoTurns(code);
      const diff = yield* code.quark.agent.call(list.readThreadDiff, { threadId: id });
      const repo = diff._tag === "files" ? diff.repositories[0] : undefined;
      const file = repo?.files?.[0];
      if (repo?.comparison == null || file === undefined) throw new Error("No file");
      yield* code.quark.restart;
      const told = code.quarkTold.length;
      // The comment asks no card: the agent's open is the await before the tell.
      code.arm();
      const commenting = code.quark.agent.call(reviewAgentService.commentOnLines, {
        threadId: id,
        comparison: repo.comparison,
        pair: file.pair,
        path: file.path,
        range: { side: "new", from: 1, to: 1 },
        text: "Why?",
      });
      const refused = yield* Effect.flip(commenting);
      assert.strictEqual(refused._tag, "PERMISSION_OFF");
      assert.strictEqual(code.quarkTold.length, told);
      assert.deepStrictEqual(
        yield* code.quark.call(reviewService.lineThreads, { threadId: id }),
        [],
      );
    }),
  );

  it.effect("a thread's delete leaves the thread and its agent", () =>
    Effect.gen(function* () {
      const code = yield* offAt("change-threads", { open: true });
      const { id } = yield* twoTurns(code);
      yield* code.quark.restart;
      const refused = yield* Effect.flip(
        code.quark.agent.call(list.deleteThread, { threadId: id }),
      );
      assert.strictEqual(refused._tag, "PERMISSION_OFF");
      assert.lengthOf(code.quark.agents.deleted, 0);
      assert.strictEqual((yield* threadOf(code.quark, id)).id, id);
    }),
  );

  it.effect("an answer to a thread's question isn't given", () =>
    Effect.gen(function* () {
      // The question asks no card: the agent's open is the await before the answer.
      const code = yield* offAt("message-threads", { open: true });
      const { id } = yield* startedThread(code.quark, code.repository.id);
      const { agentKey } = yield* threadOf(code.quark, id);
      const state = code.quark.agents.journal(agentKey).state;
      yield* code.quark.agents.news(agentKey, {
        state: {
          ...state,
          waiting: [
            {
              id: "q1",
              kind: "question",
              title: "Go on?",
              question: {
                fields: [{ key: "go", title: "Go on", required: true, kind: "boolean" }],
              },
            },
          ],
        },
      });
      yield* code.quark.restart;
      code.arm();
      const refused = yield* Effect.flip(
        code.quark.agent.call(list.answerThreadQuestion, {
          threadId: id,
          question: "q1",
          answers: { go: true },
        }),
      );
      assert.strictEqual(refused._tag, "PERMISSION_OFF");
      assert.deepStrictEqual(
        code.quark.agents.journal(agentKey).state.waiting.map((each) => each.id),
        ["q1"],
      );
    }),
  );

  it.effect("a kept worktree's delete leaves its folder, though its teardown ran", () =>
    Effect.gen(function* () {
      // The second look at its revision, inside Git's own turn, is the last
      // await before the folder goes.
      const code = yield* offAt("change-threads", {
        git: (args, since) => args[0] === "status" && since > 1,
      });
      const { id, membership } = yield* startedThread(code.quark, code.repository.id, "A copy");
      const path = folderOf(code.quark, id, membership);
      yield* write(path, { "work.txt": "keep" });
      yield* settledWorktrees(code.quark, id);
      const [row] = (yield* code.quark.call(threads.listWorktrees, {})).worktrees;
      if (row === undefined || row.facts._tag !== "read") throw new Error("No copy");
      const refused = yield* Effect.flip(
        code.quark.agent.call(threads.deleteWorktree, {
          membershipId: membership.id,
          revision: row.facts.revision,
        }),
      );
      assert.strictEqual(refused._tag, "PERMISSION_OFF");
      assert.isTrue(existsSync(path));
    }),
  );
});
