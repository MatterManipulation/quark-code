// The repositories' sync, bound to Code: the one lane of the domain
// (`RepoSync`) over Code's repositories, its records in `sync.json`, and what
// the lane is doing now for the windows. A clone or fetch asked for goes on
// after the call that asked; a repository takes one such at a time.
import { isDeepStrictEqual } from "node:util";
import type { StateWriteFailed } from "@matter/sdk";
import { type QuarkState, State } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HashSet from "effect/HashSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import {
  RepoSync,
  type Running,
  type Synced,
  SyncedRepos,
  SyncStore,
} from "../domain/sync/sync.ts";
import { makeJobs } from "../jobs.ts";
import type { RepositoryId } from "../stored/ids.ts";
import { exists, Paths, somethingAt } from "../stored/paths.ts";
import type { Repository } from "../stored/repositories.ts";
import { Repositories } from "./repositories.ts";
import { RepositoryBusy, type RepositoryProgress, repositoriesService } from "./service.ts";

export type Remote = Repository & { readonly source: { readonly _tag: "remote" } };
export const hasRemote = (repository: Repository): repository is Remote =>
  repository.source._tag === "remote";

const stageOf = ({ progress }: Running): RepositoryProgress["stage"] =>
  Option.match(progress, {
    onNone: () => ({ _tag: "working" as const }),
    onSome: ({ stage, completed, total }) => ({
      _tag: "cloning" as const,
      step: stage,
      completed,
      total,
    }),
  });

/** What the windows read of the lane: the repositories it works on, then the
 * work asked for in the order the lane will take it; asked work that hasn't
 * joined the lane yet, in the order asked, last. */
const progressOf = (
  asked: readonly RepositoryId[],
  lane: readonly (string | null)[],
  working: readonly (Running & { readonly id: RepositoryId })[],
): RepositoryProgress[] => {
  const place = (id: RepositoryId) => (lane.includes(id) ? lane.indexOf(id) : lane.length);
  return [
    ...working.map((each) => ({ repositoryId: each.id, stage: stageOf(each) })),
    ...asked
      .filter((id) => !working.some((each) => each.id === id))
      .sort((a, b) => place(a) - place(b))
      .map((repositoryId) => ({ repositoryId, stage: { _tag: "waiting" as const } })),
  ];
};

export class Syncing extends Context.Service<
  Syncing,
  {
    readonly records: QuarkState<typeof repositoriesService.syncRecords, StateWriteFailed>;
    readonly progress: QuarkState<typeof repositoriesService.progress>;
    /** A repository with a remote, as the lane works on it now. */
    readonly synced: (repository: Remote) => Effect.Effect<Synced>;
    /** Starts `work` on a repository, which goes on after the call that
     * asked, unless earlier work on it hasn't ended: whether it started. How
     * it ends is the repository's sync record. */
    readonly start: (
      id: RepositoryId,
      work: Effect.Effect<void, { readonly _tag: string }>,
    ) => Effect.Effect<boolean>;
    /** Fails while work asked for on the repository hasn't ended. */
    readonly idle: (id: RepositoryId) => Effect.Effect<void, RepositoryBusy>;
    /** Whether work asked for on the repository runs now. */
    readonly busy: (id: RepositoryId) => Effect.Effect<boolean>;
    /** Waits until no work asked for on the repository runs; work waiting
     * in a queued turn is someone's to wait on now, and goes ahead. */
    readonly ended: (id: RepositoryId) => Effect.Effect<void>;
    /** Waits until no work asked for on the repository runs and `progress`
     * shows none of it. Work in a queued turn keeps its place in line. */
    readonly settled: (id: RepositoryId) => Effect.Effect<void>;
    /** Stops work asked for on the repository, marked as the person's
     * cancel, once it has ended. */
    readonly cancel: (id: RepositoryId) => Effect.Effect<void>;
    /** Whether the person cancelled work on the repository this run. */
    readonly cancelled: (id: RepositoryId) => Effect.Effect<boolean>;
    readonly invalidate: (id: RepositoryId) => Effect.Effect<void, StateWriteFailed>;
    /** Drops a removed repository's record. */
    readonly forget: (id: RepositoryId) => Effect.Effect<void, StateWriteFailed>;
  }
