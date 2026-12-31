// The repositories service, served: adding, fetching and removing Code's
// clones, and a repository's commands and the person's trust in them.
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { callLine, implement, Person, Quark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import { whenAllowed } from "../allowed.ts";
import { tried } from "../domain/coded.ts";
import { Git } from "../domain/git/git.ts";
import { localFolderOf } from "../domain/local-source.ts";
import { PrLane } from "../domain/prs/lane.ts";
import { RepoSync, RepositoryInUse, removed } from "../domain/sync/sync.ts";
import { NoRemote } from "../domain/thread.ts";
import { Trust } from "../domain/trust.ts";
import { COMMANDS_PATH, readCommands, trustRows } from "../domain/worktrees/commands.ts";
import { originBranches } from "../domain/worktrees/start.ts";
import { logged } from "../jobs.ts";
import { fitting } from "../list/pages.ts";
import { newRepositoryId, type RepositoryId } from "../stored/ids.ts";
import { exists, Paths } from "../stored/paths.ts";
import type { Repository } from "../stored/repositories.ts";
import { Copies } from "../threads/copies.ts";
import { Threads } from "../threads/threads.ts";
import { addingCard, type Planned, refusedOf, toAdd, withinAnswer } from "./adding.ts";
import { holds, onlyHere, stillKept } from "./only-here.ts";
import { Repositories } from "./repositories.ts";
import {
  type AddResult,
  AlreadyCloned,
  CommandsInvalid,
  FirstCloneCancelled,
  RepositoriesChanged,
  RepositoryBusy,
  RepositoryChanged,
  RepositoryExists,
  type RepositoryListed,
  RepositoryNotFound,
  RepositoryNotMade,
  RepositoryNotRemoved,
  repositoriesService,
  SourceMissing,
  SourceNotRepository,
} from "./service.ts";
import { parseSource } from "./source.ts";
import { hasRemote, Syncing } from "./syncing.ts";
import { titleFrom } from "./title.ts";
import { settingsTrust } from "./trusting.ts";

/** What the person has trusted, as the domain asks: by the repository's
 * id, the exact commands text (or a repository with no commands file), and
 * the exact settings of its clone's own. */
export const trust = Layer.effect(
  Trust,
  Effect.gen(function* () {
    const repositories = yield* Repositories;
    const found = (repositoryId: string) =>
      Effect.map(repositories.state.get, (all) => all.find((each) => each.id === repositoryId));
    return Trust.of({
      trusts: (repositoryId, hash) =>
        Effect.map(found(repositoryId), (row) =>
          hash === null
            ? row?.trust._tag === "repository"
            : row?.trust._tag === "commands" && row.trust.hash === hash,
        ),
      madeFrom: (repositoryId, address) =>
        Effect.map(
          found(repositoryId),
          (row) => row?.source._tag === "remote" && row.source.url === address,
        ),
      settings: (repositoryId) =>
        Effect.map(found(repositoryId), (row) => new Set(row?.trustedSettings ?? [])),
    });
  }),
);

export const repositoriesHandlers = Effect.gen(function* () {
  const lane = yield* PrLane;
  const repositories = yield* Repositories;
  const syncing = yield* Syncing;
  const sync = yield* RepoSync;
  const threads = yield* Threads;
  const copies = yield* Copies;
  const paths = yield* Paths;
  const git = yield* Git;
  const quark = yield* Quark;
  const reading = yield* Effect.context<Git | Trust>();

  const trustSettings = yield* settingsTrust;

  const remote = (repository: Repository) =>
    hasRemote(repository) ? Effect.succeed(repository) : Effect.fail(new NoRemote());

  /** The failure of a repository threads work in, which names them: their
   * worktrees, branches and points are in the clone. */
  const inUse = (repository: Repository) =>
    Effect.map(
      Effect.all([threads.all, copies.all]),
      ([all, rows]) =>
        new RepositoryInUse({
          repository: repository.title,
          worktrees: [],
          threads: all
            .filter((thread) =>
              [
                ...thread.repositories,
                ...rows.filter(({ threadId }) => threadId === thread.id),
              ].some((each) => each.repositoryId === repository.id),
            )
            .map((thread) => thread.title),
        }),
    );
  const unused = (repository: Repository) =>
    Effect.flatMap(inUse(repository), (failure) =>
      failure.threads.length > 0 ? Effect.fail(failure) : Effect.void,
    );
  /** Starts sync work the person asked for, one at a time a repository. */
  const start = (id: RepositoryId, work: Effect.Effect<void, { readonly _tag: string }>) =>
    Effect.flatMap(syncing.start(id, work), (started) =>
      started ? Effect.void : Effect.fail(new RepositoryBusy()),
    );

  // What a removal couldn't finish deleting goes now (concurrently with the
  // other handlers' startup). Only folders a removal itself renamed: a clone
  // with no row is never Code's to judge, since rows can be lost where a
  // person's commits are not.
  const remnants = yield* tried(() => readdir(paths.clones)).pipe(
    Effect.catch(() => Effect.succeed([] as string[])),
  );
  yield* Effect.forEach(
    remnants.filter((each) => each.startsWith(REMOVED)),
    (name) => removed(join(paths.clones, name)),
    { concurrency: 4, discard: true },
  );

  /** A folder on this computer is refused before anything is made when
   * nothing is there, or when Git finds no repository in it (`ls-remote`
   * reads what a clone would, and makes nothing). It runs from Code's own
   * clones folder, never the folder's parent, which can be a repository
   * whose settings no one trusted; Git looks no higher than its folder
   * (`Git.run`). An address elsewhere is the clone's to find. */
  const readable = Effect.fn(function* (url: string) {
    const folder = localFolderOf(url);
    if (folder === null) return;
    if (!(yield* exists(folder))) return yield* new SourceMissing({ path: folder });
    yield* Effect.promise(() => mkdir(paths.clones, { recursive: true }));
    const listed = yield* git.run(["ls-remote", "--heads", "--", folder], {
      cwd: paths.clones,
      repository: null,
      kind: "fetch",
      ok: [128],
    });
    if (listed.code !== 0) return yield* new SourceNotRepository({ path: folder });
  });

  const adding = yield* Semaphore.make(1);
  const clone = Effect.fn(function* ({ source }: { source: string }, agent = false) {
    const url = yield* parseSource(source);
    yield* readable(url);
    const same = (yield* repositories.all).find(
      (each) => each.source._tag === "remote" && each.source.url === url,
    );
    if (same !== undefined) return yield* new RepositoryExists({ title: same.title });
    const repository = {
      id: newRepositoryId(),
      title: titleFrom(url),
      source: { _tag: "remote", url },
      trust: { _tag: "untrusted" },
      trustedSettings: [],
    } as const satisfies Repository;
    // Row and job are one step: stopping the call cannot leave a row
    // without the first clone queued. A restart resumes an unfinished clone.
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        yield* whenAllowed(quark, "repositories", agent)(repositories.add(repository));
        // Its first clone is its first sync; one Code is stopped before is the lane's next.
        // The person's own Add is waited on; an agent's list goes after that, though its call waits too.
        yield* syncing.start(
          repository.id,
          Effect.flatMap(syncing.synced(repository), agent ? sync.fetchLater : sync.fetchNow),
        );
      }),
    );
    return repository;
  }, Semaphore.withPermit(adding));

  const retry = Effect.fn(function* ({ id }: { id: RepositoryId }) {
    const repository = yield* remote(yield* repositories.find(id));
    yield* start(id, Effect.flatMap(syncing.synced(repository), sync.fetchNow));
  });

  /** Repositories as an agent reads them: where each clone stands now. */
  const listed = Effect.fn(function* (chosen: readonly Repository[]) {
    const [records, progress] = yield* Effect.all([syncing.records.get, syncing.progress.get]);
    return yield* Effect.forEach(chosen, (repository) =>
      Effect.map(exists(paths.clone(repository.id)), (cloned): RepositoryListed => {
        const record = records[repository.id];
        const live = progress.find((each) => each.repositoryId === repository.id);
        // Where the files stand is the sync record's, as the window draws it.
        const files = cloned ? record?.files : undefined;
        return {
          defaultBranch: files?.defaultBranch ?? null,
          commit: files?.commit ?? null,
          files: files?.files ?? null,
          id: repository.id,
          title: repository.title,
          source: repository.source._tag === "remote" ? repository.source.url : null,
          folder: cloned ? paths.clone(repository.id) : null,
          fetchedAt: record?.fetchedAt ?? null,
          state:
            live === undefined
              ? record?.failure != null
                ? {
                    _tag: "failed",
                    code: record.failure.code,
                    reason: record.failure.output.slice(0, 8_000),
                  }
                : cloned
                  ? { _tag: "cloned" }
                  : { _tag: "queued", position: null }
              : live.stage._tag === "waiting"
                ? { _tag: "queued", position: progress.indexOf(live) + 1 }
                : cloned
                  ? { _tag: "fetching", progress: live.stage }
                  : { _tag: "cloning", progress: live.stage },
        };
      }),
    );
  });

  /** Waits for the work asked for on each, which goes on when this stops
   * first: at its limit, or with the call. */
  const settled = (ids: readonly RepositoryId[]) =>
    Effect.forEach(ids, syncing.settled, { discard: true }).pipe(Effect.timeoutOption(SYNC_WAIT));

  /** One repository's row after such a wait. */
  const waited = Effect.fn(function* (id: RepositoryId) {
    // Looked at first: a cancelled clone's row goes a moment after its work ends.
    if ((yield* syncing.cancelled(id)) && !(yield* exists(paths.clone(id))))
      return yield* new FirstCloneCancelled();
    const [row] = yield* listed([yield* repositories.find(id)]);
    return row ?? (yield* new RepositoryNotFound());
  });

  /** The Repositories page's Trust: the settings and hooks card
   * (`trusting.ts`), then the commands card. */
  const trustRepository = ({ id }: { id: RepositoryId }) =>
    Effect.gen(function* () {
      const repository = yield* repositories.find(id);
      // Its settings and hooks first: until they are trusted Git reads
      // nothing in its clone, the commands file included.
      yield* trustSettings.ask(repository);
      const read = yield* readCommands(id, paths.clone(id)).pipe(Effect.provide(reading));
      if (read.kind === "invalid") return yield* new CommandsInvalid({ reason: read.reason });
      if (read.kind === "trusted") return;
      if (read.kind === "none") {
        yield* repositories.setTrust(id, { _tag: "repository" });
        return;
      }
      yield* Person.confirm({
        title:
          repository.trust._tag !== "untrusted"
            ? `Trust changed commands in ${repository.title}?`
            : `Trust ${repository.title}?`,
        summary:
          repository.trust._tag !== "untrusted"
            ? "Its commands changed since you trusted them. Read their current text before they run."
            : "Code runs these commands in this repository’s worktrees. It asks again when their text changes.",
        rows: trustRows(read.commands),
        details: {
          label: "The whole file",
          items: [{ title: COMMANDS_PATH, body: read.text, code: true }],
        },
        confirmLabel: "Trust",
      });
      yield* repositories.setTrust(id, { _tag: "commands", hash: read.hash });
      // Whatever came of it: a yes to the settings may be followed by a no.
    }).pipe(
      Effect.ensuring(
        trustSettings
          .readAgainFor(id)
          .pipe(logged("A repository's threads weren't read again after its trust")),
      ),
    );

  /** What only the clone holds, for an agent's card. Git reads the clone
   * only once its own settings and hooks are trusted, so untrusted ones
   * are asked about first, saying why; its commands are never asked: reading
   * runs none. The window's call fails instead, as its row offers Trust. */
  const inspect = (
    repository: Repository,
    folder: string,
    agent: boolean,
    how?: Parameters<typeof onlyHere>[2],
  ) =>
    onlyHere(repository, folder, how).pipe(
      Effect.provide(reading),
      Effect.catchTag("GIT_SETTINGS_UNTRUSTED", (failure) =>
        agent
          ? trustSettings
              .ask(
                repository,
                "Trust them so Code can read what only its clone holds before anything goes.",
              )
              .pipe(
                Effect.andThen(
                  Effect.flatMap(repositories.find(repository.id), (current) =>
                    onlyHere(current, folder, how).pipe(Effect.provide(reading)),
                  ),
                ),
              )
          : Effect.fail(failure),
      ),
    );

  const create = Effect.fn(function* ({ title }: { title: string }, agent = false) {
    const repository = {
      id: newRepositoryId(),
      title,
      source: { _tag: "created" },
      trust: { _tag: "untrusted" },
      trustedSettings: [],
    } as const satisfies Repository;
    const folder = paths.clone(repository.id);
    yield* whenAllowed(
      quark,
      "repositories",
      agent,
    )(
      Effect.tryPromise({
        try: () => mkdir(folder, { recursive: true }),
        catch: (cause) => new RepositoryNotMade({ cause }),
      }),
    );
    // Made whole or not at all: only a step that failed takes the folder
    // away again, never a stop that landed as the row was written.
    yield* git
      .run(["init", "--quiet", "--initial-branch=main"], {
        cwd: folder,
        repository: null,
        kind: "write",
      })
      .pipe(
        Effect.andThen(repositories.add(repository)),
        Effect.onError(() => removed(folder)),
        Effect.uninterruptible,
      );
    return repository;
  });

  const cancelClone = Effect.fn(function* ({ id }: { id: RepositoryId }, agent = false) {
    const asked = yield* repositories.find(id);
    const folder = paths.clone(id);
    if (asked.source._tag !== "remote" || (yield* exists(folder)))
      return yield* new AlreadyCloned({ title: asked.title });
    // Stopped, its scratch folder goes with it; then only its row and record.
    yield* whenAllowed(quark, "repositories", agent)(syncing.cancel(id));
    if (yield* exists(folder)) return yield* new AlreadyCloned({ title: asked.title });
    if ((yield* repositories.remove(id)) === "inUse") return yield* yield* inUse(asked);
    yield* lane.accessChanged();
    yield* syncing.forget(id).pipe(logged("A cancelled clone's record wasn't dropped"));
  });

  /** Clone again, from the person's press or an agent's call: one review.
   * A branch with commits of the person's own refuses it, as the sync
   * lane's guard does. What else only the clone holds, which the fresh clone
   * would discard, is shown on Matter's card first; a clone holding nothing
   * of its own is replaced on the person's press with no card, while an
   * agent's call always asks. Either way what was read is bound: read again
   * in the lane, just before the swap, any change refuses. */
  const cloneAgain = Effect.fn(function* ({ id }: { id: RepositoryId }, agent = false) {
    const repository = yield* remote(yield* repositories.find(id));
    yield* syncing.idle(id);
    yield* unused(repository);
    const folder = paths.clone(id);
    // Where Code last saw the clone's branch inside the remote's: a branch
    // still there holds nothing of the person's (the sync lane's guard
    // lets it through too), and one no remote holds was rewritten.
    const fromOrigin = (yield* syncing.records.get)[id]?.files?.fromOrigin;
    const how = { fromOrigin, replacing: true };
    const shown = yield* inspect(repository, folder, agent, how);
    if (shown.branches.length > 0)
      return yield* new RepositoryInUse({
        repository: repository.title,
        worktrees: [],
        threads: [],
        branches: [...shown.branches],
      });
    if (agent || shown.rows.length > 0)
      yield* Person.confirm({
        title: `Clone ${repository.title} again?`,
        summary: shown.rewritten
          ? shown.rows.length === 0
            ? "The remote's branch was rewritten: a fresh clone follows it."
            : "The remote's branch was rewritten: a fresh clone follows it, and what only this clone holds goes."
          : shown.rows.length === 0
            ? "Code replaces its clone with a fresh one from the same source."
            : "Code replaces its clone with a fresh one, and what only this clone holds goes.",
        ...(shown.rows.length === 0 ? {} : { rows: [...shown.rows] }),
        confirmLabel: "Clone again",
        danger: true,
      });
    const read = (current: Repository) =>
      onlyHere(current, folder, { ...how, kept: shown.kept }).pipe(Effect.provide(reading));
    // The swap follows this at once (`RepoSync.cloneAgain`): the grant is
    // its last read, after the clone and its threads are read again.
    const reviewed = Effect.fn(function* (fresh: string | null) {
      const current = yield* repositories.find(id);
      if (
        current.title !== repository.title ||
        !hasRemote(current) ||
        current.source.url !== repository.source.url ||
        (yield* read(current)).digest !== shown.digest ||
        (fresh !== null && !(yield* holds(fresh, shown.kept).pipe(Effect.provide(reading))))
      )
        return yield* new RepositoryChanged();
      yield* unused(current);
      yield* whenAllowed(quark, "repositories", agent)(Effect.void);
    });
    // Read once before queueing so drift on the card fails the call itself,
    // then again inside the sync lane and immediately before its swap.
    yield* reviewed(null);
    yield* syncing.idle(id);
    yield* start(
      id,
      Effect.flatMap(syncing.synced(repository), (synced) =>
        synced.cloned ? sync.cloneAgain(synced, reviewed) : sync.fetchNow(synced),
      ),
    );
  });

  const remove = Effect.fn(function* ({ id }: { id: RepositoryId }, agent = false) {
    const asked = yield* repositories.find(id);
    yield* syncing.idle(id);
    yield* unused(asked);
    const folder = paths.clone(id);
    // What only its clone holds, shown and bound to the yes. Read outside
    // the lane: a fetch under way moves only remote-tracking refs.
    const shown = yield* inspect(asked, folder, agent);
    yield* Person.confirm({
      title: `Remove ${asked.title}?`,
      summary:
        asked.source._tag === "created"
          ? "Code deletes this repository; it was made here, so its commits exist nowhere else."
          : !(yield* exists(folder))
            ? "Code has no clone of it: it only leaves Code's list."
            : shown.rows.length === 0
              ? "Code deletes its clone; everything in it is on its remote."
              : "Code deletes its clone and what only it holds, listed here.",
      ...(shown.rows.length === 0 ? {} : { rows: [...shown.rows] }),
      confirmLabel: "Remove",
      danger: true,
    });
    // What the person confirmed is what goes: still idle, and the table
    // itself refuses one a thread has come to work in.
    yield* syncing.idle(id);
    const kept = yield* stillKept(asked, folder, shown.kept).pipe(Effect.provide(reading));
    // In the sync lane's turn and the clone's: a fetch of it under way
    // ends first, none starts in a folder that is going, and the clone is
    // read again; any change since the card refuses before anything goes.
    // The folder leaves its place in one step, under a name that says it
    // is to go, and is deleted from there: what a stop or a busy disk
    // leaves of it goes when Code starts.
    const going = join(paths.clones, `${REMOVED}${id}`);
    yield* Effect.gen(function* () {
      const now = yield* onlyHere(asked, folder, { kept }).pipe(Effect.provide(reading));
      if (now.digest !== shown.digest) return yield* new RepositoryChanged();
      // An agent's yes may be long past: the lane may have waited behind a
      // clone. The person may have turned the action off meanwhile.
      if ((yield* whenAllowed(quark, "repositories", agent)(repositories.remove(id))) === "inUse")
        return yield* yield* inUse(asked);
      yield* lane.accessChanged();
      // Renamed first: from here on what is left of it is marked to go.
      yield* tried(() => rename(folder, going)).pipe(
        // Never cloned: there is nothing to delete.
        Effect.catchIf(
          ({ cause }) => (cause as NodeJS.ErrnoException).code === "ENOENT",
          () => Effect.void,
        ),
        Effect.mapError(({ cause }) => new RepositoryNotRemoved({ left: folder, cause })),
        Effect.andThen(syncing.forget(id)),
        Effect.andThen(
          Effect.tryPromise({
            try: () => rm(going, { recursive: true, force: true }),
            catch: (cause) => new RepositoryNotRemoved({ left: going, cause }),
          }),
        ),
      );
    }).pipe(git.serial(folder), sync.inLane(id));
  });

  return implement(
    repositoriesService,
    {
      repositories: repositories.state,
      syncRecords: syncing.records,
      progress: syncing.progress,
      clone: (input) => clone(input),
      add: Effect.fn(function* ({ sources }) {
        const idOf = (url: string, all: readonly Repository[]) =>
          all.find((each) => each.source._tag === "remote" && each.source.url === url)?.id ?? null;
        // Before anyone is asked, each source in its place: one that doesn't
        // parse, or a folder here with no repository, is refused with why and
        // left off the card; one Code has is answered as it is.
        const before = yield* repositories.all;
        const planned = yield* Effect.forEach(sources, (source) =>
          parseSource(source).pipe(
            Effect.tap(readable),
            Effect.map((url): Planned => ({ _tag: "source", url, id: idOf(url, before) })),
            Effect.catch((failure) => Effect.succeed(refusedOf(failure))),
          ),
        );
        if (toAdd(planned).length > 0) {
          yield* Person.confirm(addingCard(planned));
          // The yes is for these exact sources and what Code had of them.
          const now = yield* repositories.all;
          if (planned.some((each) => each._tag === "source" && idOf(each.url, now) !== each.id))
            return yield* new RepositoriesChanged();
        }
        // In order, each as the card left it; a source given twice is added
        // once. One that fails here (its folder went, the store, the action
        // turned off) is refused in its place: the answer says how far it got.
        const answered = yield* Effect.forEach(planned, (each) =>
          each._tag === "refused"
            ? Effect.succeed<AddResult>(each)
            : repositories.all.pipe(
                // Looked at again as its answer is made: one the card showed
                // in Code that has gone since is refused, never added unasked.
                Effect.flatMap((all) => {
                  const id = idOf(each.url, all);
                  if (id !== null) return Effect.succeed<AddResult>({ _tag: "already", id });
                  if (each.id !== null)
                    return Effect.succeed<AddResult>(refusedOf(new RepositoryNotFound()));
                  return Effect.map(
                    clone({ source: each.url }, true),
                    (repository): AddResult => ({ _tag: "added", id: repository.id }),
                  );
                }),
                Effect.catch((failure) => Effect.succeed<AddResult>(refusedOf(failure))),
              ),
        );
        yield* settled(answered.flatMap((each) => (each._tag === "added" ? [each.id] : [])));
        const results = yield* Effect.forEach(answered, (each) =>
          each._tag !== "added"
            ? Effect.succeed(each)
            : waited(each.id).pipe(
                Effect.map((repository): AddResult => ({ ...each, repository })),
                Effect.catch((failure) => Effect.succeed<AddResult>(refusedOf(failure))),
              ),
        );
        return withinAnswer(results);
      }),
      listRepositories: Effect.fn(function* ({ after }) {
        const all = yield* repositories.all;
        const at = after === undefined ? 0 : all.findIndex((each) => each.id === after);
        if (at < 0) return yield* new RepositoryNotFound();
        const rows = yield* listed(all.slice(at));
        const end = fitting(rows, 0, 12 * 1024);
        return { repositories: rows.slice(0, end), next: rows[end]?.id ?? null };
      }),
      create: (input) => create(input),
      createRepository: (input) => create(input, true),
      cancelClone: (input) => cancelClone(input),
      cancelRepositoryClone: (input) => cancelClone(input, true),
      retry,
      // An agent's Refresh is paced: fetched or tried under a minute ago, it fetches nothing.
      refresh: Effect.fn(function* (input) {
        // A fetch or clone of it already under way is waited for as its own.
        const recent = (yield* syncing.busy(input.id)) ? null : yield* sync.triedAt(input.id);
        if (recent === null)
          yield* Effect.catchTag(retry(input), "REPOSITORY_BUSY", () => Effect.void);
        yield* settled([input.id]);
        const repository = yield* waited(input.id);
        if (recent !== null) return { fetched: false, recent, repository };
        return { fetched: repository.state._tag === "cloned", repository };
      }),
      fetchAhead: Effect.fn(function* ({ ids }) {
        const chosen = (yield* repositories.all).filter((each) => ids.includes(each.id));
        yield* Effect.forEach(chosen.filter(hasRemote), (repository) => {
          const work = Effect.flatMap(syncing.synced(repository), sync.ahead);
          return quark.background(work.pipe(logged("A fetch ahead of a start failed")));
        });
      }),
      cloneAgain: (input) => cloneAgain(input),
      cloneRepositoryAgain: (input) => cloneAgain(input, true),
      remove: (input) => remove(input),
      removeRepository: (input) => remove(input, true),
      folder: Effect.fn(function* ({ id }) {
        yield* repositories.find(id);
        yield* sync.used(id);
        return paths.clone(id);
      }),
      branches: Effect.fn(function* ({ id }) {
        yield* repositories.find(id);
        if (!(yield* exists(paths.clone(id)))) return [];
        return yield* originBranches(id, paths.clone(id)).pipe(Effect.provide(reading));
      }),
      commandsTrust: Effect.fn(function* ({ id }) {
        const repository = yield* repositories.find(id);
        const commands = yield* readCommands(id, paths.clone(id)).pipe(Effect.provide(reading));
        return {
          trusted: commands.kind === "trusted" || commands.kind === "none",
          changed: commands.kind === "untrusted" && repository.trust._tag !== "untrusted",
        };
      }),
      trust: trustRepository,
    },
    {
      describe: {
        createRepository: ({ title }) => Effect.succeed(callLine`Create repository ${title}`),
        cancelRepositoryClone: ({ id }) =>
          repositories.find(id).pipe(
            Effect.map(({ title }) => callLine`Cancel cloning ${title}`),
            Effect.catchTag("REPOSITORY_NOT_FOUND", () => Effect.succeed(undefined)),
          ),
      },
    },
  );
});

/** What a clone's folder is renamed to as its removal begins. */
const REMOVED = ".removed-";

/** How long an agent's Add or Refresh waits, within the hour its call has. */
const SYNC_WAIT = "55 minutes";
