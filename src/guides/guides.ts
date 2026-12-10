// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/server/src/pullRequest/PullRequestReviewGuideService.ts (`get`, `generate`, `write`, `failureDetail`) and apps/web/src/components/pullRequest/guide/PullRequestGuideRunCoordinator.tsx (the "Review guide ready" and "Review guide failed" notifications).
//
// Review guides, written on demand. A run is one agent of Code's, read-only,
// in a detached worktree of Code's clone at the pull request's head; it
// answers through `submit_pull_request_guide`. Runs live in memory, as T3's:
// writing, or failed with why; a guide written is kept against its head in
// store.db (`kept.ts`). A second request for the same head joins the run; one for
// another head takes its place, and the run it replaced, which goes on to its
// end, keeps nothing (T3's ownership). At most `WRITERS` agents write at once:
// each is an engine session and a checkout, and twenty
// can be asked for in one call; the rest show writing until their turn.
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  type AgentEngine,
  type AgentJournal,
  type AgentKey,
  DEFAULT_CHOICE,
  type MatterFailure,
  NOTIFICATION_LIMITS,
  type StateWriteFailed,
} from "@matter/sdk";
import { Agents, Palette, Person, Quark, type QuarkState, State } from "@matter/sdk/backend";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { views } from "../../ui/views.ts";
import { Git } from "../domain/git/git.ts";
import type { HostFailure } from "../domain/hosts/failures.ts";
import { Hosts } from "../domain/hosts/hosts.ts";
import { repoSlug } from "../domain/hosts/repo.ts";
import type { PrActivity, PrDetail } from "../domain/prs/detail.ts";
import { MERGED_GAP, PrLane, type PrRefreshWait, READ_GAP } from "../domain/prs/lane.ts";
import { type PrRef, prKey } from "../domain/prs/model.ts";
import { RepoSync } from "../domain/sync/sync.ts";
import { addDetached, clearDetached, removeDetached } from "../domain/worktrees/detached.ts";
import { HandOffs } from "../prs/hand-offs.ts";
import type { ThreadNotStarted } from "../prs/service.ts";
import { Syncing } from "../repositories/syncing.ts";
import type { StoreFailed } from "../stored/failures.ts";
import type { ThreadId } from "../stored/ids.ts";
import { Paths } from "../stored/paths.ts";
import { waitedOf } from "../threads/conversation.ts";
import type { ThreadNotFound } from "../threads/service.ts";
import { targetChoices } from "../threads/service.ts";
import { askAboutStop } from "./ask.ts";
import { baseTip, headCommit, mergeBase, readChange } from "./checkout.ts";
import { type GuideAt, KeptGuides } from "./kept.ts";
import { normalizeReviewGuide } from "./normalize.ts";
import { buildReviewGuidePrompt, settledReviewSummary } from "./prompt.ts";
import { GuideFailed, GuideSubmitted, guidesService, NotGuideWriter } from "./service.ts";
import type { Guide, GuideRead, GuideRun, Submission } from "./shapes.ts";
import { type Located, locator } from "./target.ts";

/** Writers at work at once. */
export const WRITERS = 4;
/** How long a writer has: T3's `INVESTIGATION_TIMEOUT_MS`. */
export const WRITER_TIME = Duration.minutes(15);
const WRITER_MINUTES = 15;
/** What the writer is told of where it works, before T3's prompt. */
const WRITER_INSTRUCTIONS =
  "You write review guides for Code, read-only: change nothing. Code takes a guide only through submit_pull_request_guide, which runs in read-only and plan mode without asking anyone: call it yourself once the guide is ready, rather than proposing a plan or asking for approval.";
/** The words of a run that failed with nothing more to say: T3's. */
const COULD_NOT_WRITE = "The review guide could not be written.";

/** A run Code holds: its state, and the identity that owns its key. */
interface Held {
  readonly run: GuideRun;
  readonly id: string;
}

/** A writer at work: whose run it is, and where its answer goes. */
interface Writer {
  readonly id: string;
  readonly answer: Deferred.Deferred<Submission>;
}

const isoAt = (millis: number) => new Date(millis).toISOString();
const nowIso = Effect.map(Clock.currentTimeMillis, isoAt);

