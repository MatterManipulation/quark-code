// Starting threads: one a target, each with its folder, its agent and its
// rows or none of them, then its name and its worktree behind the answer.
// The window's New thread and an agent's start, behind its allowed action,
// both start threads here.
import { mkdir, rmdir } from "node:fs/promises";
import type { PermissionOff } from "@matter/sdk";
import { type Generate, Quark, type QuarkState, Settings, State } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { type Guard, whenAllowed } from "../allowed.ts";
import { Caught } from "../domain/coded.ts";
import type { GitFailure } from "../domain/git/failures.ts";
import { Git } from "../domain/git/git.ts";
import { branchName } from "../domain/worktrees/branch.ts";
import { StartBranchMissing } from "../domain/worktrees/failures.ts";
import { chosenStart } from "../domain/worktrees/start.ts";
import type { BranchOn } from "../domain/worktrees/worktrees.ts";
import { failureAt } from "../failure.ts";
import { logged } from "../jobs.ts";
import { Repositories } from "../repositories/repositories.ts";
import { RepositoryNotFound } from "../repositories/service.ts";
import { Syncing } from "../repositories/syncing.ts";
import { settings } from "../service.ts";
import type { StoreFailed } from "../stored/failures.ts";
import { newMembershipId, newThreadId, type RepositoryId, type ThreadId } from "../stored/ids.ts";
import { exists, Paths, somethingAt } from "../stored/paths.ts";
import type { Repository } from "../stored/repositories.ts";
import type { FirstMessage, Thread } from "../stored/threads.ts";
import { ThreadAgents } from "./agents.ts";
import { FirstMessages } from "./first-message.ts";
import { fallbackName, generatedName, NAMING, type Name } from "./naming.ts";
import {
  CloneCancelled,
  CloneFailed,
  RepositoryNotCloned,
  type Started,
  type Target,
  ThreadNotMade,
  threadsService,
} from "./service.ts";
import { Setups, type Wish } from "./setups.ts";
import { Threads } from "./threads.ts";
import { worktreeFolder } from "./worktree-folder.ts";

/** What starting asks: a repository or none, the first message, and the
 * targets to start it on (none: the person's own engine). */
export interface StartAsked {
  readonly repositoryId: RepositoryId | null;
  /** An agent's words, or the person's whole message from Matter's box. */
  readonly message: string | FirstMessage;
  readonly targets?: readonly Target[];
  /** A branch there already its worktree works on: a pull request's head. */
  readonly on?: BranchOn;
  /** The branch on origin its worktree starts from; left out, the default branch. */
  readonly branch?: string;
  /** More cloned repositories the thread works in too, each from its default branch. */
  readonly more?: readonly RepositoryId[];
}

/** The words a message names its thread and branch by. */
const wordsOf = (message: string | FirstMessage) =>
  typeof message === "string" ? message : message.text;

export class Starts extends Context.Service<
  Starts,
  {
    /** A thread per target: how each started, or why it didn't. */
    readonly start: (
      asked: StartAsked,
    ) => Effect.Effect<
      readonly Started[],
      | RepositoryNotFound
      | RepositoryNotCloned
      | StartBranchMissing
      | GitFailure
      | StoreFailed
      | PermissionOff
    >;
    /** A thread per target from Matter's box, a repository still cloning
     * holding it until its clone ends. */
    readonly startWaiting: (
      asked: StartAsked,
    ) => Effect.Effect<
      readonly Started[],
      | RepositoryNotFound
      | RepositoryNotCloned
      | CloneFailed
      | CloneCancelled
      | StartBranchMissing
      | GitFailure
      | StoreFailed
      | PermissionOff
    >;
    /** A rename, by the person or an agent, whatever its words: the
     * thread's automatic name still to come is dropped. Another thread named
     * by the same request keeps waiting for it. */
    readonly named: (id: ThreadId) => Effect.Effect<void>;
    /** How many sends wait for each repository's clone. */
    readonly waiting: QuarkState<typeof threadsService.waitingForClone>;
    /** The repository, when its clone is there to make a worktree from. */
    readonly cloned: (
      id: RepositoryId,
    ) => Effect.Effect<Repository, RepositoryNotFound | RepositoryNotCloned | StoreFailed>;
  }
