// Settling a thread by hand: refused while its agent works, its worktrees
// left alone while Undo is offered, then each removed or kept by Git's rule;
// a Code stopped meanwhile does the same at its next start, and Unsettle
// makes a removed worktree again on its branch.
import { existsSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { Poller } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { TestClock } from "effect/testing";
import { gitService } from "../../src/git/service.ts";
import { SETTLE_UNDO_MS, threadListService } from "../../src/list/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { write } from "../domain/testing.ts";
import {
  looked,
  mergedPull,
  openPulls,
  PULLS,
  prAnswers,
  threadIn,
  withGitHub,
} from "../git/git-testing.ts";
import type { Outside } from "../harness.ts";
import { eventually, readAgain, readUntil, withPrOn } from "../prs/prs-testing.ts";
import {
  type Code,
  FOREVER,
  folderOf,
  libAdded,
  membershipOf,
  running,
  settledWorktrees,
  setupEnded,
  standsSo,
  start,
  startedThread,
  threadOf,
  withCode,
  withRepository,
} from "../threads-testing.ts";

const UNDO = `${SETTLE_UNDO_MS} millis` as const;

/** Runs only hourly pollers (skipping sub-hourly local-changes, servers, and
 * sync pollers) so advancing TestClock by 7 days doesn't spin 140,000+ ticks. */
const hourlyOnly = Layer.succeed(Poller, {
  every: (gap, check) => {
    const run = Effect.scoped(check);
    const ms = Duration.toMillis(Duration.fromInputUnsafe(gap));
    if (ms >= 60 * 60 * 1000) {
      return Effect.forkScoped(
        Effect.forever(Effect.andThen(Effect.sleep(gap), Effect.exit(run))),
      ).pipe(Effect.as(run));
    }
    return Effect.succeed(run);
  },
});

/** Waits until the thread's membership's worktree is removed. */
const removed = (quark: Code, id: ThreadId, index = 0) =>
  quark.until(
    threadsService.threads,
    (threads) =>
      threads.find((each) => each.id === id)?.repositories[index]?.worktree._tag === "removed",
  );

describe("Settling a thread by hand", () => {
  it.effect("is refused while its agent works, and nothing moves", () =>
    Effect.gen(function* () {
      const { quark, repository, turn } = yield* withRepository();
      const { id } = yield* startedThread(quark, repository.id);
      const { agentKey } = yield* threadOf(quark, id);
      yield* turn(agentKey, true);
      yield* running(quark, agentKey, true);
      const refused = yield* Effect.flip(quark.call(threadListService.settle, { threadId: id }));
      assert.strictEqual(refused._tag, "AGENT_WORKING");
      assert.deepStrictEqual((yield* threadOf(quark, id)).place, { _tag: "active" });
    }),
  );

  it.effect("removes its worktree once Undo has passed, whatever its agent left or asks", () =>
    Effect.gen(function* () {
      const { quark, repository, stands } = yield* withRepository();
      for (const standing of ["input", "waiting"] as const) {
        const { id, membership } = yield* startedThread(quark, repository.id);
        const { agentKey } = yield* threadOf(quark, id);
        yield* stands(agentKey, standing);
        yield* standsSo(quark, agentKey, standing);
        yield* quark.call(threadListService.settle, { threadId: id });
        yield* TestClock.adjust(UNDO);
        const folder = folderOf(quark, id, membership);
        yield* eventually(() => !existsSync(folder), `The worktree going, ${standing}`);
        yield* removed(quark, id);
      }
    }),
  );

  it.effect("moves it at once and touches no worktree while Undo is offered", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id);
      yield* quark.call(threadListService.settle, { threadId: id });
      assert.deepStrictEqual((yield* threadOf(quark, id)).place, {
        _tag: "settled",
        at: 0,
        reason: "byHand",
      });
      yield* TestClock.adjust(SETTLE_UNDO_MS / 2);
      yield* quark.call(threadListService.unsettle, { threadId: id });
      yield* TestClock.adjust(UNDO);
      assert.deepStrictEqual((yield* threadOf(quark, id)).place, { _tag: "active" });
      assert.deepStrictEqual((yield* membershipOf(quark, id)).worktree, membership.worktree);
      assert.isTrue(existsSync(folderOf(quark, id, membership)));
    }),
  );

  it.effect(
    "once Undo has passed, removes a clean worktree and keeps one with changes, listed",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository();
        const { id, membership: busy } = yield* startedThread(quark, repository.id);
        const { membership: clean } = yield* libAdded(quark, id);
        yield* write(folderOf(quark, id, busy), { "notes.txt": "mine\n" });
        yield* quark.call(threadListService.settle, { threadId: id });
        yield* TestClock.adjust(UNDO);
        // The worktree with changes is settled first, in the thread's order.
        yield* removed(quark, id, 1);
        assert.isFalse(existsSync(folderOf(quark, id, clean)));
        assert.strictEqual((yield* membershipOf(quark, id)).worktree._tag, "present");
        assert.isTrue(existsSync(folderOf(quark, id, busy)));
        const rows = yield* quark.call(threadsService.worktrees);
        assert.deepStrictEqual(
          rows.map((row) => [row.membershipId, row.kept]),
          [[busy.id, true]],
        );
      }),
  );

  it.effect("cut short by a stop, is done at the next start by the same rule", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id);
      yield* quark.call(threadListService.settle, { threadId: id });
      yield* TestClock.adjust(SETTLE_UNDO_MS / 2);
      yield* quark.restart;
      // Still within its undo time: nothing yet.
      assert.isTrue(existsSync(folderOf(quark, id, membership)));
      yield* TestClock.adjust(UNDO);
      yield* removed(quark, id);
      assert.isFalse(existsSync(folderOf(quark, id, membership)));
    }),
  );
});

