// The git service, served: the window's door to a thread's Git and pull
// requests (`service.ts`), and the agent's beside it (`tool-handlers.ts`),
// both over the same acts (`acts.ts`), built once so they share what the
// windows are shown (a commit or push Git has been on for ten seconds).
import { implement, State } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { asIs } from "../allowed.ts";
import { Diffs } from "../domain/diffs/diffs.ts";
import { Comparison } from "../domain/diffs/shapes.ts";
import { PrLane } from "../domain/prs/lane.ts";
import { type PrRef, prKey, prPage } from "../domain/prs/model.ts";
import { failureAt } from "../failure.ts";
import { prHandlers } from "../prs/handlers.ts";
import { PullRequests } from "../prs/prs.ts";
import { PrStatuses } from "../prs/statuses.ts";
import { Watches } from "../prs/watches.ts";
import type { MembershipId, ThreadId } from "../stored/ids.ts";
import { ThreadAgents } from "../threads/agents.ts";
import { ProjectScripts } from "../threads/project-scripts.ts";
import { Threads } from "../threads/threads.ts";
import { gitActs, hostRepo } from "./acts.ts";
import { Chosen } from "./chosen.ts";
import { prCreation } from "./create-pr.ts";
import { localChanges } from "./local-changes.ts";
import { gitService, lastSaidOf } from "./service.ts";
import { gitToolHandlers } from "./tool-handlers.ts";

/** What a membership's standing is asked with. */
type StandingInput = {
  readonly threadId: ThreadId;
  readonly membershipId: MembershipId;
  readonly localOnly?: boolean;
  /** The person's Try again: the host is asked now, not at the lane's pace. */
  readonly again?: boolean;
};

const pr = (ref: PrRef, branch: string) =>
  ({ _tag: "pr", number: ref.number, page: prPage(ref), branch }) as const;

