// Code's clones kept current: one lane for every fetch and clone, one at a
// time in a repository, on screen or not (`lane.ts`: what someone waits on
// goes first, beside other repositories' work).
// Quiet repositories back off from 30 minutes to four hours; a changed fetch
// or use resets them to 30 minutes. The stalest due repository goes first,
// spaced over their individual intervals.
// A failing repository keeps Git's failure and waits out a backoff with
// jitter, growing while it goes on failing, before the background tries it
// again; the person's repairs are Try again (fetch now) and Clone again. A
// repository not cloned yet is cloned in the same lane, by the same rules:
// its first clone is its first sync.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CodedFailure, StateWriteFailed } from "@matter/sdk";
import { Poller } from "@matter/sdk/backend";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import type * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Caught, isCodedFailure, tried } from "../coded.ts";
import { type GitFailure, gitWords, isGitFailure } from "../git/failures.ts";
import { Git, RAW_HISTORY, text } from "../git/git.ts";
import { localFolderOf } from "../local-source.ts";
import type { Repository } from "../thread.ts";
import { copyIncluded } from "../worktrees/include.ts";
import { followDefault, readCloneFiles } from "./clone-files.ts";
import { afterBackground, intervalOf, SYNC_TICK_MS, spacingFor } from "./interval.ts";
import { makeLane } from "./lane.ts";
import { type CloneProgress, cloneProgress } from "./progress.ts";
import {
  type CloneFiles,
  CloneNotReplaced,
  RepoGone,
  RepositoryInUse,
  type SyncRecord,
  type SyncRecords,
} from "./records.ts";
import { makeTidying } from "./tidy.ts";

export { SYNC_MS } from "./interval.ts";
export {
  CloneNotReplaced,
  RepoGone,
  RepositoryInUse,
  SyncFailure,
  SyncRecord,
  SyncRecords,
} from "./records.ts";

/** `remote.origin.followRemoteHEAD=always` for one command: Git 2.48 and later
 * then move `origin/HEAD` with the remote's default branch. */
const FOLLOW_REMOTE_HEAD = {
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "remote.origin.followRemoteHEAD",
  GIT_CONFIG_VALUE_0: "always",
};

/** How often the background looks for one to fetch: Matter's shortest pace. */
export const SYNC_TICK = Duration.millis(SYNC_TICK_MS);
const FIRST_BACKOFF_MS = 5 * 60_000;
const LONGEST_BACKOFF_MS = 6 * 60 * 60_000;
/** A fetch this recent is fresh: a thread starts from it and Refresh makes no other. */
const FRESH_MS = 60_000;

/** Where the records are kept: Matter's stored state (`State.stored`), each
 * update durable or failed. */
export class SyncStore extends Context.Service<
  SyncStore,
  {
    readonly get: Effect.Effect<SyncRecords>;
    /** Writes one repository’s record; undefined leaves it as it was. */
    readonly record: (
      id: string,
      next: (before: SyncRecord | undefined) => SyncRecord | undefined,
    ) => Effect.Effect<void, StateWriteFailed>;
    readonly changes: Stream.Stream<SyncRecords>;
  }
>()("@matter/code/SyncStore") {}

/** A repository with a remote, as its owner keeps it: found by its id. It is
 * cloned once its clone's folder is there, which is put in place whole. */
export interface Synced extends Repository {
  readonly id: string;
  readonly cloned: boolean;
}

/** Code's repositories that have a remote, as their owner lists them now. */
export class SyncedRepos extends Context.Service<
  SyncedRepos,
  {
    readonly list: Effect.Effect<readonly Synced[]>;
    /** Where every repository's clone is, one made here and without a remote too. */
    readonly clones: Effect.Effect<readonly Pick<Synced, "id" | "clone">[]>;
  }
>()("@matter/code/SyncedRepos") {}

/** A repository the lane works on now, and how far a clone has got. */
export interface Running {
  readonly id: string;
  readonly progress: Option.Option<CloneProgress>;
}