it.effect("a restored worktree with fresh edits cannot be deleted as kept after settling", () =>
  Effect.gen(function* () {
    const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
    const { id, membership } = yield* startedThread(quark, repository.id);
    yield* settledWorktrees(quark, id);
    yield* quark.call(threadsService.runSetup, { membershipId: membership.id });
    yield* setupEnded(quark, id, membership.id);
    const folder = folderOf(quark, id, membership);
    yield* write(folder, { "fresh.txt": "new work" });
    const [row] = yield* quark.call(threadsService.worktrees);
    assert.isFalse(row?.kept);
    if (row?.facts._tag !== "read") throw new Error("No worktree facts");
    const refused = yield* Effect.flip(
      quark.call(threadsService.removeKeptWorktree, {
        membershipId: membership.id,
        revision: "any",
      }),
    );
    assert.strictEqual(refused._tag, "WORKTREE_NOT_KEPT");
    assert.isTrue(existsSync(folder));
  }),
);

it.effect(
  "settle and thread deletion stop a running project script before removing its folder",
  () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        {
          ".matter/code.json": JSON.stringify({
            scripts: [{ name: "Dev", command: `echo listening && ${FOREVER}` }],
          }),
        },
        { answer: () => "confirmed" },
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      for (const by of ["settle", "delete"] as const) {
        const { id, membership } = yield* startedThread(quark, repository.id, by);
        const membershipId = membership.id;
        yield* quark.call(threadsService.runScript, { membershipId, name: "Dev" });
        yield* quark.until(
          threadsService.scriptRuns,
          (runs) => runs[membershipId]?.output.includes("listening") === true,
        );
        if (by === "settle") {
          yield* settledWorktrees(quark, id);
        } else {
          yield* quark.call(threadListService.delete, { threadIds: [id] });
        }
        assert.isFalse((yield* quark.read(threadsService.scriptRuns))[membershipId]?.running);
        assert.isFalse(existsSync(folderOf(quark, id, membership)));
      }
    }),
);

