// What the person confirmed is one value. An act that removes or overwrites
// what a thread holds (Delete, Edit from here, a restore) reads `reviewed`,
// shows Matter's card from exactly that, and after the yes takes the
// thread's lane and every membership's turn, reads `reviewed` again, and
// acts only if the two are the same: the same memberships, each folder
// there or not as it was, each worktree's files, commit and branch as they
// were, and the same agent. Any difference refuses with THREAD_CHANGED and
// touches nothing. No caller compares on its own.

import type { ActionUnconfirmed, ConfirmationBusy, Declined, PermissionOff } from "@matter/sdk";
import type { Call, Confirmation } from "@matter/sdk/backend";
import { Person } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Result from "effect/Result";
import type { OperationUnfinished, WorktreeMoved } from "../domain/checkpoints/failures.ts";
import type { GitFailure } from "../domain/git/failures.ts";
import type { Worktree } from "../domain/thread.ts";
import { type WorktreeFacts, Worktrees } from "../domain/worktrees/worktrees.ts";
import { Repositories } from "../repositories/repositories.ts";
import type { CopyWorktree } from "../stored/copies.ts";
import { StoreFailed } from "../stored/failures.ts";
import type { CopyId, MembershipId } from "../stored/ids.ts";
import { exists, Paths } from "../stored/paths.ts";
import type { Membership, Thread } from "../stored/threads.ts";
import { Copies } from "./copies.ts";
import { filesRead, TooMuchToRead } from "./folder.ts";
import { FolderTooLarge, SetupRunning, ThreadChanged, type ThreadNotFound } from "./service.ts";
import { Setups } from "./setups.ts";
import { Threads } from "./threads.ts";
import { copyWorktreeOf, worktreeOf } from "./worktree.ts";

/** One membership as an act's card showed it. */
export interface Shown {
  readonly membership: Membership;
  /** Its repository's title, as the card names it. */
  readonly title: string;
  /** Whether its folder is on disk now, whatever its row says. */
  readonly there: boolean;
  /** Its worktree and what Git says of it, when its row says it is made and
   * its folder is there. */
  readonly looked: { readonly worktree: Worktree; readonly facts: WorktreeFacts } | null;
}

/** The rest of a thread's folder, outside the worktrees its rows say are
 * made: a scratch thread's files, and a folder at a membership's path whose
 * row says otherwise (a worktree made again by hand). Each file by its path
 * from the thread's folder and its size, and all of them by one digest of
 * names, sizes and content. */
export interface Rest {
  readonly files: readonly { readonly path: string; readonly size: number }[];
  readonly digest: string;
}

/** One worktree of a subagent's copy as an act's card showed it. */
export interface ShownCopy extends Pick<Shown, "title" | "there" | "looked"> {
  readonly row: CopyWorktree;
}

/** The rest of a copy's folder, as `Rest` is a thread's. */
export interface CopyRest extends Rest {
  readonly copy: CopyId;
  /** The subagent's name. */
  readonly name: string;
}

/** What an act was shown of a thread. `rest` and its subagents' copies are
 * read only for an act that removes the thread's whole folder. */
export interface Reviewed {
  readonly thread: Thread;
  readonly worktrees: readonly Shown[];
  readonly rest: Rest | null;
  readonly copies: readonly ShownCopy[];
  readonly copyRests: readonly CopyRest[];
}

/** What the act will touch: the worktrees it writes, or the thread's whole
 * folder, which it removes. */
export type Reach = "worktrees" | "folder";

/** What two reads must share for an act to go on: the agent, each
 * membership, and each subagent's worktree, by id with its folder's presence
 * and its worktree's revision (files, index, HEAD, branch), and the rest of
 * the folders when they were read. Titles and the stored tags aren't in it. */
const keyOf = ({ thread, worktrees, rest, copies, copyRests }: Reviewed) =>
  JSON.stringify([
    thread.agentKey,
    [
      ...worktrees.map((each) => ({ ...each, id: each.membership.id })),
      ...copies.map((each) => ({ ...each, id: each.row.id })),
    ]
      .map(({ id, there, looked }) => [id, there, looked?.facts.revision ?? null])
      .sort(([x], [y]) => String(x).localeCompare(String(y))),
    rest?.digest ?? null,
    copyRests.map(({ copy, digest }) => [copy, digest]),
  ]);

/** What Matter's card can end with but a yes. */
type Refused = Declined | ActionUnconfirmed | ConfirmationBusy | PermissionOff;

export type ReviewFailure = GitFailure | WorktreeMoved | OperationUnfinished | StoreFailed;

/** What reading `reach` adds: only the whole folder has a bound. */
type ReachFailure<Rch extends Reach> = Rch extends "folder" ? FolderTooLarge : never;

