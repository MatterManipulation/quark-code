import { Agents, Call, callLine, implement, Person, Quark, State } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { asIs, type Guard, whenAllowed } from "../allowed.ts";
import { Git } from "../domain/git/git.ts";
import { defaultBranch } from "../domain/worktrees/commands.ts";
import { FactsChanged, StartBranchKept } from "../domain/worktrees/failures.ts";
import { chosenStart } from "../domain/worktrees/start.ts";
import { Worktrees } from "../domain/worktrees/worktrees.ts";
import { failureAt } from "../failure.ts";
import { logged } from "../jobs.ts";
import { Cleanup } from "../list/cleanup.ts";
import { anyRule, cleanupWords, rulesWords, type StorageRules } from "../list/cleanup-rules.ts";
import { cursorOf, digestOf, startOf } from "../list/pages.ts";
import { Repositories } from "../repositories/repositories.ts";
import { atRest } from "../review/restoring.ts";
import {
  type MembershipId,
  newMembershipId,
  type RepositoryId,
  type ThreadId,
} from "../stored/ids.ts";
import { exists, Paths, somethingAt } from "../stored/paths.ts";
import type { Repository } from "../stored/repositories.ts";
import type { Membership, Thread } from "../stored/threads.ts";
import { ThreadAgents } from "./agents.ts";
import { WAIT_MS } from "./conversation.ts";
import { enginesFor } from "./engines.ts";
import { FirstMessages } from "./first-message.ts";
import { deletable, Listed, type Present, settlingOf } from "./listed.ts";
import { ProjectScripts } from "./project-scripts.ts";
import {
  FirstMessageNotSent,
  MembershipNotFound,
  NothingToSend,
  RepositoryInThread,
  ScriptRepositoryRequired,
  SetupRunning,
  ThreadChanged,
  ThreadNotFound,
  ThreadSettled,
  targetChoices,
  threadsService,
  WorktreeGone,
  WorktreeNotKept,
  type WorktreeRow,
} from "./service.ts";
import { Setups, setupReady } from "./setups.ts";
import { Starts } from "./starts.ts";
import { Threads } from "./threads.ts";
import {
  attachThreads,
  resolveToolThread,
  threadForDescription,
  toolThread,
} from "./tool-thread.ts";
import { worktreeFolder } from "./worktree-folder.ts";
import { deletionWords } from "./worktree-words.ts";

/** How many worktrees the list asks Git about at once. */
const FACTS_AT_ONCE = 4;

/** Whether a thread's held first message has nothing to wait for: no
 * repository, or every worktree there with its setup ended well. */
export const waitsForNothing = (thread: Thread): boolean =>
  thread.held !== null &&
  thread.held.failure === null &&
  thread.repositories.every((membership) => setupReady(membership));

const scriptMembershipOf = (thread: Thread, repositoryId: RepositoryId | undefined) =>
  repositoryId === undefined
    ? thread.repositories.length === 1
      ? thread.repositories[0]
      : undefined
    : thread.repositories.find((membership) => membership.repositoryId === repositoryId);

/** How long a server has to say its address, or fail, before its start is answered. */
const SERVER_STARTS = "5 seconds";
const STOPPED = "It was stopped before it finished, so it has no exit code.";
const scriptNextStep =
  "Use read_thread and look at the worktree's scriptRun for its status and output tail.";

