// The agent's door to a thread's Git and pull requests (`tools-service.ts`),
// over the acts the window's door uses (`acts.ts`). What is the agent's own:
// "this one" for its thread, the person's cards for a merge and for lifting
// a paused Watch, drafts for text it leaves out, the reads' pages, and the
// thread's gluon on every answer.
import type { AgentKey } from "@matter/sdk";
import { Call, callLine, implement, Person, Quark } from "@matter/sdk/backend";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { whenAllowed } from "../allowed.ts";
import { describedList } from "../described-list.ts";
import { Hosts } from "../domain/hosts/hosts.ts";
import type { PrDetail, StandingRead } from "../domain/prs/detail.ts";
import { PrChanged } from "../domain/prs/failures.ts";
import { MERGED_GAP, PrLane, type PrRead, PrRefreshWait, READ_GAP } from "../domain/prs/lane.ts";
import { type PrRef, type PrStatus, prKey } from "../domain/prs/model.ts";
import { failureAt } from "../failure.ts";
import { logged } from "../jobs.ts";
import { cursorOf, digestOf, fitting, startOf } from "../list/pages.ts";
import { stillAsShown } from "../prs/card-facts.ts";
import { refusedForAgents } from "../prs/name.ts";
import { prNamer } from "../prs/named.ts";
import { PullRequests } from "../prs/prs.ts";
import { namedReviewers } from "../prs/reviewers.ts";
import { liveOf, PrStatuses } from "../prs/statuses.ts";
import { Watches } from "../prs/watches.ts";
import { Repositories } from "../repositories/repositories.ts";
import { settingsTrust } from "../repositories/trusting.ts";
import type { MembershipId, ThreadId } from "../stored/ids.ts";
import type { KeptPr } from "../stored/prs.ts";
import { MembershipNotFound } from "../threads/service.ts";
import { Threads } from "../threads/threads.ts";
import { attachThreads, threadForDescription, toolThread } from "../threads/tool-thread.ts";
import type { GitActs } from "./acts.ts";
import { hostRepo } from "./acts.ts";
import { mergeCard, mergeFacts, resumeCard } from "./cards.ts";
import type { PrCreation } from "./create-pr.ts";
import { limitWaits } from "./limits.ts";
import { activityPage, pullRequestPage } from "./pr-pages.ts";
import { type PrLive, PrNotOpen } from "./service.ts";
import {
  GitDraftUnavailable,
  gitToolsService,
  MergeWaiting,
  WatchChanged,
} from "./tools-service.ts";

/** What of a capture's files one answer carries, in bytes. */
const PAGE_BYTES = 20_000;
/** An opening's card: whose reviews it asks for and its title, where given. */
const openLine = (
  repository: string,
  thread: string,
  input: { readonly title?: string; readonly reviewers?: readonly string[] },
) => {
  const asked = input.reviewers === undefined ? undefined : describedList(input.reviewers);
  if (asked === undefined)
    return input.title === undefined
      ? callLine`Open a pull request for ${repository} from ${thread}`
      : callLine`Open a pull request for ${repository} from ${thread}: ${input.title}`;
  return input.title === undefined
    ? callLine`Open a pull request for ${repository} from ${thread}, asking ${asked}`
    : callLine`Open a pull request for ${repository} from ${thread}, asking ${asked}: ${input.title}`;
};

