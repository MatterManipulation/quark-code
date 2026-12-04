// Cleanup on real Git: a subagent's worktree goes once merged into its
// thread's branch and the thread is quiet, by the settle rule and never under
// a working agent; a worktree settling kept goes N days after its thread
// settled, by the keep-when choice; branches stay, and each run's report says
// what it did.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";
import { type CleanupReport, COPY_QUIET_MS } from "../../src/list/cleanup-rules.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { threadsService } from "../../src/threads/service.ts";
import { copyFolder, copyIn, opened, rowOf } from "../copies-testing.ts";
import { offScreen, write } from "../domain/testing.ts";
import {
  type Code,
  commit,
  folderOf,
  git,
  settledWorktrees,
  startedThread,
  threadOf,
  withRepository,
} from "../threads-testing.ts";

const DAY = 24 * 60 * 60 * 1000;

const atRest = (quark: Code, key: string) =>
  quark.until(threadsService.agents, (agents) => {
    const agent = agents[key];
    return agent?._tag === "open" && !agent.running;
  });

/** The entry of the run for this branch. */
const entryOf = (report: CleanupReport, branch: string) => {
  const found = report.entries.find((each) => each.branch === branch);
  if (found === undefined) throw new Error(`No entry for ${branch}`);
  return found;
};

describe("The merged subagents rule", () => {
  it.effect("removes a merged copy after an hour of quiet, keeps the rest, and says why", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, {}, { poller: offScreen });
      const { id, membership } = yield* startedThread(quark, repository.id);
      const own = folderOf(quark, id, membership);
      const clone = join(quark.dataDir, "c", repository.id);
      // Nothing committed; committed and merged into the thread's branch;
      // committed and not merged; nothing committed, with a new file.
      const untouched = yield* copyIn(quark, id, "Untouched");
      const merged = yield* copyIn(quark, id, "Merged");
      yield* commit(copyFolder(quark, merged.copy), { "merged.txt": "in\n" });
      git(own, "merge", "--quiet", "--no-edit", rowOf(quark, merged.copy).branch);
      const unmerged = yield* copyIn(quark, id, "Unmerged");
      yield* commit(copyFolder(quark, unmerged.copy), { "later.txt": "later\n" });
      const dirty = yield* copyIn(quark, id, "Dirty");
      yield* write(copyFolder(quark, dirty.copy), { "new.txt": "new\n" });
      yield* atRest(quark, (yield* threadOf(quark, id)).agentKey);
      const folders = [untouched, merged, unmerged, dirty].map(({ copy }) =>
        copyFolder(quark, copy),
      );

      // Quiet for less than an hour: none is due.
      const early = yield* quark.call(threadsService.cleanUpNow);
      assert.deepStrictEqual(early.counts, { removed: 0, kept: 0, failed: 0 });
      assert.isTrue(folders.every((folder) => existsSync(folder)));

      yield* TestClock.adjust(COPY_QUIET_MS);
      const report = yield* quark.call(threadsService.cleanUpNow);
      assert.strictEqual(report.trigger, "manual");
      assert.deepStrictEqual(report.counts, { removed: 2, kept: 2, failed: 0 });
      for (const { copy } of [untouched, merged]) {
        const done = entryOf(report, rowOf(quark, copy).branch);
        assert.strictEqual(done.why, "Merged into its thread's branch.");
        assert.isAbove(done.bytes ?? 0, 0);
        assert.deepInclude(rowOf(quark, copy), { worktree: "removed", settling: null });
      }
      assert.strictEqual(
        entryOf(report, rowOf(quark, unmerged.copy).branch).why,
        "Kept: not merged into its thread's branch.",
      );
      const kept = entryOf(report, rowOf(quark, dirty.copy).branch);
      assert.deepInclude(kept, { why: "Kept: uncommitted changes.", subagent: "Dirty" });
      assert.deepStrictEqual(
        folders.map((folder) => existsSync(folder)),
        [false, false, true, true],
      );
      // Branches stay, and the last run is what the page reads.
      assert.include(git(clone, "branch", "--list"), rowOf(quark, merged.copy).branch);
      assert.deepStrictEqual(yield* quark.read(threadsService.cleanupReport), report);
      // A new message to its subagent makes it again on its branch.
      yield* opened(quark, merged.copy);
      assert.isTrue(existsSync(join(copyFolder(quark, merged.copy), "merged.txt")));
    }),
  );

  it.effect("keeps a copy while its thread's agent works, and none when the rule is off", () =>
    Effect.gen(function* () {
      const { quark, repository, turn } = yield* withRepository({}, {}, { poller: offScreen });
      const { id } = yield* startedThread(quark, repository.id);
      const { copy } = yield* copyIn(quark, id, "Helper");
      const { agentKey } = yield* threadOf(quark, id);
      // Matter lists a working subagent as its thread's agent running.
      yield* turn(agentKey, true);
      yield* quark.until(threadsService.agents, (agents) => {
        const agent = agents[agentKey];
        return agent?._tag === "open" && agent.running;
      });
      yield* TestClock.adjust(COPY_QUIET_MS);
      const working = yield* quark.call(threadsService.cleanUpNow);
      assert.strictEqual(
        entryOf(working, rowOf(quark, copy).branch).why,
        "Kept: its thread is working.",
      );
      yield* turn(agentKey, false);
      yield* atRest(quark, agentKey);
      yield* quark.call(threadsService.setStorageRules, {
        rules: { mergedCopies: false, keptAfterDays: null, keepWhen: "uncommitted" },
      });
      yield* TestClock.adjust(COPY_QUIET_MS);
      const off = yield* quark.call(threadsService.cleanUpNow);
      assert.deepStrictEqual(off.entries, []);
      assert.isTrue(existsSync(copyFolder(quark, copy)));
      // The list shows an active thread's copy, and what cleanup would do.
      const rows = yield* quark.call(threadsService.worktrees);
      const row = rows.find((each) => each.membershipId === rowOf(quark, copy).id);
      assert.deepInclude(row, { subagent: "Helper", kept: false, cleanup: null });
    }),
  );

  it.effect("runs on its own in Code's hourly check", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id } = yield* startedThread(quark, repository.id);
      const { copy } = yield* copyIn(quark, id, "Helper");
      yield* atRest(quark, (yield* threadOf(quark, id)).agentKey);
      const rows = yield* quark.call(threadsService.worktrees);
      assert.include(
        rows.find((each) => each.membershipId === rowOf(quark, copy).id)?.cleanup ?? "",
        "once merged",
      );
      yield* TestClock.adjust(COPY_QUIET_MS);
      const report = yield* quark.until(
        threadsService.cleanupReport,
        (last) => last !== null && last.counts.removed === 1,
      );
      assert.strictEqual(report?.trigger, "automatic");
      assert.isFalse(existsSync(copyFolder(quark, copy)));
    }),
  );
});

