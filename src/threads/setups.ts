// A membership's worktree being made, or made again, with its repository's
// setup. One fiber per membership does it, for the run: its steps and what
// the command prints are live for the windows, and how it ended is kept with
// the membership, so a failure stays on the thread until Try again. One Code
// was stopped in has no end, and the thread says it never finished.
import type { CodedFailure } from "@matter/sdk";
import { type QuarkState, Settings, State } from "@matter/sdk/backend";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type { Synced } from "../domain/sync/sync.ts";
import type { MadeHere, Worktree } from "../domain/thread.ts";
import { branchName } from "../domain/worktrees/branch.ts";
import { type BranchWish, type SetupEvent, Worktrees } from "../domain/worktrees/worktrees.ts";
import { failureAt } from "../failure.ts";
import { makeJobs } from "../jobs.ts";
import { PullRequests } from "../prs/prs.ts";
import { Repositories } from "../repositories/repositories.ts";
import { hasRemote, Syncing } from "../repositories/syncing.ts";
import { settings } from "../service.ts";
import type { MembershipId, ThreadId } from "../stored/ids.ts";
import { Paths } from "../stored/paths.ts";
import type { Repository } from "../stored/repositories.ts";
import type { Membership, SetupEnded, SetupNote, SetupStep, Thread } from "../stored/threads.ts";
import { ThreadAgents } from "./agents.ts";
import { FirstMessages } from "./first-message.ts";
import { fallbackName } from "./naming.ts";
import { MembershipNotFound, threadsService } from "./service.ts";
import { Threads } from "./threads.ts";
import { madeHereOf, removedOf, worktreeOf } from "./worktree.ts";

/** What a setup command's output keeps: its end. */
const OUTPUT_TAIL = 64 * 1024;

/** What a setup's fiber hears: the domain's steps, and what Code notes beside them. */
type Heard = SetupEvent | { readonly kind: "note"; readonly note: SetupNote };

/** A setup as far as it has got. */
interface Progress {
  readonly step: SetupStep;
  readonly notes: readonly SetupNote[];
  /** The end of what the repository's command printed. */
  readonly output: string;
  readonly command: Extract<SetupEnded, { readonly _tag: "done" }>["command"];
  /** How the repository's command ended: 0 when there was none to run. */
  readonly exited: number | null;
}

/** A worktree never made is fetched for first; one made before starts at the worktree. */
const firstStep = ({ worktree }: Pick<Membership, "worktree">): SetupStep =>
  worktree._tag === "planned" ? "fetch" : "worktree";

const begun = (step: SetupStep): Progress => ({
  step,
  notes: [],
  output: "",
  command: "none",
  exited: 0,
});

/** How many of a running setup's output pieces go, from the front, for the
 * rest to fit what it keeps: its end. The last piece always stays. */
export const overflow = (pieces: readonly string[]): number => {
  let kept = pieces.length - 1;
  for (let size = pieces.at(-1)?.length ?? 0; kept > 0; kept -= 1) {
    size += pieces[kept - 1]?.length ?? 0;
    if (size > OUTPUT_TAIL) break;
  }
  return Math.max(kept, 0);
};

export const heard = (progress: Progress, event: Heard): Progress => {
  switch (event.kind) {
    case "running":
      return { ...progress, step: event.step };
    case "made":
      return event.worktree.branch === event.wanted
        ? progress
        : {
            ...progress,
            notes: [
              ...progress.notes,
              { _tag: "branchTaken", wanted: event.wanted, branch: event.worktree.branch },
            ],
          };
    case "note":
      return { ...progress, notes: [...progress.notes, event.note] };
    case "included":
      return event.problem === null
        ? progress
        : {
            ...progress,
            notes: [...progress.notes, { _tag: "notCopied", problem: event.problem }],
          };
    case "setup skipped":
      return { ...progress, command: event.reason };
    case "output":
      return { ...progress, output: (progress.output + event.text).slice(-OUTPUT_TAIL) };
    case "setup ended":
      return { ...progress, command: "ran", exited: event.code };
    case "ready":
      return progress;
  }
};

/** Whether this membership has passed the point when it can start an agent. */
export const setupReady = (membership: Membership, running?: { readonly ready?: true }) =>
  membership.worktree._tag === "present" &&
  (membership.setup?._tag === "done" ||
    membership.setup?.ready === true ||
    running?.ready === true);

/** How a setup that ran to its end ended. */
export const endedOf = ({ command, exited, notes, output }: Progress, at: number): SetupEnded =>
  exited === 0
    ? { _tag: "done", command, notes }
    : {
        _tag: "failed",
        step: "setup",
        failure: {
          code: "SETUP_FAILED",
          reason:
            exited === null
              ? "The repository's setup command was ended before it finished."
              : `The repository's setup command ended with exit code ${exited}.`,
          at,
        },
        notes,
        output,
      };

