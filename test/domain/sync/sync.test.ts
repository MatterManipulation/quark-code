import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { type CodedFailure, StateWriteFailed } from "@matter/sdk";
import { Poller } from "@matter/sdk/backend";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { TestClock } from "effect/testing";
import { Caught } from "../../../src/domain/coded.ts";
import { GitRepoNotFound } from "../../../src/domain/git/failures.ts";
import { Git } from "../../../src/domain/git/git.ts";
import { intervalOf } from "../../../src/domain/sync/interval.ts";
import { cloneProgress } from "../../../src/domain/sync/progress.ts";
import {
  afterSync,
  dueRepo,
  OldCloneStranded,
  RepoSync,
  RepositoryInUse,
  SYNC_MS,
  type Synced,
  SyncedRepos,
  type SyncRecords,
  SyncStore,
  swap,
  syncBackoff,
} from "../../../src/domain/sync/sync.ts";
import { ORIGIN_HEAD } from "../../../src/domain/thread.ts";
import {
  clone,
  failureOf,
  gitLayer,
  gitOver,
  pace,
  paused,
  repo,
  sh,
  tempDir,
  trustOf,
  untrusted,
  write,
} from "../testing.ts";

/** An origin repository holding one commit and Code's clone of it, gone with the scope. */
const repositories = Effect.gen(function* () {
  const origin = yield* repo();
  const app: Synced = {
    id: "app",
    cloned: true,
    name: "app",
    source: origin,
    clone: yield* clone(origin),
  };
  return { origin, app };
});

/** Sync's records as Matter's stored state keeps them, each write also left
 * in `stored` for the test to read. */
const storeOf = (stored: { records: SyncRecords }) =>
  Layer.effect(
    SyncStore,
    Effect.gen(function* () {
      const state = yield* SubscriptionRef.make(stored.records);
      return SyncStore.of({
        get: SubscriptionRef.get(state),
        changes: SubscriptionRef.changes(state),
        record: (id, next) =>
          SubscriptionRef.update(state, (records) => {
            const value = next(records[id]);
            if (value === undefined) return records;
            stored.records = { ...records, [id]: value };
            return stored.records;
          }),
      });
    }),
  );

/** A store whose every write fails, as when the state's file can't be written. */
const unwritable = Layer.succeed(SyncStore, {
  get: Effect.succeed({}),
  changes: Stream.succeed({}),
  record: () => Effect.fail(new StateWriteFailed({ file: "sync.json" })),
});

/** RepoSync over `repos`, its records kept in `stored`; its background on
 * Matter's pace, or `paused` as while no window shows. */
const syncOf = (
  repos: readonly Synced[],
  stored: { records: SyncRecords },
  background: typeof pace = pace,
  runner: Layer.Layer<Git> = gitLayer,
) =>
  RepoSync.layer.pipe(
    Layer.provideMerge([
      runner,
      untrusted,
      background,
      Layer.succeed(SyncedRepos, { list: Effect.succeed(repos) }),
      storeOf(stored),
    ]),
  );