describe("Unsettling a thread", () => {
  it.effect("makes the worktree its settle removed again on its branch, as a setup", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id, "Come back");
      yield* settledWorktrees(quark, id);
      yield* quark.call(threadListService.unsettle, { threadId: id });
      const again = yield* setupEnded(quark, id, membership.id);
      assert.deepStrictEqual((yield* threadOf(quark, id)).place, { _tag: "active" });
      assert.strictEqual(
        again.worktree._tag === "present" && again.worktree.branch,
        "code/come-back",
      );
      assert.isTrue(existsSync(folderOf(quark, id, membership)));
    }),
  );

  it.effect("during the removal waits for it, then makes the worktree again", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const removing = yield* Deferred.make<void>();
      let settling = false;
      const { quark, repository } = yield* withRepository(
        {},
        {},
        {
          // The settle's removal is held; making the worktree removes what Git
          // had at its path first, which isn't.
          gitWaits: (args) =>
            settling && args[0] === "worktree" && args[1] === "remove"
              ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(removing))
              : undefined,
        },
      );
      const { id, membership } = yield* startedThread(quark, repository.id);
      yield* quark.call(threadListService.settle, { threadId: id });
      settling = true;
      yield* TestClock.adjust(UNDO);
      yield* Deferred.await(reached);
      const undo = yield* Effect.forkChild(
        quark.call(threadListService.unsettle, { threadId: id }),
      );
      yield* Deferred.succeed(removing, undefined);
      yield* Fiber.join(undo);
      // Back once the removal had ended, and made again at once.
      assert.isDefined((yield* quark.read(threadsService.settingUp))[membership.id]);
      const again = yield* setupEnded(quark, id, membership.id);
      assert.strictEqual(again.worktree._tag, "present");
      assert.isTrue(existsSync(folderOf(quark, id, membership)));
    }),
  );
});

describe("A settled thread shown", () => {
  it.effect("is read, not woken: its removed worktree stays removed and no setup runs", () =>
    Effect.gen(function* () {
      let ran = 0;
      const { quark, repository } = yield* withRepository(
        {},
        {},
        {
          gitWaits: () => {
            ran += 1;
            return undefined;
          },
        },
      );
      const { id, membership } = yield* startedThread(quark, repository.id);
      yield* quark.call(threadListService.settle, { threadId: id });
      yield* TestClock.adjust(UNDO);
      const before = (yield* removed(quark, id)).find((each) => each.id === id);
      ran = 0;
      yield* quark.call(threadsService.open, { threadId: id });
      assert.strictEqual(ran, 0);
      assert.deepStrictEqual(yield* quark.read(threadsService.settingUp), {});
      assert.deepStrictEqual((yield* threadOf(quark, id)).repositories, before?.repositories);
      assert.isFalse(existsSync(folderOf(quark, id, membership)));
    }),
  );
});

