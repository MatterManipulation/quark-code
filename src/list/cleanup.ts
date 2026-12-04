// Settings → Storage's cleanup: one run looks at every worktree Code has and
// removes what the person's rules say may go (T3's storage cleanup, with
// Code's two rules; its others are what settling already does). A subagent's
// worktree goes by the settle rule once merged into its thread's branch; a
// worktree settling kept goes changes and all after N days, through
// Delete now's own step. Nothing here removes a branch.
import type { StateWriteFailed } from "@matter/sdk";
import { type QuarkState, State } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import type { Guard } from "../allowed.ts";
import { Git } from "../domain/git/git.ts";
import type { Worktree } from "../domain/thread.ts";
import { FolderTaken, SettleFailed, TeardownFailed } from "../domain/worktrees/failures.ts";
import { Worktrees } from "../domain/worktrees/worktrees.ts";
import { Repositories } from "../repositories/repositories.ts";
import type { StoreFailed } from "../stored/failures.ts";
import { exists, Paths } from "../stored/paths.ts";
import { ThreadAgents } from "../threads/agents.ts";
import { Copies } from "../threads/copies.ts";
import { Listed, type Present, settlingOf } from "../threads/listed.ts";
import { ProjectScripts } from "../threads/project-scripts.ts";
import { threadsService } from "../threads/service.ts";
import { Setups } from "../threads/setups.ts";
import { Threads } from "../threads/threads.ts";
import {
  anyRule,
  type CleanupEntry,
  type CleanupReport,
  copyDue,
  DEFAULT_RULES,
  daysSince,
  keptBy,
  keptDue,
  reportOf,
  type StorageRules,
  WHY,
} from "./cleanup-rules.ts";

type Live = Effect.Success<(typeof ThreadAgents.Service)["state"]["get"]>;

export class Cleanup extends Context.Service<
  Cleanup,
  {
    /** The person's rules, `storage.json`. */
    readonly rules: QuarkState<typeof threadsService.storageRules, StateWriteFailed>;
    /** What the last run did; none before the first. */
    readonly report: QuarkState<typeof threadsService.cleanupReport>;
    /** One run over every worktree by `rules`, after any run under way: what
     * it did, kept as the last report. A worktree that fails is in it, and
     * holds no other up. `guard` comes before each removal. The caller reads
     * the rules, so a card's run goes by the rules its card showed. */
    readonly sweep: (
      trigger: CleanupReport["trigger"],
      rules: StorageRules,
      guard: Guard,
    ) => Effect.Effect<CleanupReport, StoreFailed>;
  }