describe("Synced sync", () => {
  it.effect("follows a renamed default branch when Git lacks followRemoteHEAD", () =>
    Effect.gen(function* () {
      const { app, origin } = yield* repositories;
      yield* sh(origin, "branch", "-m", "main", "trunk");
      const real = yield* Git;
      const runner = Layer.succeed(Git, {
        ...real,
        version: Effect.succeed({ text: "git version 2.43.0", followsRemoteHead: false }),
        run: (args, call) => real.run(args, args[0] === "fetch" ? { ...call, env: {} } : call),
      });
      yield* Effect.gen(function* () {
        yield* (yield* RepoSync).fetchNow(app);
      }).pipe(Effect.provide(syncOf([app], { records: {} }, paused, runner)));
      assert.strictEqual(
        (yield* sh(app.clone, "symbolic-ref", ORIGIN_HEAD)).trim(),
        "refs/remotes/origin/trunk",
      );
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  // A filter, a setting review H's list never had, and one Git has never heard of.
  it.effect.each(["filter.x.clean", "core.alternaterefscommand", "madeup.setting"])(
    "a fetch refuses a clone that has %s of its own until its repository is trusted",
    (setting) => {
      let trusted = false;
      return Effect.gen(function* () {
        const { app, origin } = yield* repositories;
        yield* sh(app.clone, "config", setting, "cat");
        yield* sh(origin, "commit", "--quiet", "--allow-empty", "-m", "later");
        const tip = sh(app.clone, "rev-parse", "origin/main").pipe(Effect.map((out) => out.trim()));
        const before = yield* tip;
        const trust = trustOf(
          () => Effect.succeed(false),
          () => trusted,
        );
        yield* Effect.gen(function* () {
          const sync = yield* RepoSync;
          const refused = yield* Effect.flip(sync.fetchNow(app));
          assert.deepInclude(refused, { _tag: "GIT_SETTINGS_UNTRUSTED", keys: [setting] });
          assert.strictEqual(yield* tip, before);
          trusted = true;
          yield* sync.fetchNow(app);
          assert.notStrictEqual(yield* tip, before);
        }).pipe(
          Effect.provide(
            RepoSync.layer.pipe(
              Layer.provideMerge([
                gitOver(trust),
                paused,
                Layer.succeed(SyncedRepos, { list: Effect.succeed([app]) }),
                storeOf({ records: {} }),
              ]),
            ),
          ),
        );
      }).pipe(Effect.scoped, Effect.provide(gitLayer));
    },
  );

  it.effect("Clone again refuses forgotten branches with commits on no remote", () =>
    Effect.gen(function* () {
      const { app } = yield* repositories;
      yield* sh(app.clone, "switch", "-c", "code/forgotten");
      yield* write(app.clone, { "lost.txt": "only here\n" });
      yield* sh(app.clone, "add", "--all");
      yield* sh(app.clone, "commit", "-m", "unpushed");
      const tip = (yield* sh(app.clone, "rev-parse", "HEAD")).trim();
      yield* sh(app.clone, "switch", "main");
      yield* Effect.gen(function* () {
        const failure = failureOf(yield* Effect.exit((yield* RepoSync).cloneAgain(app)));
        assert.deepInclude(failure, { _tag: "REPOSITORY_IN_USE", branches: ["code/forgotten"] });
      }).pipe(Effect.provide(syncOf([app], { records: {} }, paused)));
      assert.strictEqual((yield* sh(app.clone, "rev-parse", "code/forgotten")).trim(), tip);
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );
  it.effect("Clone again carries included ignored files across the swap", () =>
    Effect.gen(function* () {
      const origin = yield* repo({ ".gitignore": ".env\n", ".worktreeinclude": ".env\n" });
      const app: Synced = {
        id: "app",
        name: "app",
        source: origin,
        cloned: true,
        clone: yield* clone(origin),
      };
      yield* write(app.clone, { ".env": "private local value\n" });
      yield* Effect.gen(function* () {
        yield* (yield* RepoSync).cloneAgain(app);
      }).pipe(Effect.provide(syncOf([app], { records: {} }, paused)));
      assert.strictEqual(
        yield* Effect.promise(() => readFile(join(app.clone, ".env"), "utf8")),
        "private local value\n",
      );
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("Try again fetches now and keeps when it worked", () =>
    Effect.gen(function* () {
      const { app } = yield* repositories;
      const stored = { records: {} as SyncRecords };
      yield* TestClock.adjust("1 minute");
      yield* Effect.gen(function* () {
        yield* (yield* RepoSync).fetchNow(app);
      }).pipe(Effect.provide(syncOf([app], stored)));
      assert.strictEqual(stored.records.app?.fetchedAt, 60_000);
      assert.isNull(stored.records.app?.failure);
      assert.strictEqual(stored.records.app?.files?.files._tag, "current");
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("a first send reuses a fetch for less than one minute only", () =>
    Effect.gen(function* () {
      const { app, origin } = yield* repositories;
      const tip = () =>
        sh(app.clone, "rev-parse", "origin/main").pipe(Effect.map((out) => out.trim()));
      yield* Effect.gen(function* () {
        const sync = yield* RepoSync;
        yield* sync.fetchNow(app);
        const fetched = yield* tip();
        yield* sh(origin, "commit", "--quiet", "--allow-empty", "-m", "later");
        yield* TestClock.adjust(60_000 - 1);
        yield* sync.recent(app);
        assert.strictEqual(yield* tip(), fetched);
        yield* TestClock.adjust(1);
        yield* sync.recent(app);
        assert.notStrictEqual(yield* tip(), fetched);
      }).pipe(Effect.provide(syncOf([app], { records: {} }, paused)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  /** Three repositories on a Git whose fetches are written down and wait for `release`. */
  const slow = Effect.gen(function* () {
    const { app } = yield* repositories;
    const web: Synced = { ...(yield* repositories).app, id: "web", name: "web" };
    const docs: Synced = { ...(yield* repositories).app, id: "docs", name: "docs" };
    const ran: (string | null)[] = [];
    const fetching = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const real = yield* Git;
    const runner = Layer.succeed(Git, {
      ...real,
      run: (args, call) => {
        if (args[0] !== "fetch") return real.run(args, call);
        ran.push(call.repository);
        return Deferred.succeed(fetching, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(real.run(args, call)),
        );
      },
    });
    const stored = { records: {} as SyncRecords };
    const lined = (sync: (typeof RepoSync)["Service"], count: number) =>
      sync.waiting.pipe(
        Stream.filter((turns) => turns.length === count),
        Stream.runHead,
      );
    const layer = syncOf([app, web, docs], stored, paused, runner);
    return { app, web, docs, ran, fetching, release, stored, lined, layer };
  });

  it.effect("starts at once from one repository fetch it once", () =>
    Effect.gen(function* () {
      const { app, ran, fetching, release, lined, layer } = yield* slow;
      yield* Effect.gen(function* () {
        const sync = yield* RepoSync;
        const first = yield* Effect.forkChild(sync.recent(app));
        yield* Deferred.await(fetching);
        const others = [
          yield* Effect.forkChild(sync.recent(app)),
          yield* Effect.forkChild(sync.recent(app)),
        ];
        yield* lined(sync, 2);
        yield* Deferred.succeed(release, undefined);
        yield* Effect.forEach([first, ...others], Fiber.join);
        assert.deepStrictEqual(ran, ["app"]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("a start joins the fetch asked ahead of it, and goes before those of others", () =>
    Effect.gen(function* () {
      const { app, web, docs, ran, fetching, release, lined, layer } = yield* slow;
      yield* Effect.gen(function* () {
        const sync = yield* RepoSync;
        const asked = [yield* Effect.forkChild(sync.ahead(app))];
        yield* Deferred.await(fetching);
        for (const [at, each] of [web, docs].entries()) {
          asked.push(yield* Effect.forkChild(sync.ahead(each)));
          yield* lined(sync, at + 1);
        }
        // Asked again while its turn waits: one turn a repository.
        yield* sync.ahead(docs);
        const joins = yield* Effect.forkChild(sync.recent(app));
        yield* lined(sync, 3);
        // Another thread's start waits for the fetch that runs, and no other.
        const other = yield* Effect.forkChild(sync.recent(docs));
        assert.deepStrictEqual(Option.getOrThrow(yield* lined(sync, 4)), [
          "app",
          "docs",
          "web",
          "docs",
        ]);
        yield* Deferred.succeed(release, undefined);
        yield* Effect.forEach([joins, other, ...asked], Fiber.join);
        assert.deepStrictEqual(ran, ["app", "docs", "web"]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("asked ahead again and again, it fetches only what a start would", () =>
    Effect.gen(function* () {
      const { app, ran, release, stored, layer } = yield* slow;
      yield* Deferred.succeed(release, undefined);
      yield* Effect.gen(function* () {
        const sync = yield* RepoSync;
        yield* sync.ahead(app);
        yield* TestClock.adjust(60_000 - 1);
        // Origin can't be reached any more: what a start would take as it is stays so.
        yield* Effect.promise(() => rm(app.source, { recursive: true }));
        yield* sync.ahead(app);
        assert.isNull(stored.records.app?.failure);
        yield* sync.recent(app);
        assert.deepStrictEqual(ran, ["app"]);
        yield* TestClock.adjust(1);
        assert.isTrue((yield* Effect.flip(sync.ahead(app))) instanceof GitRepoNotFound);
        assert.deepStrictEqual(ran, ["app", "app"]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("asked ahead, one failing or not cloned yet is left to the start", () =>
    Effect.gen(function* () {
      const { app, web, ran, fetching, release, stored, lined, layer } = yield* slow;
      yield* Effect.promise(() => rm(app.source, { recursive: true }));
      yield* Effect.gen(function* () {
        const sync = yield* RepoSync;
        const fails = yield* Effect.forkChild(Effect.flip(sync.ahead(app)));
        yield* Deferred.await(fetching);
        // Asked again while the one that will fail runs: not tried a second time.
        const again = yield* Effect.forkChild(sync.ahead(app));
        yield* lined(sync, 1);
        yield* Deferred.succeed(release, undefined);
        assert.isTrue((yield* Fiber.join(fails)) instanceof GitRepoNotFound);
        yield* Fiber.join(again);
        yield* TestClock.adjust("10 minutes");
        yield* sync.ahead(app);
        yield* sync.ahead({ ...web, cloned: false });
        assert.deepStrictEqual(ran, ["app"]);
        assert.strictEqual(stored.records.app?.failure?.attempts, 1);
        // The start fetches it itself and says why it can't, as ever.
        assert.isTrue((yield* Effect.flip(sync.recent(app))) instanceof GitRepoNotFound);
        assert.deepStrictEqual(ran, ["app", "app"]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("a fetch follows the remote's default branch when it is renamed", () =>
    Effect.gen(function* () {
      const { app, origin } = yield* repositories;
      yield* sh(origin, "branch", "-m", "main", "trunk");
      yield* Effect.gen(function* () {
        yield* (yield* RepoSync).fetchNow(app);
      }).pipe(Effect.provide(syncOf([app], { records: {} })));
      assert.strictEqual(
        (yield* sh(app.clone, "symbolic-ref", ORIGIN_HEAD)).trim(),
        "refs/remotes/origin/trunk",
      );
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("a failing repository keeps Git's reason and waits longer after each failure", () =>
    Effect.gen(function* () {
      const { app, origin } = yield* repositories;
      yield* Effect.promise(() => rm(origin, { recursive: true, force: true }));
      const stored = { records: {} as SyncRecords };
      yield* Effect.gen(function* () {
        const sync = yield* RepoSync;
        const failure = yield* Effect.flip(sync.fetchNow(app));
        assert.isTrue(failure instanceof GitRepoNotFound);
        const first = stored.records.app?.failure;
        yield* Effect.flip(sync.fetchNow(app));
        const second = stored.records.app?.failure;
        assert.strictEqual(first?.code, "GIT_REPO_NOT_FOUND");
        assert.match(first?.output ?? "", /does not appear to be a git repository/);
        assert.strictEqual(first?.attempts, 1);
        assert.strictEqual(second?.attempts, 2);
        assert.isTrue(
          second !== undefined &&
            second !== null &&
            second.retryAt - second.at >= syncBackoff(2, 0),
        );
      }).pipe(Effect.provide(syncOf([app], stored)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("Clone again replaces a clone with a fresh one, and clears the failure", () =>
    Effect.gen(function* () {
      const { app } = yield* repositories;
      yield* Effect.promise(() => writeFile(join(app.clone, "stray.txt"), "left behind"));
      const stored = {
        records: {
          app: {
            fetchedAt: null,
            failure: { code: "GIT_NETWORK", output: "broken", at: 0, attempts: 3, retryAt: 1 },
          },
        } as SyncRecords,
      };
      yield* Effect.gen(function* () {
        yield* (yield* RepoSync).cloneAgain(app);
      }).pipe(Effect.provide(syncOf([app], stored)));
      assert.isFalse(existsSync(join(app.clone, "stray.txt")));
      assert.isTrue(existsSync(join(app.clone, "README.md")));
      assert.isNull(stored.records.app?.failure);
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("Clone again refuses while a thread's worktree or points are in the clone", () =>
    Effect.gen(function* () {
      const { app } = yield* repositories;
      const folder = yield* tempDir;
      const path = join(folder, "app");
      yield* sh(app.clone, "worktree", "add", "--quiet", "-b", "code/fix", "--", path, "main");
      yield* write(path, { "fix.txt": "unpushed\n" });
      yield* sh(path, "add", "--all");
      yield* sh(path, "commit", "--quiet", "-m", "unpushed");
      const work = (yield* sh(app.clone, "rev-parse", "code/fix")).trim();
      yield* sh(app.clone, "update-ref", "refs/code/checkpoints/t1/1", work);
      yield* Effect.gen(function* () {
        const sync = yield* RepoSync;
        const held = yield* Effect.flip(sync.cloneAgain(app));
        assert.isTrue(held instanceof RepositoryInUse);
        assert.deepStrictEqual(held instanceof RepositoryInUse && [held.worktrees, held.threads], [
          [path],
          ["t1"],
        ]);
        // Settled: the worktree went, the thread's points stay.
        yield* sh(app.clone, "worktree", "remove", "--", path);
        const kept = yield* Effect.flip(sync.cloneAgain(app));
        assert.deepStrictEqual(kept instanceof RepositoryInUse && [kept.worktrees, kept.threads], [
          [],
          ["t1"],
        ]);
      }).pipe(Effect.provide(syncOf([app], { records: {} })));
      assert.strictEqual((yield* sh(app.clone, "rev-parse", "code/fix")).trim(), work);
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("Clone again makes a clone whose folder went missing", () =>
    Effect.gen(function* () {
      const { app } = yield* repositories;
      yield* Effect.promise(() => rm(app.clone, { recursive: true, force: true }));
      yield* Effect.gen(function* () {
        yield* (yield* RepoSync).cloneAgain(app);
      }).pipe(Effect.provide(syncOf([app], { records: {} })));
      assert.isTrue(existsSync(join(app.clone, "README.md")));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("Clone again that can't clone leaves the old clone as it was", () =>
    Effect.gen(function* () {
      const { app, origin } = yield* repositories;
      yield* Effect.promise(async () => {
        await writeFile(join(app.clone, "work.txt"), "mine");
        await rm(origin, { recursive: true, force: true });
      });
      const stored = { records: {} as SyncRecords };
      yield* Effect.gen(function* () {
        const failure = yield* Effect.flip((yield* RepoSync).cloneAgain(app));
        assert.strictEqual(failure._tag, "GIT_REPO_NOT_FOUND");
      }).pipe(Effect.provide(syncOf([app], stored)));
      assert.isTrue(existsSync(join(app.clone, "work.txt")));
      assert.deepStrictEqual(yield* Effect.promise(() => readdir(dirname(app.clone))), [
        basename(app.clone),
      ]);
      assert.strictEqual(stored.records.app?.failure?.attempts, 1);
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("Clone again leaves other clones beside it alone, whatever their names", () =>
    Effect.gen(function* () {
      const { app } = yield* repositories;
      const siblings = [`${app.clone}.old`, `${app.clone}.again`];
      yield* Effect.promise(() =>
        Promise.all(siblings.map((dir) => mkdir(dir).then(() => writeFile(join(dir, "kept"), "")))),
      );
      yield* Effect.gen(function* () {
        yield* (yield* RepoSync).cloneAgain(app);
      }).pipe(Effect.provide(syncOf([app], { records: {} })));
      for (const dir of siblings) assert.isTrue(existsSync(join(dir, "kept")), dir);
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("a repair waiting its turn refuses a repository replaced meanwhile", () =>
    Effect.gen(function* () {
      const { app } = yield* repositories;
      const listed: Synced[] = [app];
      const layer = RepoSync.layer.pipe(
        Layer.provideMerge([
          gitLayer,
          untrusted,
          pace,
          Layer.succeed(SyncedRepos, { list: Effect.sync(() => listed) }),
          storeOf({ records: {} }),
        ]),
      );
      yield* Effect.gen(function* () {
        const sync = yield* RepoSync;
        const gate = yield* Deferred.make<void>();
        const busy = yield* Effect.forkChild(sync.inLane(Deferred.await(gate)));
        const repair = yield* Effect.forkChild(Effect.flip(sync.fetchNow(app)));
        yield* Effect.yieldNow;
        listed[0] = { ...app, source: `${app.source}-elsewhere` };
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(busy);
        assert.strictEqual((yield* Fiber.join(repair))._tag, "REPO_GONE");
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("Try again whose record can't be written fails with the write's failure", () =>
    Effect.gen(function* () {
      const { app } = yield* repositories;
      const layer = RepoSync.layer.pipe(
        Layer.provideMerge([
          gitLayer,
          untrusted,
          paused,
          Layer.succeed(SyncedRepos, { list: Effect.succeed([app]) }),
          unwritable,
        ]),
      );
      const failure = yield* Effect.gen(function* () {
        return yield* Effect.flip((yield* RepoSync).fetchNow(app));
      }).pipe(Effect.provide(layer));
      assert.deepInclude(failure, { _tag: "STATE_WRITE_FAILED", file: "sync.json" });
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("the background's check fails when a record can't be written, not when Git does", () =>
    Effect.gen(function* () {
      const { app, origin } = yield* repositories;
      yield* TestClock.adjust(SYNC_MS);
      /** The background's first check, run once by the test as the pace would. */
      const firstCheck = (store: Layer.Layer<SyncStore>) =>
        Effect.gen(function* () {
          const handed = yield* Deferred.make<Effect.Effect<unknown, CodedFailure>>();
          const poller = Layer.succeed(Poller, {
            every: (_gap, check) =>
              Deferred.succeed(handed, Effect.scoped(check)).pipe(Effect.as(Effect.scoped(check))),
          });
          const layer = RepoSync.layer.pipe(
            Layer.provideMerge([
              gitLayer,
              untrusted,
              poller,
              Layer.succeed(SyncedRepos, { list: Effect.succeed([app]) }),
              store,
            ]),
          );
          return yield* Effect.gen(function* () {
            yield* RepoSync;
            return yield* Effect.exit(yield* Deferred.await(handed));
          }).pipe(Effect.provide(layer));
        });
      const unwritten = yield* firstCheck(unwritable);
      assert.strictEqual(failureOf(unwritten)._tag, "STATE_WRITE_FAILED");
      yield* Effect.promise(() => rm(origin, { recursive: true, force: true }));
      const stored = { records: {} as SyncRecords };
      assert.isTrue((yield* firstCheck(storeOf(stored)))._tag === "Success");
      assert.strictEqual(stored.records.app?.failure?.code, "GIT_REPO_NOT_FOUND");
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("the background fetches a repository once it is due", () =>
    Effect.gen(function* () {
      const { app } = yield* repositories;
      const stored = { records: {} as SyncRecords };
      yield* TestClock.adjust(SYNC_MS);
      yield* Effect.gen(function* () {
        const sync = yield* RepoSync;
        // The first look runs at once; Git runs for real, so wait for its record.
        const fetched = yield* Stream.runHead(
          Stream.filter(sync.records, (records) => records.app !== undefined),
        );
        assert.strictEqual(Option.getOrThrow(fetched).app?.fetchedAt, SYNC_MS);
        assert.isNull(Option.getOrThrow(fetched).app?.failure);
      }).pipe(Effect.scoped, Effect.provide(syncOf([app], stored)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );
});

describe("Swapping a clone in", () => {
  it.effect("keeps the old clone and says where when it can't be put back", () =>
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "code-swap-"))),
        (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
      );
      const [dir, fresh, old] = ["app", "new", "old"].map((each) => join(root, each)) as [
        string,
        string,
        string,
      ];
      yield* Effect.promise(async () => {
        await mkdir(dir);
        await writeFile(join(dir, "mine"), "");
        await mkdir(fresh);
      });
      let moves = 0;
      // Once the old clone has moved aside, something else takes its place: both later moves fail.
      const move = Effect.fn(function* (from: string, to: string) {
        moves += 1;
        yield* Effect.tryPromise({
          try: () => rename(from, to),
          catch: (cause) => new Caught({ cause }),
        });
        if (moves === 1) {
          yield* Effect.tryPromise({
            try: () => mkdir(dir),
            catch: (cause) => new Caught({ cause }),
          });
          yield* Effect.tryPromise({
            try: () => writeFile(join(dir, "theirs"), ""),
            catch: (cause) => new Caught({ cause }),
          });
        }
      });
      const { cause: failure } = yield* Effect.flip(swap(dir, fresh, old, move));
      assert.isTrue(failure instanceof OldCloneStranded && failure.old === old);
      assert.isTrue(existsSync(join(old, "mine")));
    }).pipe(Effect.scoped),
  );
});

describe("A repository's first clone", () => {
  /** A repository of `origin` not cloned yet, listed as its owner lists it:
   * cloned once its clone's folder is there. */
  const uncloned = (origin: string, dir: string) => {
    const app: Synced = {
      id: "app",
      cloned: false,
      name: "App",
      source: origin,
      clone: join(dir, "c", "app"),
    };
    const repos = Layer.succeed(SyncedRepos, {
      list: Effect.sync(() => [{ ...app, cloned: existsSync(app.clone) }]),
    });
    return { app, repos };
  };

  it.effect("Try again on one never cloned clones it whole into its folder", () =>
    Effect.gen(function* () {
      const origin = yield* repo();
      const { app, repos } = uncloned(origin, yield* tempDir);
      const stored = { records: {} as SyncRecords };
      yield* Effect.gen(function* () {
        yield* (yield* RepoSync).fetchNow(app);
      }).pipe(
        Effect.provide(
          RepoSync.layer.pipe(
            Layer.provideMerge([gitLayer, untrusted, paused, repos, storeOf(stored)]),
          ),
        ),
      );
      assert.strictEqual((yield* sh(app.clone, "log", "-1", "--format=%s")).trim(), "first");
      assert.strictEqual(stored.records.app?.fetchedAt, 0);
      assert.isNull(stored.records.app?.failure);
      assert.strictEqual(stored.records.app?.files?.files._tag, "current");
      // Nothing of the clone's making is left beside it.
      assert.deepStrictEqual(yield* Effect.promise(() => readdir(dirname(app.clone))), ["app"]);
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("a clone that fails leaves no folder, keeps Git's words, and stays uncloned", () =>
    Effect.gen(function* () {
      const dir = yield* tempDir;
      const { app, repos } = uncloned(join(dir, "nowhere.git"), dir);
      const stored = { records: {} as SyncRecords };
      yield* Effect.gen(function* () {
        const failure = yield* Effect.flip((yield* RepoSync).fetchNow(app));
        assert.strictEqual(failure._tag, "GIT_REPO_NOT_FOUND");
      }).pipe(
        Effect.provide(
          RepoSync.layer.pipe(
            Layer.provideMerge([gitLayer, untrusted, paused, repos, storeOf(stored)]),
          ),
        ),
      );
      assert.isFalse(existsSync(app.clone));
      assert.strictEqual(stored.records.app?.failure?.code, "GIT_REPO_NOT_FOUND");
      assert.include(stored.records.app?.failure?.output, "does not exist");
      assert.deepStrictEqual(yield* Effect.promise(() => readdir(dirname(app.clone))), []);
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );

  it.effect("the background starts a clone that was asked for and never ran", () =>
    Effect.gen(function* () {
      const origin = yield* repo();
      const { app, repos } = uncloned(origin, yield* tempDir);
      const stored = { records: {} as SyncRecords };
      yield* Effect.gen(function* () {
        const sync = yield* RepoSync;
        yield* Stream.runHead(Stream.filter(sync.records, (records) => records.app !== undefined));
      }).pipe(
        Effect.provide(
          RepoSync.layer.pipe(
            Layer.provideMerge([gitLayer, untrusted, pace, repos, storeOf(stored)]),
          ),
        ),
      );
      assert.strictEqual(stored.records.app?.fetchedAt, 0);
      assert.isNull(stored.records.app?.failure);
      assert.strictEqual(stored.records.app?.files?.files._tag, "current");
      assert.isTrue(existsSync(join(app.clone, ".git")));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
  );
});

describe("Clone progress", () => {
  it("reads Git's own progress lines, a remote's too, and nothing else", () => {
    assert.deepStrictEqual(
      cloneProgress("Receiving objects:  45% (450/1000), 1.20 MiB | 2.00 MiB/s"),
      Option.some({ stage: "Receiving objects", completed: 450, total: 1000 }),
    );
    assert.deepStrictEqual(
      cloneProgress("remote: Compressing objects: 100% (12/12), done."),
      Option.some({ stage: "Compressing objects", completed: 12, total: 12 }),
    );
    assert.deepStrictEqual(
      cloneProgress("Resolving deltas:   0% (0/317)"),
      Option.some({ stage: "Resolving deltas", completed: 0, total: 317 }),
    );
    assert.isTrue(Option.isNone(cloneProgress("Cloning into 'new'...")));
    assert.isTrue(Option.isNone(cloneProgress("remote: Enumerating objects: 5, done.")));
  });
});

describe("Sync's rules", () => {
  it("a repository never cloned and never tried is due at once, ahead of the pace", () => {
    const fresh: Synced = { id: "new", cloned: false, name: "New", source: "", clone: "" };
    const old: Synced = { id: "old", cloned: true, name: "Old", source: "", clone: "" };
    const records: SyncRecords = { old: { fetchedAt: 5, failure: null } };
    assert.deepStrictEqual(
      Option.map(dueRepo([old, fresh], records, 5, 6), (each) => each.id),
      Option.some("new"),
    );
    // Once it has failed, it waits out its backoff like any other.
    const failing: SyncRecords = {
      ...records,
      new: {
        fetchedAt: null,
        failure: { code: "GIT_NETWORK", output: "x", at: 5, attempts: 1, retryAt: 99 },
      },
    };
    assert.isTrue(Option.isNone(dueRepo([old, fresh], failing, 5, 6)));
  });

  it("keeps a refusal of Clone again as the repository's failure, in its own words", () => {
    const refused = afterSync(
      { fetchedAt: 7, failure: null },
      Option.some(
        new RepositoryInUse({ repository: "App", worktrees: ["/t/a"], threads: [], branches: [] }),
      ),
      10,
      0,
    );
    assert.strictEqual(refused.fetchedAt, 7);
    assert.strictEqual(refused.failure?.code, "REPOSITORY_IN_USE");
    assert.include(refused.failure?.output, "App's clone holds threads' work");
  });

  const named = (name: string): Synced => ({
    id: name,
    cloned: true,
    name,
    source: "",
    clone: "",
  });
  const now = 10 * SYNC_MS;

  it("fetches the stalest repository once it is due, and none before", () => {
    const records: SyncRecords = {
      a: { fetchedAt: now - SYNC_MS, failure: null },
      b: { fetchedAt: now - 2 * SYNC_MS, failure: null },
      c: { fetchedAt: now - 1, failure: null },
    };
    assert.deepStrictEqual(
      Option.map(
        dueRepo([named("a"), named("b"), named("c")], records, null, now),
        (each) => each.name,
      ),
      Option.some("b"),
    );
    assert.isTrue(Option.isNone(dueRepo([named("c")], records, null, now)));
  });

  it("spaces background fetches over all repositories", () => {
    const repos = [named("a"), named("b")];
    assert.isTrue(Option.isNone(dueRepo(repos, {}, now - SYNC_MS / 2 + 1, now)));
    assert.isTrue(Option.isSome(dueRepo(repos, {}, now - SYNC_MS / 2, now)));
  });

  it("leaves a failing repository alone until its retry", () => {
    const failing: SyncRecords = {
      a: {
        fetchedAt: null,
        failure: { code: "GIT_NETWORK", output: "x", at: 0, attempts: 1, retryAt: now + 1 },
      },
    };
    assert.isTrue(Option.isNone(dueRepo([named("a")], failing, null, now)));
    assert.isTrue(Option.isSome(dueRepo([named("a")], failing, null, now + 1)));
  });

  it("backs off from five minutes, doubling with jitter, up to six hours", () => {
    assert.deepStrictEqual(
      [1, 2].map((n) => syncBackoff(n, 0)),
      [150_000, 300_000],
    );
    assert.strictEqual(syncBackoff(30, 1), 6 * 60 * 60_000);
    const failed = afterSync(
      undefined,
      Option.some(new GitRepoNotFound({ command: "git fetch", output: "no" })),
      now,
      0,
    );
    assert.deepStrictEqual(afterSync(failed, Option.none(), now + 1, 0), {
      fetchedAt: now + 1,
      failure: null,
    });
  });
});

it.effect(
  "background sync runs unseen, counts unchanged refs, and resets on changed refs or use",
  () =>
    Effect.gen(function* () {
      const { app, origin } = yield* repositories;
      const stored = {
        records: { app: { fetchedAt: 0, failure: null, unchanged: 0 } } as SyncRecords,
      };
      // A hidden-quark boundary hands through only explicitly unseen checks.
      // Matter tests the real poller’s hidden state and failure backoff.
      const handed = yield* Deferred.make<Effect.Effect<unknown, CodedFailure>>();
      const hidden = Layer.succeed(Poller, {
        every: (_gap, check, _tell, unseen) =>
          Deferred.succeed(handed, unseen ? Effect.scoped(check) : Effect.void).pipe(
            Effect.as(Effect.scoped(check)),
          ),
      });
      yield* Effect.gen(function* () {
        const sync = yield* RepoSync;
        const tick = yield* Deferred.await(handed);
        yield* TestClock.adjust(SYNC_MS);
        yield* tick;
        assert.strictEqual(stored.records.app?.unchanged, 1);
        yield* TestClock.adjust(intervalOf(stored.records.app));
        yield* tick;
        assert.strictEqual(stored.records.app?.unchanged, 2);
        yield* write(origin, { "README.md": "new remote contents\n" });
        yield* sh(origin, "add", "README.md");
        yield* sh(origin, "commit", "--quiet", "-m", "changed");
        yield* TestClock.adjust(intervalOf(stored.records.app));
        yield* tick;
        assert.strictEqual(stored.records.app?.unchanged, 0);
        yield* TestClock.adjust(SYNC_MS);
        yield* tick;
        assert.strictEqual(stored.records.app?.unchanged, 1);
        yield* sync.used(app.id);
        assert.strictEqual(stored.records.app?.unchanged, 0);
        yield* sync.used("removed");
        assert.isUndefined(stored.records.removed);
      }).pipe(Effect.provide(syncOf([app], stored, hidden)));
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
);

it.effect("a thread's reused fresh fetch still resets its quiet interval", () =>
  Effect.gen(function* () {
    const { app, origin } = yield* repositories;
    const stored = {
      records: { app: { fetchedAt: 0, failure: null, unchanged: 3 } } as SyncRecords,
    };
    yield* sh(origin, "commit", "--quiet", "--allow-empty", "-m", "later");
    yield* Effect.gen(function* () {
      yield* (yield* RepoSync).recent(app);
      assert.strictEqual(stored.records.app?.unchanged, 0);
      assert.notStrictEqual(
        (yield* sh(app.clone, "rev-parse", "origin/main")).trim(),
        (yield* sh(origin, "rev-parse", "HEAD")).trim(),
      );
    }).pipe(Effect.provide(syncOf([app], stored, paused)));
  }).pipe(Effect.scoped, Effect.provide(gitLayer)),
);

it.effect(
  "a waited fetch asked while ten first clones queue runs next; the running clone is never cut; the background takes what is left",
  () =>
    Effect.gen(function* () {
      const { app } = yield* repositories;
      const quiet: Synced = { ...(yield* repositories).app, id: "quiet", name: "quiet" };
      const folder = yield* tempDir;
      const queued: Synced[] = yield* Effect.forEach(
        Array.from({ length: 12 }, (_, at) => `clone-${at}`),
        (id) =>
          Effect.map(repo(), (source) => ({
            id,
            name: id,
            source,
            clone: join(folder, id),
            cloned: false,
          })),
      );
      yield* TestClock.adjust(SYNC_MS);
      // app was fetched just now, quiet half an hour ago: only quiet is due.
      const stored = {
        records: {
          app: { fetchedAt: SYNC_MS, failure: null },
          quiet: { fetchedAt: 0, failure: null },
        } as SyncRecords,
      };
      /** Each clone and fetch as Git starts it; the first clone held until `release`. */
      const ran: string[] = [];
      const release = yield* Deferred.make<void>();
      const holding = yield* Deferred.make<void>();
      const real = yield* Git;
      const named = new Map(queued.map((each) => [each.source, each.id]));
      const runner = Layer.succeed(Git, {
        ...real,
        run: (args, call) => {
          if (args[0] === "fetch") ran.push(`fetch ${call.repository}`);
          if (args[0] !== "clone") return real.run(args, call);
          const id = named.get(args.at(-2) ?? "");
          ran.push(`clone ${id}`);
          return id === "clone-0"
            ? Deferred.succeed(holding, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(real.run(args, call)),
              )
            : real.run(args, call);
        },
      });
      const handed = yield* Deferred.make<Effect.Effect<unknown, CodedFailure>>();
      const background = Layer.succeed(Poller, {
        every: (_gap, check) =>
          Deferred.succeed(handed, Effect.scoped(check)).pipe(Effect.as(Effect.scoped(check))),
      });
      yield* Effect.gen(function* () {
        const sync = yield* RepoSync;
        const tick = yield* Deferred.await(handed);
        const lined = (count: number) =>
          sync.waiting.pipe(
            Stream.filter((turns) => turns.length === count),
            Stream.runHead,
          );
        // One running, ten waiting, the background's turn, and one asked after it.
        const [first, ...rest] = queued;
        const last = rest.pop();
        if (first === undefined || last === undefined) return;
        const clones = [yield* Effect.forkChild(sync.fetchLater(first))];
        yield* Deferred.await(holding);
        for (const each of rest) {
          clones.push(yield* Effect.forkChild(sync.fetchLater(each)));
          yield* lined(clones.length - 1);
        }
        const checked = yield* Effect.forkChild(tick);
        yield* lined(rest.length + 1);
        clones.push(yield* Effect.forkChild(sync.fetchLater(last)));
        yield* lined(rest.length + 2);
        const fetched = yield* Effect.forkChild(sync.fetchNow(app));
        assert.deepStrictEqual(Option.getOrThrow(yield* lined(rest.length + 3)), [
          "app",
          ...rest.map((each) => each.id),
          null,
          last.id,
        ]);
        assert.deepStrictEqual(ran, ["clone clone-0"]);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(fetched);
        yield* Effect.forEach(clones, Fiber.join);
        yield* Fiber.join(checked);
      }).pipe(Effect.provide(syncOf([app, quiet, ...queued], stored, background, runner)));
      // The background left clone-11, whose turn was asked, to that turn.
      assert.deepStrictEqual(ran, [
        "clone clone-0",
        "fetch app",
        ...queued.slice(1, 11).map((each) => `clone ${each.id}`),
        "fetch quiet",
        "clone clone-11",
      ]);
      assert.isTrue(existsSync(join(folder, "clone-0", ".git")));
      assert.strictEqual(stored.records["clone-0"]?.failure, null);
    }).pipe(Effect.scoped, Effect.provide(gitLayer)),
);