/** The branch a worktree asks for, worked out while its clone fetches. */
export type Wish = Effect.Effect<BranchWish, CodedFailure>;

export class Setups extends Context.Service<
  Setups,
  {
    /** The setups running now, by membership. */
    readonly state: QuarkState<typeof threadsService.settingUp>;
    /** Starts the membership's setup, which goes on after the call that
     * asked, unless one runs for it already: whether it started. It makes
     * the worktree if it isn't there (never made, removed, or gone missing)
     * and runs its repository's setup. A worktree never made takes the
     * branch `wish` names, else the one `named` for it, else one from its
     * thread's title. */
    readonly start: (
      thread: ThreadId,
      membership: Pick<Membership, "id" | "worktree">,
      wish?: Wish,
    ) => Effect.Effect<boolean>;
    /** The new branch, and no other, a worktree never made is to take: kept
     * while Code runs, for each try until it is made. */
    readonly named: (id: MembershipId, branch: string) => Effect.Effect<void>;
    /** Runs other work on the membership's worktree (its deletion) in its
     * setup's place: no setup of it starts meanwhile. None, and nothing
     * run, when its setup runs now. */
    readonly alone: <A, E, R>(
      id: MembershipId,
      work: Effect.Effect<A, E, R>,
    ) => Effect.Effect<Option.Option<A>, E, R>;
  }