describe("The kept worktrees rule", () => {
  it.effect("removes a kept worktree days after settling, by the keep-when choice", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, {}, { poller: offScreen });
      const { id, membership } = yield* startedThread(quark, repository.id);
      const path = folderOf(quark, id, membership);
      const clone = join(quark.dataDir, "c", repository.id);
      yield* write(path, { "notes.txt": "new\n" });
      yield* settledWorktrees(quark, id);
      assert.isTrue(existsSync(path));
      yield* quark.call(threadsService.setStorageRules, {
        rules: { mergedCopies: true, keptAfterDays: 1, keepWhen: "uncommitted" },
      });
      // Not due yet, then due and kept by its new file.
      assert.deepStrictEqual((yield* quark.call(threadsService.cleanUpNow)).entries, []);
      const [listed] = yield* quark.call(threadsService.worktrees);
      assert.isNull(listed?.cleanup);
      yield* TestClock.adjust(DAY);
      const keeps = yield* quark.call(threadsService.cleanUpNow);
      assert.strictEqual(entryOf(keeps, "code/go").why, "Kept: uncommitted changes.");
      assert.isTrue(existsSync(path));
      // Edited tracked files alone keep one: a new file goes with it.
      yield* quark.call(threadsService.setStorageRules, {
        rules: { mergedCopies: true, keptAfterDays: 1, keepWhen: "tracked" },
      });
      const [due] = yield* quark.call(threadsService.worktrees);
      assert.strictEqual(due?.cleanup, "Cleanup removes it at its next run.");
      const removed = yield* quark.call(threadsService.cleanUpNow);
      assert.deepInclude(entryOf(removed, "code/go"), {
        outcome: "removed",
        why: "Settled 1 day ago.",
      });
      assert.isAbove(removed.bytesFreed, 0);
      assert.isFalse(existsSync(path));
      assert.include(git(clone, "branch", "--list"), "code/go");
      const thread = yield* threadOf(quark, id);
      assert.strictEqual(thread.repositories[0]?.worktree._tag, "removed");
    }),
  );

  it.effect("keeps one with an edited tracked file, or commits on no branch", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, {}, { poller: offScreen });
      const { id, membership } = yield* startedThread(quark, repository.id);
      const path = folderOf(quark, id, membership);
      yield* write(path, { "README.md": "changed\n" });
      yield* settledWorktrees(quark, id);
      yield* quark.call(threadsService.setStorageRules, {
        rules: { mergedCopies: true, keptAfterDays: 0, keepWhen: "tracked" },
      });
      const edited = yield* quark.call(threadsService.cleanUpNow);
      assert.strictEqual(entryOf(edited, "code/go").why, "Kept: edited tracked files.");
      git(path, "checkout", "--quiet", "--", "README.md");
      git(path, "checkout", "--quiet", "--detach");
      yield* commit(path, { "loose.txt": "loose\n" });
      const loose = yield* quark.call(threadsService.cleanUpNow);
      assert.strictEqual(entryOf(loose, "code/go").why, "Kept: commits on no branch.");
      assert.isTrue(existsSync(join(path, "loose.txt")));
    }),
  );
});

