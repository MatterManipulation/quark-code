// Edit from here: the conversation goes back to the end of a turn as a fork
// of the thread's agent, the files with it when the person asks, both or
// neither.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { PersonOptions } from "@matter/testing";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { threadListService } from "../../src/list/service.ts";
import { reviewService } from "../../src/review/service.ts";
import type { LineThreadId, ThreadId } from "../../src/stored/ids.ts";
import type { Outside } from "../harness.ts";
import {
  type Code,
  folderOf,
  git,
  inStore,
  startedThread,
  threadOf,
  withRepository,
} from "../threads-testing.ts";

const checked = (quark: Code, id: ThreadId, count: number) =>
  quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= count);

/** A thread whose agent wrote `first.txt` in turn 1 (point 1) and
 * `second.txt` in turn 2 (point 2). */
const afterTwoTurns = (answer: NonNullable<PersonOptions["answer"]>, outside: Outside = {}) =>
  Effect.gen(function* () {
    const code = yield* withRepository({}, { answer }, outside);
    const { id, membership } = yield* startedThread(code.quark, code.repository.id);
    const { agentKey } = yield* threadOf(code.quark, id);
    const folder = folderOf(code.quark, id, membership);
    for (const [n, file] of [
      [1, "first.txt"],
      [2, "second.txt"],
    ] as const) {
      yield* code.turn(agentKey, true);
      yield* checked(code.quark, id, n * 2 - 1);
      writeFileSync(join(folder, file), `${file}\n`);
      yield* code.turn(agentKey, false);
      yield* checked(code.quark, id, n * 2);
    }
    return { ...code, id, folder, agentKey };
  });

const earlier = (quark: Code, id: ThreadId) =>
  inStore(quark, (db) =>
    (
      db.prepare("SELECT agent_key FROM earlier_agents WHERE thread_id = ?").all(id) as {
        agent_key: string;
      }[]
    ).map((row) => row.agent_key),
  );