export const gitToolHandlers = (acts: GitActs, createPr: PrCreation) =>
  Effect.gen(function* () {
    const threads = yield* Threads;
    const repositories = yield* Repositories;
    const pulls = yield* PullRequests;
    const statuses = yield* PrStatuses;
    const prLane = yield* PrLane;
    const hosts = yield* Hosts;
    const watches = yield* Watches;
    const trust = yield* settingsTrust;
    const quark = yield* Quark;
    /** The git action asked again just before each host request an act sends. */
    const asGit = whenAllowed(quark, "git", true);
    /** The pull requests whose merge waits now, by key. */
    const merging = yield* Ref.make<ReadonlySet<string>>(new Set());

    /** The thread the agent names, or its own; and whether it is that thread's own agent. */
    const thread = Effect.fn(function* (threadId: Parameters<typeof toolThread>[0]) {
      const found = yield* toolThread(threadId).pipe(Effect.provideService(Threads, threads));
      const { ownAgent } = yield* Call;
      return { thread: found, own: ownAgent !== undefined && ownAgent === found.agentKey };
    });

    /** `ref`'s detail as the lane holds it for its pace, else read now. */
    const detailOf = (ref: PrRef) =>
      prLane.kept("detail", prKey(ref), ref.repo.host, hosts.detail(ref), "paced", (detail) =>
        detail.state === "merged" ? MERGED_GAP : READ_GAP,
      );

    const namePr = yield* prNamer(acts);
    /** Whether the caller works on the pull request it read: named by its
     * thread, or by its link from that thread's own agent. */
    const worksOn = (
      given: { readonly url?: string; readonly membershipId?: MembershipId },
      at: { readonly threadId: ThreadId } | null,
    ) =>
      Effect.gen(function* () {
        if (given.url === undefined || given.membershipId !== undefined) return true;
        if (at === null) return false;
        const { ownAgent } = yield* Call;
        const thread = yield* threads.find(at.threadId).pipe(Effect.orElseSucceed(() => null));
        return ownAgent !== undefined && thread?.agentKey === ownAgent;
      });
    /** One no thread holds, with its branch and merge as its detail says. */
    const unheld = (pr: KeptPr, detail: PrDetail | null): KeptPr =>
      pr.branch !== "" || detail === null
        ? pr
        : {
            ...pr,
            branch: detail.headBranch,
            mergedAt: detail.mergedAt === null ? null : Date.parse(detail.mergedAt),
          };

    /** The lane's read of `key` as it stands now. */
    const laneRead = (key: string) =>
      Effect.map(
        Stream.runHead(prLane.reads),
        (all): Option.Option<PrRead> =>
          Option.isSome(all) ? Option.fromNullishOr(all.value.get(key)) : Option.none(),
      );

    const describedAt = (
      { threadId, membershipId }: { threadId?: ThreadId; membershipId: MembershipId },
      ownAgent: AgentKey | undefined,
    ) =>
      Effect.gen(function* () {
        const thread = yield* threadForDescription(threads, threadId, ownAgent);
        if (thread === undefined) return undefined;
        const membership = thread.repositories.find((member) => member.id === membershipId);
        if (membership === undefined) return undefined;
        const repository = yield* repositories.find(membership.repositoryId);
        return { thread, membership, repository };
      }).pipe(Effect.catchTag("REPOSITORY_NOT_FOUND", () => Effect.succeed(undefined)));

    return implement(
      gitToolsService,
      {
        readThreadGit: Effect.fn(function* (input) {
          const { thread: found } = yield* thread(input.threadId);
          const members =
            input.membershipId === undefined
              ? found.repositories
              : found.repositories.filter((each) => each.id === input.membershipId);
          if (members.length === 0 && input.membershipId !== undefined)
            return yield* new MembershipNotFound();
          const read = yield* Effect.forEach(members, (member) =>
            Effect.gen(function* () {
              const at = { threadId: found.id, membershipId: member.id };
              if (member.worktree._tag !== "present")
                return {
                  membershipId: member.id,
                  repository: (yield* repositories.find(member.repositoryId).pipe(Effect.orDie))
                    .title,
                  standing: null,
                  capture: null,
                  next: null,
                  more: 0,
                };
              const kept = yield* acts.readAndKeep(at);
              const { repository } = kept;
              const host = hostRepo(repository)?.host ?? null;
              const standing =
                kept.read._tag === "pushed"
                  ? { ...kept.read, host }
                  : kept.read._tag === "changes" &&
                      "pushed" in kept.read &&
                      kept.read.pushed !== undefined
                    ? { ...kept.read, pushed: { ...kept.read.pushed, host } }
                    : kept.read;
              const captured = yield* acts.look(at);
              const of = digestOf([member.id, captured.head, captured.tree]);
              const start = yield* startOf(input.after, of, captured.files.length);
              const end = fitting(captured.files, start, Math.floor(PAGE_BYTES / members.length));
              return {
                membershipId: member.id,
                repository: repository.title,
                standing,
                capture: { ...captured, files: captured.files.slice(start, end) },
                next: end < captured.files.length ? cursorOf(end, of) : null,
                more: captured.files.length - end,
              };
            }),
          );
          yield* attachThreads(threads, [found.id]);
          return { repositories: read };
        }),

        commit: Effect.fn(function* (given) {
          const { thread: found, own } = yield* thread(given.threadId);
          const input = { ...given, threadId: found.id };
          // Nothing is asked or drafted for a call that would be refused.
          yield* acts.resting(found.id, own);
          const { repository } = yield* acts.at(input);
          // Committing runs the repository's hooks as the person: the person's
          // card for its settings and hooks, as their own Trust shows it.
          if (yield* trust.ask(repository))
            yield* trust
              .readAgainFor(repository.id)
              .pipe(logged("A repository's threads weren't read again after its trust"));
          const message = given.message ?? (yield* acts.commitDraft(input));
          if (message === null) return yield* new GitDraftUnavailable();
          const made = yield* acts.commit({ ...input, message }, own);
          yield* attachThreads(threads, [found.id]);
          return {
            commit: made.commit,
            branch: made.branch,
            hookChanged: made.hookChanged.map((file) => file.path),
          };
        }),

        updateFromOrigin: Effect.fn(function* (given) {
          const { thread: found, own } = yield* thread(given.threadId);
          yield* acts.updateFromOrigin({ ...given, threadId: found.id }, own);
          yield* attachThreads(threads, [found.id]);
        }),

        push: Effect.fn(function* (given) {
          const { thread: found, own } = yield* thread(given.threadId);
          const pushed = yield* acts.push({ ...given, threadId: found.id }, own);
          yield* attachThreads(threads, [found.id]);
          return pushed;
        }),

        openPullRequest: Effect.fn(function* (given) {
          const { thread: found } = yield* thread(given.threadId);
          const input = { ...given, threadId: found.id };
          const text = Effect.gen(function* () {
            const drafted =
              given.title === undefined || given.body === undefined
                ? yield* acts.prDraft(input)
                : null;
            const title = given.title ?? (drafted?.drafted ? drafted.title : undefined);
            const body = given.body ?? drafted?.body;
            if (title === undefined || body === undefined) return yield* new GitDraftUnavailable();
            return { title, body, draft: given.draft ?? (yield* acts.draftByDefault) };
          });
          const { reviewers } = given;
          const asPrAct = whenAllowed(quark, "pull-requests", true);
          const mayOpen = asGit(reviewers === undefined ? Effect.void : asPrAct(Effect.void));
          yield* mayOpen;
          const waits = yield* limitWaits;
          // Drafted once, however often a limit has it opened.
          const once = yield* Effect.cached(text);
          const opened = yield* waits(
            createPr(
              input,
              // A draft or a wait can take minutes: it must still be allowed.
              Effect.tap(once, mayOpen),
              (repo) =>
                reviewers === undefined
                  ? Effect.undefined
                  : namedReviewers(repo, reviewers, hosts.members(repo)),
              (asking) => waits(asPrAct(asking)),
            ),
          );
          yield* attachThreads(threads, [found.id]);
          return opened;
        }),

        markPullRequestReady: Effect.fn(function* (given) {
          const { thread: found } = yield* thread(given.threadId);
          const waits = yield* limitWaits;
          yield* waits(acts.markReady({ ...given, threadId: found.id }, asGit));
          yield* attachThreads(threads, [found.id]);
          return {
            nextStep:
              "It is ready for review. request_pull_request_reviewers asks people; set_pull_request_state with draft takes it back.",
          };
        }, refusedForAgents),

        readPullRequest: Effect.fn(function* (given) {
          const { at, pr: named } = yield* namePr(given);
          const works = yield* worksOn(given, at);
          const key = prKey(named.ref);
          // One no thread holds is read on its pace whenever asked, and its
          // read is the answer: no thread's snapshot follows it.
          const direct =
            at === null
              ? yield* Effect.exit(prLane.refresh(named.ref, "paced")).pipe(
                  Effect.flatMap((exit) =>
                    Effect.map(Clock.currentTimeMillis, (when): PrLive => {
                      if (exit._tag === "Success")
                        return { status: exit.value, readAt: when, failure: null };
                      const failure = Cause.findErrorOption(exit.cause);
                      return {
                        status: null,
                        readAt: null,
                        failure: Option.isSome(failure) ? failureAt(failure.value, when) : null,
                      };
                    }),
                  ),
                )
              : null;
          // Fresh, or only a light read since its status: read now on the
          // lane, unless it was within its pace.
          const fresh =
            at !== null &&
            (given.fresh === true || (yield* statuses.state.get)[key]?.brief !== undefined);
          if (fresh)
            yield* prLane.refresh(named.ref, "paced").pipe(
              Effect.catchTag("PR_REFRESH_WAIT", () => Effect.void),
              Effect.ignore,
            );
          // The lane's read itself: the windows' snapshot hears of it a step later.
          const read = fresh ? yield* laneRead(key) : Option.none();
          const snapshot =
            direct ??
            (Option.isSome(read) ? liveOf(read.value) : ((yield* statuses.state.get)[key] ?? null));
          // What the viewer may do, held for its pace; a failure is said beside the status.
          const detail = yield* detailOf(named.ref).pipe(
            Effect.map((held) => ({ held, failure: null })),
            Effect.catch((failure) =>
              Effect.map(Clock.currentTimeMillis, (when) => ({
                held: null,
                failure: failureAt(failure, when),
              })),
            ),
          );
          const page = yield* pullRequestPage({
            pr: unheld(named, detail.held?.value ?? null),
            snapshot,
            detail: detail.held,
            detailFailure: detail.failure,
            watch: at === null ? null : ((yield* watches.state.get)[at.threadId] ?? null),
            ...(given.after === undefined ? {} : { after: given.after }),
            ...(given.afterChecks === undefined ? {} : { afterChecks: given.afterChecks }),
            ...(given.afterDescription === undefined
              ? {}
              : { afterDescription: given.afterDescription }),
            works,
          });
          if (at !== null) yield* attachThreads(threads, [at.threadId]);
          return page;
        }, refusedForAgents),

        readPullRequestActivity: Effect.fn(function* (given) {
          const { at, pr: named } = yield* namePr(given);
          const works = yield* worksOn(given, at);
          const status =
            at === null
              ? Option.getOrNull(
                  Option.flatMap(yield* laneRead(prKey(named.ref)), (read) => read.status),
                )
              : (yield* acts.keptWhole(at)).status;
          const activity = yield* prLane.kept(
            "activity",
            prKey(named.ref),
            named.ref.repo.host,
            hosts.activity(named.ref),
            "paced",
            () => (status?.state === "merged" ? MERGED_GAP : READ_GAP),
          );
          const detail =
            at === null
              ? yield* detailOf(named.ref).pipe(
                  Effect.map(({ value }) => value),
                  Effect.orElseSucceed(() => null),
                )
              : null;
          const page = yield* activityPage({
            pr: unheld(named, detail),
            activity,
            head: status?.head ?? detail?.head ?? null,
            status: status ?? (detail === null ? null : { state: detail.state, review: "none" }),
            ...(given.after === undefined ? {} : { after: given.after }),
            works,
          });
          if (at !== null) yield* attachThreads(threads, [at.threadId]);
          return page;
        }, refusedForAgents),

        mergePullRequest: Effect.fn(function* (given) {
          const { thread: found } = yield* thread(given.threadId);
          const input = { ...given, threadId: found.id };
          const { pr } = yield* acts.kept(input);
          if (pr.mergedAt !== null) return yield* new PrNotOpen();
          const key = prKey(pr.ref);
          // One merge of a pull request waits at a time: a second is refused.
          const asking = Effect.acquireRelease(
            Ref.modify(merging, (now): readonly [boolean, ReadonlySet<string>] =>
              now.has(key) ? [false, now] : [true, new Set([...now, key])],
            ),
            (took) =>
              took
                ? Ref.update(merging, (now) => new Set([...now].filter((each) => each !== key)))
                : Effect.void,
          );
          // Held on the lane from before the card until the host has answered:
          // the lane reads it on its pace meanwhile, on screen or not, and a
          // read that changed what the card showed refuses the merge.
          const done = yield* Effect.scoped(
            Effect.gen(function* () {
              if (!(yield* asking)) return yield* new MergeWaiting();
              yield* prLane.hold(pr.ref, "reader");
              // As read within the minute, else read in its turn on the lane
              // (the call's timeout covers the wait), so the card is never older.
              const status = yield* prLane.refreshInTurn(pr.ref);
              // The agent's head names the one read, or nothing is asked.
              const { ref } = yield* acts.mergeable(pr, status, input.head);
              // The card's facts, from the lane's read, the viewer's standing
              // as read (its queue) and Code's credits setting: reads alone,
              // so a fresh one after the yes refuses only by what differs.
              const factsOf = <E>(now: PrStatus, viewer: Effect.Effect<StandingRead, E>) =>
                Effect.gen(function* () {
                  const standing = yield* viewer;
                  return {
                    ...mergeFacts(
                      now,
                      standing.pull?.mergeQueue === true,
                      yield* acts.dropAgentCredits,
                    ),
                    standing,
                  };
                });
              // Nothing is asked of the person for a merge that would be
              // refused: the standing read before the card checks it too.
              const shown = yield* factsOf(
                status as PrStatus,
                acts.permitRead(ref, "merge", { merge: input.method }),
              );
              const readAt = Option.flatMap(yield* laneRead(key), (read) =>
                Option.fromNullishOr(read.readAt),
              );
              if (Option.isNone(readAt)) return yield* new PrRefreshWait({ retryAt: 0 });
              yield* Person.confirm(
                mergeCard({
                  ref: pr.ref,
                  facts: shown,
                  method: input.method,
                  readAt: readAt.value,
                }),
              );
              const kept = yield* pulls.of(input.membershipId);
              if (kept === null || prKey(kept.ref) !== key || kept.mergedAt !== null)
                return yield* new PrChanged({ fact: "thread's pull request", which: "" });
              // Read again, the same facts: what decides the write compared
              // whole, and no warning the card didn't show.
              const now = yield* stillAsShown(
                shown,
                Effect.flatMap(prLane.refresh(ref, "now"), (fresh) =>
                  factsOf(fresh, hosts.standing(ref)),
                ),
              );
              // Written from what the card showed, never from the read since.
              return yield* acts.merge(
                {
                  ...input,
                  head: shown.decide.head,
                  base: shown.decide.base,
                  queue: shown.decide.queue,
                },
                ref,
                shown.decide.credits,
                asGit,
                now.standing,
              );
            }),
          );
          yield* attachThreads(threads, [found.id]);
          return {
            merged: done === "merged",
            nextStep:
              done === "merged"
                ? "It merged. read_pull_request shows it as the host has it now."
                : "It waits in its base's merge queue at this head, and leaves it if the head moves; read_pull_request shows when it merged.",
          };
        }, refusedForAgents),

        watchPullRequests: Effect.fn(function* ({ threadId, on }) {
          const { thread: found } = yield* thread(threadId);
          const face = (yield* watches.state.get)[found.id];
          if (!on) yield* watches.turn(found.id, false);
          else if (face === undefined) yield* watches.turn(found.id, true);
          else if (face === "paused") {
            const kept = yield* pulls.state.get;
            const prs = found.repositories.flatMap((each) => {
              const pr = kept[each.id];
              return pr !== undefined && pr.mergedAt === null ? [pr.ref] : [];
            });
            yield* Person.confirm(resumeCard({ thread: found.title, prs }));
            // The yes is for a paused Watch: one changed meanwhile is left as it is.
            if ((yield* watches.state.get)[found.id] !== "paused") return yield* new WatchChanged();
            yield* watches.resume(found.id);
          }
          yield* attachThreads(threads, [found.id]);
        }),
      },
      {
        describe: {
          commit: (input, { ownAgent }) =>
            Effect.map(describedAt(input, ownAgent), (at) => {
              const message = input.message?.split(/\r?\n/, 1)[0];
              if (at === undefined || !message) return undefined;
              const count = input.shown.files.length;
              const files = `${count} ${count === 1 ? "file" : "files"}`;
              return callLine`Commit ${files} in ${at.repository.title}: ${message}`;
            }),
          // Git resolves the branch when the call runs; only Update reviews one in its input.
          updateFromOrigin: (input, { ownAgent }) =>
            Effect.map(describedAt(input, ownAgent), (at) =>
              at === undefined || at.membership.worktree._tag !== "present"
                ? undefined
                : callLine`Merge origin/${input.branch} into ${at.repository.title} in ${at.thread.title}`,
            ),
          push: (input, { ownAgent }) =>
            Effect.map(describedAt(input, ownAgent), (at) =>
              at === undefined || at.membership.worktree._tag !== "present"
                ? undefined
                : callLine`Push ${at.repository.title} to origin from ${at.thread.title}`,
            ),
          // The host decides whether the call opens a PR or takes up an open one.
          openPullRequest: (input, { ownAgent }) =>
            Effect.map(describedAt(input, ownAgent), (at) =>
              at === undefined || at.membership.worktree._tag !== "present"
                ? undefined
                : openLine(at.repository.title, at.thread.title, input),
            ),
          markPullRequestReady: (input, { ownAgent }) =>
            Effect.gen(function* () {
              if ((yield* describedAt(input, ownAgent)) === undefined) return undefined;
              const pr = yield* pulls.of(input.membershipId);
              if (pr === null) return undefined;
              const name = `#${pr.ref.number}${pr.summary === undefined ? "" : ` ${pr.summary.title}`}`;
              return callLine`Mark ${name} ready for review`;
            }),
          watchPullRequests: ({ threadId, on }, { ownAgent }) =>
            Effect.gen(function* () {
              const found = yield* threadForDescription(threads, threadId, ownAgent);
              if (found === undefined) return undefined;
              const kept = yield* pulls.state.get;
              const prs = found.repositories.flatMap(({ id }) => {
                const pr = kept[id];
                return pr === undefined || pr.mergedAt !== null ? [] : [pr];
              });
              const seen = new Set<string>();
              const names = describedList(
                prs
                  .filter((pr) => {
                    const key = prKey(pr.ref);
                    if (seen.has(key)) return false;
                    seen.add(key);
                    return true;
                  })
                  .map(
                    (pr) =>
                      `#${pr.ref.number}${pr.summary === undefined ? "" : ` ${pr.summary.title}`}`,
                  ),
              );
              const act = on ? "Watch" : "Stop watching";
              return names ? callLine`${act} ${names} for ${found.title}` : undefined;
            }),
        },
      },
    );
  });