describe("A thread quiet for seven days", () => {
  it.effect("settles by itself, idle, with Undo, and its clean worktree goes as by hand", () =>
    Effect.gen(function* () {
      const { quark, repository, turn } = yield* withRepository({}, {}, { poller: hourlyOnly });
      const quiet = yield* startedThread(quark, repository.id, "Quiet one");
      const busy = yield* startedThread(quark, repository.id, "Busy one");
      const { agentKey } = yield* threadOf(quark, busy.id);
      yield* TestClock.adjust("6 days");
      // A turn on the busy one: something happened there.
      yield* turn(agentKey, true);
      yield* quark.until(threadListService.turns, (turns) => turns[agentKey]?._tag === "at");
      yield* turn(agentKey, false);
      yield* quark.until(threadListService.turns, (turns) => turns[agentKey]?._tag === "done");
      // Seven days to the hour since the quiet one was made: Code's hourly look settles it.
      yield* TestClock.adjust("1 day");
      const settled = yield* quark.until(
        threadsService.threads,
        (threads) => threads.find((each) => each.id === quiet.id)?.place._tag === "settled",
      );
      const place = settled.find((each) => each.id === quiet.id)?.place;
      assert.strictEqual(place?._tag === "settled" && place.reason, "idle");
      assert.strictEqual((yield* threadOf(quark, busy.id)).place._tag, "active");
      // Its worktree waits out the Undo, then goes as a settle by hand's would.
      assert.isTrue(existsSync(folderOf(quark, quiet.id, quiet.membership)));
      yield* TestClock.adjust(UNDO);
      yield* removed(quark, quiet.id);
    }),
  );

  it.effect("isn't settled by a check that waited on its lane behind a commit", () =>
    Effect.gen(function* () {
      let gate: Deferred.Deferred<void> | undefined;
      const reached = yield* Deferred.make<void>();
      const { quark, repository } = yield* withGitHub({
        poller: hourlyOnly,
        gitWaits: (args) =>
          args[0] === "commit" && gate !== undefined
            ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(gate))
            : undefined,
      });
      const { at, worktree } = yield* threadIn(quark, repository.id);
      // Five minutes short of seven quiet days.
      yield* TestClock.adjust("6 days");
      yield* TestClock.adjust("23 hours");
      yield* TestClock.adjust("55 minutes");
      yield* write(worktree, { "a.txt": "two\n" });
      const { shown } = yield* looked(quark, at);
      const held = yield* Deferred.make<void>();
      gate = held;
      const committing = yield* Effect.forkScoped(
        quark.call(gitService.commit, { ...at, shown, message: "Late work" }),
      );
      yield* Deferred.await(reached);
      // The hourly look finds it quiet and waits on its lane, behind the commit.
      yield* TestClock.adjust("5 minutes");
      gate = undefined;
      yield* Deferred.succeed(held, undefined);
      yield* Fiber.join(committing);
      // The next look, an hour on, is the one that would settle it, and doesn't either.
      yield* TestClock.adjust("1 hour");
      assert.strictEqual((yield* threadOf(quark, at.threadId)).place._tag, "active");
    }),
  );

  it.effect("settles by itself with a server its agent left running, not with a question", () =>
    Effect.gen(function* () {
      const { quark, stands } = yield* withCode({}, { poller: hourlyOnly });
      const [left, asks] = [yield* start(quark, null, "Left"), yield* start(quark, null, "Asks")];
      for (const [id, standing] of [
        [left, "waiting"],
        [asks, "input"],
      ] as const) {
        const { agentKey } = yield* threadOf(quark, id);
        yield* stands(agentKey, standing);
        yield* standsSo(quark, agentKey, standing);
      }
      yield* TestClock.adjust("7 days");
      yield* TestClock.adjust("1 hour");
      yield* eventually(
        () => Effect.map(threadOf(quark, left), ({ place }) => place._tag === "settled"),
        "The thread settling",
      );
      assert.strictEqual((yield* threadOf(quark, asks)).place._tag, "active");
    }),
  );

  it.effect("moved back by hand starts its seven days again", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode({}, { poller: hourlyOnly });
      const id = yield* start(quark, null, "Quiet");
      const settledOf = (threads: readonly Thread[], which: ThreadId) => {
        const place = threads.find((each) => each.id === which)?.place;
        return place?._tag === "settled" ? place.at : null;
      };
      yield* TestClock.adjust("7 days");
      yield* TestClock.adjust("1 hour");
      yield* quark.until(threadsService.threads, (threads) => settledOf(threads, id) !== null);
      const back = yield* Clock.currentTimeMillis;
      yield* quark.call(threadListService.unsettle, { threadId: id });
      // Started as it moves back: quiet as long as it, from then.
      const twin = yield* start(quark, null, "Twin");
      yield* TestClock.adjust("7 days");
      yield* TestClock.adjust("1 hour");
      const both = yield* quark.until(
        threadsService.threads,
        (threads) => settledOf(threads, twin) !== null && settledOf(threads, id) !== null,
      );
      assert.isAtLeast(settledOf(both, id) ?? 0, back + 7 * 24 * 60 * 60 * 1000);
    }),
  );
});

