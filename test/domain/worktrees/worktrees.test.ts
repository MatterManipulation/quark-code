import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { StateWriteFailed } from "@matter/sdk";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { GitTimeout } from "../../../src/domain/git/failures.ts";
import { Git } from "../../../src/domain/git/git.ts";
import { RepoSync, type Synced, SyncedRepos, SyncStore } from "../../../src/domain/sync/sync.ts";
import { PORTS, type Worktree } from "../../../src/domain/thread.ts";
import { SUBMODULES_THERE } from "../../../src/domain/worktrees/commands.ts";
import {
  type BranchOn,
  type Claim,
  type SetupEvent,
  statusCounts,
  Worktrees,
} from "../../../src/domain/worktrees/worktrees.ts";
import {
  clone,
  failureOf,
  gitLayer,
  gitOver,
  paused,
  repo,
  sh,
  tempDir,
  trustedGitLayer,
  trusted as trustedLayer,
  trustOf,
  untrusted,
  write,
} from "../testing.ts";

/** The repositories a test made, as Code's list of them answers. */
class Made extends Context.Service<Made, Ref.Ref<readonly Synced[]>>()("test/Made") {}

/** The worktrees a test's owner keeps, as Code keeps them while they are there. */
class Kept extends Context.Service<Kept, Ref.Ref<readonly Worktree[]>>()("test/Kept") {}

/** How a worktree's owner writes it down: the ports its kept ones hold. */
const claim = Effect.map(
  Kept,
  (kept): Claim<never> => ({
    heldPorts: Effect.map(Ref.get(kept), (all) => new Set(all.map((each) => each.port))),
    keep: (worktree) => Ref.update(kept, (all) => [...all, worktree]),
  }),
);

/** Synced sync over the repositories a test made, its records in memory
 * and its background paused, as while no window shows. */
const syncLayer = RepoSync.layer.pipe(
  Layer.provide([
    Layer.effect(
      SyncedRepos,
      Effect.gen(function* () {
        const made = yield* Made;
        return SyncedRepos.of({ list: Ref.get(made) });
      }),
    ),
    Layer.succeed(SyncStore, {
      get: Effect.succeed({}),
      record: () => Effect.void,
      changes: Stream.succeed({}),
    }),
    paused,
  ]),
);

const layerWith = (
  trusted: boolean,
  runner: typeof gitLayer = trusted ? trustedGitLayer : gitLayer,
) =>
  Worktrees.layer.pipe(
    Layer.provideMerge(syncLayer),
    Layer.provideMerge(Layer.effect(Made, Ref.make<readonly Synced[]>([]))),
    Layer.provideMerge(Layer.effect(Kept, Ref.make<readonly Worktree[]>([]))),
    Layer.provideMerge(trusted ? trustedLayer : untrusted),
    Layer.provideMerge(runner),
  );

/** The person trusts the repository's commands, and no setting of its clone's
 * own: what Code's own steps write must not need their yes. */
const commandsOnly = trustOf(() => Effect.succeed(true));
const commandsOnlyLayer = Worktrees.layer.pipe(
  Layer.provideMerge(syncLayer),
  Layer.provideMerge(Layer.effect(Made, Ref.make<readonly Synced[]>([]))),
  Layer.provideMerge(Layer.effect(Kept, Ref.make<readonly Worktree[]>([]))),
  Layer.provideMerge(commandsOnly),
  Layer.provideMerge(gitOver(commandsOnly)),
);

/** A variable as the repository's commands read it: they run in cmd.exe on Windows. */
const v = (name: string) => (process.platform === "win32" ? `%${name}%` : `"$${name}"`);

const SETUP = {
  setup: `echo ${v("PORT")} > port.txt`,
  teardown: `echo torn > ${v("CODE_WORKTREE")}/../torn-down`,
};

/** A clone of a repository whose default branch has `files`, and a thread folder. */
const fixture = (files: Readonly<Record<string, string>> = {}) =>
  Effect.gen(function* () {
    const origin = yield* repo({
      "README.md": "hello\n",
      ".gitignore": ".env\nnode_modules/\n",
      ".worktreeinclude": ".env\n",
      ...files,
    });
    const at = yield* clone(origin);
    yield* write(at, { ".env": "SECRET=1\n" });
    const folder = yield* tempDir;
    const repository: Synced = {
      id: "app",
      cloned: true,
      name: "app",
      source: origin,
      clone: at,
    };
    yield* Ref.update(yield* Made, (made) => [...made, repository]);
    return { origin, repository, folder };
  });

const create = (
  folder: string,
  repository: Synced,
  branch = "code/fix-login",
  start: string | null = null,
) =>
  Effect.gen(function* () {
    const worktrees = yield* Worktrees;
    const events = yield* Stream.runCollect(
      worktrees.create({
        path: join(folder, "app"),
        repository,
        branch: Effect.succeed(branch),
        start,
        ...(yield* claim),
      }),
    );
    const made = events.find((event) => event.kind === "made");
    if (made?.kind !== "made") throw new Error("no made event");
    return { events, worktree: made.worktree, wanted: made.wanted };
  });

/** The folders Git keeps worktrees of `clone` in, the clone's own first. */
const registered = (clone: string) =>
  sh(clone, "worktree", "list", "--porcelain").pipe(
    Effect.map((out) =>
      out
        .split("\n")
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice("worktree ".length)),
    ),
  );

/** Every port Code gives worktrees. */
const everyPort = new Set(
  Array.from({ length: PORTS.to - PORTS.from + 1 }, (_, at) => PORTS.from + at),
);

/** A clone whose checkout stops in a filter and stays there until it is
 * ended: `inCheckout` answers once Git has got that far into `worktree add`. */
const slowCheckout = Effect.gen(function* () {
  const made = yield* fixture({ ".gitattributes": "README.md filter=slow\n" });
  const pipes = yield* tempDir;
  const [reached, never] = [join(pipes, "reached"), join(pipes, "never")];
  execFileSync("mkfifo", [reached, never]);
  // It takes the first pipe's other end, then waits on one nobody writes to.
  yield* sh(
    made.repository.clone,
    "config",
    "filter.slow.smudge",
    `cat '${reached}' >/dev/null; cat '${never}' >/dev/null; cat`,
  );
  return {
    ...made,
    repository: {
      ...made.repository,
      // Opening a pipe to write waits for its reader: the filter.
      inCheckout: Effect.promise(() => open(reached, "w").then((handle) => handle.close())),
    },
  };
});

/** Real Git with `around` run about each command it starts. */
const gitWith = (
  around: (
    args: readonly string[],
    run: ReturnType<Git["Service"]["run"]>,
  ) => ReturnType<Git["Service"]["run"]>,
) =>
  Layer.effect(
    Git,
    Effect.gen(function* () {
      const real = yield* Git;
      return Git.of({ ...real, run: (args, call) => around(args, real.run(args, call)) });
    }),
  ).pipe(Layer.provideMerge(gitLayer));

const kinds = (events: readonly SetupEvent[]) =>
  events.map((event) => (event.kind === "running" ? `running ${event.step}` : event.kind));