>()("@matter/code/Cleanup") {
  static readonly layer = Layer.effect(
    Cleanup,
    Effect.gen(function* () {
      const rules = yield* State.stored(threadsService.storageRules, {
        file: "storage.json",
        initial: DEFAULT_RULES,
      });
      const report = yield* State.memory(threadsService.cleanupReport, null);
      const listed = yield* Listed;
      const threads = yield* Threads;
      const agents = yield* ThreadAgents;
      const setups = yield* Setups;
      const scripts = yield* ProjectScripts;
      const copies = yield* Copies;
      const worktrees = yield* Worktrees;
      const paths = yield* Paths;
      const repositories = yield* Repositories;
      const git = yield* Git;
      const one = yield* Semaphore.make(1);

      const entryOf = (
        { thread, worktree, copy }: Present,
        outcome: CleanupEntry["outcome"],
        why: string,
        bytes: number | null = null,
      ): CleanupEntry => ({
        outcome,
        why,
        threadId: thread.id,
        title: thread.title,
        repository: worktree.repository,
        branch: worktree.branch,
        ...(copy === undefined ? {} : { subagent: copy.name }),
        bytes,
      });

      /** Whether the copy's HEAD is in its thread's own worktree's HEAD. */
      const mergedInto = (copy: Worktree, own: string) =>
        Effect.gen(function* () {
          const head = yield* git.read(
            ["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"],
            {
              cwd: own,
              repository: copy.repositoryId,
            },
          );
          const ran = yield* git.run(
            ["merge-base", "--is-ancestor", "--end-of-options", "HEAD", head.trim()],
            { cwd: copy.path, repository: copy.repositoryId, ok: [1] },
          );
          return ran.code === 0;
        });

      /** A thread's agent as Matter lists it: none until Code has opened it. */
      const atRestIn = (live: Live, agentKey: string) => {
        const agent = live[agentKey];
        return agent?._tag !== "open" ? undefined : !agent.running;
      };

      /** Rule A: a subagent's worktree in a thread not settled, by the settle
       * rule, once its branch is in the thread's. It isn't marked kept: its
       * thread's own settle still looks at it. */
      const mergedCopy = (item: Present, copy: NonNullable<Present["copy"]>, guard: Guard) =>
        Effect.gen(function* () {
          const resting = atRestIn(yield* agents.state.get, item.thread.agentKey);
          // Not listed yet (Code just started): looked at next run.
          if (resting === undefined) return undefined;
          if (!resting) return entryOf(item, "kept", WHY.working);
          const own = item.thread.repositories.find(
            (each) => each.repositoryId === copy.repositoryId && each.worktree._tag === "present",
          );
          if (
            own === undefined ||
            !(yield* mergedInto(item.worktree, paths.worktree(item.thread.id, own.folder)))
          )
            return entryOf(item, "kept", WHY.notMerged);
          const { bytes } = yield* worktrees.size(item.worktree);
          const done = yield* threads.lane(item.thread.id)(
            Effect.gen(function* () {
              // Read again in the lane: a turn or a settle since takes it back.
              const thread = yield* threads.find(item.thread.id);
              if (thread.place._tag === "settled") return "changed" as const;
              if (atRestIn(yield* agents.state.get, thread.agentKey) !== true)
                return "working" as const;
              const row = (yield* copies.of(thread.id)).find((each) => each.id === copy.id);
              if (row?.worktree._tag !== "present") return "changed" as const;
              if (!(yield* copies.holds(item.worktree)))
                return yield* new FolderTaken({ path: item.worktree.path });
              const repository = (yield* repositories.all).find(
                (each) => each.id === row.repositoryId,
              );
              if (repository === undefined) return "changed" as const;
              // Its branch written as Git has it first, as settling does, so
              // a message after makes it again where the subagent left it.
              const settled = yield* copies.alone(
                [row],
                guard(copies.settle(row, repository, false)),
              );
              return Option.isNone(settled) ? ("settingUp" as const) : settled.value;
            }),
          );
          if (done === undefined || done === "changed") return undefined;
          if (done === "working" || done === "settingUp")
            return entryOf(item, "kept", done === "working" ? WHY.working : WHY.settingUp);
          if (done.kind === "removed") return entryOf(item, "removed", WHY.merged, bytes);
          // A command of the repository's that failed is a failure, not work kept.
          if (done.why === "changes") return entryOf(item, "kept", WHY.changes);
          return yield* done.why === "settle failed"
            ? new SettleFailed({ path: item.worktree.path, said: done.said })
            : new TeardownFailed({ path: item.worktree.path, said: done.said });
        });

      /** Rule B: a worktree settling kept, changes and all unless the
       * keep-when choice keeps them, through Delete now's step. A script
       * running in it keeps it: cleanup stops nothing. */
      const keptOne = (item: Present, rules: StorageRules, settledAt: number, guard: Guard) =>
        Effect.gen(function* () {
          if (atRestIn(yield* agents.state.get, item.thread.agentKey) === false)
            return entryOf(item, "kept", WHY.working);
          const id = item.membership.id;
          if ((yield* setups.state.get)[id] !== undefined)
            return entryOf(item, "kept", WHY.settingUp);
          if ((yield* scripts.state.get)[id]?.running === true)
            return entryOf(item, "kept", WHY.script);
          const facts = yield* listed.factsOf(item);
          const keeps = keptBy(rules.keepWhen, facts);
          if (keeps !== null) return entryOf(item, "kept", keeps);
          const { bytes } = yield* worktrees.size(item.worktree);
          const removed = yield* listed.removeListed(item, facts.revision, guard);
          const now = yield* Clock.currentTimeMillis;
          return Option.isNone(removed)
            ? entryOf(item, "kept", WHY.settingUp)
            : entryOf(item, "removed", WHY.settled(daysSince(settledAt, now)), bytes);
        });

      /** Which rule takes a worktree now, read from its rows alone; none. */
      const dueBy = (item: Present, rules: StorageRules, now: number) => {
        const settledAt = item.thread.place._tag === "settled" ? item.thread.place.at : null;
        if (item.copy !== undefined && settledAt === null)
          return copyDue(rules, item.thread.activeAt, now) ? "copy" : null;
        return settlingOf(item) === "kept" && settledAt !== null && keptDue(rules, settledAt, now)
          ? "kept"
          : null;
      };

      /** What the due rule does with one worktree; none for one gone missing
       * (its thread's next turn or Restore makes it again). */
      const considered = (item: Present, rules: StorageRules, guard: Guard) =>
        Effect.gen(function* () {
          if (!(yield* exists(item.worktree.path))) return undefined;
          if (item.copy !== undefined && item.thread.place._tag !== "settled")
            return yield* mergedCopy(item, item.copy, guard);
          return item.thread.place._tag === "settled"
            ? yield* keptOne(item, rules, item.thread.place.at, guard)
            : undefined;
        });

      // The hourly check comes here every time: only what a rule takes now
      // is looked at on disk and in Git.
      const sweep = (trigger: CleanupReport["trigger"], chosen: StorageRules, guard: Guard) =>
        one.withPermits(1)(
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const there = anyRule(chosen)
              ? (yield* listed.rows).filter((item) => dueBy(item, chosen, now) !== null)
              : [];
            const found = yield* Effect.forEach(there, (item) =>
              considered(item, chosen, guard).pipe(
                Effect.catch((failure) =>
                  Effect.succeed(entryOf(item, "failed", `Failed: ${failure.message}`)),
                ),
              ),
            );
            const done = reportOf(
              trigger,
              yield* Clock.currentTimeMillis,
              found.filter((entry): entry is CleanupEntry => entry !== undefined),
            );
            yield* report.set(done);
            return done;
          }),
        );

      return Cleanup.of({ rules, report, sweep });
    }),
  );
}