export class Acts extends Context.Service<
  Acts,
  {
    /** Asks the person on the card `ask` makes from what is shown of all
     * the act will touch (`reach`), then, in the thread's lane and every
     * membership's turn, acts on it if the thread is still as shown. `ask`
     * may also plan (`plan`), from the same read; `act` gets the read made
     * in the lane, that plan, and `still`: the worktrees read once more and
     * refused if they moved, for an act that waits (a checkpoint) before it
     * writes. */
    readonly confirmed: <Rch extends Reach, P, A, E1, E2, R1, R2>(
      thread: Thread,
      reach: Rch,
      ask: (
        shown: Reviewed,
      ) => Effect.Effect<{ readonly card: Confirmation; readonly plan: P }, E1, R1>,
      act: (
        shown: Reviewed,
        plan: P,
        still: Effect.Effect<void, ThreadChanged | ThreadNotFound | ReviewFailure>,
      ) => Effect.Effect<A, E2, R2>,
    ) => Effect.Effect<
      A,
      | E1
      | E2
      | ReviewFailure
      | ReachFailure<Rch>
      | ThreadChanged
      | ThreadNotFound
      | SetupRunning
      | Refused,
      R1 | R2 | Person | Call
    >;
    /** As `confirmed`, for several threads on one card: `ask` makes it from
     * what is shown of them all, and after the yes each is acted on in turn,
     * in its own lane, if it is still as shown. One that fails is answered
     * with its failure and the rest go on: the answer is each one's
     * outcome, in their order. */
    readonly confirmedEach: <Rch extends Reach, P, A, E1, E2, R1, R2>(
      threads: readonly Thread[],
      reach: Rch,
      ask: (
        shown: readonly Reviewed[],
      ) => Effect.Effect<{ readonly card: Confirmation; readonly plan: P }, E1, R1>,
      act: (shown: Reviewed, plan: P) => Effect.Effect<A, E2, R2>,
    ) => Effect.Effect<
      readonly Result.Result<
        A,
        E2 | ReviewFailure | ReachFailure<Rch> | ThreadChanged | ThreadNotFound | SetupRunning
      >[],
      E1 | ReviewFailure | ReachFailure<Rch> | Refused,
      R1 | R2 | Person | Call
    >;
  }