export const threadsHandlers = Effect.gen(function* () {
  const threads = yield* Threads;
  const repositories = yield* Repositories;
  const paths = yield* Paths;
  const agents = yield* ThreadAgents;
  const setups = yield* Setups;
  const messages = yield* FirstMessages;
  const worktrees = yield* Worktrees;
  const matterAgents = yield* Agents;
  const quark = yield* Quark;
  const starts = yield* Starts;
  const git = yield* Git;
  const scripts = yield* ProjectScripts;
  const listed = yield* Listed;
  const cleanup = yield* Cleanup;

  /** A row of the Worktrees list: what Git says of a worktree now, and what
   * cleanup will do with it. One Git can't read keeps its row, with why. */
  const rowOf = (item: Present, rules: StorageRules, now: number) => {
    const { thread, membership, worktree, copy } = item;
    const settledAt = thread.place._tag === "settled" ? thread.place.at : null;
    return listed.shownOf(item).pipe(
      Effect.map(({ changed, untracked, loose, ignored, settling, revision }) => ({
        _tag: "read" as const,
        changed,
        untracked,
        loose,
        ignored,
        settling,
        ...(revision === undefined ? {} : { revision }),
      })),
      Effect.catch((failure) =>
        Effect.map(Clock.currentTimeMillis, (at) => ({
          _tag: "unread" as const,
          failure: failureAt(failure, at),
        })),
      ),
      Effect.map(
        (facts): WorktreeRow => ({
          membershipId: membership.id,
          threadId: thread.id,
          title: thread.title,
          repository: worktree.repository,
          branch: worktree.branch,
          kept: deletable(item),
          ...(copy === undefined ? {} : { subagent: copy.name }),
          cleanup: cleanupWords(
            rules,
            {
              activeCopy: copy !== undefined && settledAt === null,
              keptSince: settlingOf(item) === "kept" ? settledAt : null,
            },
            facts._tag === "read" ? facts : null,
            now,
          ),
          facts,
        }),
      ),
    );
  };

  /** The rows of these worktrees, with the rules as they are now. */
  const rowsOf = (there: readonly Present[]) =>
    Effect.gen(function* () {
      const rules = yield* cleanup.rules.get;
      const now = yield* Clock.currentTimeMillis;
      return yield* Effect.forEach(there, (item) => rowOf(item, rules, now), {
        concurrency: FACTS_AT_ONCE,
      });
    });

  const scriptMembership = Effect.fn(function* (
    input: typeof threadsService.runProjectScript.input.Type,
  ) {
    const thread = yield* toolThread(input.threadId).pipe(Effect.provideService(Threads, threads));
    if (input.repositoryId === undefined && thread.repositories.length > 1)
      return yield* new ScriptRepositoryRequired();
    const membership = scriptMembershipOf(thread, input.repositoryId);
    if (membership === undefined) return yield* new MembershipNotFound();
    return membership.id;
  });

  const runScript = Effect.fn(function* (membershipId: MembershipId, name: string, guard: Guard) {
    const { thread } = yield* threads.membership(membershipId);
    return yield* threads.lane(thread.id)(
      Effect.gen(function* () {
        const found = yield* listed.present(membershipId);
        if (found === undefined) return yield* new WorktreeGone();
        return yield* scripts.start(membershipId, found.worktree, name, guard);
      }),
    );
  });

  const stopInThread = Effect.fn(function* <E>(
    membershipId: MembershipId,
    stop: Effect.Effect<void, E>,
  ) {
    const { thread } = yield* threads.membership(membershipId);
    yield* threads.lane(thread.id)(stop);
  });

  const scriptLine = (
    verb: "Run" | "Stop",
    { threadId, repositoryId, name }: typeof threadsService.runProjectScript.input.Type,
    ownAgent: (typeof Call.Service)["ownAgent"],
  ) =>
    Effect.gen(function* () {
      const thread = yield* threadForDescription(threads, threadId, ownAgent);
      if (thread === undefined) return undefined;
      const membership = scriptMembershipOf(thread, repositoryId);
      if (membership === undefined) return undefined;
      const repository = (yield* repositories.all).find(
        (each) => each.id === membership.repositoryId,
      );
      if (repository === undefined) return undefined;
      return callLine`${verb} ${name} in ${repository.title} for ${thread.title}`;
    });

  // Each unsettled thread's agent is opened as Code starts, so Matter lists
  // it and its row says how it is. Opening starts no engine and reads no
  // journal.
  const kept = yield* threads.all;
  yield* quark.background(
    agents.openMany(kept.filter((thread) => thread.place._tag !== "settled")),
  );
  // A first message with nothing left to wait for is sent: Code was stopped
  // after its worktree was ready and before the agent had it, or before
  // Code had written down that it did. It goes by its id, so never twice.
  yield* quark.background(
    Effect.forEach(
      kept.filter(waitsForNothing),
      (thread) =>
        messages.deliver(thread.id, (current) => Effect.succeed(waitsForNothing(current))),
      {
        discard: true,
      },
    ).pipe(logged("A first message held over a restart wasn't sent")),
  );

  const lastTarget = yield* State.stored(threadsService.lastTarget, {
    file: "last-target.json",
    initial: null,
  });

  /** The start a call names, checked against origin's branches as last
   * fetched; none for the default branch. */
  const startNamed = (repositoryId: RepositoryId, branch: string | undefined) =>
    branch === undefined
      ? Effect.succeed(null)
      : chosenStart(repositoryId, paths.clone(repositoryId), branch).pipe(
          Effect.provideService(Git, git),
        );

  const addRepository = Effect.fn(function* (
    {
      threadId,
      repositoryId,
      branch,
    }: { threadId: ThreadId; repositoryId: RepositoryId; branch?: string },
    reviewed?: {
      thread: Thread;
      repository: Repository;
      start: string | null;
      newBranch: string | undefined;
    },
  ) {
    yield* threads.find(threadId);
    const repository = yield* starts.cloned(repositoryId);
    // The person confirmed this start; the window's own add checks it here.
    const start = reviewed?.start ?? (yield* startNamed(repositoryId, branch));
    // Named in the thread's lane, where its memberships change: not a folder
    // it has (whatever its case), nor anything at that path.
    const { membership, joined } = yield* threads.lane(threadId)(
      Effect.gen(function* () {
        const current = yield* threads.find(threadId);
        if (current.place._tag === "settled") return yield* new ThreadSettled();
        if (
          reviewed !== undefined &&
          (current.title !== reviewed.thread.title ||
            current.agentKey !== reviewed.thread.agentKey ||
            repository.title !== reviewed.repository.title ||
            repository.source._tag !== reviewed.repository.source._tag ||
            (repository.source._tag === "remote" &&
              reviewed.repository.source._tag === "remote" &&
              repository.source.url !== reviewed.repository.source.url))
        )
          return yield* new ThreadChanged();
        const had = new Set(current.repositories.map((each) => each.folder.toLowerCase()));
        const membership: Membership = {
          id: newMembershipId(),
          repositoryId,
          folder: worktreeFolder(
            repository.title,
            (name) => had.has(name.toLowerCase()) || somethingAt(paths.worktree(threadId, name)),
          ),
          start,
          worktree: { _tag: "planned" },
          setup: null,
        };
        // An agent's add asks the grant as the last thing before the join.
        const joined = yield* whenAllowed(
          quark,
          "message-threads",
          reviewed !== undefined,
        )(threads.join(threadId, membership));
        return { membership, joined };
      }),
    );
    if (joined === "inThread") return yield* new RepositoryInThread({ title: repository.title });
    // The thread or the repository went since they were looked up.
    if (joined === "gone") return yield* new ThreadNotFound();
    if (reviewed?.newBranch !== undefined) yield* setups.named(membership.id, reviewed.newBranch);
    // Its agent is told of the worktree once it is made (`Setups`).
    yield* setups.start(threadId, membership);
    return membership;
  });

  const runSetup = Effect.fn(function* (
    { membershipId }: { membershipId: MembershipId },
    guard: Guard,
  ) {
    const { thread, membership } = yield* threads.membership(membershipId);
    if (!(yield* guard(setups.start(thread.id, membership)))) return yield* new SetupRunning();
    yield* attachThreads(threads, [thread.id]);
  });
  /** A worktree not made yet starts from `branch` on origin, checked
   * against origin's branches as last fetched; its setup fetches and checks
   * again. One made keeps its start. */
  const restart = Effect.fn(function* (membershipId: MembershipId, branch: string, guard: Guard) {
    const { thread, membership } = yield* threads.membership(membershipId);
    const clone = paths.clone(membership.repositoryId);
    /** A worktree made keeps its start: naming it again, by name or as the
     * default branch it follows, changes nothing. */
    const kept = (start: string | null) =>
      Effect.gen(function* () {
        const name =
          start ??
          (yield* defaultBranch(membership.repositoryId, clone).pipe(
            Effect.provideService(Git, git),
          ));
        if (name !== branch) return yield* new StartBranchKept({ start: name });
      });
    if (membership.worktree._tag !== "planned") return yield* kept(membership.start);
    const chosen = yield* chosenStart(membership.repositoryId, clone, branch).pipe(
      Effect.provideService(Git, git),
    );
    yield* threads.lane(thread.id)(
      Effect.gen(function* () {
        const { membership: now } = yield* threads.membership(membershipId);
        if (now.worktree._tag !== "planned") return yield* kept(now.start);
        // A setup under way makes it from the start it read.
        if ((yield* setups.state.get)[membershipId] !== undefined) return yield* new SetupRunning();
        yield* guard(threads.startChosen(membershipId, chosen));
      }),
    );
  });
  const sendNow = Effect.fn(function* (
    {
      threadId,
    }: {
      threadId?: import("../stored/ids.ts").ThreadId;
    },
    guard: Guard,
  ) {
    const thread = yield* toolThread(threadId).pipe(Effect.provideService(Threads, threads));
    if (!(yield* guard(messages.deliver(thread.id)))) return yield* new NothingToSend();
    const held = (yield* threads.find(thread.id)).held;
    if (held?.failure != null) return yield* new FirstMessageNotSent({ failure: held.failure });
    yield* attachThreads(threads, [thread.id]);
  });

  /** Deletes a settled thread's kept worktree on the person's card; an
   * agent's (`guard`) reads its allowed action last before the teardown
   * starts and again last before the folder goes. */
  const deleteWorktree = Effect.fn(function* (
    {
      membershipId,
      revision,
    }: {
      membershipId: MembershipId;
      revision: string;
    },
    guard: Guard,
  ) {
    const found = yield* listed.listedAs(membershipId);
    if (found === undefined || !deletable(found)) return yield* new WorktreeNotKept();
    if ((yield* setups.state.get)[membershipId] !== undefined) return yield* new SetupRunning();
    yield* atRest(found.thread).pipe(Effect.provideService(ThreadAgents, agents));
    const facts = yield* listed.factsOf(found);
    if (facts.revision !== revision) return yield* new FactsChanged({ path: found.worktree.path });
    yield* Person.confirm({
      title: `Delete ${found.worktree.repository}'s worktree?`,
      summary: `${deletionWords(facts)} The branch ${facts.branch ?? found.worktree.branch} stays in Code's clone.`,
      rows: [
        { label: "Thread", value: found.thread.title },
        ...(found.copy === undefined ? [] : [{ label: "Subagent", value: found.copy.name }]),
      ],
      danger: true,
      confirmLabel: "Delete now",
    });
    const deleted = yield* listed.removeListed(found, revision, guard);
    if (Option.isNone(deleted)) return yield* new SetupRunning();
    yield* attachThreads(threads, [found.thread.id]);
  });

  return implement(
    threadsService,
    {
      threads: threads.state,
      deleted: threads.deleted,
      settingUp: setups.state,
      agents: agents.state,
      lastTarget,
      waitingForClone: starts.waiting,
      begin: Effect.fn(function* ({ repositoryId, message, targets, branch, more }) {
        const rows = yield* starts.startWaiting({
          repositoryId,
          message,
          targets,
          ...(branch === undefined ? {} : { branch }),
          ...(more === undefined ? {} : { more }),
        });
        const [first] = targets;
        // The box opens next time on what its own pick started this send on.
        if (first !== undefined && rows.some((row) => row._tag === "started"))
          yield* lastTarget
            .set({
              engine: first.engine,
              choices: targetChoices(first),
            })
            .pipe(logged("The engine and choices last used weren't kept"));
        return rows;
      }),
      open: Effect.fn(function* ({ threadId }) {
        const thread = yield* threads.find(threadId);
        yield* agents.open(thread);
        // A settled thread's worktree is never made by a look: Restore makes it.
        if (thread.place._tag === "settled") return;
        for (const membership of thread.repositories)
          if (
            membership.worktree._tag === "present" &&
            !(yield* exists(paths.worktree(thread.id, membership.folder)))
          )
            yield* setups.start(thread.id, membership);
      }),
      addRepository: (input) => addRepository(input),
      addToThread: Effect.fn(function* ({ threadId, repositoryId, branch, newBranch }) {
        const thread = yield* resolveToolThread(threads, threadId, (yield* Call).ownAgent);
        if (thread === undefined) return yield* new ThreadNotFound();
        const id = thread.id;
        const repository = yield* starts.cloned(repositoryId);
        if (thread.place._tag === "settled") return yield* new ThreadSettled();
        if (thread.repositories.some((each) => each.repositoryId === repositoryId))
          return yield* new RepositoryInThread({ title: repository.title });
        // Refused before the card, so the person is never asked about a branch
        // origin lacks, nor a new one that can't be made.
        const start = yield* startNamed(repositoryId, branch);
        if (newBranch !== undefined)
          yield* worktrees.newBranch(
            { id: repositoryId, name: repository.title, clone: paths.clone(repositoryId) },
            newBranch,
          );
        yield* Person.confirm({
          title: `Add ${repository.title} to ${thread.title}?`,
          summary: "Makes a branch and worktree of its own for this thread.",
          rows: [
            { label: "Thread", value: thread.title },
            { label: "Repository", value: repository.title },
            ...(repository.source._tag === "remote"
              ? [{ label: "Source", value: repository.source.url }]
              : []),
            ...(start === null ? [] : [{ label: "From", value: start }]),
            ...(newBranch === undefined ? [] : [{ label: "New branch", value: newBranch }]),
          ],
          confirmLabel: "Add repository",
        });
        return yield* addRepository(
          { threadId: id, repositoryId },
          { thread, repository, start, newBranch },
        );
      }),
      runSetup: (input) => runSetup(input, whenAllowed(quark, "change-threads", false)),
      scripts: Effect.fn(function* ({ membershipId }) {
        const found = yield* listed.present(membershipId);
        if (found === undefined) return yield* new WorktreeGone();
        return yield* worktrees.scripts(found.worktree);
      }),
      scriptRuns: scripts.state,
      runScript: ({ membershipId, name }) => Effect.asVoid(runScript(membershipId, name, asIs)),
      stopScript: ({ membershipId }) => stopInThread(membershipId, scripts.stop(membershipId)),
      runProjectScript: Effect.fn(function* (input) {
        const membershipId = yield* scriptMembership(input);
        const ended = yield* runScript(
          membershipId,
          input.name,
          whenAllowed(quark, "change-threads", true),
        );
        // The script goes on past this wait, and past a cancelled call.
        const run = yield* Effect.timeoutOption(ended, input.background ? SERVER_STARTS : WAIT_MS);
        if (Option.isNone(run)) {
          const now = (yield* scripts.state.get)[membershipId];
          if (now === undefined) return yield* new WorktreeGone();
          return { ...now, note: scriptNextStep };
        }
        const { code, failure } = run.value;
        return code === null && failure === null ? { ...run.value, note: STOPPED } : run.value;
      }),
      stopProjectScript: Effect.fn(function* (input) {
        const membershipId = yield* scriptMembership(input);
        yield* stopInThread(
          membershipId,
          scripts.stopNamed(membershipId, input.name, whenAllowed(quark, "change-threads", true)),
        );
        return { stopped: true as const, nextStep: scriptNextStep };
      }),
      setUpWorktree: Effect.fn(function* ({ membershipId, branch }) {
        const guard = whenAllowed(quark, "change-threads", true);
        if (branch !== undefined) yield* restart(membershipId, branch, guard);
        yield* runSetup({ membershipId }, guard);
        return { started: true as const };
      }),
      sendNow: (input) => sendNow(input, whenAllowed(quark, "start-threads", true)),
      sendHeld: (input) => sendNow(input, whenAllowed(quark, "start-threads", false)),
      engines: () => enginesFor(matterAgents),
      worktrees: () => Effect.flatMap(listed.inventory, rowsOf),
      listWorktrees: Effect.fn(function* ({ cursor }) {
        const there = yield* listed.inventory;
        const of = digestOf(there.map(({ membership }) => membership.id));
        const start = yield* startOf(cursor, of, there.length);
        const end = Math.min(start + 10, there.length);
        const rules = yield* cleanup.rules.get;
        const now = yield* Clock.currentTimeMillis;
        const rows = yield* Effect.forEach(
          there.slice(start, end),
          (item) =>
            Effect.gen(function* () {
              return {
                ...(yield* rowOf(item, rules, now)),
                size: yield* worktrees.size(item.worktree),
              };
            }),
          { concurrency: FACTS_AT_ONCE },
        );
        yield* attachThreads(
          threads,
          rows.map(({ threadId }) => threadId),
        );
        return {
          worktrees: rows,
          next: end < there.length ? cursorOf(end, of) : null,
          more: there.length - end,
        };
      }),
      worktreeSize: Effect.fn(function* ({ membershipId }) {
        const found = yield* listed.listedAs(membershipId);
        // A row can say present of a folder that went missing since.
        if (found === undefined || !(yield* exists(found.worktree.path))) return null;
        return yield* worktrees.size(found.worktree);
      }),
      deleteWorktree: (input) => deleteWorktree(input, whenAllowed(quark, "change-threads", true)),
      removeKeptWorktree: (input) =>
        deleteWorktree(input, whenAllowed(quark, "change-threads", false)),
      storageRules: cleanup.rules,
      setStorageRules: ({ rules }) => cleanup.rules.set(rules).pipe(Effect.orDie),
      cleanupReport: cleanup.report,
      cleanUpNow: () =>
        Effect.flatMap(cleanup.rules.get, (rules) => cleanup.sweep("manual", rules, asIs)),
      // The run goes by the rules its card showed, whatever the page says
      // since. With no rule on, nothing can go: the run only says so.
      cleanUpWorktrees: Effect.fn(function* () {
        const rules = yield* cleanup.rules.get;
        if (anyRule(rules))
          yield* Person.confirm({
            title: "Clean up worktrees now?",
            summary: rulesWords(rules),
            danger: true,
            confirmLabel: "Clean up now",
          });
        return yield* cleanup.sweep("manual", rules, whenAllowed(quark, "change-threads", true));
      }),
    },
    {
      describe: {
        runProjectScript: (input, { ownAgent }) => scriptLine("Run", input, ownAgent),
        stopProjectScript: (input, { ownAgent }) => scriptLine("Stop", input, ownAgent),
        sendNow: ({ threadId }, { ownAgent }) =>
          Effect.map(threadForDescription(threads, threadId, ownAgent), (thread) =>
            thread?.held ? callLine`Send the held first message to ${thread.title}` : undefined,
          ),
        setUpWorktree: ({ membershipId }) =>
          Effect.gen(function* () {
            const { membership } = yield* threads.membership(membershipId);
            if (membership.worktree._tag === "planned") return undefined;
            const repository = yield* repositories.find(membership.repositoryId);
            return callLine`Set up ${repository.title} · ${membership.worktree.branch} again`;
          }).pipe(
            Effect.catchTag("MEMBERSHIP_NOT_FOUND", () => Effect.succeed(undefined)),
            Effect.catchTag("REPOSITORY_NOT_FOUND", () => Effect.succeed(undefined)),
          ),
      },
    },
  );
});