/** The threads named by refs under `refs/code/`, one per thread; a ref of
 * Code's outside the checkpoints is named as it is. */
export const threadsOf = (refs: string) => [
  ...new Set(
    refs
      .split("\n")
      .filter((ref) => ref !== "")
      .map((ref) => /^refs\/code\/checkpoints\/([^/]+)\//.exec(ref)?.[1] ?? ref),
  ),
];

/** The worktrees `git worktree list --porcelain` lists besides the clone's own, the first. */
export const otherWorktrees = (porcelain: string) =>
  porcelain
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .slice(1)
    .map((line) => line.slice("worktree ".length));

/** A swap that failed with the old clone at `old`, where it couldn't be put back. */
export class OldCloneStranded extends Error {
  constructor(
    readonly old: string,
    override readonly cause: unknown,
  ) {
    super(`The old clone couldn't be put back and is at ${old}`);
  }
}

/** Deletes a folder whole; what can't go is left. */
export const removed = (folder: string) =>
  tried(() => rm(folder, { recursive: true, force: true })).pipe(Effect.catch(() => Effect.void));

/** Puts the clone at `fresh` in `dir`'s place, moving the old one to `old`
 * (inside the same scratch folder) and back if the move fails; when that
 * fails too it fails with `Caught` carrying `OldCloneStranded`. `move` wraps
 * `rename` but in tests. */
export const swap = Effect.fn(function* (
  dir: string,
  fresh: string,
  old: string,
  move: (from: string, to: string) => Effect.Effect<void, Caught> = (from, to) =>
    tried(() => rename(from, to)),
) {
  const hadOld = yield* move(dir, old).pipe(
    Effect.as(true),
    Effect.catchIf(
      ({ cause }) => cause instanceof Error && "code" in cause && cause.code === "ENOENT",
      () => Effect.succeed(false),
    ),
  );
  yield* move(fresh, dir).pipe(
    Effect.catch((failure) =>
      Effect.gen(function* () {
        if (!hadOld) return yield* failure;
        yield* move(old, dir).pipe(
          Effect.mapError(({ cause }) => new Caught({ cause: new OldCloneStranded(old, cause) })),
        );
        return yield* failure;
      }),
    ),
  );
}, Effect.uninterruptible);

/** The wait after `attempts` failures in a row: doubling from five minutes up
 * to six hours, its second half random so repositories never retry together. */
export const syncBackoff = (attempts: number, random: number): number => {
  const base = Math.min(LONGEST_BACKOFF_MS, FIRST_BACKOFF_MS * 2 ** Math.max(0, attempts - 1));
  return base / 2 + random * (base / 2);
};

/** The repository the background fetches now, if one is due: none sooner
 * than `spacing` after the last background start, none failing before its
 * retry, and the stalest of the rest once it is SYNC_MS old. */
export const dueRepo = (
  repos: readonly Synced[],
  records: SyncRecords,
  lastStart: number | null,
  now: number,
): Option.Option<Synced> => {
  if (repos.length === 0) return Option.none();
  // A clone the person asked for and that never ran (Code stopped first) waits for no one.
  const unstarted = repos.find((repo) => !repo.cloned && records[repo.id] === undefined);
  if (unstarted !== undefined) return Option.some(unstarted);
  const spacing = spacingFor(repos, records);
  if (lastStart !== null && now - lastStart < spacing) return Option.none();
  let stalest: { repo: Synced; at: number } | undefined;
  for (const repo of repos) {
    const record = records[repo.id];
    if (record?.failure && record.failure.retryAt > now) continue;
    const at = Math.max(record?.fetchedAt ?? 0, record?.failure?.at ?? 0);
    if (now - at < intervalOf(record)) continue;
    if (stalest === undefined || at < stalest.at) stalest = { repo, at };
  }
  return stalest === undefined ? Option.none() : Option.some(stalest.repo);
};

/** A repository's record after a fetch or clone ended at `now`. */
export const afterSync = (
  record: SyncRecord | undefined,
  failure: Option.Option<CodedFailure>,
  now: number,
  random: number,
): SyncRecord => {
  if (Option.isNone(failure)) return { fetchedAt: now, failure: null };
  const attempts = (record?.failure?.attempts ?? 0) + 1;
  return {
    fetchedAt: record?.fetchedAt ?? null,
    failure: {
      code: failure.value.code,
      output: isGitFailure(failure.value) ? gitWords(failure.value) : failure.value.message,
      at: now,
      attempts,
      retryAt: now + syncBackoff(attempts, random),
    },
  };
};

export class RepoSync extends Context.Service<
  RepoSync,
  {
    /** Every repository's record, now and as it changes. */
    readonly records: Stream.Stream<SyncRecords>;
    /** The repositories the lane is fetching or cloning now, in the order they started. */
    readonly running: Stream.Stream<readonly Running[]>;
    /** The turns waiting, in the order the lane will take them, each by its
     * repository's id (null: the background's). */
    readonly waiting: Stream.Stream<readonly (string | null)[]>;
    /** Brings it current in the next waited turn: its first clone when it
     * has none yet, else a fetch. The person's Fetch, Try again and Add, an
     * agent's Refresh, a refused push. */
    readonly fetchNow: (
      repository: Synced,
    ) => Effect.Effect<void, GitFailure | RepoGone | CloneNotReplaced | StateWriteFailed>;
    /** The same in a queued turn, after everything someone waits on: an
     * agent's list of repositories to add, however long it waits for them. */
    readonly fetchLater: (
      repository: Synced,
    ) => Effect.Effect<void, GitFailure | RepoGone | CloneNotReplaced | StateWriteFailed>;
    /** Someone waits on the repository's queued turn now (a message waiting
     * for its first clone): it moves to the waited turns, last. */
    readonly awaited: (id: string) => Effect.Effect<void>;
    /** A thread's worktree: the clone as last fetched when that was under a
     * minute ago, so it waits for no other repository's turn; else fetchNow. */
    readonly recent: (
      repository: Synced,
    ) => Effect.Effect<void, GitFailure | RepoGone | CloneNotReplaced | StateWriteFailed>;
    /** For a thread that may start soon, so `recent` finds it fetched: a queued
     * turn. One failing or not cloned yet is left to the start itself. */
    readonly ahead: (
      repository: Synced,
    ) => Effect.Effect<void, GitFailure | RepoGone | CloneNotReplaced | StateWriteFailed>;
    /** When it was last fetched or tried, if under a minute ago: an agent's
     * Refresh then fetches nothing, so a loop of them asks the host nothing. */
    readonly triedAt: (id: string) => Effect.Effect<number | null>;
    /** Clones it afresh beside the old clone, then puts the new one in its place;
     * refused while threads' work is in the clone. `beforeReplace` runs before
     * the download, with null, and at the swap, with the fresh clone's folder.
     * A waited turn. */
    readonly cloneAgain: <E extends CodedFailure = never>(
      repository: Synced,
      beforeReplace?: (fresh: string | null) => Effect.Effect<void, E>,
    ) => Effect.Effect<
      void,
      GitFailure | RepoGone | RepositoryInUse | CloneNotReplaced | StateWriteFailed | E
    >;
    /** A repository used by a thread, Refresh or Open folder returns to 30 minutes. */
    readonly used: (id: string) => Effect.Effect<void, StateWriteFailed>;
    /** Runs work of another owner that must not overlap the repository's
     * fetch or tidying (removing it) in a waited turn. */
    readonly inLane: (
      id: string,
    ) => <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("@matter/code/RepoSync") {
  static readonly layer = Layer.effect(
    RepoSync,
    Effect.gen(function* () {
      const git = yield* Git;
      const store = yield* SyncStore;
      const clones = yield* SyncedRepos;
      const running = yield* SubscriptionRef.make<readonly Running[]>([]);
      const lane = yield* makeLane;
      const lastStart = yield* SubscriptionRef.make<number | null>(null);
      const now = Effect.clockWith((clock) => clock.currentTimeMillis);

      const refsOf = (repository: Synced) =>
        git.read(
          [
            "for-each-ref",
            "--sort=refname",
            "--format=%(refname) %(objectname) %(symref)",
            "refs/remotes/origin/",
          ],
          { cwd: repository.clone, repository: repository.id },
        );

      const used = (id: string) =>
        store.record(id, (before) =>
          before !== undefined && (before.unchanged ?? 0) > 0
            ? { ...before, unchanged: 0 }
            : undefined,
        );

      /** Runs `work` on `chosen`, the caller holding the lane's turn. The
       * repository is looked up again once the turn comes: one removed, or
       * replaced by another of the same name, meanwhile is gone. It durably keeps how Git went. */
      const synced = <E extends CodedFailure>(
        chosen: Synced,
        work: (repo: Synced) => Effect.Effect<CloneFiles, E>,
        background = false,
      ) =>
        Effect.gen(function* () {
          const { id } = chosen;
          const list = yield* clones.list;
          const found = list.find((each) => each.id === id);
          if (found === undefined || found.source !== chosen.source || found.clone !== chosen.clone)
            return yield* new RepoGone({ repository: chosen.name });
          yield* SubscriptionRef.update(running, (all) => [
            ...all,
            { id, progress: Option.none() },
          ]);
          const exit = yield* Effect.exit(
            Effect.gen(function* () {
              const refs = background && found.cloned ? yield* refsOf(found) : "";
              const files = yield* work(found);
              const changed = background && refs !== (yield* refsOf(found));
              return { files, changed };
            }),
          );
          const failure =
            exit._tag === "Failure" && !Cause.hasDies(exit.cause)
              ? Option.filter(
                  Cause.findErrorOption(exit.cause),
                  (error): error is Exclude<E, RepoGone> =>
                    isCodedFailure(error) && !(error instanceof RepoGone),
                )
              : Option.none<Exclude<E, RepoGone>>();
          if (exit._tag === "Success" || Option.isSome(failure)) {
            const [at, random] = yield* Effect.all([now, Random.next]);
            yield* store.record(id, (before) => {
              const next = afterSync(before, failure, at, random);
              // A failure keeps where the files stood and the quiet count.
              if (exit._tag !== "Success")
                return {
                  ...next,
                  ...(before?.files === undefined ? {} : { files: before.files }),
                  unchanged: before?.unchanged ?? 0,
                };
              const { files, changed } = exit.value;
              return {
                ...next,
                files,
                unchanged: background ? afterBackground(before, changed) : 0,
              };
            });
          }
          yield* exit;
        }).pipe(
          Effect.ensuring(
            SubscriptionRef.update(running, (all) => all.filter(({ id }) => id !== chosen.id)),
          ),
        );

      /** Git's progress lines, kept as how far the running clone has got. */
      const progressOf = (id: string) => (line: string) =>
        Option.match(cloneProgress(line), {
          onNone: () => Effect.void,
          onSome: (progress) =>
            SubscriptionRef.update(running, (all) =>
              all.map((each) => (each.id === id ? { id, progress: Option.some(progress) } : each)),
            ),
        });

      /** Fetches the clone, its default branch following the remote's (`ORIGIN_HEAD`). */
      const fetch = (repo: Synced) =>
        Effect.gen(function* () {
          const version = yield* git.version;
          yield* git.run(["fetch", "--progress", "--prune", "origin"], {
            cwd: repo.clone,
            repository: repo.id,
            kind: "fetch",
            ...(version.followsRemoteHead ? { env: FOLLOW_REMOTE_HEAD } : {}),
          });
          if (!version.followsRemoteHead)
            yield* git.run(["remote", "set-head", "origin", "--auto"], {
              cwd: repo.clone,
              repository: repo.id,
              kind: "fetch",
            });
        });

      /** A scratch folder beside the clone, where a clone is made before it
       * takes its place, so a clone's folder is there only once it is whole. */
      const scratchFor = Effect.fn(function* (repo: Synced) {
        yield* Effect.tryPromise({
          try: () => mkdir(dirname(repo.clone), { recursive: true }),
          catch: (cause) => new CloneNotReplaced({ dir: repo.clone, kept: null, cause }),
        });
        return yield* Effect.tryPromise({
          try: () => mkdtemp(join(dirname(repo.clone), ".clone-")),
          catch: (cause) => new CloneNotReplaced({ dir: repo.clone, kept: null, cause }),
        });
      });

      /** A folder on this computer's own Git name and email, as `--config`
       * for its clone, so a commit in the copy is the person's as in the
       * folder. Nothing else of its settings goes; both are plain settings,
       * which the trust question never shows. */
      const identityOf = Effect.fn("RepoSync.identityOf")(function* (repo: Synced) {
        const folder = localFolderOf(repo.source);
        // A folder that isn't there is the clone's to say, in Git's words.
        if (folder === null || !existsSync(folder)) return [];
        const args: string[] = [];
        // The folder's own config file and nothing else: `--local` names that
        // one file, `--no-includes` follows no `include` from it, and reading
        // a value runs no program (`config` is Git's own, which no alias
        // replaces, and runs no hook). Git looks no higher than the folder
        // (`Git.run`); a folder that is no repository has none (128).
        for (const key of ["user.name", "user.email"]) {
          const read = yield* git.run(["config", "--local", "--no-includes", "--get", key], {
            cwd: folder,
            repository: null,
            ok: [1, 128],
          });
          const value = text(read.stdout).trim();
          if (read.code === 0 && value !== "") args.push("--config", `${key}=${value}`);
        }
        return args;
      });

      /** From a scratch folder Code just made in its clones folder: Git
       * finds no repository there and looks no higher (`Git.run`), so no
       * repository's settings shape the clone, only the person's own. */
      const cloneInto = (repo: Synced, scratch: string) =>
        Effect.flatMap(identityOf(repo), (identity) =>
          git.run(
            [
              "clone",
              "--progress",
              "--origin",
              "origin",
              ...identity,
              "--",
              repo.source,
              join(scratch, "new"),
            ],
            { cwd: scratch, repository: null, kind: "clone", progress: progressOf(repo.id) },
          ),
        );

      /** Its first clone, made aside and put in place whole. */
      const cloneFirst = (repo: Synced) =>
        Effect.acquireUseRelease(
          scratchFor(repo),
          (scratch) =>
            cloneInto(repo, scratch).pipe(
              Effect.andThen(
                Effect.tryPromise({
                  try: () => rename(join(scratch, "new"), repo.clone),
                  catch: (cause) => new CloneNotReplaced({ dir: repo.clone, kept: null, cause }),
                }),
              ),
            ),
          (scratch) => removed(scratch),
        );

      /** The commit the clone's default branch was at when Code last saw it
       * inside the remote's: what a rewrite of the remote's branch leaves behind. */
      const fromOrigin = (id: string) => Effect.map(store.get, (all) => all[id]?.files?.fromOrigin);

      const current = (repo: Synced): Effect.Effect<CloneFiles, GitFailure | CloneNotReplaced> =>
        repo.cloned
          ? Effect.gen(function* () {
              const former = yield* fromOrigin(repo.id);
              yield* fetch(repo);
              return yield* followDefault(repo, former).pipe(Effect.provideService(Git, git));
            })
          : cloneFirst(repo).pipe(
              Effect.andThen(readCloneFiles(repo).pipe(Effect.provideService(Git, git))),
            );

      const tick = Effect.gen(function* () {
        const [list, all, last, at, asked] = yield* Effect.all([
          clones.list,
          store.get,
          SubscriptionRef.get(lastStart),
          now,
          lane.waitingNow,
        ]);
        // One whose turn is asked for already is left to that turn.
        const due = dueRepo(
          list.filter((repo) => !asked.includes(repo.id)),
          all,
          last,
          at,
        );
        if (Option.isNone(due)) return;
        yield* lane.named(due.value.id);
        yield* SubscriptionRef.set(lastStart, at);
        // How Git went is on the repository's record. A record that couldn't
        // be written fails the check, and the pace backs off.
        yield* synced(due.value, current, true).pipe(
          Effect.catchIf(
            (failure) => failure._tag !== "STATE_WRITE_FAILED",
            () => Effect.void,
          ),
        );
      }).pipe(lane.turn("queued", null), Effect.withSpan("RepoSync.tick"));

      // Agents read these clones at any time. Unchanged repositories get less
      // frequent checks, with the same shared lane and failure backoff.
      yield* Effect.asVoid(Poller.every(SYNC_TICK, tick, { unseen: true }));

      const untidied = yield* makeTidying(clones.clones);

      /** Fails while threads' work is in the clone: worktrees made from it,
       * or refs of Code's (each thread's points). A clone whose folder is gone
       * holds nothing. */
      const notInUse = Effect.fn("RepoSync.notInUse")(function* (repo: Synced) {
        if (!existsSync(repo.clone)) return;
        // A branch at the commit Code last saw inside the remote's default
        // branch holds nothing of the person's, even once the remote's
        // branch was rewritten and no remote has it any more.
        const former = yield* fromOrigin(repo.id);
        yield* git.inLook(
          Effect.gen(function* () {
            const [listed, refs] = yield* Effect.all(
              [
                git.read(["worktree", "list", "--porcelain"], {
                  cwd: repo.clone,
                  repository: repo.id,
                }),
                git.read(["for-each-ref", "--format=%(refname)", "refs/code/"], {
                  cwd: repo.clone,
                  repository: repo.id,
                }),
              ],
              { concurrency: 2 },
            );
            const worktrees = otherWorktrees(listed);
            const threads = threadsOf(refs);
            const heads = (yield* git.read(
              ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/"],
              { cwd: repo.clone, repository: repo.id },
            ))
              .trim()
              .split("\n")
              .filter(Boolean)
              .map((line) => line.split(" ") as [string, string])
              .filter(([, tip]) => tip !== former)
              .map(([ref]) => ref);
            const branches = (yield* Effect.forEach(
              heads,
              (ref) =>
                git
                  .read(["rev-list", "--max-count=1", ref, "--not", "--remotes", "--"], {
                    cwd: repo.clone,
                    repository: repo.id,
                    env: RAW_HISTORY,
                  })
                  .pipe(
                    Effect.map((commits) =>
                      commits.trim() ? ref.slice("refs/heads/".length) : null,
                    ),
                  ),
              { concurrency: 4 },
            )).filter((branch): branch is string => branch !== null);
            if (worktrees.length > 0 || threads.length > 0 || branches.length > 0)
              return yield* new RepositoryInUse({
                repository: repo.name,
                worktrees,
                threads,
                branches,
              });
          }),
        );
      });

      /** Clones `repo` afresh into a folder of its own beside its clone, then
       * swaps the two, holding the repository against Code's other Git work
       * and checking again that no thread came meanwhile; the old clone goes only once the new one is in place.
       * If the old clone can't be put back, the scratch folder holding it stays
       * and the failure names it. */
      const cloneAfresh = <E>(
        repo: Synced,
        beforeReplace: (fresh: string | null) => Effect.Effect<void, E>,
      ) =>
        Effect.acquireUseRelease(
          scratchFor(repo),
          (scratch) =>
            beforeReplace(null).pipe(
              Effect.andThen(notInUse(repo)),
              Effect.andThen(cloneInto(repo, scratch)),
              Effect.andThen(
                notInUse(repo).pipe(
                  Effect.andThen(
                    Effect.gen(function* () {
                      if (!existsSync(repo.clone)) return;
                      const included = yield* copyIncluded(
                        repo.id,
                        repo.clone,
                        join(scratch, "new"),
                      ).pipe(Effect.provideService(Git, git));
                      if (included.problem !== null)
                        return yield* new CloneNotReplaced({
                          dir: repo.clone,
                          kept: null,
                          problem: included.problem,
                          cause: new Error(included.problem),
                        });
                    }),
                  ),
                  // The network clone and include copies took time. A reviewed
                  // replacement checks again under the clone's lock, at the swap.
                  Effect.andThen(beforeReplace(join(scratch, "new"))),
                  Effect.andThen(
                    swap(repo.clone, join(scratch, "new"), join(scratch, "old")).pipe(
                      Effect.mapError(
                        ({ cause }) =>
                          new CloneNotReplaced({
                            dir: repo.clone,
                            kept: cause instanceof OldCloneStranded ? cause.old : null,
                            cause,
                          }),
                      ),
                      Effect.uninterruptible,
                    ),
                  ),
                  git.serial(repo.clone),
                ),
              ),
            ),
          (scratch, exit) => {
            // A stranded old clone is the one copy: its scratch folder stays, and the failure names it.
            const stranded =
              exit._tag === "Failure" &&
              Option.exists(
                Cause.findErrorOption(exit.cause),
                (error) => error instanceof CloneNotReplaced && error.kept !== null,
              );
            return stranded ? Effect.void : removed(scratch);
          },
        );

      // The turn is joined first, with nothing yielded before it: two asked
      // one after the other run in that order.
      const fetchNow = (repository: Synced) =>
        used(repository.id).pipe(
          Effect.andThen(synced(repository, current)),
          lane.turn("waited", repository.id),
          Effect.withSpan("RepoSync.fetchNow"),
        );

      const fetchLater = (repository: Synced) =>
        synced(repository, current).pipe(
          lane.turn("queued", repository.id),
          Effect.withSpan("RepoSync.fetchLater"),
        );

      /** Whether a start would fetch it: its last fetch isn't fresh, or it
       * failed, for which `failed` answers. */
      const stale = (id: string, failed: boolean) =>
        Effect.map(Effect.all([store.get, now]), ([all, at]) =>
          all[id]?.failure == null ? at - (all[id]?.fetchedAt ?? -Infinity) >= FRESH_MS : failed,
        );

      // Both look in their turn: another start may have fetched it meanwhile.
      const recent = Effect.fn("RepoSync.recent")(function* (repository: Synced) {
        yield* used(repository.id);
        const wanted = stale(repository.id, true);
        if (!(yield* wanted)) return;
        const work = Effect.when(synced(repository, current), wanted);
        yield* work.pipe(lane.turn("waited", repository.id));
      });

      const ahead = Effect.fn("RepoSync.ahead")(function* (repository: Synced) {
        if (!repository.cloned || (yield* lane.waitingNow).includes(repository.id)) return;
        const work = Effect.when(synced(repository, current), stale(repository.id, false));
        yield* work.pipe(lane.turn("queued", repository.id));
      });

      const triedAt = (id: string) =>
        Effect.map(Effect.all([store.get, now]), ([all, at]) => {
          const record = all[id];
          const tried = Math.max(record?.fetchedAt ?? -Infinity, record?.failure?.at ?? -Infinity);
          return at - tried < FRESH_MS ? tried : null;
        });

      return RepoSync.of({
        records: store.changes,
        running: SubscriptionRef.changes(running),
        waiting: lane.waiting,
        fetchNow,
        fetchLater,
        awaited: lane.awaited,
        recent,
        ahead,
        triedAt,
        used,
        cloneAgain: <E extends CodedFailure = never>(
          repository: Synced,
          beforeReplace: (fresh: string | null) => Effect.Effect<void, E> = () => Effect.void,
        ) =>
          synced(repository, (repo) =>
            cloneAfresh(repo, beforeReplace).pipe(
              Effect.andThen(readCloneFiles(repo).pipe(Effect.provideService(Git, git))),
            ),
          ).pipe(
            untidied(repository.id),
            lane.turn("waited", repository.id),
            Effect.withSpan("RepoSync.cloneAgain"),
          ),
        inLane: (id) => (work) => work.pipe(untidied(id), lane.turn("waited", id)),
      });
    }),
  );
}