describe("Edit from here", () => {
  it.effect("a comment waiting behind it goes to the agent it moved the thread to (D)", () =>
    Effect.gen(function* () {
      const seen = yield* Queue.unbounded<string>();
      const release = yield* Deferred.make<void>();
      let holding = false;
      let held = false;
      const code = yield* afterTwoTurns(
        // The yes; from here Git is watched, and the Edit held at its first command in the lane.
        () =>
          Effect.sync(() => {
            holding = true;
            return "confirmed" as const;
          }),
        {
          gitWaits: (args) => {
            if (!holding) return undefined;
            const first = !held;
            held = true;
            return Effect.andThen(
              Queue.offer(seen, args.join(" ")),
              first ? Deferred.await(release) : Effect.void,
            );
          },
        },
      );
      const { quark, id, folder, told, sentTimes, agentKey } = code;
      writeFileSync(join(folder, "README.md"), "changed\n");
      const [section] = yield* quark.call(reviewService.thread, { threadId: id });
      if (section?.shown._tag !== "compared") throw new Error("not compared");
      const { comparison } = section.shown;
      const editing = yield* Effect.forkChild(
        quark.call(reviewService.editFrom, { threadId: id, point: 2, files: false }),
      );
      yield* Queue.take(seen);
      const before = told.length;
      // The comment is read while the Edit holds the thread, then waits for it.
      const commenting = yield* Effect.forkChild(
        quark.call(reviewService.comment, {
          threadId: id,
          comparison,
          lineThread: "lediting0001" as LineThreadId,
          pair: "p",
          id: "c1",
          path: "README.md",
          range: { side: "old", from: 1, to: 1 },
          text: "Why this?",
        }),
      );
      yield* Queue.take(seen);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(editing);
      yield* Fiber.join(commenting);
      yield* sentTimes(before + 1);
      const moved = (yield* threadOf(quark, id)).agentKey;
      assert.notStrictEqual(moved, agentKey);
      assert.deepStrictEqual(
        told.slice(before).map((each) => [each.key, each.id]),
        [[moved, "c1"]],
      );
    }),
  );

  it.effect("forks at the turn's id, puts the files back, and moves the thread to the fork", () =>
    Effect.gen(function* () {
      const { quark, id, folder, agentKey, forks } = yield* afterTwoTurns(() => "confirmed");
      const history = yield* quark.call(reviewService.history, { threadId: id });
      assert.deepStrictEqual(
        history.map((each) => each.edit),
        [true, false],
      );

      yield* quark.call(reviewService.editFrom, { threadId: id, point: 1, files: true });

      const [fork] = forks;
      assert.deepStrictEqual(fork && { from: fork.from, turn: fork.turn }, {
        from: agentKey,
        turn: `turn-${agentKey}-1`,
      });
      assert.isTrue(existsSync(join(folder, "first.txt")));
      assert.isFalse(existsSync(join(folder, "second.txt")));
      assert.strictEqual((yield* threadOf(quark, id)).agentKey, fork?.key);
      assert.deepStrictEqual(earlier(quark, id), [agentKey]);
      // The earlier agent's turns are another conversation's: none starts an edit now.
      assert.isFalse(
        (yield* quark.call(reviewService.history, { threadId: id })).some((each) => each.edit),
      );
    }),
  );

  it.effect("with the conversation only, leaves the files as they are", () =>
    Effect.gen(function* () {
      const { quark, id, folder, forks, agentKey } = yield* afterTwoTurns(() => "confirmed");
      writeFileSync(join(folder, "mine.txt"), "mine\n");
      yield* quark.call(reviewService.editFrom, { threadId: id, point: 2, files: false });
      assert.deepStrictEqual(
        forks.map((fork) => fork.turn),
        [`turn-${agentKey}-2`],
      );
      assert.isTrue(existsSync(join(folder, "mine.txt")));
      assert.isTrue(existsSync(join(folder, "second.txt")));
      assert.strictEqual((yield* threadOf(quark, id)).agentKey, forks[0]?.key);
    }),
  );

  it.effect("with the files, from a turn they still match, forks with nothing to put back", () =>
    Effect.gen(function* () {
      const { quark, id, forks } = yield* afterTwoTurns(() => "confirmed");
      yield* quark.call(reviewService.editFrom, { threadId: id, point: 2, files: true });
      assert.strictEqual((yield* threadOf(quark, id)).agentKey, forks[0]?.key);
    }),
  );

  it.effect("refuses before it forks when a file changed while the card was open", () =>
    Effect.gen(function* () {
      let folder = "";
      const code = yield* afterTwoTurns(() =>
        Effect.sync(() => {
          // The person edits a file the restore would write while the card is open.
          writeFileSync(join(folder, "second.txt"), "mine now\n");
          return "confirmed" as const;
        }),
      );
      folder = code.folder;
      const refused = yield* Effect.flip(
        code.quark.call(reviewService.editFrom, {
          threadId: code.id,
          point: 1,
          files: true,
        }),
      );
      assert.strictEqual(refused._tag, "THREAD_CHANGED");
      assert.lengthOf(code.forks, 0);
      assert.strictEqual(readFileSync(join(folder, "second.txt"), "utf8"), "mine now\n");
      assert.strictEqual((yield* threadOf(code.quark, code.id)).agentKey, code.agentKey);
      assert.deepStrictEqual(earlier(code.quark, code.id), []);
    }),
  );

  it.effect(
    "with the files from a turn they match, refuses a file added while the card was open (F)",
    () =>
      Effect.gen(function* () {
        let folder = "";
        const code = yield* afterTwoTurns(() =>
          Effect.sync(() => {
            writeFileSync(join(folder, "late.txt"), "late\n");
            return "confirmed" as const;
          }),
        );
        folder = code.folder;
        const refused = yield* Effect.exit(
          code.quark.call(reviewService.editFrom, {
            threadId: code.id,
            point: 2,
            files: true,
          }),
        );
        assert.lengthOf(code.forks, 0);
        assert.include(String(refused), "THREAD_CHANGED");
        assert.isTrue(existsSync(join(folder, "late.txt")));
      }),
  );

  it.effect(
    "a second Edit answered while the first's card waits wins; the first touches nothing (C)",
    () =>
      Effect.gen(function* () {
        let second: Effect.Effect<void> = Effect.void;
        let asked = 0;
        const code = yield* afterTwoTurns(() =>
          Effect.suspend(() => {
            asked += 1;
            // The first card waits while a second Edit, of the conversation only, runs through.
            return asked === 1 ? second : Effect.void;
          }).pipe(Effect.as("confirmed" as const)),
        );
        second = code.quark
          .call(reviewService.editFrom, { threadId: code.id, point: 2, files: false })
          .pipe(Effect.orDie);
        const stale = yield* Effect.exit(
          code.quark.call(reviewService.editFrom, {
            threadId: code.id,
            point: 1,
            files: true,
          }),
        );
        // Its restore would have taken second.txt back out from under the working fork.
        assert.isTrue(existsSync(join(code.folder, "second.txt")));
        assert.include(String(stale), "THREAD_CHANGED");
        assert.lengthOf(code.forks, 1);
        assert.strictEqual((yield* threadOf(code.quark, code.id)).agentKey, code.forks[0]?.key);
      }),
  );

  it.effect("is refused when the branch moved and a turn began while it took its checkpoint", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<void>();
      let armed = false;
      const code = yield* afterTwoTurns(
        () =>
          Effect.sync(() => {
            armed = true;
            return "confirmed" as const;
          }),
        {
          gitWaits: (args) => {
            if (!armed || args[0] !== "commit-tree") return undefined;
            armed = false;
            return Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(gate));
          },
        },
      );
      const editing = yield* Effect.forkChild(
        Effect.exit(
          code.quark.call(reviewService.editFrom, {
            threadId: code.id,
            point: 1,
            files: true,
          }),
        ),
      );
      yield* Deferred.await(reached);
      git(code.folder, "switch", "--quiet", "-c", "elsewhere");
      yield* code.turn(code.agentKey, true);
      yield* Deferred.succeed(gate, undefined);
      const edited = yield* Fiber.join(editing);
      assert.isTrue(existsSync(join(code.folder, "second.txt")));
      assert.match(String(edited), /THREAD_CHANGED|AGENT_WORKING/);
      // The fork it made is taken back, and the thread keeps its agent.
      assert.deepStrictEqual(
        code.deleted,
        code.forks.map((fork) => fork.key),
      );
      assert.strictEqual((yield* threadOf(code.quark, code.id)).agentKey, code.agentKey);
    }),
  );

  it.effect("stopped after it forked, takes the fork back (E)", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<void>();
      let forked = () => false;
      const code = yield* afterTwoTurns(() => "confirmed", {
        // Once the fork is made, Git's next step (the restore's) is held.
        gitWaits: () =>
          forked()
            ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(gate))
            : undefined,
      });
      forked = () => code.forks.length > 0;
      const editing = yield* Effect.forkChild(
        code.quark.call(reviewService.editFrom, {
          threadId: code.id,
          point: 1,
          files: true,
        }),
      );
      yield* Deferred.await(reached);
      // Stopped while Git is held; Git then goes on and the stop lands.
      const stopping = yield* Effect.forkChild(Fiber.interrupt(editing));
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(stopping);
      assert.deepStrictEqual(
        code.deleted,
        code.forks.map((fork) => fork.key),
      );
      assert.lengthOf(code.forks, 1);
      assert.strictEqual((yield* threadOf(code.quark, code.id)).agentKey, code.agentKey);
    }),
  );

  it.effect("starts only at the end of a turn of the thread's agent", () =>
    Effect.gen(function* () {
      const { quark, id, folder, forks } = yield* afterTwoTurns(() => "confirmed");
      writeFileSync(join(folder, "mine.txt"), "mine\n");
      yield* quark.call(reviewService.restore, {
        threadId: id,
        target: { kind: "thread", point: 2 },
      });
      const before = (yield* quark.call(reviewService.history, { threadId: id })).at(-1);
      assert.strictEqual(before?.kind, "before restore");
      const refused = yield* Effect.flip(
        quark.call(reviewService.editFrom, {
          threadId: id,
          point: before?.point ?? 0,
          files: false,
        }),
      );
      assert.strictEqual(refused._tag, "TURN_NOT_FORKABLE");
      assert.lengthOf(forks, 0);
    }),
  );
  it.effect("a deleted thread takes the agents it had before an edit with it", () =>
    Effect.gen(function* () {
      const { quark, id, agentKey, forks, deleted } = yield* afterTwoTurns(() => "confirmed");
      yield* quark.call(reviewService.editFrom, { threadId: id, point: 1, files: false });
      const fork = forks[0]?.key ?? "";

      yield* quark.call(threadListService.delete, { threadIds: [id] });

      assert.sameMembers(deleted, [fork, agentKey]);
    }),
  );
});