/** A failure's words: a coded failure's own, else T3's sentence. */
const failureDetail = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause);
  if (error instanceof GuideFailed) return error.reason;
  if (error instanceof Error && "_tag" in error && error.message.trim() !== "")
    return error.message;
  return COULD_NOT_WRITE;
};

/** The model a writer ran, by its name; the engine's default's name while
 * the person chose none (Matter names that one `default`). */
const modelNamed = (
  agents: Pick<(typeof Agents)["Service"], "options">,
  engine: AgentEngine | null,
  model: { readonly value: string; readonly name: string } | undefined,
) =>
  Effect.gen(function* () {
    if (model !== undefined && model.value !== DEFAULT_CHOICE) return model.name;
    if (engine === null) return null;
    const options = yield* agents.options(engine);
    const own = options.options.find((option) => option.id === "model");
    return own?.values.find((value) => value.value === own.default)?.name ?? null;
  }).pipe(Effect.orElseSucceed(() => null));

/** Why a writer stopped short of an answer, once it has: its turn ended
 * (its last words, or Matter's problem), or it waits on the person. */
const stoppedOf = (journal: AgentJournal, messageId: string): string | null => {
  const waited = waitedOf(journal, undefined, { messageId });
  if (waited.reason === "done" || waited.reason === "failed")
    return waited.problem ?? waited.lastReply?.text.trim() ?? COULD_NOT_WRITE;
  // A plan waits for the person's Implement, whatever else it stands as.
  const plan = journal.state.planReady === true;
  if (waited.reason === "waits" || plan) {
    const on = plan
      ? ["its plan's approval"]
      : waited.waitingFor.map((each) => each.title.trim()).filter((title) => title !== "");
    return on.length === 0
      ? COULD_NOT_WRITE
      : `${COULD_NOT_WRITE} It was waiting on: ${on.join(", ")}.`;
  }
  return null;
};

/** Whether two reads name one head: Bitbucket may give it short. */
const sameHead = (one: string, other: string) =>
  one !== "" && other !== "" && (one.startsWith(other) || other.startsWith(one));

const changedWhileStarting = () =>
  Effect.fail(
    new GuideFailed({
      reason: "The pull request changed while the guide was starting. Try again.",
    }),
  );

/** A pull request as its guide is kept: Code's repository and the number. */
const atOf = ({ repository, ref }: Located): GuideAt => ({
  repositoryId: repository.id,
  number: ref.number,
});

const cut = (text: string, max: number) =>
  [...text].length <= max ? text : `${[...text].slice(0, max - 1).join("")}…`;

export class Guides extends Context.Service<
  Guides,
  {
    /** T3's `get`: the kept guide, the run, and the head the host reports
     * now, read within its pace. */
    readonly read: (
      located: Located,
    ) => Effect.Effect<GuideRead, HostFailure | PrRefreshWait | StoreFailed>;
    /** T3's `generate`: starts a run for the head the host reports now, or
     * joins the one writing for it. */
    readonly write: (
      located: Located,
    ) => Effect.Effect<
      { readonly started: boolean; readonly run: GuideRun },
      GuideFailed | HostFailure | PrRefreshWait
    >;
    /** The writer's answer, from the agent of Code's behind the call. */
    readonly submit: (
      agent: AgentKey | undefined,
      submission: Submission,
    ) => Effect.Effect<void, NotGuideWriter | GuideSubmitted>;
    /** The pull request's guide, run and head as they change, while a
     * window shows it: a run that ends meanwhile, while it is `seen`, tells no one. */
    readonly shown: (located: Located, seen: boolean) => Stream.Stream<GuideRead, StoreFailed>;
    /** The pull request a tool's call names, in Code's repository. */
    readonly locate: Effect.Success<typeof locator>["locate"];
    /** Code's repository of a pull request the window names. */
    readonly inCode: Effect.Success<typeof locator>["inCode"];
    /** Asks an agent the person's question about a stop of the kept guide,
     * with T3's context of the pull request and the stop: the window's
     * thread's, or from the page the one a hand-off goes to (`HandOffs`). */
    readonly ask: (
      threadId: ThreadId | undefined,
      located: Located,
      stop: number,
      question: string,
      suggested: boolean,
    ) => Effect.Effect<
      { readonly threadId: ThreadId; readonly started: boolean },
      GuideFailed | HostFailure | StoreFailed | ThreadNotFound | ThreadNotStarted | MatterFailure
    >;
    readonly settings: QuarkState<typeof guidesService.settings, StateWriteFailed>;
  }
