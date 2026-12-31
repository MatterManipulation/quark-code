// Git's tidying of a clone: never behind a command somebody waits for, and
// done by Code once a day, beside the clone's other work.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { rename } from "node:fs/promises";
import { assert, describe, it } from "@effect/vitest";
import { Poller } from "@matter/sdk/backend";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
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

/** Git as it is, but for `gc`, which `instead` answers. */
const gitWith = (instead: (repository: string | null) => ReturnType<Git["Service"]["run"]>) =>
  Layer.effect(
    Git,
    Effect.map(Git, (real) =>
      Git.of({
        ...real,
        run: (args, call) =>
          args.includes("gc") ? instead(call.repository) : real.run(args, call),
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
      const identity = ["-c", "user.name=T", "-c", "user.email=t@example.invalid"];
      yield* git.run([...identity, "commit", "--quiet", "--allow-empty", "-m", "mine"], {
        ...call,
        kind: "commit",
        asPerson: true,
      });
      assert.isAtLeast(yield* looseIn(app.clone), before, "after a commit");
      yield* sh(origin, "commit", "--quiet", "--allow-empty", "-m", "theirs");
      yield* git.run(["fetch", "--quiet", "origin"], { ...call, kind: "fetch" });
      assert.isAtLeast(yield* looseIn(app.clone), before, "after a fetch");
      yield* git.run([...identity, "merge", "--quiet", "-m", "both", "origin/main"], {
        ...call,
        kind: "commit",
        asPerson: true,
      });
      assert.isAtLeast(yield* looseIn(app.clone), before, "after a merge");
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

  it.effect("each clone once a day, whatever became of another's", () =>
    Effect.gen(function* () {
      const { app } = yield* pastThreshold;
      const asked: (string | null)[] = [];
      const git = gitWith((repository) => {
        asked.push(repository);
        return repository === "app"
          ? Effect.fail(new GitFailed({ command: "git gc", output: "no space", exitCode: 128 }))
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

  it.effect("a fetch goes on beside it; work that moves the clone away ends it first", () =>
    Effect.gen(function* () {
      const { app } = yield* pastThreshold;
      const started = yield* Deferred.make<void>();
      let under = false;
      const git = gitWith(() =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            under = true;
          }),
          () => Effect.andThen(Deferred.succeed(started, undefined), Effect.never),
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
        const looking = yield* Effect.forkChild(look);
        yield* Deferred.await(started);
        yield* sync.fetchNow(app);
        assert.isTrue(under, "the fetch waited for no tidying");
        const moved = `${app.clone}-going`;
        yield* sync.inLane(app.id)(
          Effect.promise(() => {
            assert.isFalse(under, "still tidying as the clone goes");
            return rename(app.clone, moved);
          }),
        );
        yield* Fiber.join(looking);
        assert.isTrue(existsSync(moved));
        yield* Effect.promise(() => rename(moved, app.clone));
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(trustedGitLayer)),
  );
});