>()("@matter/code/Starts") {
  static readonly layer = Layer.effect(
    Starts,
    Effect.gen(function* () {
      const threads = yield* Threads;
      const repositories = yield* Repositories;
      const paths = yield* Paths;
      const agents = yield* ThreadAgents;
      const setups = yield* Setups;
      const messages = yield* FirstMessages;
      const quark = yield* Quark;
      const syncing = yield* Syncing;
      const git = yield* Git;
      const waiting = yield* State.memory(threadsService.waitingForClone, {});
      const outside = yield* Effect.context<Generate | Settings>();
      const prefix = Settings.get(settings.branchPrefix).pipe(Effect.provide(outside));
      /** Each thread's automatic name still to come, until it lands or a
       * rename ends it. */
      const titles = yield* FiberMap.make<ThreadId>();

      /** A repository whose clone is there to make a worktree from. */
      const cloned = (id: RepositoryId) =>
        Effect.gen(function* () {
          const repository = yield* repositories.find(id);
          if (!(yield* exists(paths.clone(id))))
            return yield* new RepositoryNotCloned({ title: repository.title });
          return repository;
        });

      /** Undoes `made` when what follows it in the scope fails. */
      const undoing = <A, E>(made: Effect.Effect<A, E>, undo: Effect.Effect<void>) =>
        Effect.acquireRelease(made, (_, exit) => (Exit.isFailure(exit) ? undo : Effect.void));

      /** One target's thread: its folder, its agent and its rows, or none of
       * them. The agent comes before the rows because Matter may refuse it. A
       * stop that arrives meanwhile waits for it: only a step that failed undoes
       * the ones before it, never a stop that landed as the rows were written. */
      const make = (
        repository: Repository | null,
        start: string | null,
        message: string | FirstMessage,
        target: Target | null,
        extras: readonly Repository[] = [],
      ) =>
        Effect.gen(function* () {
          const id = newThreadId();
          const folder = paths.thread(id);
          // A new thread has no worktree yet: only something at the path, or
          // a sibling's name, takes the name.
          const named = new Set<string>();
          const folderOf = (title: string) => {
            const name = worktreeFolder(
              title,
              (each) => named.has(each) || somethingAt(paths.worktree(id, each)),
            );
            named.add(name);
            return name;
          };
          const membership =
            repository === null
              ? null
              : {
                  id: newMembershipId(),
                  repositoryId: repository.id,
                  start,
                  folder: folderOf(repository.title),
                };
          const joined = extras.map((each) => ({
            id: newMembershipId(),
            repositoryId: each.id,
            start: null,
            folder: folderOf(each.title),
          }));
          // Each thread's first message is its own: one id each, sent once.
          const first: FirstMessage =
            typeof message === "string"
              ? { id: crypto.randomUUID(), text: message }
              : { ...message, id: crypto.randomUUID() };
          /** When it is made: its first activity. */
          const at = yield* Clock.currentTimeMillis;
          const thread: Thread = {
            id,
            agentKey: id,
            title: fallbackName(wordsOf(message)).title,
            place: { _tag: "active" },
            order: 0,
            activeAt: at,
            repositories:
              membership === null
                ? []
                : [{ ...membership, worktree: { _tag: "planned" }, setup: null }],
            held: { message: first, failure: null },
          };
          yield* undoing(
            Effect.tryPromise({
              try: () => mkdir(folder, { recursive: true }),
              catch: (cause) => new ThreadNotMade({ cause }),
            }),
            Effect.tryPromise({
              try: () => rmdir(folder),
              catch: (cause) => new Caught({ cause }),
            }).pipe(Effect.catch(() => Effect.void)),
          );
          yield* undoing(
            agents.make(thread, target),
            Effect.ignore(agents.use(thread, (agent) => agent.delete())),
          );
          // Removed since it was looked up: nothing of the thread is kept.
          if ((yield* threads.create({ ...thread, membership, message: first, at })) === "gone")
            return yield* new RepositoryNotFound();
          // The other repositories join before anything works in it.
          const others = yield* threads
            .lane(id)(
              Effect.forEach(joined, (each) =>
                Effect.map(threads.join(id, each), (how) => (how === "joined" ? [each] : [])),
              ),
            )
            .pipe(Effect.map((all) => all.flat()));
          return {
            ...thread,
            repositories: [
              ...thread.repositories,
              ...others.map((each) => ({
                ...each,
                worktree: { _tag: "planned" as const },
                setup: null,
              })),
            ],
          };
        }).pipe(Effect.scoped, Effect.uninterruptible);

      /** What a new thread does once it is made: its title, and its agent's
       * name in Matter, take the name a model gives its message whenever it
       * comes, in the thread's lane, unless someone renamed it meanwhile
       * (`retitle` holds to the title it had) or it is gone; its worktree's branch waits `NAMING` for that
       * name, then takes the fallback's; with no repository its message goes
       * at once. */
      const begin = (
        thread: Thread,
        words: string,
        naming: Fiber.Fiber<Name | null>,
        on: BranchOn | undefined,
      ) =>
        Effect.gen(function* () {
          yield* FiberMap.run(
            titles,
            thread.id,
            Effect.raceFirst(answered(naming), Effect.as(gone([thread.id]), null)).pipe(
              Effect.flatMap((name) =>
                name === null
                  ? Effect.void
                  : threads.lane(thread.id)(
                      Effect.andThen(
                        threads.retitle(thread.id, thread.title, name.title),
                        Effect.flatMap(threads.find(thread.id), agents.open),
                      ),
                    ),
              ),
              logged("A thread's name wasn't kept"),
            ),
          );
          const [membership, ...others] = thread.repositories;
          if (membership === undefined) return yield* messages.deliver(thread.id);
          const inTime = answered(naming).pipe(
            Effect.timeoutOption(NAMING),
            Effect.map((name) => (name._tag === "Some" ? name.value : null)),
          );
          const wish: Wish =
            on === undefined
              ? Effect.all([prefix, inTime]).pipe(
                  Effect.map(([under, name]) =>
                    branchName(under, (name ?? fallbackName(words)).branch),
                  ),
                )
              : Effect.succeed(on);
          if (others.length === 0) return yield* setups.start(thread.id, membership, wish);
          // One branch name for every repository it starts in; a pull
          // request's head is the first repository's alone.
          const branch = yield* Effect.cached(wish);
          const name: Wish =
            on === undefined
              ? branch
              : Effect.all([prefix, inTime]).pipe(
                  Effect.map(([under, named]) =>
                    branchName(under, (named ?? fallbackName(words)).branch),
                  ),
                );
          yield* setups.start(thread.id, membership, branch);
          yield* Effect.forEach(others, (each) => setups.start(thread.id, each, name), {
            discard: true,
          });
          return true;
        });

      /** The model's name once it answers; none if it was let go. */
      const answered = (naming: Fiber.Fiber<Name | null>) =>
        Effect.map(Fiber.await(naming), (exit) => (Exit.isSuccess(exit) ? exit.value : null));

      /** Ends once none of `ids` is a thread of Code's any more: checked against
       * the windows' copy first, and only looked up in the store when absent
       * from it (since the windows' copy leaves out all but the latest settled). */
      const gone = (ids: readonly ThreadId[]) => {
        if (ids.length === 0) return Effect.void;
        const wanted = new Set(ids);
        return threads.state.changes.pipe(
          Stream.mapEffect((shown) => {
            if (shown.some((each) => wanted.has(each.id))) return Effect.succeed(false);
            return Effect.forEach(ids, (id) =>
              threads.find(id).pipe(
                Effect.as(false),
                Effect.catchTag("THREAD_NOT_FOUND", () => Effect.succeed(true)),
              ),
            ).pipe(Effect.map((checks) => checks.every(Boolean)));
          }),
          Stream.filter((none) => none),
          Stream.runHead,
          Effect.asVoid,
        );
      };

      /** One more, or one fewer, send waiting for `id`'s clone. */
      const counted = (id: RepositoryId, by: 1 | -1) =>
        waiting.change((draft) => {
          const next = (draft[id] ?? 0) + by;
          if (next > 0) draft[id] = next;
          else delete draft[id];
        });

      /** The repository once its clone is there: one still cloning is waited
       * for, counted meanwhile; one whose clone failed or was cancelled refuses. */
      const ready = (id: RepositoryId) =>
        Effect.gen(function* () {
          const repository = yield* repositories.find(id);
          if (yield* exists(paths.clone(id))) return repository;
          if (!(yield* syncing.busy(id)))
            return yield* new RepositoryNotCloned({ title: repository.title });
          yield* Effect.acquireUseRelease(
            Effect.ignore(counted(id, 1)),
            () => syncing.ended(id),
            () => Effect.ignore(counted(id, -1)),
          );
          if (yield* syncing.cancelled(id))
            return yield* new CloneCancelled({ title: repository.title });
          if (yield* exists(paths.clone(id))) return repository;
          const record = (yield* syncing.records.get)[id];
          return yield* new CloneFailed({
            title: repository.title,
            reason: record?.failure?.output.trim() || "Git didn't say why.",
          });
        });

      /** The other repositories asked for, cloned, once each and never the first. */
      const moreOf = (asked: StartAsked) =>
        Effect.forEach(
          [...new Set(asked.more ?? [])].filter((id) => id !== asked.repositoryId),
          cloned,
        );

      /** A thread per target in `repository` (none: a scratch thread each). */
      const startIn = (
        repository: Repository | null,
        { message, targets, branch, on }: StartAsked,
        guard: Guard,
        extras: readonly Repository[] = [],
      ) =>
        Effect.gen(function* () {
          // Refused before anything is made: origin's branches as last
          // fetched name the ones there are. The setup checks again after its fetch.
          const start =
            branch === undefined
              ? null
              : repository === null
                ? yield* new StartBranchMissing({ branch, branches: [], more: 0 })
                : yield* chosenStart(repository.id, paths.clone(repository.id), branch).pipe(
                    Effect.provideService(Git, git),
                  );
          // One name for the message, however many threads it starts: a model's,
          // or none in time, and then the message's own first words.
          const words = wordsOf(message);
          const naming = yield* quark.background(
            generatedName(words).pipe(Effect.provide(outside)),
          );
          const wanted: readonly (Target | null)[] =
            targets === undefined || targets.length === 0 ? [null] : targets;
          const rows = yield* Effect.forEach(wanted, (target) =>
            // An agent's start reads its allowed action last before each
            // thread is made; off, the call fails rather than a row.
            Effect.andThen(
              guard(Effect.void),
              make(repository, start, message, target, extras).pipe(
                Effect.matchEffect({
                  // A thread that couldn't be made says so on its own row, and the others start.
                  onFailure: (failure) =>
                    Effect.map(
                      Clock.currentTimeMillis,
                      (at): Started => ({
                        _tag: "failed",
                        target,
                        failure: failureAt(failure, at),
                      }),
                    ),
                  onSuccess: (thread) =>
                    Effect.as(begin(thread, words, naming, on), {
                      _tag: "started",
                      target,
                      threadId: thread.id,
                    } satisfies Started),
                }),
              ),
            ),
          );
          // The request lives as long as a thread it names: once every one of
          // them is gone (or none was made), nobody waits for its answer.
          const named = rows.flatMap((row) => (row._tag === "started" ? [row.threadId] : []));
          yield* quark.background(
            Effect.raceFirst(Fiber.await(naming), gone(named)).pipe(
              Effect.andThen(Fiber.interrupt(naming)),
            ),
          );
          return rows;
        });

      return Starts.of({
        cloned,
        waiting,
        start: (asked) =>
          Effect.gen(function* () {
            const repository =
              asked.repositoryId === null ? null : yield* cloned(asked.repositoryId);
            const extras = yield* moreOf(asked);
            return yield* startIn(
              repository,
              asked,
              whenAllowed(quark, "start-threads", true),
              extras,
            );
          }),
        named: (id) => FiberMap.remove(titles, id),
        startWaiting: (asked) =>
          Effect.gen(function* () {
            const extras = yield* moreOf(asked);
            const repository =
              asked.repositoryId === null ? null : yield* ready(asked.repositoryId);
            return yield* startIn(
              repository,
              asked,
              whenAllowed(quark, "start-threads", false),
              extras,
            );
          }),
      });
    }),
  );
}