>()("@matter/code/Acts") {
  static readonly layer = Layer.effect(
    Acts,
    Effect.gen(function* () {
      const threads = yield* Threads;
      const repositories = yield* Repositories;
      const paths = yield* Paths;
      const worktrees = yield* Worktrees;
      const setups = yield* Setups;
      const copies = yield* Copies;

      /** A folder outside the worktrees `looked` holds, file by file, links not followed and no special file opened; refused past
       * `FILES_READ` or `BYTES_READ` (`read-limits.ts`), and when a folder in it
       * can't be read. */
      const restOf = (folder: string, looked: ReadonlySet<string>) =>
        filesRead(folder, [""], looked).pipe(
          Effect.mapError(({ cause }) =>
            cause instanceof TooMuchToRead
              ? new FolderTooLarge({ folder })
              : new StoreFailed({ reason: "disk", cause }),
          ),
        );

      /** The paths of the worktrees that were looked at. */
      const lookedAt = (shown: readonly Pick<Shown, "looked">[]) =>
        new Set(shown.flatMap(({ looked }) => (looked === null ? [] : [looked.worktree.path])));

      /** The thread's subagents' copies as an act is shown them: each
       * worktree, and the rest of each copy's folder. What is at a worktree's
       * path and isn't it is the rest's. */
      const copiesShown = Effect.fn("Acts.copiesShown")(function* (thread: Thread) {
        const known = yield* repositories.all;
        const rows = yield* copies.of(thread.id);
        const shown = yield* Effect.forEach(
          rows,
          (row) =>
            Effect.gen(function* () {
              const repository = known.find((each) => each.id === row.repositoryId);
              const there = yield* exists(paths.copyWorktree(row.copy, row.folder));
              const made =
                there && repository !== undefined
                  ? copyWorktreeOf(paths, row, repository)
                  : undefined;
              const its = made !== undefined && (yield* copies.holds(made));
              return {
                row,
                title: repository?.title ?? row.repositoryId,
                there,
                looked: its ? { worktree: made, facts: yield* worktrees.facts(made) } : null,
              } satisfies ShownCopy;
            }),
          { concurrency: 4 },
        );
        const names = new Map(rows.map(({ copy, name }) => [copy, name]));
        const rests = yield* Effect.forEach(names, ([copy, name]) =>
          Effect.gen(function* () {
            const folder = paths.copy(copy);
            const rest = (yield* exists(folder))
              ? yield* restOf(folder, lookedAt(shown))
              : { files: [], digest: "" };
            return { copy, name, ...rest } satisfies CopyRest;
          }),
        );
        return { copies: shown, copyRests: rests };
      });

      /** The thread's worktrees as an act is shown them. */
      const worktreesShown = Effect.fn("Acts.worktreesShown")(function* (thread: Thread) {
        const known = yield* repositories.all;
        const shown = yield* Effect.forEach(
          thread.repositories,
          (membership) =>
            Effect.gen(function* () {
              const repository = known.find((each) => each.id === membership.repositoryId);
              const there = yield* exists(paths.worktree(thread.id, membership.folder));
              const { worktree } = membership;
              const made =
                there && worktree._tag === "present" && repository !== undefined
                  ? worktreeOf(paths, thread, { ...membership, worktree }, repository)
                  : null;
              return {
                membership,
                title: repository?.title ?? membership.repositoryId,
                there,
                looked:
                  made === null ? null : { worktree: made, facts: yield* worktrees.facts(made) },
              } satisfies Shown;
            }),
          { concurrency: 4 },
        );
        const read: Reviewed = { thread, worktrees: shown, rest: null, copies: [], copyRests: [] };
        return read;
      });

      /** What a card shows of all `reach` takes in. */
      const reviewed = <Rch extends Reach>(
        thread: Thread,
        reach: Rch,
      ): Effect.Effect<Reviewed, ReviewFailure | ReachFailure<Rch>> =>
        Effect.flatMap(worktreesShown(thread), (shown) =>
          reach === "folder"
            ? Effect.map(
                Effect.all(
                  [restOf(paths.thread(thread.id), lookedAt(shown.worktrees)), copiesShown(thread)],
                  { concurrency: 2 },
                ),
                ([rest, its]) => ({ ...shown, rest, ...its }),
              )
            : Effect.succeed(shown),
        ) as Effect.Effect<Reviewed, ReviewFailure | ReachFailure<Rch>>;

      /** Runs `work` holding each membership's turn: no setup runs meanwhile.
       * None, and nothing run, while one does. */
      const holding = <A, E, R>(
        ids: readonly MembershipId[],
        work: Effect.Effect<A, E, R>,
      ): Effect.Effect<Option.Option<A>, E, R> => {
        const [first, ...rest] = ids;
        return first === undefined
          ? Effect.asSome(work)
          : Effect.map(setups.alone(first, holding(rest, work)), Option.flatten);
      };

      /** After the yes: in the thread's lane and every membership's turn (and,
       * for the whole folder, its subagents' copies'), acts on it if it is
       * still as `shown`. */
      const actOn = <Rch extends Reach, A, E, R>(
        thread: Thread,
        reach: Rch,
        shown: Reviewed,
        act: (
          now: Reviewed,
          still: Effect.Effect<void, ThreadChanged | ThreadNotFound | ReviewFailure>,
        ) => Effect.Effect<A, E, R>,
      ) =>
        Effect.gen(function* () {
          const held = holding(
            thread.repositories.map((each) => each.id),
            Effect.gen(function* () {
              const now = yield* reviewed(yield* threads.find(thread.id), reach);
              if (keyOf(shown) !== keyOf(now)) return yield* new ThreadChanged();
              // The worktrees once more, as they are by then: their files,
              // index, HEAD and branch, and the thread's agent.
              const still = Effect.flatMap(
                Effect.flatMap(threads.find(thread.id), worktreesShown),
                (later) =>
                  keyOf(later) === keyOf({ ...now, rest: null, copies: [], copyRests: [] })
                    ? Effect.void
                    : Effect.fail(new ThreadChanged()),
              );
              return yield* act(now, still);
            }),
          );
          const done = yield* threads.lane(thread.id)(
            Effect.flatMap(copies.of(thread.id), (rows) =>
              Effect.map(copies.alone(reach === "folder" ? rows : [], held), Option.flatten),
            ),
          );
          if (Option.isNone(done)) return yield* new SetupRunning();
          return done.value;
        });

      return Acts.of({
        confirmed: <Rch extends Reach, P, A, E1, E2, R1, R2>(
          thread: Thread,
          reach: Rch,
          ask: (
            shown: Reviewed,
          ) => Effect.Effect<{ readonly card: Confirmation; readonly plan: P }, E1, R1>,
          act: (
            shown: Reviewed,
            plan: P,
            still: Effect.Effect<void, ThreadChanged | ThreadNotFound | ReviewFailure>,
          ) => Effect.Effect<A, E2, R2>,
        ) =>
          Effect.gen(function* () {
            const shown = yield* reviewed(thread, reach);
            const { card, plan } = yield* ask(shown);
            yield* Person.confirm(card);
            return yield* actOn(thread, reach, shown, (now, still) => act(now, plan, still));
          }),
        confirmedEach: <Rch extends Reach, P, A, E1, E2, R1, R2>(
          each: readonly Thread[],
          reach: Rch,
          ask: (
            shown: readonly Reviewed[],
          ) => Effect.Effect<{ readonly card: Confirmation; readonly plan: P }, E1, R1>,
          act: (shown: Reviewed, plan: P) => Effect.Effect<A, E2, R2>,
        ) =>
          Effect.gen(function* () {
            const shown = yield* Effect.forEach(each, (thread) => reviewed(thread, reach));
            const { card, plan } = yield* ask(shown);
            yield* Person.confirm(card);
            return yield* Effect.forEach(each, (thread, at) =>
              Effect.result(actOn(thread, reach, shown[at] as Reviewed, (now) => act(now, plan))),
            );
          }),
      });
    }),
  );
}
