// Git's tidying of a clone: never behind a command somebody waits for, and
// done by Code once a day, beside the clone's other work.
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Poller } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { GitFailed } from "../../../src/domain/git/failures.ts";
import { Git } from "../../../src/domain/git/git.ts";
import { RepoSync, type Synced, SyncedRepos, SyncStore } from "../../../src/domain/sync/sync.ts";
import { clone, repo, sh, trustedGitLayer, untrusted, write } from "../testing.ts";

/** Files whose blobs land in `objects/17`, the one folder Git counts to
 * guess how many loose objects there are. */
const counted = Object.fromEntries(
  Array.from({ length: 5_000 }, (_, n) => `${n}\n`)
    .filter((text) =>
      createHash("sha1").update(`blob ${text.length}\0${text}`).digest("hex").startsWith("17"),
    )
    .map((text, n) => [`seventeen/${n}`, text]),
);

/** Code's clone of a repository of one commit, past the count at which Git
 * tidies: a low one, so the test needn't write 6,700 objects. */
const pastThreshold = Effect.gen(function* () {
  const origin = yield* repo();
  const path = yield* clone(origin);
  yield* sh(path, "config", "gc.auto", "1");
  // What every Git before 2.54 does.
  yield* sh(path, "config", "maintenance.strategy", "gc");
  yield* write(path, counted);
  yield* sh(path, "-c", "gc.auto=0", "add", "--all");
  yield* sh(path, "-c", "maintenance.auto=false", "commit", "--quiet", "-m", "many");
  const app: Synced = { id: "app", cloned: true, name: "app", source: origin, clone: path };
  return { origin, app };
});

const looseIn = (path: string) =>
  Effect.map(sh(path, "count-objects"), (said) => Number.parseInt(said, 10));

/** Packs in a clone: Git's tidying adds one whichever way it goes. */
const packsIn = (path: string) =>
  Effect.map(sh(path, "count-objects", "-v"), (said) => Number(/^packs: (\d+)/m.exec(said)?.[1]));

const configured = (path: string, settings: Readonly<Record<string, string>>) =>
  Effect.forEach(Object.entries(settings), ([key, value]) => sh(path, "config", key, value));

const IDENTITY = ["-c", "user.name=T", "-c", "user.email=t@example.invalid"];
const personCommits = (app: Synced) =>
  Effect.flatMap(Git, (git) =>
    git.run([...IDENTITY, "commit", "--quiet", "--allow-empty", "-m", "mine"], {
      cwd: app.clone,
      repository: app.id,
      kind: "commit",
      asPerson: true,
    }),
  );

/** RepoSync over `clones`, its tidying look handed to the test (the second
 * pace it sets), and nothing for its fetches to do. */
const tidying = Effect.fn(function* (clones: readonly Synced[], git: Layer.Layer<Git>) {
  const looks: Effect.Effect<unknown, unknown>[] = [];
  const poller = Layer.succeed(Poller, {
    every: (_gap, check) =>
      Effect.sync(() => {
        looks.push(Effect.scoped(check));
        return Effect.scoped(check);
      }),
  });
  const layer = RepoSync.layer.pipe(
    Layer.provideMerge([
      git,
      untrusted,
      poller,
      Layer.succeed(SyncedRepos, { list: Effect.succeed(clones), clones: Effect.succeed(clones) }),
      Layer.succeed(SyncStore, {
        get: Effect.succeed({}),
        changes: Stream.succeed({}),
        record: () => Effect.void,
      }),
    ]),
  );
  const look = Effect.suspend(() => looks[1] ?? Effect.die(new Error("Nothing looks to tidy")));
  return { layer, look };
});

/** Git as it is, but for its tidying, which `instead` answers. */
const gitWith = (instead: (repository: string | null) => ReturnType<Git["Service"]["run"]>) =>
  Layer.effect(
    Git,
    Effect.map(Git, (real) =>
      Git.of({
        ...real,
        run: (args, call) =>
          args.includes("maintenance") ? instead(call.repository) : real.run(args, call),
      }),
    ),
  ).pipe(Layer.provide(trustedGitLayer));

const done = Effect.succeed({ code: 0, stdout: new Uint8Array(), stderr: new Uint8Array() });