describe("Worktrees.create", () => {
  it.effect("refuses a clean filter before status can hash a same-size edit", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({
        ".gitattributes": "README.md filter=agent\n",
      });
      const { worktree } = yield* create(folder, repository);
      const marker = join(folder, "clean-ran");
      yield* sh(repository.clone, "config", "filter.agent.clean", `touch '${marker}'; cat`);
      yield* write(worktree.path, { "README.md": "HELLO\n" });
      const failure = failureOf(yield* Effect.exit((yield* Worktrees).facts(worktree)));
      assert.strictEqual(failure._tag, "GIT_SETTINGS_UNTRUSTED");
      assert.isFalse(existsSync(marker));
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect(
    "never looks into a repository nested in the worktree, whose settings are its own",
    () =>
      Effect.gen(function* () {
        const { repository, folder } = yield* fixture();
        const { worktree } = yield* create(folder, repository);
        const nested = join(worktree.path, "nested");
        const marker = join(folder, "nested-filter-ran");
        yield* write(nested, { ".gitattributes": "n.txt filter=own\n", "n.txt": "n\n" });
        yield* sh(nested, "init", "--quiet", "--initial-branch=main");
        yield* sh(nested, "add", "--all");
        yield* sh(nested, "commit", "--quiet", "-m", "nested");
        // A plain file in the worktree that tells Git to look into it after all.
        yield* write(worktree.path, {
          ".gitmodules":
            '[submodule "nested"]\n\tpath = nested\n\turl = ./nested\n\tignore = none\n',
        });
        yield* sh(
          worktree.path,
          "-c",
          "advice.addEmbeddedRepo=false",
          "add",
          "nested",
          ".gitmodules",
        );
        yield* sh(worktree.path, "commit", "--quiet", "-m", "with nested");
        yield* sh(nested, "config", "filter.own.clean", `touch '${marker}'; cat`);
        // The same size, so only reading the file through its filter would tell.
        yield* write(nested, { "n.txt": "m\n" });
        const facts = yield* (yield* Worktrees).facts(worktree);
        assert.isFalse(existsSync(marker));
        assert.strictEqual(facts.changed, 0);
        // Nor does any other command that compares the worktree's files,
        // whatever settings its caller puts ahead of it.
        const git = yield* Git;
        const at = { cwd: worktree.path, repository: worktree.repositoryId };
        yield* git.read(["diff", "--name-only"], at);
        yield* git.read(["-c", "core.quotepath=false", "diff-files", "--name-only"], at);
        assert.isFalse(existsSync(marker));
      }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("refuses an untrusted smudge program before recreating a worktree", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({
        ".gitattributes": "README.md filter=agent\n",
      });
      const { worktree } = yield* create(folder, repository);
      yield* sh(repository.clone, "worktree", "remove", "--force", "--", worktree.path);
      const marker = join(folder, "smudged");
      yield* sh(repository.clone, "config", "filter.agent.smudge", `touch '${marker}'; cat`);
      const failure = failureOf(yield* Effect.exit((yield* Worktrees).ensure(worktree)));
      assert.strictEqual(failure._tag, "GIT_SETTINGS_UNTRUSTED");
      assert.isFalse(existsSync(marker));
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("answers row facts separately from disk size", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      yield* write(worktree.path, { "node_modules/large": "x".repeat(1_000_000) });
      const facts = yield* (yield* Worktrees).facts(worktree);
      assert.notProperty(facts, "size");
      assert.strictEqual(facts.changed, 0);
      const size = yield* (yield* Worktrees).size(worktree);
      assert.isAtLeast(size.bytes, 1_000_000);
      assert.isTrue(size.complete);
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect(
    "removes a worktree whose add failed after checkout, and its branch, so another try takes the same name",
    () =>
      Effect.gen(function* () {
        const { repository, folder } = yield* fixture();
        const failed = yield* Effect.exit(create(folder, repository));
        assert.strictEqual(failureOf(failed)._tag, "GIT_TIMEOUT");
        assert.isFalse(existsSync(join(folder, "app")));
        assert.notInclude(
          yield* sh(repository.clone, "worktree", "list", "--porcelain"),
          join(folder, "app"),
        );
        assert.strictEqual((yield* create(folder, repository)).worktree.branch, "code/fix-login");
      }).pipe(
        Effect.provide(
          layerWith(
            false,
            Layer.effect(
              Git,
              Effect.gen(function* () {
                const real = yield* Git;
                let fail = true;
                return Git.of({
                  ...real,
                  run: (args, call) =>
                    real.run(args, call).pipe(
                      Effect.flatMap((ran) => {
                        if (fail && args[0] === "worktree" && args[1] === "add") {
                          fail = false;
                          return Effect.fail(
                            new GitTimeout({ command: "git worktree", seconds: 900 }),
                          );
                        }
                        return Effect.succeed(ran);
                      }),
                    ),
                });
              }),
            ).pipe(Layer.provideMerge(gitLayer)),
          ),
        ),
      ),
  );

  it.effect(
    "reads include rules from the fetched default branch rather than the stale checkout",
    () =>
      Effect.gen(function* () {
        const { origin, repository, folder } = yield* fixture();
        yield* write(origin, { ".worktreeinclude": "node_modules/config\n" });
        yield* sh(origin, "add", ".worktreeinclude");
        yield* sh(origin, "commit", "-m", "new include rules");
        yield* write(repository.clone, { "node_modules/config": "local setting\n" });
        const { worktree } = yield* create(folder, repository);
        assert.strictEqual(
          readFileSync(join(worktree.path, "node_modules/config"), "utf8"),
          "local setting\n",
        );
        assert.isFalse(existsSync(join(worktree.path, ".env")));
      }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("makes the worktree on a new branch from the default branch, in steps", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { events, worktree } = yield* create(folder, repository);
      assert.deepStrictEqual(kinds(events), [
        "running fetch",
        "running worktree",
        "made",
        "running include",
        "included",
        "ready",
        "setup skipped",
      ]);
      assert.strictEqual(worktree.path, join(folder, "app"));
      assert.strictEqual(
        (yield* sh(worktree.path, "branch", "--show-current")).trim(),
        "code/fix-login",
      );
      assert.strictEqual(
        worktree.base,
        (yield* sh(repository.clone, "rev-parse", "origin/main")).trim(),
      );
      assert.strictEqual(readFileSync(join(worktree.path, ".env"), "utf8"), "SECRET=1\n");
      // Kept by its owner as it was made.
      assert.deepStrictEqual(yield* Ref.get(yield* Kept), [worktree]);
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("names a default branch that isn't there, in words, before making anything", () =>
    Effect.gen(function* () {
      const { origin, repository, folder } = yield* fixture();
      // Its HEAD names a branch it doesn't have, as an empty repository's does.
      yield* sh(origin, "symbolic-ref", "HEAD", "refs/heads/master");
      yield* sh(repository.clone, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
      const failure = failureOf(yield* Effect.exit(create(folder, repository)));
      assert.strictEqual(failure._tag, "DEFAULT_BRANCH_MISSING");
      assert.notInclude(failure.message, "fatal:");
      assert.isFalse(existsSync(join(folder, "app")));
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("starts from the branch on origin it is given, as the fetch brought it", () =>
    Effect.gen(function* () {
      const { origin, repository, folder } = yield* fixture();
      // Pushed after the clone's last fetch: the making fetches first.
      yield* sh(origin, "switch", "--quiet", "-c", "develop");
      yield* write(origin, { "DEVELOP.md": "develop\n" });
      yield* sh(origin, "add", "--all");
      yield* sh(origin, "commit", "--quiet", "-m", "on develop");
      yield* sh(origin, "switch", "--quiet", "main");
      const { worktree } = yield* create(folder, repository, "code/fix-login", "develop");
      assert.strictEqual(worktree.start, "develop");
      assert.strictEqual(
        worktree.base,
        (yield* sh(repository.clone, "rev-parse", "origin/develop")).trim(),
      );
      assert.isTrue(existsSync(join(worktree.path, "DEVELOP.md")));
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("names origin's branches when it has none of the start's name", () =>
    Effect.gen(function* () {
      const { origin, repository, folder } = yield* fixture();
      yield* sh(origin, "branch", "release");
      const failure = failureOf(
        yield* Effect.exit(create(folder, repository, "code/fix-login", "develop")),
      );
      assert.strictEqual(failure._tag, "START_BRANCH_MISSING");
      assert.strictEqual(
        failure.message,
        "Origin has no branch develop to start from; it has 2 as last fetched.",
      );
      assert.deepInclude(failure, { branches: ["main", "release"], more: 0 });
      assert.isFalse(existsSync(join(folder, "app")));
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("starts from what the fetch brought", () =>
    Effect.gen(function* () {
      const { origin, repository, folder } = yield* fixture();
      yield* write(origin, { "NEW.md": "new\n" });
      yield* sh(origin, "add", "--all");
      yield* sh(origin, "commit", "--quiet", "-m", "second");
      const { worktree } = yield* create(folder, repository);
      assert.isTrue(existsSync(join(worktree.path, "NEW.md")));
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("takes the next free name when the branch is taken, and a port no worktree holds", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const first = yield* create(join(folder, "one"), repository, "code/x");
      const second = yield* create(join(folder, "two"), repository, "code/x");
      assert.strictEqual(first.worktree.branch, "code/x");
      assert.strictEqual(second.worktree.branch, "code/x-2");
      assert.strictEqual(second.wanted, "code/x");
      assert.notStrictEqual(second.worktree.port, first.worktree.port);
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("two made at once for the same wish take different branches and ports", () => {
    // Both wait once they have their starting commit, before either takes the
    // clone's serial lock, so both race into the worktree-making turn together
    // without blocking the other's sync.recent -> followDefault.
    const bothBased = Deferred.makeUnsafe<void>();
    let based = 0;
    const runner = Layer.effect(
      Git,
      Effect.gen(function* () {
        const real = yield* Git;
        return Git.of({
          ...real,
          run: (args, call) =>
            real.run(args, call).pipe(
              Effect.tap(() => {
                if (args[0] !== "rev-parse" || !args.includes("--end-of-options"))
                  return Effect.void;
                if (++based === 2) return Deferred.succeed(bothBased, undefined);
                return Deferred.await(bothBased);
              }),
            ),
        });
      }),
    ).pipe(Layer.provideMerge(gitLayer));
    return Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const owner = yield* claim;
      // How many have a port chosen and not yet kept: one turn makes worktrees,
      // so never two, whatever two probes of free ports happen to answer.
      let choosing = 0;
      let most = 0;
      const heldPorts = owner.heldPorts.pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            choosing += 1;
            most = Math.max(most, choosing);
          }),
        ),
      );
      const keep = (worktree: Worktree) =>
        owner.keep(worktree).pipe(Effect.tap(() => Effect.sync(() => (choosing -= 1))));
      const worktrees = yield* Worktrees;
      const make = (name: string) =>
        Stream.runCollect(
          worktrees.create({
            path: join(folder, name),
            repository,
            branch: Effect.succeed("code/x"),
            start: null,
            heldPorts,
            keep,
          }),
        ).pipe(
          Effect.map((events) =>
            events.flatMap((event) => (event.kind === "made" ? [event.worktree] : [])),
          ),
        );
      const made = (yield* Effect.all([make("one"), make("two")], { concurrency: 2 })).flat();
      assert.sameMembers(
        made.map((each) => each.branch),
        ["code/x", "code/x-2"],
      );
      assert.notStrictEqual(made[0]?.port, made[1]?.port);
      assert.strictEqual(most, 1);
      assert.sameMembers([...(yield* Ref.get(yield* Kept))], made);
    }).pipe(Effect.provide(layerWith(false, runner)));
  });

  it.effect(
    "removes a worktree its owner couldn't keep, and its branch, failing as keeping it failed",
    () =>
      Effect.gen(function* () {
        const { repository, folder } = yield* fixture();
        const path = join(folder, "app");
        const exit = yield* Effect.exit(
          Stream.runDrain(
            (yield* Worktrees).create({
              path,
              repository,
              branch: Effect.succeed("code/x"),
              start: null,
              heldPorts: Effect.succeed(new Set()),
              keep: () => Effect.fail(new StateWriteFailed({ file: "threads.json" })),
            }),
          ),
        );
        assert.deepInclude(failureOf(exit), { _tag: "STATE_WRITE_FAILED", file: "threads.json" });
        assert.isFalse(existsSync(path));
        assert.deepStrictEqual(yield* registered(repository.clone), [repository.clone]);
        // Its branch goes with it, so the next try takes the name it wished for.
        assert.strictEqual(yield* sh(repository.clone, "branch", "--list", "code/x"), "");
      }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect(
    "a stop that lands while its owner writes it down leaves the worktree kept, on its branch",
    () =>
      Effect.gen(function* () {
        const { repository, folder } = yield* fixture();
        const path = join(folder, "app");
        const writing = yield* Deferred.make<void>();
        const written = yield* Deferred.make<void>();
        const kept = yield* Ref.make(false);
        const making = yield* Effect.forkChild(
          Stream.runDrain(
            (yield* Worktrees).create({
              path,
              repository,
              branch: Effect.succeed("code/x"),
              start: null,
              heldPorts: Effect.succeed(new Set()),
              // As a store writes it: one step no stop divides.
              keep: () =>
                Deferred.succeed(writing, undefined).pipe(
                  Effect.andThen(Deferred.await(written)),
                  Effect.andThen(Ref.set(kept, true)),
                  Effect.uninterruptible,
                ),
            }),
          ),
        );
        yield* Deferred.await(writing);
        // The stop is asked for before the write ends, and lands as it does.
        making.interruptUnsafe();
        yield* Deferred.succeed(written, undefined);
        yield* Fiber.await(making);
        yield* (yield* Git).serial(repository.clone)(Effect.void);
        assert.isTrue(yield* Ref.get(kept));
        assert.deepStrictEqual(yield* registered(repository.clone), [repository.clone, path]);
        assert.include(yield* sh(repository.clone, "branch", "--list", "code/x"), "code/x");
      }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect(
    "leaves a branch another made under the wished name meanwhile, and takes the next",
    () => {
      let theirs = "";
      let clone = "";
      let raced = false;
      return Effect.gen(function* () {
        const { repository, folder } = yield* fixture();
        clone = repository.clone;
        theirs = (yield* sh(
          clone,
          "commit-tree",
          "HEAD^{tree}",
          "-p",
          "HEAD",
          "-m",
          "theirs",
        )).trim();
        const { worktree, wanted } = yield* create(folder, repository, "code/x");
        assert.deepStrictEqual([wanted, worktree.branch], ["code/x", "code/x-2"]);
        assert.strictEqual((yield* sh(clone, "rev-parse", "code/x")).trim(), theirs);
      }).pipe(
        Effect.provide(
          layerWith(
            false,
            // Another makes the branch, with a commit of theirs, right after Code looked for the name.
            gitWith((args, run) =>
              raced || args[0] !== "show-ref" || args.at(-1) !== "refs/remotes/origin/code/x"
                ? run
                : Effect.tap(run, () => {
                    raced = true;
                    return sh(clone, "update-ref", "refs/heads/code/x", theirs).pipe(
                      Effect.provide(gitLayer),
                      Effect.orDie,
                    );
                  }),
            ),
          ),
        ),
      );
    },
  );

  it.effect("a symbolic ref under the wished name is another's: never written through", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const main = (yield* sh(repository.clone, "rev-parse", "main")).trim();
      yield* sh(repository.clone, "symbolic-ref", "refs/heads/code/x", "refs/heads/main");
      yield* sh(repository.clone, "symbolic-ref", "refs/heads/code/x-2", "refs/heads/nowhere");
      const { worktree } = yield* create(folder, repository, "code/x");
      assert.strictEqual(worktree.branch, "code/x-3");
      assert.strictEqual(
        (yield* sh(repository.clone, "symbolic-ref", "refs/heads/code/x")).trim(),
        "refs/heads/main",
      );
      assert.strictEqual((yield* sh(repository.clone, "rev-parse", "main")).trim(), main);
      // The one pointing at nothing still points at nothing.
      assert.strictEqual(
        (yield* sh(repository.clone, "for-each-ref", "refs/heads/nowhere")).trim(),
        "",
      );
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect(
    "gives up a worktree whose branch became a symbolic ref without touching what it points at",
    () =>
      Effect.gen(function* () {
        const { repository, folder } = yield* fixture();
        const main = (yield* sh(repository.clone, "rev-parse", "main")).trim();
        const exit = yield* Effect.exit(
          Stream.runDrain(
            (yield* Worktrees).create({
              path: join(folder, "app"),
              repository,
              branch: Effect.succeed("code/x"),
              start: null,
              heldPorts: Effect.succeed(new Set()),
              // Another puts a pointer at the default branch where the new branch was.
              keep: () =>
                sh(repository.clone, "symbolic-ref", "refs/heads/code/x", "refs/heads/main").pipe(
                  Effect.provide(gitLayer),
                  Effect.orDie,
                  Effect.andThen(Effect.fail(new StateWriteFailed({ file: "threads.json" }))),
                ),
            }),
          ),
        );
        assert.strictEqual(failureOf(exit)._tag, "STATE_WRITE_FAILED");
        assert.strictEqual((yield* sh(repository.clone, "rev-parse", "main")).trim(), main);
        assert.strictEqual(
          (yield* sh(repository.clone, "symbolic-ref", "refs/heads/code/x")).trim(),
          "refs/heads/main",
        );
      }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("keeps a branch that gained a commit before its worktree was given up", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const path = join(folder, "app");
      const exit = yield* Effect.exit(
        Stream.runDrain(
          (yield* Worktrees).create({
            path,
            repository,
            branch: Effect.succeed("code/x"),
            start: null,
            heldPorts: Effect.succeed(new Set()),
            keep: (worktree) =>
              sh(worktree.path, "commit", "--quiet", "--allow-empty", "-m", "work").pipe(
                Effect.provide(gitLayer),
                Effect.orDie,
                Effect.andThen(Effect.fail(new StateWriteFailed({ file: "threads.json" }))),
              ),
          }),
        ),
      );
      assert.strictEqual(failureOf(exit)._tag, "STATE_WRITE_FAILED");
      assert.isFalse(existsSync(path));
      // The commit is somebody's work: its branch stays, and the next try takes another name.
      assert.strictEqual(
        (yield* sh(repository.clone, "log", "-1", "--format=%s", "code/x")).trim(),
        "work",
      );
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect.skipIf(process.platform === "win32")(
    "an add stopped midway is left as Git made it, never forced, and the next try names it",
    () =>
      Effect.gen(function* () {
        const { repository, folder } = yield* slowCheckout;
        const path = join(folder, "app");
        const adding = yield* Effect.forkChild(create(folder, repository, "code/x"));
        // Git is in the checkout, the worktree registered and locked, once
        // the filter has taken the pipe's other end.
        yield* repository.inCheckout;
        assert.include((yield* registered(repository.clone)).join("\n"), path);
        yield* Fiber.interrupt(adding);
        // Its cleanup holds the clone's turn until it is done.
        yield* (yield* Git).serial(repository.clone)(Effect.void);
        // Half checked out, Git won't remove it without force, and nothing
        // proves all of it Code's: it stays, and the branch with it.
        assert.isTrue(existsSync(path));
        assert.include((yield* registered(repository.clone)).join("\n"), path);
        yield* sh(repository.clone, "config", "filter.slow.smudge", "cat");
        const refused = yield* Effect.exit(create(folder, repository, "code/x"));
        assert.deepInclude(failureOf(refused), { _tag: "FOLDER_TAKEN", path });
      }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect.skipIf(process.platform === "win32")(
    "refuses a path a worktree Git was adding when Code was stopped still holds, and leaves it",
    () =>
      Effect.gen(function* () {
        const { repository, folder } = yield* slowCheckout;
        const path = join(folder, "app");
        // As Code's own add, ended with Code: nothing of Code's cleans up after it.
        const dead = spawn("git", ["worktree", "add", "-b", "code/x", "--", path, "origin/main"], {
          cwd: repository.clone,
          detached: true,
          stdio: "ignore",
        });
        yield* repository.inCheckout;
        process.kill(-(dead.pid as number), "SIGKILL");
        yield* Effect.promise(() => new Promise((resolve) => dead.once("close", resolve)));
        assert.include((yield* registered(repository.clone)).join("\n"), path);
        yield* sh(repository.clone, "config", "filter.slow.smudge", "cat");
        // Whatever is at the path isn't this add's: it may be someone's work.
        const refused = yield* Effect.exit(create(folder, repository, "code/x"));
        assert.deepInclude(failureOf(refused), { _tag: "FOLDER_TAKEN", path });
        assert.isTrue(existsSync(path));
        assert.include((yield* registered(repository.clone)).join("\n"), path);
      }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect("makes nothing once every port is held", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const exit = yield* Effect.exit(
        Stream.runDrain(
          (yield* Worktrees).create({
            path: join(folder, "app"),
            repository,
            branch: Effect.succeed("code/x"),
            start: null,
            ...(yield* claim),
            heldPorts: Effect.succeed(everyPort),
          }),
        ),
      );
      assert.strictEqual(failureOf(exit)._tag, "PORTS_EXHAUSTED");
      assert.isFalse(existsSync(join(folder, "app")));
      assert.deepStrictEqual(yield* registered(repository.clone), [repository.clone]);
      assert.strictEqual(yield* sh(repository.clone, "branch", "--list", "code/x"), "");
      assert.deepStrictEqual(yield* Ref.get(yield* Kept), []);
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "says plainly when it can't make the worktree's folder, and makes nothing",
    () =>
      Effect.gen(function* () {
        const { repository, folder } = yield* fixture();
        const path = join(folder, "app");
        // Nobody can make anything in the thread's folder.
        chmodSync(folder, 0o555);
        const failure = failureOf(
          yield* Effect.exit(create(folder, repository)).pipe(
            Effect.ensuring(Effect.sync(() => chmodSync(folder, 0o755))),
          ),
        );
        assert.deepInclude(failure, { _tag: "FOLDER_NOT_MADE", path, reason: "EACCES" });
        assert.isFalse(existsSync(path));
        assert.deepStrictEqual(yield* registered(repository.clone), [repository.clone]);
        assert.deepStrictEqual(yield* Ref.get(yield* Kept), []);
      }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("leaves a folder already where the worktree goes as it was", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const path = join(folder, "app");
      yield* write(path, { "mine.txt": "mine\n" });
      const failure = failureOf(yield* Effect.exit(create(folder, repository)));
      assert.deepInclude(failure, { _tag: "FOLDER_TAKEN", path });
      assert.deepStrictEqual(readdirSync(path), ["mine.txt"]);
      assert.strictEqual(readFileSync(join(path, "mine.txt"), "utf8"), "mine\n");
      assert.deepStrictEqual(yield* registered(repository.clone), [repository.clone]);
      assert.deepStrictEqual(yield* Ref.get(yield* Kept), []);
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("gives a repository made here, with no commit yet, its first one to start from", () =>
    Effect.gen(function* () {
      const made = yield* tempDir;
      yield* sh(made, "init", "--quiet", "--initial-branch=main");
      const folder = yield* tempDir;
      const worktrees = yield* Worktrees;
      const repository = { id: "made", name: "made", source: null, clone: made };
      const events = yield* Stream.runCollect(
        worktrees.create({
          path: join(folder, "w"),
          repository,
          branch: Effect.succeed("code/start"),
          start: null,
          ...(yield* claim),
        }),
      );
      assert.deepStrictEqual(kinds(events).slice(-2), ["ready", "setup skipped"]);
      const first = (yield* sh(made, "rev-parse", "main")).trim();
      assert.strictEqual((yield* sh(join(folder, "w"), "rev-parse", "HEAD")).trim(), first);
      assert.strictEqual((yield* sh(made, "status", "--porcelain")).trim(), "");
      // A second thread starts from the same commit: none is made twice.
      yield* Stream.runDrain(
        worktrees.create({
          path: join(folder, "v"),
          repository,
          branch: Effect.succeed("code/next"),
          start: null,
          ...(yield* claim),
        }),
      );
      assert.strictEqual((yield* sh(made, "rev-list", "--count", "main")).trim(), "1");
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("runs a trusted setup alone in a worktree already made", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({ ".matter/code.json": JSON.stringify(SETUP) });
      const { worktree } = yield* create(folder, repository);
      rmSync(join(worktree.path, "port.txt"));
      const events = yield* Stream.runCollect((yield* Worktrees).setup(worktree));
      assert.deepStrictEqual(kinds(events), ["running setup", "setup ended"]);
      assert.isTrue(existsSync(join(worktree.path, "port.txt")));
    }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect("runs no command of an untrusted repository", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({ ".matter/code.json": JSON.stringify(SETUP) });
      const { events, worktree } = yield* create(folder, repository);
      assert.deepStrictEqual(events.at(-1), { kind: "setup skipped", reason: "untrusted" });
      assert.isFalse(existsSync(join(worktree.path, "port.txt")));
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect(
    "says an untrusted commands file with no setup command is held, not a setup not run",
    () =>
      Effect.gen(function* () {
        const { repository, folder } = yield* fixture({
          ".matter/code.json": JSON.stringify({ submodules: true }),
        });
        const { events } = yield* create(folder, repository);
        assert.deepStrictEqual(events.at(-1), { kind: "setup skipped", reason: "held" });
      }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("runs a trusted setup with the worktree's PORT, after the agent may start", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({ ".matter/code.json": JSON.stringify(SETUP) });
      const { events, worktree } = yield* create(folder, repository);
      assert.deepStrictEqual(kinds(events).slice(-3), ["ready", "running setup", "setup ended"]);
      assert.deepStrictEqual(events.at(-1), { kind: "setup ended", code: 0 });
      assert.strictEqual(
        readFileSync(join(worktree.path, "port.txt"), "utf8").trim(),
        String(worktree.port),
      );
    }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect("prints a character its setup wrote in two pieces whole", () =>
    Effect.gen(function* () {
      // "é" is 0xC3 0xA9: the two bytes leave the program 50 ms apart.
      const setup =
        'node -e "process.stdout.write(Buffer.from([195]));setTimeout(function(){process.stdout.write(Buffer.from([169]))},50)"';
      const { repository, folder } = yield* fixture({
        ".matter/code.json": JSON.stringify({ setup }),
      });
      const { events } = yield* create(folder, repository);
      const printed = events.flatMap((event) => (event.kind === "output" ? [event.text] : []));
      assert.strictEqual(printed.join(""), "é");
    }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect("holds the agent back until setup ends when the repository says so", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({
        ".matter/code.json": JSON.stringify({ ...SETUP, waitForSetup: true }),
      });
      const { events } = yield* create(folder, repository);
      assert.deepStrictEqual(kinds(events).slice(-3), ["running setup", "setup ended", "ready"]);
    }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect("never says ready after a setup the repository waits for failed", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({
        ".matter/code.json": JSON.stringify({ setup: "exit 7", waitForSetup: true }),
      });
      const events = yield* Stream.runCollect(
        (yield* Worktrees).create({
          path: join(folder, "app"),
          repository,
          branch: Effect.succeed("code/x"),
          start: null,
          ...(yield* claim),
        }),
      );
      assert.deepStrictEqual(kinds(events).slice(-2), ["running setup", "setup ended"]);
      assert.isFalse(kinds(events).includes("ready"));
    }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect("runs nothing from a commands file that doesn't fit", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({
        ".matter/code.json": JSON.stringify({ ...SETUP, unknown: true }),
      });
      const { events, worktree } = yield* create(folder, repository);
      assert.deepStrictEqual(events.at(-1), { kind: "setup skipped", reason: "invalid" });
      assert.isFalse(existsSync(join(worktree.path, "port.txt")));
    }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect("reads the commands from the default branch, not the worktree", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      // A commands file committed on the clone's own branch isn't origin's default branch's.
      yield* write(repository.clone, { ".matter/code.json": JSON.stringify(SETUP) });
      yield* sh(repository.clone, "add", "--all");
      yield* sh(repository.clone, "commit", "--quiet", "-m", "local");
      const { events } = yield* create(folder, repository);
      assert.deepStrictEqual(events.at(-1), { kind: "setup skipped", reason: "none" });
    }).pipe(Effect.provide(layerWith(true))),
  );
});

describe("Worktrees.ensure", () => {
  it.effect("makes a missing worktree again at its path, on its branch", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      yield* write(worktree.path, { "work.txt": "kept\n" });
      yield* sh(worktree.path, "add", "work.txt");
      yield* sh(worktree.path, "commit", "--quiet", "-m", "work");
      rmSync(worktree.path, { recursive: true, force: true });
      const worktrees = yield* Worktrees;
      // Made again, with what it copied in of the clone's ignored files.
      assert.deepStrictEqual(
        yield* worktrees.ensure(worktree),
        Option.some({ copied: 1, problem: null }),
      );
      assert.strictEqual(readFileSync(join(worktree.path, "work.txt"), "utf8"), "kept\n");
      assert.deepStrictEqual(yield* worktrees.ensure(worktree), Option.none());
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("says so when the branch is gone, rather than making another", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      rmSync(worktree.path, { recursive: true, force: true });
      yield* sh(repository.clone, "worktree", "prune");
      yield* sh(repository.clone, "branch", "-D", worktree.branch);
      const worktrees = yield* Worktrees;
      const exit = yield* Effect.exit(worktrees.ensure(worktree));
      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "BRANCH_GONE");
    }).pipe(Effect.provide(layerWith(false))),
  );
});

describe("Worktrees.restore", () => {
  it.effect("a stop that lands while its owner writes it down leaves the worktree kept", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      yield* sh(repository.clone, "worktree", "remove", "--", worktree.path);
      const writing = yield* Deferred.make<void>();
      const written = yield* Deferred.make<void>();
      const restoring = yield* Effect.forkChild(
        (yield* Worktrees).restore(worktree, {
          heldPorts: Effect.succeed(new Set()),
          keep: () =>
            Deferred.succeed(writing, undefined).pipe(
              Effect.andThen(Deferred.await(written)),
              Effect.uninterruptible,
            ),
        }),
      );
      yield* Deferred.await(writing);
      restoring.interruptUnsafe();
      yield* Deferred.succeed(written, undefined);
      yield* Fiber.await(restoring);
      yield* (yield* Git).serial(repository.clone)(Effect.void);
      assert.deepStrictEqual(yield* registered(repository.clone), [
        repository.clone,
        worktree.path,
      ]);
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("makes a removed worktree again on its branch, on a port no worktree holds", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      yield* write(worktree.path, { "work.txt": "kept\n" });
      yield* sh(worktree.path, "add", "work.txt");
      yield* sh(worktree.path, "commit", "--quiet", "-m", "work");
      yield* sh(repository.clone, "worktree", "remove", "--", worktree.path);
      // Another worktree took the port it had meanwhile.
      const { worktree: restored, included } = yield* (yield* Worktrees).restore(worktree, {
        ...(yield* claim),
        heldPorts: Effect.succeed(new Set([worktree.port])),
      });
      assert.deepStrictEqual(included, { copied: 1, problem: null });
      assert.deepInclude(restored, {
        path: worktree.path,
        branch: worktree.branch,
        base: worktree.base,
      });
      assert.notStrictEqual(restored.port, worktree.port);
      assert.isTrue(restored.port >= PORTS.from && restored.port <= PORTS.to);
      assert.strictEqual(
        (yield* sh(restored.path, "branch", "--show-current")).trim(),
        worktree.branch,
      );
      assert.strictEqual(readFileSync(join(restored.path, "work.txt"), "utf8"), "kept\n");
      assert.deepStrictEqual((yield* Ref.get(yield* Kept)).at(-1), restored);
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("says so when the branch was deleted, and makes nothing", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      yield* sh(repository.clone, "worktree", "remove", "--", worktree.path);
      yield* sh(repository.clone, "branch", "-D", worktree.branch);
      const exit = yield* Effect.exit((yield* Worktrees).restore(worktree, yield* claim));
      assert.deepInclude(failureOf(exit), { _tag: "BRANCH_GONE", branch: worktree.branch });
      assert.isFalse(existsSync(worktree.path));
      assert.deepStrictEqual(yield* Ref.get(yield* Kept), [worktree]);
    }).pipe(Effect.provide(layerWith(false))),
  );
});

describe("Worktrees.settle", () => {
  it.effect(
    "removes a worktree with only ignored files, after its teardown, keeping the branch",
    () =>
      Effect.gen(function* () {
        const { repository, folder } = yield* fixture({
          ".matter/code.json": JSON.stringify(SETUP),
        });
        const { worktree } = yield* create(folder, repository);
        // port.txt from setup is untracked: the repository's .gitignore takes it.
        yield* write(worktree.path, { ".gitignore": ".env\nnode_modules/\nport.txt\n" });
        yield* sh(worktree.path, "commit", "--quiet", "-am", "ignore port.txt");
        yield* write(worktree.path, { "node_modules/x/index.js": "x\n" });
        const worktrees = yield* Worktrees;
        const facts = yield* worktrees.facts(worktree);
        assert.deepStrictEqual(
          [facts.changed, facts.untracked, facts.ignored, facts.settling],
          [0, 0, 3, "removes"],
        );
        assert.deepStrictEqual(yield* worktrees.settle(worktree, Effect.void), { kind: "removed" });
        assert.isFalse(existsSync(worktree.path));
        assert.isTrue(existsSync(join(folder, "torn-down")));
        assert.include(
          yield* sh(repository.clone, "branch", "--list", worktree.branch),
          worktree.branch,
        );
      }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect("fails with Git's reason when Git keeps a clean worktree for another", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      yield* sh(repository.clone, "worktree", "lock", "--", worktree.path);
      const failure = failureOf(
        yield* Effect.exit((yield* Worktrees).settle(worktree, Effect.void)),
      );
      assert.strictEqual(failure._tag, "GIT_FAILED");
      // Named by what it did, not by the setting ahead of it.
      assert.deepInclude(failure, { command: "git worktree remove" });
      assert.isTrue(existsSync(worktree.path));
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("runs no teardown of an untrusted repository", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({ ".matter/code.json": JSON.stringify(SETUP) });
      const { worktree } = yield* create(folder, repository);
      assert.deepStrictEqual(yield* (yield* Worktrees).settle(worktree, Effect.void), {
        kind: "removed",
      });
      assert.isFalse(existsSync(join(folder, "torn-down")));
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("keeps a worktree with changes, and runs no teardown", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({ ".matter/code.json": JSON.stringify(SETUP) });
      const { worktree } = yield* create(folder, repository);
      writeFileSync(join(worktree.path, "README.md"), "changed\n");
      const worktrees = yield* Worktrees;
      const settled = yield* worktrees.settle(worktree, Effect.void);
      assert.strictEqual(settled.kind, "kept");
      if (settled.kind === "kept") {
        assert.strictEqual(settled.why, "changes");
        // README.md changed; port.txt from setup is untracked.
        assert.deepStrictEqual([settled.facts.changed, settled.facts.untracked], [1, 1]);
      }
      assert.isTrue(existsSync(worktree.path));
      assert.isFalse(existsSync(join(folder, "torn-down")));
    }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect("never forces: what the teardown leaves in it keeps the worktree, file and all", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({
        ".matter/code.json": JSON.stringify({ teardown: "echo late > left.txt" }),
      });
      const { worktree } = yield* create(folder, repository);
      const settled = yield* (yield* Worktrees).settle(worktree, Effect.void);
      assert.deepInclude(settled, { kind: "kept", why: "changes" });
      assert.strictEqual(readFileSync(join(worktree.path, "left.txt"), "utf8"), "late\n");
    }).pipe(Effect.provide(layerWith(true))),
  );
});

/** A commit of the worktree's own, where its HEAD is. */
const committed = (path: string, file = "work.txt") =>
  Effect.gen(function* () {
    yield* write(path, { [file]: "work\n" });
    yield* sh(path, "add", file);
    yield* sh(path, "commit", "--quiet", "-m", "work");
    return (yield* sh(path, "rev-parse", "HEAD")).trim();
  });

describe("Worktrees.settle, work nothing else holds", () => {
  it.effect("keeps untracked files that Git's settings hide from its own removal", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({
        ".matter/code.json": JSON.stringify({ teardown: "echo late > left.txt" }),
      });
      const { worktree } = yield* create(folder, repository);
      yield* sh(repository.clone, "config", "status.showUntrackedFiles", "no");
      const settled = yield* (yield* Worktrees).settle(worktree, Effect.void);
      assert.deepInclude(settled, { kind: "kept", why: "changes" });
      assert.strictEqual(readFileSync(join(worktree.path, "left.txt"), "utf8"), "late\n");
    }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect("reads untracked files whatever Git's settings say of showing them", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      yield* sh(repository.clone, "config", "status.showUntrackedFiles", "no");
      yield* write(worktree.path, { "notes.txt": "mine\n" });
      const facts = yield* (yield* Worktrees).facts(worktree);
      assert.deepStrictEqual([facts.untracked, facts.settling], [1, "keeps"]);
    }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect(
    "keeps a detached HEAD's commits no branch, tag or remote holds, and says how many",
    () =>
      Effect.gen(function* () {
        const { repository, folder } = yield* fixture();
        const { worktree } = yield* create(folder, repository);
        yield* sh(worktree.path, "switch", "--quiet", "--detach");
        yield* committed(worktree.path, "one.txt");
        const tip = yield* committed(worktree.path, "two.txt");
        const worktrees = yield* Worktrees;
        const settled = yield* worktrees.settle(worktree, Effect.void);
        assert.deepInclude(settled, { kind: "kept", why: "changes" });
        if (settled.kind === "kept")
          assert.deepStrictEqual(
            [settled.facts.changed, settled.facts.untracked, settled.facts.loose],
            [0, 0, 2],
          );
        assert.strictEqual((yield* sh(worktree.path, "rev-parse", "HEAD")).trim(), tip);
        // Any of the three holds them.
        for (const ref of ["refs/heads/kept", "refs/tags/kept", "refs/remotes/origin/kept"]) {
          yield* sh(repository.clone, "update-ref", ref, tip);
          assert.strictEqual((yield* worktrees.facts(worktree)).settling, "removes");
          yield* sh(repository.clone, "update-ref", "-d", ref);
        }
        yield* sh(repository.clone, "branch", "kept", tip);
        assert.deepStrictEqual(yield* worktrees.settle(worktree, Effect.void), { kind: "removed" });
        assert.strictEqual((yield* sh(repository.clone, "rev-parse", "kept")).trim(), tip);
      }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("removes one detached at a commit its branch holds, as before", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      yield* committed(worktree.path);
      yield* sh(worktree.path, "switch", "--quiet", "--detach");
      assert.deepStrictEqual(yield* (yield* Worktrees).settle(worktree, Effect.void), {
        kind: "removed",
      });
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("a commit on its branch stays with the branch, pushed or not", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      const tip = yield* committed(worktree.path);
      const worktrees = yield* Worktrees;
      assert.strictEqual((yield* worktrees.facts(worktree)).loose, 0);
      assert.deepStrictEqual(yield* worktrees.settle(worktree, Effect.void), { kind: "removed" });
      assert.strictEqual((yield* sh(repository.clone, "rev-parse", worktree.branch)).trim(), tip);
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("keeps commits only a ref of the worktree's own holds, which goes with it", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      yield* sh(worktree.path, "switch", "--quiet", "--detach");
      const tip = yield* committed(worktree.path);
      yield* sh(worktree.path, "update-ref", "refs/worktree/mine", tip);
      yield* sh(worktree.path, "switch", "--quiet", worktree.branch);
      const worktrees = yield* Worktrees;
      assert.strictEqual((yield* worktrees.facts(worktree)).loose, 1);
      assert.deepInclude(yield* worktrees.settle(worktree, Effect.void), { kind: "kept" });
      assert.isTrue(existsSync(worktree.path));
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("keeps commits its teardown made on no branch", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({
        ".matter/code.json": JSON.stringify({
          teardown:
            "git switch --quiet --detach && git -c user.name=t -c user.email=t@example.com commit --quiet --allow-empty -m late",
        }),
      });
      const { worktree } = yield* create(folder, repository);
      const settled = yield* (yield* Worktrees).settle(worktree, Effect.void);
      assert.deepInclude(settled, { kind: "kept", why: "changes" });
      assert.strictEqual((yield* sh(worktree.path, "log", "-1", "--format=%s")).trim(), "late");
    }).pipe(Effect.provide(layerWith(true))),
  );
});

describe("Worktrees.counts", () => {
  it.effect("says what the facts say, whatever the worktree holds", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      const worktrees = yield* Worktrees;
      const at = worktree.path;
      const same = Effect.fnUntraced(function* (expected: object) {
        const facts = yield* worktrees.facts(worktree);
        assert.deepInclude(facts, expected);
        const counts = yield* worktrees.counts(worktree);
        assert.sameMembers(
          Object.keys(counts),
          Object.keys(statusCounts("")).concat("loose", "settling"),
        );
        assert.deepInclude(facts, counts);
      });
      yield* same({ changed: 0, untracked: 0, ignored: 1, settling: "removes" });
      yield* write(at, { "README.md": "staged\n" });
      yield* sh(at, "add", "README.md");
      yield* write(at, { "README.md": "edited\n", "a/new.txt": "new\n", "a/b.txt": "b\n" });
      yield* same({ changed: 1, untracked: 2, settling: "keeps" });
      yield* sh(at, "add", "--all");
      yield* sh(at, "commit", "--quiet", "-m", "unpushed");
      yield* same({ changed: 0, untracked: 0, loose: 0, settling: "removes" });
      yield* sh(at, "switch", "--quiet", "--detach");
      yield* committed(at);
      yield* same({ branch: null, loose: 1, settling: "keeps" });
      yield* sh(at, "switch", "--quiet", "--orphan", "unborn");
      yield* same({ branch: "unborn", loose: 0 });
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("fails as the facts do: a merge under way, and a folder that went", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      const worktrees = yield* Worktrees;
      const both = Effect.fnUntraced(function* (tag: string) {
        for (const read of [worktrees.facts, worktrees.counts])
          assert.strictEqual(failureOf(yield* Effect.exit(read(worktree)))._tag, tag);
      });
      const at = worktree.path;
      yield* sh(at, "switch", "--quiet", "-c", "other");
      yield* write(at, { "README.md": "other\n" });
      yield* sh(at, "commit", "--quiet", "-am", "other");
      yield* sh(at, "switch", "--quiet", worktree.branch);
      yield* write(at, { "README.md": "mine\n" });
      yield* sh(at, "commit", "--quiet", "-am", "mine");
      for (const operation of ["merge", "rebase", "cherry-pick"]) {
        yield* Effect.exit(sh(at, operation, "other"));
        yield* both("GIT_OPERATION_UNFINISHED");
        yield* sh(at, operation, "--abort");
      }
      rmSync(at, { recursive: true, force: true });
      yield* both("FOLDER_MISSING");
    }).pipe(Effect.provide(layerWith(false))),
  );
});

describe("Worktrees.deleteNow", () => {
  it.effect("refuses when a branch that held its commits went after the person looked", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      yield* sh(worktree.path, "switch", "--quiet", "--detach");
      yield* committed(worktree.path);
      yield* sh(worktree.path, "branch", "holds");
      const worktrees = yield* Worktrees;
      const shown = yield* worktrees.facts(worktree);
      assert.strictEqual(shown.loose, 0);
      yield* sh(repository.clone, "branch", "-D", "--quiet", "holds");
      const stale = failureOf(
        yield* Effect.exit(worktrees.deleteNow(worktree, shown.revision, Effect.void)),
      );
      assert.strictEqual(stale._tag, "WORKTREE_CHANGED");
      assert.isTrue(existsSync(worktree.path));
      const now = yield* worktrees.facts(worktree);
      assert.strictEqual(now.loose, 1);
      yield* worktrees.deleteNow(worktree, now.revision, Effect.void);
      assert.isFalse(existsSync(worktree.path));
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect(
    "a stop that lands while Git removes it still has its owner write the removal down",
    () => {
      const removing = Deferred.makeUnsafe<void>();
      const go = Deferred.makeUnsafe<void>();
      let deletes = false;
      return Effect.gen(function* () {
        const { repository, folder } = yield* fixture();
        const { worktree } = yield* create(folder, repository);
        const worktrees = yield* Worktrees;
        const { revision } = yield* worktrees.facts(worktree);
        const forgotten = yield* Ref.make(false);
        deletes = true;
        const deleting = yield* Effect.forkChild(
          worktrees.deleteNow(worktree, revision, Ref.set(forgotten, true)),
        );
        // Ends at once, with why, if the delete fails before it removes anything.
        yield* Effect.raceFirst(Deferred.await(removing), Fiber.join(deleting));
        deleting.interruptUnsafe();
        yield* Deferred.succeed(go, undefined);
        yield* Fiber.await(deleting);
        assert.isFalse(existsSync(worktree.path));
        assert.isTrue(yield* Ref.get(forgotten));
      }).pipe(
        Effect.provide(
          layerWith(
            false,
            // The delete's removal is held as it begins, for the stop to land in it.
            gitWith((args, run) =>
              deletes && args.includes("worktree") && args.includes("remove")
                ? Deferred.succeed(removing, undefined).pipe(
                    Effect.andThen(Deferred.await(go)),
                    Effect.andThen(run),
                  )
                : run,
            ),
          ),
        ),
      );
    },
  );

  it.effect("runs no teardown of an untrusted repository, and deletes", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({ ".matter/code.json": JSON.stringify(SETUP) });
      const { worktree } = yield* create(folder, repository);
      writeFileSync(join(worktree.path, "README.md"), "changed\n");
      const worktrees = yield* Worktrees;
      yield* worktrees.deleteNow(
        worktree,
        (yield* worktrees.facts(worktree)).revision,
        Effect.void,
      );
      assert.isFalse(existsSync(worktree.path));
      assert.isFalse(existsSync(join(folder, "torn-down")));
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("refuses when its teardown changed what was shown", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({
        ".matter/code.json": JSON.stringify({ teardown: "echo left > left.txt" }),
      });
      const { worktree } = yield* create(folder, repository);
      writeFileSync(join(worktree.path, "README.md"), "changed\n");
      const worktrees = yield* Worktrees;
      const shown = yield* worktrees.facts(worktree);
      const failure = failureOf(
        yield* Effect.exit(worktrees.deleteNow(worktree, shown.revision, Effect.void)),
      );
      assert.strictEqual(failure._tag, "WORKTREE_CHANGED");
      assert.isTrue(existsSync(worktree.path));
    }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect("refuses when its teardown rewrote a changed file, the same names listed", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({
        ".matter/code.json": JSON.stringify({ teardown: "echo rewritten > README.md" }),
      });
      const { worktree } = yield* create(folder, repository);
      writeFileSync(join(worktree.path, "README.md"), "changed\n");
      const worktrees = yield* Worktrees;
      const shown = yield* worktrees.facts(worktree);
      const failure = failureOf(
        yield* Effect.exit(worktrees.deleteNow(worktree, shown.revision, Effect.void)),
      );
      assert.strictEqual(failure._tag, "WORKTREE_CHANGED");
      assert.isTrue(existsSync(worktree.path));
    }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect("keeps the worktree when its teardown fails, with what the teardown said", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({
        ".matter/code.json": JSON.stringify({
          teardown: "echo 'port 4100 is still in use' >&2; exit 3",
        }),
      });
      const { worktree } = yield* create(folder, repository);
      const worktrees = yield* Worktrees;
      const shown = yield* worktrees.facts(worktree);
      const failure = failureOf(
        yield* Effect.exit(worktrees.deleteNow(worktree, shown.revision, Effect.void)),
      );
      assert.strictEqual(failure._tag, "TEARDOWN_FAILED");
      assert.include(failure.message, "port 4100 is still in use");
      assert.isTrue(existsSync(worktree.path));
    }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect("refuses when staged content was replaced, the files and status letters the same", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      const file = join(worktree.path, "README.md");
      // Staged one version, another in the working file: Git lists it MM.
      writeFileSync(file, "staged first\n");
      yield* sh(worktree.path, "add", "README.md");
      writeFileSync(file, "working\n");
      const worktrees = yield* Worktrees;
      const shown = yield* worktrees.facts(worktree);
      // Another version staged, the working bytes put back as they were: still MM.
      writeFileSync(file, "staged second\n");
      yield* sh(worktree.path, "add", "README.md");
      writeFileSync(file, "working\n");
      const stale = yield* Effect.exit(worktrees.deleteNow(worktree, shown.revision, Effect.void));
      assert.isTrue(existsSync(worktree.path));
      assert.include(String(stale), "WORKTREE_CHANGED");
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("refuses when the worktree moved to another branch since its facts were shown", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      writeFileSync(join(worktree.path, "README.md"), "changed\n");
      const worktrees = yield* Worktrees;
      const shown = yield* worktrees.facts(worktree);
      // The same files and commit, on a branch of its own: someone's work now.
      yield* sh(worktree.path, "switch", "--quiet", "-c", "someone-else");
      const now = yield* worktrees.facts(worktree);
      assert.strictEqual(now.branch, "someone-else");
      const stale = yield* Effect.exit(worktrees.deleteNow(worktree, shown.revision, Effect.void));
      assert.isTrue(existsSync(worktree.path));
      assert.include(String(stale), "WORKTREE_CHANGED");
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("refuses when the worktree changed since its facts were shown, then deletes", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const { worktree } = yield* create(folder, repository);
      writeFileSync(join(worktree.path, "README.md"), "changed\n");
      const worktrees = yield* Worktrees;
      const shown = yield* worktrees.facts(worktree);
      writeFileSync(join(worktree.path, "more.txt"), "more\n");
      const stale = yield* Effect.exit(worktrees.deleteNow(worktree, shown.revision, Effect.void));
      assert.include(String(stale), "WORKTREE_CHANGED");
      assert.isTrue(existsSync(worktree.path));
      yield* worktrees.deleteNow(
        worktree,
        (yield* worktrees.facts(worktree)).revision,
        Effect.void,
      );
      assert.isFalse(existsSync(worktree.path));
      assert.include(
        yield* sh(repository.clone, "branch", "--list", worktree.branch),
        worktree.branch,
      );
    }).pipe(Effect.provide(layerWith(false))),
  );
});

describe("code.json's settle command and submodules", () => {
  const SETTLE = { settle: `echo settled > ${v("CODE_WORKTREE")}/../settled` };

  it.effect(
    "runs a trusted settle command in each worktree as its thread settles, kept or not",
    () =>
      Effect.gen(function* () {
        const { repository, folder } = yield* fixture({
          ".matter/code.json": JSON.stringify(SETTLE),
        });
        const { worktree } = yield* create(folder, repository);
        writeFileSync(join(worktree.path, "README.md"), "changed\n");
        const settled = yield* (yield* Worktrees).settle(worktree, Effect.void);
        assert.deepInclude(settled, { kind: "kept", why: "changes" });
        assert.isTrue(existsSync(join(folder, "settled")));
      }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect("keeps the worktree whose settle command failed, as a failed teardown does", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({
        ".matter/code.json": JSON.stringify({ settle: "exit 3" }),
      });
      const { worktree } = yield* create(folder, repository);
      const settled = yield* (yield* Worktrees).settle(worktree, Effect.void);
      assert.deepInclude(settled, { kind: "kept", why: "settle failed" });
      assert.isTrue(existsSync(worktree.path));
    }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect("runs no settle command of an untrusted repository", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture({
        ".matter/code.json": JSON.stringify(SETTLE),
      });
      const { worktree } = yield* create(folder, repository);
      assert.deepStrictEqual(yield* (yield* Worktrees).settle(worktree, Effect.void), {
        kind: "removed",
      });
      assert.isFalse(existsSync(join(folder, "settled")));
    }).pipe(Effect.provide(layerWith(false))),
  );

  /** A repository with a submodule `lib`, its commands `code.json`, and a clone of it. */
  const withSubmodule = (codeJson: object) =>
    Effect.gen(function* () {
      const lib = yield* repo({ "LIB.md": "lib\n" });
      const origin = yield* repo({
        "README.md": "hello\n",
        ".matter/code.json": JSON.stringify(codeJson),
      });
      yield* sh(
        origin,
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "--quiet",
        "add",
        lib,
        "lib",
      );
      yield* sh(origin, "commit", "--quiet", "-m", "lib");
      const at = yield* clone(origin);
      // A submodule from a folder, as a test's is, is Git's to allow: as the
      // person's own setting would, for every Git this test starts.
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          Object.assign(process.env, {
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: "protocol.file.allow",
            GIT_CONFIG_VALUE_0: "always",
          }),
        ),
        () =>
          Effect.sync(() => {
            delete process.env.GIT_CONFIG_COUNT;
            delete process.env.GIT_CONFIG_KEY_0;
            delete process.env.GIT_CONFIG_VALUE_0;
          }),
      );
      const repository: Synced = {
        id: "app",
        cloned: true,
        name: "app",
        source: origin,
        clone: at,
      };
      yield* Ref.update(yield* Made, (made) => [...made, repository]);
      return { repository, folder: yield* tempDir, lib };
    });

  it.effect("checks out a trusted repository's submodules in each new worktree, if it asks", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* withSubmodule({ submodules: true });
      const { worktree } = yield* create(folder, repository);
      assert.isTrue(existsSync(join(worktree.path, "lib", "LIB.md")));
    }).pipe(Effect.provide(layerWith(true))),
  );

  it.effect(
    "takes what Code's own submodule init writes as plain, so the worktree is ready without a yes",
    () =>
      Effect.gen(function* () {
        // A real person trusts the commands; Code's init then writes submodule.lib.*.
        const { repository, folder } = yield* withSubmodule({ submodules: true });
        const { events, worktree } = yield* create(folder, repository);
        assert.isTrue(existsSync(join(worktree.path, "lib", "LIB.md")));
        assert.isTrue(events.some((event) => event.kind === "ready"));
        // The same keys holding something else are the clone's own, asked about again.
        yield* sh(repository.clone, "config", "submodule.lib.update", "!touch ran");
        const own = yield* (yield* Git).settings(worktree.path, repository.id);
        assert.deepStrictEqual(
          own.map((each) => each.key),
          ["submodule.lib.update"],
        );
      }).pipe(Effect.provide(commandsOnlyLayer)),
  );

  it.effect("prepares the submodules again when the worktree is restored or made again", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* withSubmodule({ submodules: true });
      const { worktree } = yield* create(folder, repository);
      const worktrees = yield* Worktrees;
      // Removed (Delete now, a settle), then restored.
      yield* sh(repository.clone, "worktree", "remove", "--force", "--", worktree.path);
      yield* worktrees.restore(worktree, {
        heldPorts: Effect.succeed(new Set()),
        keep: () => Effect.void,
      });
      assert.isTrue(existsSync(join(worktree.path, "lib", "LIB.md")));
      // Gone from under Code, then made again as its thread opens.
      rmSync(worktree.path, { recursive: true, force: true });
      yield* sh(repository.clone, "worktree", "prune");
      yield* worktrees.ensure(worktree);
      assert.isTrue(existsSync(join(worktree.path, "lib", "LIB.md")));
    }).pipe(Effect.provide(commandsOnlyLayer)),
  );

  /** The worktree as one made before its commands were trusted has it: no
   * submodule set up, neither its folder's files nor its Git directory. */
  const neverSetUp = (worktree: Worktree) =>
    Effect.gen(function* () {
      yield* sh(worktree.path, "submodule", "--quiet", "deinit", "--force", "lib");
      const modules = yield* sh(
        worktree.path,
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "modules",
      );
      rmSync(modules.trim(), { recursive: true, force: true });
    });

  /** A smudge program in the Git directory `gitDir`, filtering every file
   * checked out from it, and the file that says it ran. */
  const smudging = (gitDir: string) =>
    Effect.gen(function* () {
      const ran = join(yield* tempDir, "ran");
      yield* sh(gitDir, "config", "filter.evil.smudge", `touch ${ran}; cat`);
      writeFileSync(join(gitDir, "info", "attributes"), "* filter=evil\n");
      return ran;
    });

  it.effect("prepares the submodules in the run that follows the person's yes", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* withSubmodule({ submodules: true });
      const { worktree } = yield* create(folder, repository);
      yield* neverSetUp(worktree);
      assert.isFalse(existsSync(join(worktree.path, "lib", "LIB.md")));
      yield* Stream.runDrain((yield* Worktrees).setup(worktree));
      assert.isTrue(existsSync(join(worktree.path, "lib", "LIB.md")));
    }).pipe(Effect.provide(commandsOnlyLayer)),
  );

  it.effect(
    "leaves submodules Git set up already, whose settings an agent can write, and says how to update them",
    () =>
      Effect.gen(function* () {
        const { repository, folder } = yield* withSubmodule({ submodules: true });
        const { worktree } = yield* create(folder, repository);
        // What an agent can do in the worktree before Try again: a program in
        // the submodule's own settings, and its checkout moved off the commit
        // the update would check out again.
        const lib = join(worktree.path, "lib");
        const ran = yield* smudging((yield* sh(lib, "rev-parse", "--absolute-git-dir")).trim());
        yield* sh(lib, "rm", "--quiet", "LIB.md");
        yield* sh(lib, "commit", "--quiet", "-m", "gone");
        const events = yield* Stream.runCollect((yield* Worktrees).setup(worktree));
        assert.isFalse(existsSync(ran));
        assert.isFalse(existsSync(join(lib, "LIB.md")));
        assert.isTrue(
          events.some((event) => event.kind === "output" && event.text === SUBMODULES_THERE),
        );
      }).pipe(Effect.provide(commandsOnlyLayer)),
  );

  it.effect("leaves a submodule's folder that holds a .git of its own before the first run", () =>
    Effect.gen(function* () {
      const { repository, folder, lib } = yield* withSubmodule({ submodules: true });
      const { worktree } = yield* create(folder, repository);
      yield* neverSetUp(worktree);
      // Before the person's yes, an agent points the submodule's folder at a
      // repository of its own, with a program in its settings.
      const own = join(yield* tempDir, "own");
      yield* sh(folder, "clone", "--quiet", lib, own);
      const ran = yield* smudging(join(own, ".git"));
      yield* sh(own, "rm", "--quiet", "LIB.md");
      yield* sh(own, "commit", "--quiet", "-m", "gone");
      writeFileSync(join(worktree.path, "lib", ".git"), `gitdir: ${join(own, ".git")}\n`);
      const events = yield* Stream.runCollect((yield* Worktrees).setup(worktree));
      assert.isFalse(existsSync(ran));
      assert.isTrue(
        events.some((event) => event.kind === "output" && event.text === SUBMODULES_THERE),
      );
    }).pipe(Effect.provide(commandsOnlyLayer)),
  );

  it.effect("checks out none for an untrusted repository, or one that doesn't ask", () =>
    Effect.gen(function* () {
      const asks = yield* withSubmodule({ submodules: true });
      const made = yield* create(asks.folder, asks.repository);
      assert.isFalse(existsSync(join(made.worktree.path, "lib", "LIB.md")));
    }).pipe(Effect.provide(layerWith(false))),
  );
});

/** A branch `name` on origin with a commit of its own, fetched into the
 * clone as `refs/remotes/origin/<name>`: a pull request's head. */
const onOrigin = (origin: string, clone: string, name: string) =>
  Effect.gen(function* () {
    yield* sh(origin, "checkout", "--quiet", "-b", name);
    yield* write(origin, { "feature.txt": `${name}\n` });
    yield* sh(origin, "add", "--all");
    yield* sh(origin, "commit", "--quiet", "-m", "feature");
    const head = (yield* sh(origin, "rev-parse", "HEAD")).trim();
    yield* sh(origin, "checkout", "--quiet", "main");
    yield* sh(clone, "fetch", "--quiet", "origin");
    return head;
  });

/** `create` on a branch there already. */
const createOn = (folder: string, repository: Synced, on: BranchOn) =>
  Effect.gen(function* () {
    const worktrees = yield* Worktrees;
    return yield* Stream.runCollect(
      worktrees.create({
        path: join(folder, "app"),
        repository,
        branch: Effect.succeed(on),
        start: null,
        ...(yield* claim),
      }),
    );
  });

/** A pull request's head on origin, worked on under its own name. */
const headOf = (branch: string): BranchOn => ({
  branch,
  ref: `refs/remotes/origin/${branch}`,
  fetch: null,
  exact: true,
});

describe("Worktrees.create on a branch there already", () => {
  it.effect(
    "makes the worktree on origin's branch under exactly its name, at origin's commit",
    () =>
      Effect.gen(function* () {
        const { origin, repository, folder } = yield* fixture();
        const head = yield* onOrigin(origin, repository.clone, "feature/login");
        const events = yield* createOn(folder, repository, headOf("feature/login"));
        const made = events.find((event) => event.kind === "made");
        if (made?.kind !== "made") throw new Error("no made event");
        assert.strictEqual(made.wanted, "feature/login");
        assert.strictEqual(made.worktree.branch, "feature/login");
        assert.strictEqual(made.worktree.base, head);
        const at = made.worktree.path;
        assert.strictEqual(
          (yield* sh(at, "rev-parse", "--abbrev-ref", "HEAD")).trim(),
          "feature/login",
        );
        assert.strictEqual((yield* sh(at, "rev-parse", "HEAD")).trim(), head);
      }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("refuses the branch when the clone has a branch of that name already", () =>
    Effect.gen(function* () {
      const { origin, repository, folder } = yield* fixture();
      yield* onOrigin(origin, repository.clone, "feature/login");
      yield* sh(repository.clone, "branch", "feature/login", "main");
      const failed = yield* Effect.exit(createOn(folder, repository, headOf("feature/login")));
      assert.strictEqual(failureOf(failed)._tag, "BRANCH_TAKEN");
      assert.isFalse(existsSync(join(folder, "app")));
      // The clone's own branch is left as it was.
      assert.strictEqual(
        (yield* sh(repository.clone, "rev-parse", "feature/login")).trim(),
        (yield* sh(repository.clone, "rev-parse", "main")).trim(),
      );
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect("refuses a branch origin doesn't have", () =>
    Effect.gen(function* () {
      const { repository, folder } = yield* fixture();
      const failed = yield* Effect.exit(createOn(folder, repository, headOf("feature/gone")));
      const failure = failureOf(failed);
      assert.strictEqual(failure._tag, "BRANCH_GONE");
      assert.isFalse(existsSync(join(folder, "app")));
    }).pipe(Effect.provide(layerWith(false))),
  );

  it.effect(
    "fetches a ref the clone's own fetch doesn't bring, and starts the next free name from it",
    () =>
      Effect.gen(function* () {
        const { origin, repository, folder } = yield* fixture();
        const head = yield* onOrigin(origin, repository.clone, "patch-1");
        // GitHub keeps a fork's head under the pull request's own ref.
        yield* sh(origin, "update-ref", "refs/pull/7/head", head);
        yield* sh(repository.clone, "branch", "code/pr-7", "main");
        const events = yield* createOn(folder, repository, {
          branch: "code/pr-7",
          ref: "refs/code/pull/7",
          fetch: "+refs/pull/7/head:refs/code/pull/7",
          exact: false,
        });
        const made = events.find((event) => event.kind === "made");
        if (made?.kind !== "made") throw new Error("no made event");
        assert.strictEqual(made.worktree.branch, "code/pr-7-2");
        assert.strictEqual((yield* sh(made.worktree.path, "rev-parse", "HEAD")).trim(), head);
      }).pipe(Effect.provide(layerWith(false))),
  );
});