/** Both doors' implementations, for `start`. */
export const gitHandlers = Effect.gen(function* () {
  const acts = yield* gitActs;
  const createPr = yield* prCreation(acts);
  const threads = yield* Threads;
  const pulls = yield* PullRequests;
  const statuses = yield* PrStatuses;
  const prLane = yield* PrLane;
  const watches = yield* Watches;
  const chosen = yield* Chosen;
  const diffs = yield* Diffs;
  const agents = yield* ThreadAgents;
  const scripts = yield* ProjectScripts;
  const runScope = yield* Effect.scope;

  /** Where one membership's branch stands, with its pull request where Code
   * keeps one or (not local only) the host has one open for it. */
  const standingOf = Effect.fn(function* (input: StandingInput) {
    const { repository, read } = yield* acts.readAndKeep(input);
    const repo = hostRepo(repository);
    if (read._tag === "changes" && "pushed" in read && read.pushed !== undefined) {
      const kept = yield* pulls.of(input.membershipId);
      if (
        kept !== null &&
        lastSaidOf((yield* statuses.state.get)[prKey(kept.ref)])?.state !== "closed" &&
        kept.branch === read.pushed.branch
      ) {
        const { pushed: _pushed, ...changes } = read;
        return changes;
      }
      return { ...read, pushed: { ...read.pushed, host: repo?.host ?? null } };
    }
    if (read._tag !== "pushed") return read;
    const kept = yield* pulls.of(input.membershipId);
    if (
      kept !== null &&
      kept.branch === read.branch &&
      lastSaidOf((yield* statuses.state.get)[prKey(kept.ref)])?.state !== "closed"
    )
      return pr(kept.ref, read.branch);
    // Reads at the thread's events stay local; the window looks up on arrival and
    // when it comes back to the front, through the lane.
    if (!input.localOnly && repo !== null) {
      const open = yield* acts.lookUp(repo, read.branch, input.again === true ? "now" : "paced");
      if (Option.isSome(open)) {
        yield* pulls.keep(input.membershipId, open.value, read.branch);
        return pr(open.value, read.branch);
      }
    }
    return { ...read, host: repo?.host ?? null };
  });

  /** Every present repository's standing, one after another: each takes the
   * thread's lane for its own read alone, so other work in the lane goes
   * between them rather than after all of them. */
  const readStandings = Effect.fn(function* ({
    threadId,
    localOnly,
  }: {
    readonly threadId: ThreadId;
    readonly localOnly?: boolean | undefined;
  }) {
    const thread = yield* threads.find(threadId);
    const present = thread.repositories.filter((each) => each.worktree._tag === "present");
    const read = yield* Effect.forEach(
      present,
      (membership) =>
        standingOf({
          threadId,
          membershipId: membership.id,
          ...(localOnly === undefined ? {} : { localOnly }),
        }).pipe(
          Effect.matchEffect({
            onSuccess: (standing) => Effect.succeed({ _tag: "read" as const, standing }),
            onFailure: (failure) =>
              Effect.map(Clock.currentTimeMillis, (at) => ({
                _tag: "failed" as const,
                failure: failureAt(failure, at),
              })),
          }),
          Effect.map((each) => [membership.id, each] as const),
        ),
      { concurrency: 4 },
    );
    return Object.fromEntries(read);
  });
  type Standings = Effect.Success<ReturnType<typeof readStandings>>;
  type StandingsFailure = Effect.Error<ReturnType<typeof readStandings>>;
  // A thread's reads of every repository: the one under way, and the one
  // waiting to start after it, which every later call joins. However many
  // windows ask, or a window asks again (a restart's re-reads), at most two
  // reads of a thread's repositories are ever queued.
  const runningStandings = new Map<string, Deferred.Deferred<Standings, StandingsFailure>>();
  const waitingStandings = new Map<string, Deferred.Deferred<Standings, StandingsFailure>>();
  const standingsOf = (input: { readonly threadId: ThreadId; readonly localOnly?: boolean }) =>
    Effect.suspend(() => {
      const key = `${input.threadId}:${input.localOnly === true}`;
      const waiting = waitingStandings.get(key);
      if (waiting !== undefined) return Deferred.await(waiting);
      const mine = Deferred.makeUnsafe<Standings, StandingsFailure>();
      waitingStandings.set(key, mine);
      const before = runningStandings.get(key);
      return Effect.gen(function* () {
        if (before !== undefined) yield* Effect.ignore(Deferred.await(before));
        waitingStandings.delete(key);
        runningStandings.set(key, mine);
        const ran = yield* Effect.exit(readStandings(input));
        if (runningStandings.get(key) === mine) runningStandings.delete(key);
        yield* Deferred.done(mine, ran);
      }).pipe(
        // In the run's scope: a caller that stops waiting leaves the read to
        // the others who joined it.
        Effect.forkIn(runScope),
        Effect.andThen(Deferred.await(mine)),
      );
    });

  const window = implement(gitService, {
    localChanges: Effect.fn(function* ({ threadId }) {
      const thread = yield* threads.find(threadId);
      const state = yield* State.memory(gitService.localChanges, 0);
      const later = threads.state.changes.pipe(
        Stream.map((all) => all.find((each) => each.id === threadId)),
      );
      yield* localChanges(thread, later, agents, scripts.state, state);
      return { state };
    }),
    stillWaiting: acts.stillWaiting,
    pullRequests: pulls.state,
    prStatuses: statuses.state,
    watches: watches.state,
    chosen: chosen.state,
    choose: ({ threadId, membershipId }) => chosen.choose(threadId, membershipId),
    watch: ({ threadId, on }) => watches.turn(threadId, on),
    resume: ({ threadId }) => watches.resume(threadId),
    markReady: (input) => acts.markReady(input, asIs, "now"),
    refreshPr: Effect.fn(function* (input) {
      const { pr } = yield* acts.kept(input);
      yield* prLane.refresh(pr.ref, "now");
    }),
    standing: (input) => standingOf(input),
    standings: (input) => standingsOf(input),
    discoverPrs: Effect.fn(function* (input) {
      const failed = yield* acts.discoverPrs(input);
      const at = yield* Clock.currentTimeMillis;
      return Object.fromEntries(
        failed.map(({ membershipId, failure }) => [membershipId, failureAt(failure, at)]),
      );
    }),
    look: acts.look,
    file: Effect.fn(function* (input) {
      const { worktree } = yield* acts.at(input);
      const comparison = new Comparison({
        repository: worktree.repositoryId,
        from: input.from,
        to: input.to,
      });
      return yield* diffs.file(worktree, comparison, input.file, "shown");
    }),
    draftCommit: acts.commitDraft,
    commit: (input) => acts.commit(input, false),
    mergeOrigin: (input) => acts.updateFromOrigin(input, false),
    push: (input) => acts.push(input, false),
    draftPr: acts.prDraft,
    prSubject: acts.prSubject,
    createPr: (input) => createPr(input, Effect.succeed(input), () => Effect.undefined, asIs),
  });

  return [window, yield* gitToolHandlers(acts, createPr), ...(yield* prHandlers(acts))] as const;
});