>()("@matter/code/Guides") {
  static readonly layer = Layer.effect(
    Guides,
    Effect.gen(function* () {
      const agents = yield* Agents;
      const person = yield* Person;
      const quark = yield* Quark;
      const paths = yield* Paths;
      const sync = yield* RepoSync;
      const syncing = yield* Syncing;
      const prLane = yield* PrLane;
      const hosts = yield* Hosts;
      const kept = yield* KeptGuides;
      const handOffs = yield* HandOffs;
      const settings = yield* State.stored(guidesService.settings, {
        file: "guide-settings.json",
        initial: { writer: null, instructions: "" },
      });
      const git = yield* Git;
      const targets = yield* locator;
      // What a stopped Code left: cleared off the startup critical path, joined before any new checkout.
      const clearing = yield* clearDetached(paths.guides).pipe(
        Effect.catch((failure) =>
          Effect.logWarning("Leftover guide worktrees weren't cleared", failure),
        ),
        Effect.forkScoped,
      );
      const runs = yield* SubscriptionRef.make<ReadonlyMap<string, Held>>(new Map());
      const writers = yield* Ref.make<ReadonlyMap<string, Writer>>(new Map());
      /** How many windows show each pull request's guide, by key. */
      const shownNow = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
      const slots = yield* Semaphore.make(WRITERS);
      // Serialize claims and guide writes so a newer claim cannot steal ownership between checking and storing.
      const ownership = yield* Semaphore.make(1);

      const detailOf = (ref: PrRef, asked: "paced" | "now") =>
        prLane.kept("detail", prKey(ref), ref.repo.host, hosts.detail(ref), asked, (detail) =>
          detail.state === "merged" || detail.state === "closed" ? MERGED_GAP : READ_GAP,
        );
      const activityOf = (ref: PrRef, detail: PrDetail) =>
        prLane.kept("activity", prKey(ref), ref.repo.host, hosts.activity(ref), "paced", () =>
          detail.state === "merged" || detail.state === "closed" ? MERGED_GAP : READ_GAP,
        );

      /** The head the pull request has now: the lane's status of it, as read
       * within its pace. The one source of a guide's staleness. */
      const headNow = (ref: PrRef) =>
        Effect.map(prLane.refresh(ref, "paced"), (status) => status.head || null);

      const read = Effect.fn("Guides.read")(function* (located: Located) {
        const { ref } = located;
        const key = prKey(ref);
        const [guide, currentHeadSha, current] = yield* Effect.all(
          [kept.get(atOf(located)), headNow(ref), SubscriptionRef.get(runs)],
          { concurrency: "unbounded" },
        );
        return { guide, run: current.get(key)?.run ?? null, currentHeadSha } satisfies GuideRead;
      });

      /** Tells the person how a run ended, unless a window shows that guide. */
      const tell = (at: Located, detail: PrDetail, failure: string | null) =>
        Effect.gen(function* () {
          if (((yield* Ref.get(shownNow)).get(prKey(at.ref)) ?? 0) > 0) return;
          const named = detail.title.trim() || `${repoSlug(at.ref.repo)} #${at.ref.number}`;
          const thread = yield* targets.threadOf(at.ref);
          yield* person.notify({
            title: failure === null ? "Review guide ready" : "Review guide failed",
            body: cut(
              failure === null ? named : `${named}: ${failure}`,
              NOTIFICATION_LIMITS.bodyChars,
            ),
            key: cut(`guide:${prKey(at.ref)}`, NOTIFICATION_LIMITS.keyChars),
            ...(thread === null
              ? {}
              : {
                  place: Palette.open(views.thread, {
                    id: thread.thread,
                    panel: "pr",
                    prTab: "guide",
                    ...(thread.several ? { pr: thread.membership } : {}),
                  }),
                }),
          });
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("A review guide's end wasn't told", cause),
          ),
        );

      /** Waits for the writer's answer, or for the turn its message went to
       * to end without one: then its last words are why it failed. A writer
       * that waits on the person (an approval, a question, a plan) fails at
       * once, saying on what: nobody watches a writer. */
      const answered = (
        agent: Effect.Success<ReturnType<typeof agents.open>>,
        messageId: string,
        answer: Deferred.Deferred<Submission>,
      ) =>
        Effect.raceFirst(
          Deferred.await(answer),
          agent.changes.pipe(
            Stream.map(({ value }) => stoppedOf(value, messageId)),
            Stream.filter((reason) => reason !== null),
            Stream.runHead,
            Effect.flatMap((stopped) =>
              // An answer given just before its turn ended still counts.
              Effect.flatMap(Deferred.poll(answer), (given) =>
                Option.isSome(given)
                  ? given.value
                  : Effect.fail(
                      new GuideFailed({
                        reason: Option.getOrElse(stopped, () => COULD_NOT_WRITE) || COULD_NOT_WRITE,
                      }),
                    ),
              ),
            ),
          ),
        ).pipe(
          Effect.timeoutOrElse({
            duration: WRITER_TIME,
            orElse: () =>
              Effect.fail(
                new GuideFailed({
                  reason: `The review guide wasn't written within ${WRITER_MINUTES} minutes.`,
                }),
              ),
          }),
        );

      /** One run: its checkout, its writer, and the guide it leaves. */
      const writeGuide = (
        located: Located,
        detail: PrDetail,
        headSha: string,
        id: string,
        owns: Effect.Effect<boolean>,
      ) =>
        Effect.gen(function* () {
          const { ref, repository } = located;
          // Fail fast on fork PRs before fetching or checking out: origin does not hold fork heads.
          if (detail.fork !== null)
            return yield* new GuideFailed({
              reason: `Could not find head ${headSha} of #${ref.number}. Code's clone has the branches of the repository's origin, and no branch there has it: a pull request from a fork has its head in another repository.`,
            });
          const [activity, chosen] = yield* Effect.all([activityOf(ref, detail), settings.get], {
            concurrency: "unbounded",
          });
          const generated = yield* slots.withPermits(1)(
            Effect.scoped(
              Effect.gen(function* () {
                const synced = yield* syncing.synced(repository);
                const triedBefore = yield* sync.triedAt(repository.id);
                yield* sync.recent(synced);
                const triedAfter = yield* sync.triedAt(repository.id);
                const justFetched = triedAfter !== null && triedAfter !== triedBefore;
                const call = { repository: repository.id, clone: synced.clone };
                // A head pushed since the clone's last fetch, which `recent`
                // may have skipped, is fetched now on the lane; skip a second fetch when `recent` just fetched.
                const [head, base] = yield* git.listingOnce(
                  Effect.all(
                    [
                      headCommit({
                        ...call,
                        number: ref.number,
                        head: headSha,
                        fetch: justFetched ? Effect.void : sync.fetchNow(synced),
                      }),
                      baseTip({ ...call, branch: detail.base }),
                    ],
                    { concurrency: 2 },
                  ),
                );
                yield* Fiber.join(clearing);
                const path = join(paths.guides, id);
                const [, baseCommit] = yield* git.listingOnce(
                  Effect.all(
                    [
                      Effect.acquireRelease(addDetached({ ...call, path, commit: head }), () =>
                        removeDetached({ ...call, path }),
                      ),
                      mergeBase(repository.id, synced.clone, base, head),
                    ],
                    { concurrency: 2 },
                  ),
                );
                const answer = yield* Deferred.make<Submission>();
                const agentKey = `guide-${id}`;
                yield* Effect.acquireRelease(
                  Ref.update(writers, (all) => new Map(all).set(agentKey, { id, answer })),
                  () =>
                    Ref.update(writers, (all) => {
                      const next = new Map(all);
                      next.delete(agentKey);
                      return next;
                    }),
                );
                const writer = chosen.writer;
                // Its conversation goes once the run has read its last words.
                const agent = yield* Effect.acquireRelease(
                  agents.open({
                    key: agentKey,
                    name: cut(`Review guide for #${ref.number}`, 64),
                    folder: path,
                    access: "read",
                    // Read-only is the engine's plan mode, where a writer
                    // otherwise proposes its guide as a plan and waits (seen
                    // live): the prompt stays T3's, and this says how to answer.
                    instructions: WRITER_INSTRUCTIONS,
                    place: "Code",
                    ...(writer === null
                      ? {}
                      : { engine: writer.engine, choices: targetChoices(writer) }),
                  }),
                  (opened) =>
                    opened
                      .delete()
                      .pipe(
                        Effect.catchCause((cause) =>
                          Effect.logWarning("A review guide's writer wasn't deleted", cause),
                        ),
                      ),
                );
                const messageId = `guide-${id}`;
                yield* agent.tell({
                  id: messageId,
                  text: buildReviewGuidePrompt({
                    number: ref.number,
                    title: detail.title,
                    description: detail.body,
                    baseBranch: detail.base,
                    baseCommit,
                    settledReview: settledReviewSummary(activity.value as PrActivity),
                    instructions: chosen.instructions,
                  }),
                });
                // T3 reads the change beside the writer; read after its answer
                // here, it is read only for a guide, and nothing of Git waits on
                // the writer's minutes.
                const submission = yield* answered(agent, messageId, answer);
                const change = yield* readChange(repository.id, path, baseCommit);
                const status = Option.getOrUndefined(yield* Stream.runHead(agents.statuses))?.get(
                  agentKey,
                );
                const engine = status?.engine ?? writer?.engine ?? null;
                return {
                  headSha,
                  generatedAt: yield* nowIso,
                  writer: { engine, model: yield* modelNamed(agents, engine, status?.model) },
                  ...normalizeReviewGuide(submission, change),
                } satisfies Guide;
              }),
            ),
          );
          yield* ownership.withPermits(1)(
            Effect.gen(function* () {
              if (yield* owns) yield* kept.put(atOf(located), generated);
            }),
          );
        }).pipe(Effect.provideService(Git, git));

      const write = Effect.fn("Guides.write")(function* (located: Located) {
        const { ref } = located;
        const key = prKey(ref);
        // Read fresh before a run, as T3 does: the head by the lane's status,
        // the one source of it, and the detail for the writer's text.
        const [detail, currentHeadSha] = yield* Effect.all(
          [
            detailOf(ref, "now"),
            Effect.map(prLane.refresh(ref, "now"), (status) => status.head || null),
          ],
          { concurrency: "unbounded" },
        );
        if (currentHeadSha === null)
          return yield* new GuideFailed({
            reason: "This host did not report the pull request's head commit.",
          });
        if (!sameHead(detail.value.head, currentHeadSha)) return yield* changedWhileStarting();
        const id = randomBytes(6).toString("hex");
        const running: GuideRun = {
          _tag: "Running",
          headSha: currentHeadSha,
          startedAt: yield* nowIso,
        };
        // Claim atomically and re-read the head so stale clicks cannot replace a newer head's run.
        const claimed = yield* ownership.withPermits(1)(
          headNow(ref).pipe(
            Effect.flatMap((latest) =>
              latest !== currentHeadSha
                ? changedWhileStarting()
                : SubscriptionRef.modify(
                    runs,
                    (current): readonly [Held, ReadonlyMap<string, Held>] => {
                      const existing = current.get(key);
                      if (
                        existing?.run._tag === "Running" &&
                        existing.run.headSha === currentHeadSha
                      )
                        return [existing, current];
                      const mine = { run: running, id };
                      return [mine, new Map(current).set(key, mine)];
                    },
                  ),
            ),
          ),
        );
        if (claimed.id !== id) return { started: false, run: claimed.run };

        const owns = Effect.map(
          SubscriptionRef.get(runs),
          (current) => current.get(key)?.id === id,
        );
        /** Ends this run's state, if it still owns its key: whether it did. */
        const finish = (next: GuideRun | null) =>
          SubscriptionRef.modify(runs, (current): readonly [boolean, ReadonlyMap<string, Held>] => {
            if (current.get(key)?.id !== id) return [false, current];
            const updated = new Map(current);
            if (next === null) updated.delete(key);
            else updated.set(key, { run: next, id });
            return [true, updated];
          });
        yield* quark.background(
          writeGuide(located, detail.value, currentHeadSha, id, owns).pipe(
            Effect.matchCauseEffect({
              onSuccess: () =>
                Effect.flatMap(finish(null), (mine) =>
                  mine ? tell(located, detail.value, null) : Effect.void,
                ),
              onFailure: (cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.asVoid(finish(null))
                  : Effect.gen(function* () {
                      yield* Effect.logWarning("Review guide generation failed", {
                        key,
                        cause: Cause.pretty(cause),
                      });
                      const detailed = failureDetail(cause);
                      const failed: GuideRun = {
                        _tag: "Failed",
                        headSha: currentHeadSha,
                        failedAt: yield* nowIso,
                        detail: detailed,
                      };
                      if (yield* finish(failed)) yield* tell(located, detail.value, detailed);
                    }),
            }),
          ),
        );
        return { started: true, run: running };
      });

      const submit = Effect.fn("Guides.submit")(function* (
        agent: AgentKey | undefined,
        submission: Submission,
      ) {
        const writer = agent === undefined ? undefined : (yield* Ref.get(writers)).get(agent);
        if (writer === undefined) return yield* new NotGuideWriter();
        if (!(yield* Deferred.succeed(writer.answer, submission)))
          return yield* new GuideSubmitted();
      });

      const shown = (located: Located, seen: boolean): Stream.Stream<GuideRead, StoreFailed> => {
        const key = prKey(located.ref);
        const count = (by: 1 | -1) =>
          Ref.update(shownNow, (all) => {
            if (!seen) return all;
            const next = new Map(all);
            const now = (next.get(key) ?? 0) + by;
            if (now > 0) next.set(key, now);
            else next.delete(key);
            return next;
          });
        // The head: the lane's status of it, held on the lane while shown so
        // it is read at the background pace; until the lane has read it, the
        // read made as the guide opens.
        const head = Stream.unwrap(
          Effect.gen(function* () {
            yield* prLane.hold(located.ref, "kept");
            const first = yield* headNow(located.ref).pipe(Effect.orElseSucceed(() => null));
            return prLane.reads.pipe(
              Stream.map((all) => {
                const status = all.get(key)?.status;
                return status !== undefined && Option.isSome(status)
                  ? status.value.head || null
                  : first;
              }),
              Stream.changes,
            );
          }),
        );
        const guide = kept.changes(atOf(located));
        const run = SubscriptionRef.changes(runs).pipe(
          Stream.map((all) => all.get(key)?.run ?? null),
          Stream.changes,
        );
        return Stream.scoped(
          Stream.unwrap(
            Effect.as(
              Effect.acquireRelease(count(1), () => count(-1)),
              Stream.zipLatestAll(guide, run, head).pipe(
                Stream.map(([guide, run, currentHeadSha]) => ({ guide, run, currentHeadSha })),
              ),
            ),
          ),
        );
      };

      const ask = Effect.fn("Guides.ask")(function* (
        threadId: ThreadId | undefined,
        located: Located,
        index: number,
        question: string,
        suggested: boolean,
      ) {
        const guide = yield* kept.get(atOf(located));
        const stop = guide?.stops[index];
        if (stop === undefined)
          return yield* new GuideFailed({
            reason: "This guide changed since it was shown. Read it again.",
          });
        const detail = yield* detailOf(located.ref, "paced");
        const said = askAboutStop({
          ref: located.ref,
          detail: detail.value,
          index,
          stop,
          question,
          suggested,
        });
        const id = `guide-ask-${randomBytes(6).toString("hex")}`;
        return yield* handOffs
          .handTo(
            { threadId },
            located.ref,
            detail.value,
            {
              key: id,
              id,
              words: said.text,
              context: {
                title: `PR #${located.ref.number} review guide, stop ${index + 1}`,
                text: said.context,
              },
            },
            false,
          )
          .pipe(
            // Neither comes: a question pushes nothing, and its repository was found.
            Effect.catchTag(["PR_FROM_FORK", "PR_NOT_IN_CODE"], (failure) => Effect.die(failure)),
          );
      });

      return Guides.of({
        ask,
        locate: targets.locate,
        inCode: targets.inCode,
        read,
        write,
        submit,
        shown,
        settings,
      });
    }),
  );
}