describe("A thread whose pull request merged while its agent works", () => {
  /** Such a thread, just settled, its agent still in its turn. */
  const justMerged = Effect.gen(function* () {
    const answers: Record<string, NonNullable<Outside["answers"]>[string]> = {
      ...prAnswers(),
      [openPulls("code/fix-login")]: { body: "[]" },
      [`POST ${PULLS}`]: "github/pull-15001.json",
    };
    const code = yield* withPrOn(yield* withGitHub({ answers }));
    const { quark, at, worktree } = code;
    const id = at.threadId;
    const { agentKey } = yield* threadOf(quark, id);
    const works = (now: boolean) =>
      Effect.andThen(code.turn(agentKey, now), standsSo(quark, agentKey, now ? "working" : null));
    /** Moves the clock on, with time for Git to have removed what it would. */
    const later = (by: Duration.Input) =>
      Effect.andThen(
        TestClock.adjust(by),
        Effect.promise(() => new Promise((done) => setTimeout(done, 300))),
      );
    yield* readUntil(quark, (state) => state === "open");
    yield* works(true);
    answers[`${PULLS}/15001`] = mergedPull();
    yield* readAgain(quark);
    yield* quark.until(
      threadsService.threads,
      (threads) => threads.find((each) => each.id === id)?.place._tag === "settled",
    );
    /** Stands so, at no turn, as Code has heard it. */
    const stands = (standing: Parameters<typeof code.stands>[1]) =>
      Effect.andThen(code.stands(agentKey, standing), standsSo(quark, agentKey, standing));
    return { quark, id, worktree, works, stands, later };
  });

  /** The same with its Undo passed. */
  const mergedMidTurn = Effect.gen(function* () {
    const merged = yield* justMerged;
    yield* merged.later(UNDO);
    assert.isTrue(existsSync(merged.worktree));
    return merged;
  });

  it.effect("keeps its worktree while work it left goes on, then ten seconds more", () =>
    Effect.gen(function* () {
      const { quark, id, worktree, works, stands, later } = yield* mergedMidTurn;
      yield* later("2 hours");
      yield* stands("waiting");
      yield* later("30 minutes");
      yield* works(false);
      yield* later("9900 millis");
      assert.isTrue(existsSync(worktree));
      yield* later("100 millis");
      yield* eventually(() => !existsSync(worktree), "The worktree going");
      yield* removed(quark, id);
    }),
  );

  it.effect("loses it an hour after its turn, whatever still goes on or waits on the person", () =>
    Effect.gen(function* () {
      const { quark, id, worktree, stands, later } = yield* mergedMidTurn;
      for (const standing of ["waiting", "input", "approval", "setup", "connecting"] as const) {
        yield* stands(standing);
        yield* later("11 minutes");
        assert.isTrue(existsSync(worktree), standing);
      }
      yield* later("5 minutes");
      yield* eventually(() => !existsSync(worktree), "The worktree going");
      yield* removed(quark, id);
    }),
  );

  it.effect("loses it only after ten seconds of rest that no turn broke", () =>
    Effect.gen(function* () {
      const { quark, id, worktree, works, later } = yield* mergedMidTurn;
      yield* works(false);
      yield* later("1 second");
      yield* works(true);
      yield* later("8500 millis");
      yield* works(false);
      yield* later("9900 millis");
      assert.isTrue(existsSync(worktree));
      yield* later("100 millis");
      yield* removed(quark, id);
    }),
  );

  it.effect("has those ten seconds past its Undo too, when its turn ends just before", () =>
    Effect.gen(function* () {
      const { quark, id, worktree, works, later } = yield* justMerged;
      yield* later("9 seconds");
      yield* works(false);
      yield* later("9900 millis");
      assert.isTrue(existsSync(worktree));
      yield* later("100 millis");
      yield* removed(quark, id);
    }),
  );

  it.effect("keeps its worktree through that turn and one right after, then loses it", () =>
    Effect.gen(function* () {
      const { quark, id, worktree, works, later } = yield* mergedMidTurn;
      yield* later("1 hour");
      assert.isTrue(existsSync(worktree));
      yield* works(false);
      yield* later("1 second");
      // A message that waited in its queue: the agent is at it again at once.
      yield* works(true);
      yield* later("1 hour");
      assert.isTrue(existsSync(worktree));
      yield* works(false);
      yield* later(UNDO);
      yield* eventually(() => !existsSync(worktree), "The worktree going");
      yield* removed(quark, id);
    }),
  );

  it.effect("keeps its worktree once moved back, however its turn ends", () =>
    Effect.gen(function* () {
      const { quark, id, worktree, works, later } = yield* mergedMidTurn;
      yield* quark.call(threadListService.unsettle, { threadId: id });
      yield* works(false);
      yield* later("1 hour");
      assert.isTrue(existsSync(worktree));
      assert.strictEqual((yield* membershipOf(quark, id)).worktree._tag, "present");
    }),
  );

  it.effect("goes whole when deleted as its turn ends", () =>
    Effect.gen(function* () {
      const { quark, id, worktree, works, later } = yield* mergedMidTurn;
      yield* works(false);
      yield* quark.call(threadListService.delete, { threadIds: [id] });
      yield* later("1 hour");
      assert.isFalse(existsSync(worktree));
      assert.isUndefined(
        (yield* quark.read(threadsService.threads)).find((each) => each.id === id),
      );
    }),
  );

  it.effect("loses its worktree at the next start, which its turn didn't outlive", () =>
    Effect.gen(function* () {
      const { quark, id, worktree, later } = yield* mergedMidTurn;
      yield* quark.restart;
      yield* later(UNDO);
      yield* removed(quark, id);
      assert.isFalse(existsSync(worktree));
    }),
  );
});