describe("Git's tidying", () => {
  it.effect("a commit, a fetch and a merge of a clone past its threshold leave it as it is", () =>
    Effect.gen(function* () {
      const { app, origin } = yield* pastThreshold;
      const git = yield* Git;
      const call = { cwd: app.clone, repository: app.id };
      const before = yield* looseIn(app.clone);
      yield* personCommits(app);
      assert.isAtLeast(yield* looseIn(app.clone), before, "after a commit");
      yield* sh(origin, "commit", "--quiet", "--allow-empty", "-m", "theirs");
      yield* git.run(["fetch", "--quiet", "origin"], { ...call, kind: "fetch" });
      assert.isAtLeast(yield* looseIn(app.clone), before, "after a fetch");
      yield* git.run([...IDENTITY, "merge", "--quiet", "-m", "both", "origin/main"], {
        ...call,
        kind: "commit",
        asPerson: true,
      });
      assert.isAtLeast(yield* looseIn(app.clone), before, "after a merge");
    }).pipe(Effect.scoped, Effect.provide(trustedGitLayer)),
  );

  it.effect("a commit runs none of the tasks the person turned on, in any version of Git", () =>
    Effect.gen(function* () {
      const { app } = yield* pastThreshold;
      // A task that `gc.auto` has no say in, as every one of Git 2.54's.
      yield* configured(app.clone, {
        "maintenance.loose-objects.enabled": "true",
        "maintenance.loose-objects.auto": "1",
      });
      const before = yield* packsIn(app.clone);
      yield* personCommits(app);
      assert.strictEqual(yield* packsIn(app.clone), before);
    }).pipe(Effect.scoped, Effect.provide(trustedGitLayer)),
  );

  it.effect("a commit isn't held by a hook that asks Git to tidy if due", () =>
    Effect.gen(function* () {
      const { app } = yield* pastThreshold;
      const hook = join(app.clone, ".git", "hooks", "post-commit");
      yield* Effect.sync(() => {
        mkdirSync(dirname(hook), { recursive: true });
        writeFileSync(hook, "#!/bin/sh\ngit gc --auto --quiet\n: > hook-ran\n");
        chmodSync(hook, 0o755);
      });
      const before = yield* packsIn(app.clone);
      yield* personCommits(app);
      assert.isTrue(existsSync(join(app.clone, "hook-ran")));
      assert.strictEqual(yield* packsIn(app.clone), before);
    }).pipe(Effect.scoped, Effect.provide(trustedGitLayer)),
  );

  it.effect("Code tidies a clone that is due, once Code has run a while", () =>
    Effect.gen(function* () {
      const { app } = yield* pastThreshold;
      const { layer, look } = yield* tidying([app], trustedGitLayer);
      yield* Effect.gen(function* () {
        yield* RepoSync;
        yield* look;
        assert.isAbove(yield* looseIn(app.clone), 0, "nothing as Code starts");
        yield* TestClock.adjust("10 minutes");
        yield* look;
        assert.strictEqual(yield* looseIn(app.clone), 0);
      }).pipe(Effect.provide(layer));
      yield* sh(app.clone, "fsck", "--strict");
    }).pipe(Effect.scoped, Effect.provide(trustedGitLayer)),
  );

  it.effect("by the person's own choice of tasks, and not at all where they said so", () =>
    Effect.gen(function* () {
      const { app } = yield* pastThreshold;
      yield* configured(app.clone, {
        "gc.auto": "0",
        "maintenance.loose-objects.enabled": "true",
        "maintenance.loose-objects.auto": "1",
        "maintenance.auto": "false",
      });
      const before = yield* packsIn(app.clone);
      const { layer, look } = yield* tidying([app], trustedGitLayer);
      yield* Effect.gen(function* () {
        yield* RepoSync;
        yield* TestClock.adjust("10 minutes");
        yield* look;
        assert.strictEqual(yield* packsIn(app.clone), before, "they said no");
        yield* sh(app.clone, "config", "maintenance.auto", "true");
        yield* TestClock.adjust("1 day");
        yield* look;
        assert.strictEqual(yield* packsIn(app.clone), before + 1);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(trustedGitLayer)),
  );

  // `gc`, as before Git 2.54, and the tasks 2.54 runs in its place.
  for (const [by, settings] of [
    ["gc", {}],
    [
      "tasks",
      {
        "maintenance.gc.enabled": "false",
        "maintenance.loose-objects.enabled": "true",
        "maintenance.loose-objects.auto": "1",
        "maintenance.pack-refs.enabled": "true",
        "maintenance.reflog-expire.enabled": "true",
        "maintenance.reflog-expire.auto": "-1",
      },
    ],
  ] as const)
    it.effect(`refs and reflogs stay as they are, by ${by}`, () =>
      Effect.gen(function* () {
        const { app } = yield* pastThreshold;
        yield* configured(app.clone, settings);
        const head = (yield* sh(app.clone, "rev-parse", "HEAD")).trim();
        const tree = (yield* sh(app.clone, "rev-parse", "HEAD^{tree}")).trim();
        const gone = (yield* sh(app.clone, "commit-tree", tree, "-m", "gone")).trim();
        // Enough of them that Git finds packing worthwhile.
        for (let n = 0; n < 40; n += 1)
          yield* sh(app.clone, "update-ref", `refs/code/x/${n}`, head);
        // Past the 90 days Git keeps an entry, and past the 30 for one whose commit no ref holds.
        const daysAgo = (days: number) => Math.floor(Date.now() / 1000) - days * 86_400;
        const entry = (id: string, days: number) =>
          `${"0".repeat(40)} ${id} T <t@example.invalid> ${daysAgo(days)} +0000\told\n`;
        const reflog = join(app.clone, ".git", "logs", "HEAD");
        const written = new Date(daysAgo(40) * 1_000);
        yield* Effect.sync(() => {
          writeFileSync(reflog, entry(head, 100) + entry(gone, 40));
          utimesSync(reflog, written, written);
        });
        const before = yield* packsIn(app.clone);
        const { layer, look } = yield* tidying([app], trustedGitLayer);
        yield* Effect.gen(function* () {
          yield* RepoSync;
          yield* TestClock.adjust("10 minutes");
          yield* look;
        }).pipe(Effect.provide(layer));
        assert.isAbove(yield* packsIn(app.clone), before, "tidied");
        assert.isTrue(existsSync(join(app.clone, ".git", "refs", "code", "x", "7")), "loose refs");
        const kept = (yield* sh(app.clone, "reflog", "show", "--format=%H", "HEAD")).trim();
        assert.sameMembers(kept.split("\n"), [head, gone]);
        // Not written again as it was either: that takes its lock.
        assert.strictEqual(statSync(reflog).mtimeMs, written.getTime());
      }).pipe(Effect.scoped, Effect.provide(trustedGitLayer)),
    );

  it.effect("packing takes one of the person's cores", () =>
    Effect.gen(function* () {
      const { app } = yield* pastThreshold;
      const threads: string[] = [];
      const git = Layer.effect(
        Git,
        Effect.map(Git, (real) =>
          Git.of({
            ...real,
            run: (args, call) => {
              const at = args.indexOf("maintenance");
              if (at === -1) return real.run(args, call);
              // What Git itself makes of the settings ahead of it.
              const read = sh(app.clone, ...args.slice(0, at), "config", "--get", "pack.threads");
              return Effect.andThen(
                Effect.map(read, (said) => threads.push(said.trim())),
                done,
              );
            },
          }),
        ),
      ).pipe(Layer.provide(trustedGitLayer));
      const { layer, look } = yield* tidying([app], git);
      yield* sh(app.clone, "config", "pack.threads", "8");
      yield* Effect.gen(function* () {
        yield* RepoSync;
        yield* TestClock.adjust("10 minutes");
        yield* look;
      }).pipe(Effect.provide(layer));
      assert.deepStrictEqual(threads, ["1"]);
    }).pipe(Effect.scoped, Effect.provide(trustedGitLayer)),
  );

  const LEFT = [
    "gc.pid.lock",
    "objects/maintenance.lock",
    "objects/info/commit-graph.lock",
    "objects/info/commit-graphs/commit-graph-chain.lock",
    "objects/pack/multi-pack-index.lock",
  ];
  const lockAged = (clone: string, lock: string, hours: number) =>
    Effect.sync(() => {
      const path = join(clone, ".git", lock);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "");
      const at = new Date(Date.now() - hours * 3_600_000);
      utimesSync(path, at, at);
      return path;
    });

  for (const lock of LEFT)
    it.effect(`a ${lock} a kill left stops tidying for half a day, not for good`, () =>
      Effect.gen(function* () {
        const { app } = yield* pastThreshold;
        yield* TestClock.setTime(Date.now());
        const path = yield* lockAged(app.clone, lock, 11);
        const { layer, look } = yield* tidying([app], trustedGitLayer);
        yield* Effect.gen(function* () {
          yield* RepoSync;
          yield* TestClock.adjust("10 minutes");
          yield* look;
          assert.isTrue(existsSync(path), "whoever holds it may still run");
          yield* TestClock.adjust("1 day");
          yield* look;
          assert.isFalse(existsSync(path));
          assert.strictEqual(yield* looseIn(app.clone), 0);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped, Effect.provide(trustedGitLayer)),
    );

  it.effect("no other lock goes, however old, nor what isn't a plain file", () =>
    Effect.gen(function* () {
      const { app } = yield* pastThreshold;
      yield* TestClock.setTime(Date.now());
      const kept = yield* Effect.forEach(
        ["HEAD.lock", "index.lock", "packed-refs.lock", "refs/heads/main.lock", "shallow.lock"],
        (lock) => lockAged(app.clone, lock, 1_000),
      );
      const target = yield* lockAged(app.clone, "theirs", 1_000);
      const link = join(app.clone, ".git", "gc.pid.lock");
      if (process.platform !== "win32") yield* Effect.sync(() => symlinkSync(target, link));
      const { layer, look } = yield* tidying([app], trustedGitLayer);
      yield* Effect.gen(function* () {
        yield* RepoSync;
        // The clock is past a new link's 12 hours too.
        yield* TestClock.adjust("1 day");
        yield* look;
      }).pipe(Effect.provide(layer));
      for (const path of [...kept, target]) assert.isTrue(existsSync(path), path);
      if (process.platform !== "win32") assert.isTrue(existsSync(link));
    }).pipe(Effect.scoped, Effect.provide(trustedGitLayer)),
  );

  it.effect.skipIf(process.platform === "win32")(
    "a lock outside the clone stays, though a folder in it links there",
    () =>
      Effect.gen(function* () {
        const { app } = yield* pastThreshold;
        yield* TestClock.setTime(Date.now());
        const outside = `${app.clone}-outside`;
        const theirs = yield* lockAged(outside, "commit-graph.lock", 1_000);
        const info = join(app.clone, ".git/objects/info");
        yield* Effect.promise(async () => {
          await rename(info, `${info}-away`).catch(() => undefined);
          symlinkSync(dirname(theirs), info);
        });
        const { layer, look } = yield* tidying([app], trustedGitLayer);
        yield* Effect.gen(function* () {
          yield* RepoSync;
          yield* TestClock.adjust("10 minutes");
          yield* look;
        }).pipe(Effect.provide(layer));
        assert.isTrue(existsSync(theirs));
      }).pipe(Effect.scoped, Effect.provide(trustedGitLayer)),
  );

  it.effect("a clone that isn't there yet is asked about as soon as it is", () =>
    Effect.gen(function* () {
      const { app } = yield* pastThreshold;
      const away = `${app.clone}-away`;
      yield* Effect.promise(() => rename(app.clone, away));
      const { layer, look } = yield* tidying([app], trustedGitLayer);
      yield* Effect.gen(function* () {
        yield* RepoSync;
        yield* TestClock.adjust("10 minutes");
        yield* look;
        yield* Effect.promise(() => rename(away, app.clone));
        yield* TestClock.adjust("10 minutes");
        yield* look;
        assert.strictEqual(yield* looseIn(app.clone), 0);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(trustedGitLayer)),
  );

  it.effect("each clone once a day, whatever became of another's", () =>
    Effect.gen(function* () {
      const { app } = yield* pastThreshold;
      const asked: (string | null)[] = [];
      const git = gitWith((repository) => {
        asked.push(repository);
        return repository === "app"
          ? Effect.fail(
              new GitFailed({ command: "git maintenance", output: "no space", exitCode: 128 }),
            )
          : done;
      });
      const { layer, look } = yield* tidying([app, { ...app, id: "web" }], git);
      yield* Effect.gen(function* () {
        const sync = yield* RepoSync;
        yield* TestClock.adjust("10 minutes");
        yield* look;
        assert.deepStrictEqual(asked, ["app", "web"]);
        yield* sync.fetchNow(app);
        yield* TestClock.adjust("23 hours");
        yield* look;
        assert.lengthOf(asked, 2);
        yield* TestClock.adjust("1 hour");
        yield* look;
        assert.deepStrictEqual(asked, ["app", "web", "app", "web"]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(trustedGitLayer)),
  );

  it.effect("a fetch goes on beside it; Remove and Clone again end it first", () =>
    Effect.gen(function* () {
      const origin = yield* repo();
      const path = yield* clone(origin);
      const app: Synced = { id: "app", cloned: true, name: "app", source: origin, clone: path };
      const started = yield* Queue.unbounded<void>();
      let under = false;
      const git = gitWith(() =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            under = true;
          }),
          () => Effect.andThen(Queue.offer(started, undefined), Effect.never),
          () =>
            Effect.sync(() => {
              under = false;
            }),
        ),
      );
      const { layer, look } = yield* tidying([app], git);
      yield* Effect.gen(function* () {
        const sync = yield* RepoSync;
        yield* TestClock.adjust("10 minutes");
        const first = yield* Effect.forkChild(look);
        yield* Queue.take(started);
        yield* sync.fetchNow(app);
        assert.isTrue(under, "the fetch waited for no tidying");
        yield* sync.inLane(app.id)(
          Effect.sync(() => assert.isFalse(under, "still tidying as the clone goes")),
        );
        yield* Fiber.join(first);
        yield* TestClock.adjust("1 day");
        const second = yield* Effect.forkChild(look);
        yield* Queue.take(started);
        yield* sync.cloneAgain(app, () =>
          Effect.sync(() => assert.isFalse(under, "still tidying as the clone is replaced")),
        );
        yield* Fiber.join(second);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(trustedGitLayer)),
  );
});