>()("@matter/code/Setups") {
  static readonly layer = Layer.effect(
    Setups,
    Effect.gen(function* () {
      const threads = yield* Threads;
      const pulls = yield* PullRequests;
      const repositories = yield* Repositories;
      const syncing = yield* Syncing;
      const paths = yield* Paths;
      const worktrees = yield* Worktrees;
      const agents = yield* ThreadAgents;
      const messages = yield* FirstMessages;
      const prefix = Settings.get(settings.branchPrefix).pipe(
        Effect.provideService(Settings, yield* Settings),
      );
      /** What each running setup shows: its step, notes and output. */
      const state = yield* State.memory(threadsService.settingUp, {});
      const allReady = (thread: Thread) =>
        Effect.map(state.get, (live) =>
          thread.repositories.every((membership) => setupReady(membership, live[membership.id])),
        );
      const running = yield* makeJobs<MembershipId>(
        "A worktree's setup ended without its end kept",
      );

      /** How a worktree made for the membership is written down (`Claim`). */
      const claim = (id: MembershipId) => ({
        heldPorts: threads.heldPorts,
        // A membership deleted while its worktree was made has no row to keep it.
        keep: ({ branch, base, port }: Worktree) =>
          Effect.flatMap(threads.worktreeMade(id, { branch, base, port }), (kept) =>
            kept === "kept" ? Effect.void : Effect.fail(new MembershipNotFound()),
          ),
      });

      /** A repository as the domain makes a worktree from it. */
      const from = (repository: Repository): Effect.Effect<Synced | MadeHere> =>
        hasRemote(repository)
          ? syncing.synced(repository)
          : Effect.succeed(madeHereOf(paths, repository));

      /** The branch a thread's next worktree asks for, from its title. */
      const branchFor = (thread: Thread) =>
        prefix.pipe(Effect.map((under) => branchName(under, fallbackName(thread.title).branch)));

      /** The new branches asked for by name, of worktrees not made yet. */
      const asked = yield* Ref.make<ReadonlyMap<MembershipId, string>>(new Map());

      /** A worktree not made yet for a pull request kept already (a thread the
       * Pull requests page started on its head branch) is made on that branch,
       * every attempt: never a new one from the default branch. */
      const plannedFor = (thread: Thread, membership: MembershipId): Wish =>
        Effect.flatMap(
          pulls.of(membership),
          (kept): Wish =>
            kept === null
              ? Effect.flatMap(Ref.get(asked), (all): Wish => {
                  const newBranch = all.get(membership);
                  return newBranch === undefined
                    ? branchFor(thread)
                    : Effect.succeed({ newBranch });
                })
              : Effect.succeed({
                  branch: kept.branch,
                  ref: `refs/remotes/origin/${kept.branch}`,
                  fetch: null,
                  exact: true,
                }),
        );

      /** The steps of bringing the membership's worktree to where its
       * repository's setup has run, from where it stands. */
      const steps = (
        thread: Thread,
        membership: Membership,
        repository: Repository,
        wish: Wish | undefined,
      ): Stream.Stream<Heard, CodedFailure> => {
        const { worktree: stands } = membership;
        if (stands._tag === "planned")
          return Stream.unwrap(
            Effect.map(from(repository), (clone) =>
              worktrees.create<CodedFailure>({
                ...claim(membership.id),
                path: paths.worktree(thread.id, membership.folder),
                repository: clone,
                branch: wish ?? plannedFor(thread, membership.id),
                start: membership.start,
              }),
            ),
          );
        if (stands._tag === "removed")
          return Stream.unwrap(
            Effect.map(
              worktrees.restore<CodedFailure>(
                removedOf(paths, thread, { ...membership, worktree: stands }, repository),
                claim(membership.id),
              ),
              ({ worktree, included }) =>
                Stream.concat(
                  Stream.make<Heard[]>(
                    { kind: "made", worktree, wanted: worktree.branch },
                    { kind: "included", ...included },
                  ),
                  worktrees.setup(worktree),
                ),
            ),
          );
        const worktree = worktreeOf(paths, thread, { ...membership, worktree: stands }, repository);
        return Stream.unwrap(
          Effect.map(
            worktrees
              .ensure(worktree)
              .pipe(
                Effect.tap((remade) =>
                  Option.isSome(remade)
                    ? threads.worktreeSettling(membership.id, null)
                    : Effect.void,
                ),
              ),
            (remade) =>
              Stream.concat(
                Option.match(remade, {
                  onNone: () => Stream.empty,
                  onSome: (included) =>
                    Stream.make<Heard[]>(
                      { kind: "note", note: { _tag: "remade" } },
                      { kind: "included", ...included },
                    ),
                }),
                worktrees.setup(worktree),
              ),
          ),
        );
      };

      /** One membership's setup, from where its worktree stands to its end. */
      const setUp = (id: MembershipId, wish: Wish | undefined) =>
        Effect.gen(function* () {
          const { thread, membership } = yield* threads.membership(id);
          const repository = yield* repositories.find(membership.repositoryId);
          const progress = yield* Ref.make(begun(firstStep(membership)));
          yield* threads.setupBegan(id);
          const exit = yield* steps(thread, membership, repository, wish).pipe(
            Stream.runForEach((event) =>
              Effect.gen(function* () {
                const so = yield* Ref.updateAndGet(progress, (before) => heard(before, event));
                const now = yield* Clock.currentTimeMillis;
                yield* state.change((draft) => {
                  const shown = draft[id];
                  if (shown === undefined) return;
                  if (shown.step !== so.step) shown.stepSince = now;
                  shown.step = so.step;
                  if (shown.notes.length !== so.notes.length) shown.notes = [...so.notes];
                  if (event.kind === "ready") shown.ready = true;
                  if (event.kind !== "output") return;
                  // Appended and trimmed in place: a window is sent the new piece alone.
                  shown.output.push(event.text);
                  shown.output.splice(0, overflow(shown.output));
                });
                // Its agent is told where the worktree is and the port it holds.
                if (event.kind === "made") {
                  yield* Ref.update(
                    asked,
                    (all) => new Map([...all].filter(([each]) => each !== id)),
                  );
                  yield* agents.open(yield* threads.find(thread.id));
                }
                if (event.kind === "ready") yield* messages.deliver(thread.id, allReady);
              }),
            ),
            Effect.exit,
          );
          const [so, at, live] = yield* Effect.all([
            Ref.get(progress),
            Clock.currentTimeMillis,
            state.get,
          ]);
          const ready = live[id]?.ready === true ? { ready: true as const } : {};
          if (Exit.isSuccess(exit)) {
            const ended = endedOf(so, at);
            yield* threads.setupEnded(id, ended._tag === "failed" ? { ...ended, ...ready } : ended);
            // A repository that waits for its setup holds the message until here.
            if (ended._tag === "done") yield* messages.deliver(thread.id, allReady);
            return;
          }
          // Stopped, or a bug (alone or beside a failure): it has no end to
          // keep, and the thread says it never finished.
          const failure = Cause.hasDies(exit.cause) ? Option.none() : Exit.findErrorOption(exit);
          if (Option.isNone(failure)) return yield* exit;
          yield* threads.setupEnded(id, {
            _tag: "failed",
            step: so.step,
            failure: failureAt(failure.value, at),
            ...ready,
            notes: so.notes,
            output: so.output,
          });
        }).pipe(
          Effect.ensuring(
            state.change((draft) => {
              delete draft[id];
            }),
          ),
        );

      return Setups.of({
        state,
        // Begun in the thread's lane: a worktree is made, made again or
        // restored only between its thread's acts, and an act holds each
        // membership's turn, so none runs during one.
        start: (thread, membership, wish) =>
          threads.lane(thread)(
            running.start(
              membership.id,
              setUp(membership.id, wish),
              // Shown from this moment, so no window draws it as never started.
              Effect.flatMap(Clock.currentTimeMillis, (now) =>
                state.change((draft) => {
                  draft[membership.id] = {
                    step: firstStep(membership),
                    stepSince: now,
                    notes: [],
                    output: [],
                  };
                }),
              ),
            ),
          ),
        named: (id, branch) => Ref.update(asked, (all) => new Map(all).set(id, branch)),
        alone: running.alone,
      });
    }),
  );
}