>()("@matter/code/Syncing") {
  static readonly layer = Layer.effect(
    Syncing,
    Effect.gen(function* () {
      const sync = yield* RepoSync;
      const paths = yield* Paths;
      const records = yield* Records;
      const repositories = yield* Repositories;
      const progress = yield* State.memory(repositoriesService.progress, []);
      /** The clone or fetch the person asked for, a repository at a time. */
      const asked = yield* makeJobs<RepositoryId>("A repository's sync ended early");
      const ordered = yield* SubscriptionRef.make<readonly RepositoryId[]>([]);
      const cancels = yield* Ref.make(HashSet.empty<RepositoryId>());

      const sameLane = (a: readonly (string | null)[], b: readonly (string | null)[]) =>
        a.length === b.length && a.every((each, i) => each === b[i]);

      yield* Stream.zipLatestAll(
        SubscriptionRef.changes(ordered),
        sync.waiting.pipe(Stream.changesWith(sameLane)),
        sync.running,
      ).pipe(
        Stream.runForEach(([waiting, lane, running]) =>
          Effect.gen(function* () {
            const all = running.length === 0 ? [] : yield* repositories.state.get;
            const working = running.flatMap((each) => {
              const found = all.find((repository) => repository.id === each.id);
              return found === undefined ? [] : [{ ...each, id: found.id }];
            });
            const next = progressOf(waiting, lane, working);
            if (!isDeepStrictEqual(yield* progress.get, next)) yield* progress.set(next);
          }),
        ),
        Effect.forkScoped,
      );

      return Syncing.of({
        records,
        progress,
        synced: (repository) => syncedOf(paths, repository),
        // The jobs guard owns liveness; this ordered view keeps the order
        // asked, which a HashSet cannot, for work not in the lane's line yet.
        start: (id, work) =>
          asked.start(
            id,
            work.pipe(
              Effect.ensuring(
                SubscriptionRef.update(ordered, (all) => all.filter((each) => each !== id)),
              ),
            ),
            SubscriptionRef.update(ordered, (all) => [...all, id]),
          ),
        idle: (id) =>
          Effect.flatMap(asked.has(id), (busy) =>
            busy ? Effect.fail(new RepositoryBusy()) : Effect.void,
          ),
        busy: asked.has,
        ended: (id) => Effect.andThen(sync.awaited(id), asked.ended(id)),
        // `progress` follows the jobs a moment later: a row read before it does still says "cloning".
        settled: (id) =>
          Effect.andThen(
            asked.ended(id),
            progress.changes.pipe(
              Stream.filter((all) => !all.some((each) => each.repositoryId === id)),
              Stream.runHead,
              Effect.asVoid,
            ),
          ),
        cancel: (id) => Effect.andThen(Ref.update(cancels, HashSet.add(id)), asked.stop(id)),
        cancelled: (id) => Effect.map(Ref.get(cancels), HashSet.has(id)),
        // The fetch is no longer fresh; where the files stood is still so.
        invalidate: (id) =>
          records.change((draft) => {
            draft[id] = { ...draft[id], fetchedAt: null, failure: draft[id]?.failure ?? null };
          }),
        forget: (id) =>
          records.change((draft) => {
            delete draft[id];
          }),
      });
    }),
  );
}

const syncedAs = (
  paths: (typeof Paths)["Service"],
  repository: Remote,
  cloned: boolean,
): Synced => ({
  id: repository.id,
  name: repository.title,
  source: repository.source.url,
  clone: paths.clone(repository.id),
  cloned,
});

// Do not yield before a request joins the lane: asynchronous presence checks
// let a later refresh overtake the first. The lane rechecks before acting.
const syncedOf = (paths: (typeof Paths)["Service"], repository: Remote) =>
  Effect.sync(() => syncedAs(paths, repository, somethingAt(paths.clone(repository.id))));

/** `sync.json`: the records' one owner, which the domain writes through. */
class Records extends Context.Service<
  Records,
  QuarkState<typeof repositoriesService.syncRecords, StateWriteFailed>
>()("@matter/code/SyncRecords") {
  static readonly layer = Layer.effect(
    Records,
    State.stored(repositoriesService.syncRecords, { file: "sync.json", initial: {} }),
  );
}

const store = Layer.effect(
  SyncStore,
  Effect.gen(function* () {
    const records = yield* Records;
    return SyncStore.of({
      get: records.get,
      changes: records.changes,
      record: (id, next) =>
        records.change((draft) => {
          const value = next(draft[id]);
          if (value !== undefined) draft[id] = value;
        }),
    });
  }),
);

const repos = Layer.effect(
  SyncedRepos,
  Effect.gen(function* () {
    const repositories = yield* Repositories;
    const paths = yield* Paths;
    return SyncedRepos.of({
      clones: Effect.map(repositories.state.get, (all) =>
        all.map(({ id }) => ({ id, clone: paths.clone(id) })),
      ),
      list: repositories.state.get.pipe(
        Effect.flatMap((all) =>
          Effect.forEach(
            all.filter(hasRemote),
            (each) =>
              Effect.map(exists(paths.clone(each.id)), (cloned) => syncedAs(paths, each, cloned)),
            { concurrency: 8 },
          ),
        ),
      ),
    });
  }),
);

/** Code's sync, whole: the lane (`RepoSync`) and what Code keeps of it. */
export const syncing = Syncing.layer.pipe(
  Layer.provideMerge(RepoSync.layer),
  Layer.provide([store, repos]),
  Layer.provide(Records.layer),
);