describe("A cleanup's own run", () => {
  it.effect("goes by the rules the agent's card showed, not ones changed while it was open", () =>
    Effect.gen(function* () {
      let during: Effect.Effect<unknown> = Effect.void;
      const { quark, repository } = yield* withRepository(
        {},
        {
          permissions: { "change-threads": true },
          answer: () =>
            Effect.as(
              Effect.suspend(() => during),
              "confirmed",
            ),
        },
        { poller: offScreen },
      );
      const { id, membership } = yield* startedThread(quark, repository.id);
      const path = folderOf(quark, id, membership);
      yield* write(path, { "notes.txt": "new\n" });
      yield* settledWorktrees(quark, id);
      // On the card: merged subagents' worktrees only. Kept ones are turned
      // on while it waits.
      during = Effect.orDie(
        quark.call(threadsService.setStorageRules, {
          rules: { mergedCopies: true, keptAfterDays: 0, keepWhen: "tracked" },
        }),
      );
      const shown = yield* quark.agent.call(threadsService.cleanUpWorktrees);
      assert.include(String(quark.asked.at(-1)?.input.summary), "subagents' worktrees merged");
      assert.notInclude(String(quark.asked.at(-1)?.input.summary), "settling kept");
      assert.deepStrictEqual(shown.entries, []);
      assert.isTrue(existsSync(path));
      // The rules now on take it at the next run.
      const next = yield* quark.call(threadsService.cleanUpNow);
      assert.strictEqual(entryOf(next, "code/go").outcome, "removed");
    }),
  );

  it.effect("makes a merged copy again on the branch its subagent moved to", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, {}, { poller: offScreen });
      const { id, membership } = yield* startedThread(quark, repository.id);
      const { copy } = yield* copyIn(quark, id, "Mover");
      const folder = copyFolder(quark, copy);
      git(folder, "switch", "--quiet", "-c", "its-own");
      yield* commit(folder, { "done.txt": "done\n" });
      git(folderOf(quark, id, membership), "merge", "--quiet", "--no-edit", "its-own");
      yield* atRest(quark, (yield* threadOf(quark, id)).agentKey);
      yield* TestClock.adjust(COPY_QUIET_MS);
      const report = yield* quark.call(threadsService.cleanUpNow);
      assert.strictEqual(report.counts.removed, 1);
      assert.deepInclude(rowOf(quark, copy), { worktree: "removed", branch: "its-own" });
      yield* opened(quark, copy);
      assert.isTrue(existsSync(join(folder, "done.txt")));
    }),
  );

  it.effect("reports a failed teardown as failed, in its words", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        {
          ".matter/code.json": JSON.stringify({
            teardown: `node -e "console.log('port still held'); process.exit(3)"`,
          }),
        },
        { answer: () => "confirmed" },
        { poller: offScreen },
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const { id } = yield* startedThread(quark, repository.id);
      const { copy } = yield* copyIn(quark, id, "Helper");
      yield* atRest(quark, (yield* threadOf(quark, id)).agentKey);
      yield* TestClock.adjust(COPY_QUIET_MS);
      const report = yield* quark.call(threadsService.cleanUpNow);
      assert.deepStrictEqual(report.counts, { removed: 0, kept: 0, failed: 1 });
      const failed = entryOf(report, rowOf(quark, copy).branch);
      assert.strictEqual(failed.outcome, "failed");
      assert.include(failed.why, "The repository's teardown failed");
      assert.include(failed.why, "port still held");
      assert.isTrue(existsSync(copyFolder(quark, copy)));
    }),
  );
});
