import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { capture } from "../../../src/domain/checkpoints/capture.ts";
import { type CommitEvent, Commits } from "../../../src/domain/commit/commit.ts";
import type { CommitFailed, Shown } from "../../../src/domain/commit/failures.ts";
import { RepositoryUntrusted } from "../../../src/domain/commit/failures.ts";
import { Git } from "../../../src/domain/git/git.ts";
import { Programs } from "../../../src/domain/programs.ts";
import type { Worktree } from "../../../src/domain/thread.ts";
import { commandsHash } from "../../../src/domain/worktrees/commands.ts";
import { nodePrograms } from "../node-programs.ts";
import {
  failureOf,
  gitLayer,
  gitOver,
  repo,
  sh,
  tempDir,
  trusted,
  trustedGitLayer,
  trustOf,
  untrusted,
  windowsGitLayer,
  worktreeOf,
  write,
} from "../testing.ts";

/** Trust that says yes to exactly the hashes in `trusted` (`null`: a repository
 * with no commands file), as the person's answers are when it is asked. */
const trusting = (trusted: readonly (string | null)[]) =>
  trustOf((_, hash) => Effect.sync(() => trusted.includes(hash)));

/** Git over trust in every setting and hook of the clone's: the hooks
 * these tests write are the person's, read and trusted. */
const hooksTrusted = gitOver(
  trustOf(
    () => Effect.succeed(true),
    () => true,
  ),
);

const layerTrusting = (trusted: readonly (string | null)[]) =>
  Commits.layer.pipe(Layer.provideMerge(trusting(trusted)), Layer.provideMerge(hooksTrusted));

/** The person trusts the repository, which has no commands file. */
const layer = layerTrusting([null]);

const setupWith = (files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const origin = yield* repo({ "a.txt": "one\n", "b.txt": "one\n", ...files });
    const folder = yield* tempDir;
    return yield* worktreeOf(origin, folder);
  });

const setup = setupWith({});

/** What the commit dialog shows now, the person picking `files`. */
const show = (worktree: Worktree, ...files: [string, ...string[]]) =>
  Effect.gen(function* () {
    const now = yield* capture(worktree.path, worktree.repositoryId);
    return {
      worktree,
      head: now.head as string,
      branch: now.branch,
      tree: now.tree,
      files,
    } satisfies Shown & { worktree: Worktree };
  });

const commit = (shown: Shown & { worktree: Worktree }, newBranch?: string) =>
  Effect.gen(function* () {
    const commits = yield* Commits;
    return yield* Stream.runCollect(
      commits.commit(shown.worktree, {
        shown: { head: shown.head, branch: shown.branch, tree: shown.tree, files: shown.files },
        message: "Change a",
        ...(newBranch ? { newBranch } : {}),
      }),
    );
  });

const hook = (worktree: Worktree, script: string) => {
  const path = join(worktree.clone, ".git", "hooks", "pre-commit");
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
};

describe("Commits", () => {
  it.effect("commits long picked paths within the Windows command-line limit", () =>
    Effect.gen(function* () {
      const files = Array.from(
        { length: 220 },
        (_, n) => `${String(n).padStart(3, "0")}-${"p".repeat(180)}.txt`,
      ) as [string, ...string[]];
      const worktree = yield* setupWith(Object.fromEntries(files.map((file) => [file, "one\n"])));
      yield* write(worktree.path, Object.fromEntries(files.map((file) => [file, "two\n"])));
      assert.strictEqual(
        (yield* commit(yield* show(worktree, ...files))).at(-1)?.kind,
        "committed",
      );
      assert.strictEqual(yield* sh(worktree.path, "show", `HEAD:${files.at(-1)}`), "two\n");
    }).pipe(
      Effect.provide(
        Commits.layer.pipe(
          Layer.provideMerge(trusting([null])),
          Layer.provideMerge(windowsGitLayer),
        ),
      ),
    ),
  );

  it.effect("names the current branch when trust or shown state changes after switch", () =>
    Effect.gen(function* () {
      for (const mode of ["trust", "stale"]) {
        const worktree = yield* setupWith({ ".matter/code.json": '{"setup":"echo setup"}' });
        const real = yield* Git;
        let trusted = true;
        const runner = Layer.succeed(Git, {
          ...real,
          run: (args, call) =>
            real.run(args, call).pipe(
              Effect.tap(() => {
                if (args[0] !== "switch") return Effect.void;
                if (mode === "trust") {
                  trusted = false;
                  return Effect.void;
                }
                return real
                  .run(["switch", "--quiet", "-c", "code/moved"], call)
                  .pipe(Effect.asVoid);
              }),
            ),
        });
        yield* write(worktree.path, { "a.txt": "two\n" });
        const shown = yield* show(worktree, "a.txt").pipe(Effect.provide(untrusted));
        const failure = failureOf(
          yield* Effect.exit(
            commit(shown, "code/fix").pipe(
              Effect.provide(
                Commits.layer.pipe(
                  Layer.provideMerge(trustOf(() => Effect.sync(() => trusted))),
                  Layer.provideMerge(runner),
                ),
              ),
            ),
          ),
        );
        assert.deepInclude(failure, {
          _tag: mode === "trust" ? "REPOSITORY_UNTRUSTED" : "COMMIT_STALE",
          branch: mode === "trust" ? "code/fix" : "code/moved",
        });
      }
    }).pipe(Effect.provide(gitLayer)),
  );

  it.effect("does not inherit trust when another repository reuses the name", () =>
    Effect.gen(function* () {
      const first = {
        ...(yield* setupWith({ ".matter/code.json": '{"setup":"echo setup"}' })),
        repositoryId: "first",
      };
      const replacement = {
        ...(yield* setupWith({ ".matter/code.json": '{"setup":"echo setup"}' })),
        repositoryId: "replacement",
      };
      yield* write(first.path, { "a.txt": "first\n" });
      assert.strictEqual((yield* commit(yield* show(first, "a.txt"))).at(-1)?.kind, "committed");
      yield* write(replacement.path, { "a.txt": "second\n" });
      const failure = failureOf(yield* Effect.exit(commit(yield* show(replacement, "a.txt"))));
      assert.strictEqual(failure._tag, "REPOSITORY_UNTRUSTED");
    }).pipe(
      Effect.provide(
        Commits.layer.pipe(
          Layer.provideMerge(trustOf((id) => Effect.succeed(id === "app" || id === "first"))),
          Layer.provideMerge(gitLayer),
        ),
      ),
    ),
  );

  it.effect("keeps hook output that looks like a fetch failure on the commit", () =>
    Effect.gen(function* () {
      for (const output of [
        "connection refused",
        "permission denied (publickey)",
        "not a valid object name",
      ]) {
        const worktree = yield* setup;
        hook(worktree, `echo '${output}' >&2; exit 1`);
        yield* write(worktree.path, { "a.txt": "two\n" });
        const failure = failureOf(
          yield* Effect.exit(commit(yield* show(worktree, "a.txt"), "code/fix")),
        );
        assert.deepInclude(failure, { _tag: "COMMIT_FAILED", branch: "code/fix" });
        assert.include((failure as CommitFailed).output, output);
      }
    }).pipe(Effect.provide(layer)),
  );

  it.effect("commits the picked files as shown and leaves the rest as they are", () =>
    Effect.gen(function* () {
      const worktree = yield* setup;
      yield* write(worktree.path, { "a.txt": "two\n", "b.txt": "two\n" });
      const events = yield* commit(yield* show(worktree, "a.txt"));
      const done = events.at(-1);
      assert.strictEqual(done?.kind, "committed");
      assert.strictEqual(yield* sh(worktree.path, "show", "HEAD:a.txt"), "two\n");
      assert.strictEqual(yield* sh(worktree.path, "show", "HEAD:b.txt"), "one\n");
      assert.strictEqual(yield* sh(worktree.path, "diff", "--name-only"), "b.txt\n");
      assert.strictEqual(yield* sh(worktree.path, "log", "-1", "--format=%s"), "Change a\n");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps what else the person staged staged, and out of the commit", () =>
    Effect.gen(function* () {
      const worktree = yield* setup;
      yield* write(worktree.path, { "a.txt": "two\n", "b.txt": "staged\n" });
      yield* sh(worktree.path, "add", "b.txt");
      yield* write(worktree.path, { "b.txt": "staged, then edited\n" });
      yield* commit(yield* show(worktree, "a.txt"));
      assert.strictEqual(yield* sh(worktree.path, "show", "HEAD:b.txt"), "one\n");
      assert.strictEqual(yield* sh(worktree.path, "show", ":b.txt"), "staged\n");
      assert.strictEqual(yield* sh(worktree.path, "diff", "--cached", "--name-only"), "b.txt\n");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses when the worktree switched branch since it was shown", () =>
    Effect.gen(function* () {
      const worktree = yield* setup;
      yield* write(worktree.path, { "a.txt": "two\n" });
      const shown = yield* show(worktree, "a.txt");
      yield* sh(worktree.path, "switch", "--quiet", "-c", "elsewhere");
      const failure = failureOf(yield* Effect.exit(commit(shown)));
      assert.strictEqual(failure._tag, "COMMIT_STALE");
      assert.strictEqual((yield* sh(worktree.path, "rev-parse", "HEAD")).trim(), worktree.base);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("says where it landed when the branch switched as Git wrote (C)", () =>
    Effect.gen(function* () {
      const worktree = yield* setup;
      yield* write(worktree.path, { "a.txt": "two\n" });
      const shown = yield* show(worktree, "a.txt");
      // Something outside Code moves HEAD after Code's last look, as Git commits.
      hook(worktree, "git branch elsewhere && git symbolic-ref HEAD refs/heads/elsewhere");
      const failure = failureOf(yield* Effect.exit(commit(shown)));
      const landed = (yield* sh(worktree.path, "rev-parse", "elsewhere")).trim();
      assert.deepInclude(failure, {
        _tag: "COMMIT_LANDED_ELSEWHERE",
        commit: landed,
        branch: "elsewhere",
        expected: shown.branch,
      });
      assert.strictEqual(
        (yield* sh(worktree.path, "rev-parse", shown.branch as string)).trim(),
        worktree.base,
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("names the commit Git made, though the branch moved right after it (C)", () =>
    Effect.gen(function* () {
      const worktree = yield* setup;
      yield* write(worktree.path, { "a.txt": "two\n" });
      yield* sh(worktree.path, "branch", "older");
      const shown = yield* show(worktree, "a.txt");
      // Right after Git commits, something outside Code puts HEAD on an older branch.
      const after = join(worktree.clone, ".git", "hooks", "post-commit");
      writeFileSync(after, "#!/bin/sh\ngit symbolic-ref HEAD refs/heads/older\n");
      chmodSync(after, 0o755);
      const events = yield* commit(shown);
      const made = (yield* sh(worktree.path, "rev-parse", shown.branch as string)).trim();
      assert.notStrictEqual(made, worktree.base);
      assert.deepInclude(events.at(-1), {
        kind: "committed",
        commit: made,
        branch: shown.branch ?? "",
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("commits a deletion and an added file", () =>
    Effect.gen(function* () {
      const worktree = yield* setup;
      yield* sh(worktree.path, "rm", "--quiet", "a.txt");
      yield* write(worktree.path, { "c.txt": "new\n" });
      yield* commit(yield* show(worktree, "a.txt", "c.txt"));
      assert.strictEqual(
        yield* sh(worktree.path, "ls-tree", "--name-only", "HEAD"),
        "b.txt\nc.txt\n",
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses when a picked file changed since it was shown, not an unpicked one", () =>
    Effect.gen(function* () {
      const worktree = yield* setup;
      yield* write(worktree.path, { "a.txt": "two\n" });
      const shown = yield* show(worktree, "a.txt");
      yield* write(worktree.path, { "b.txt": "agent\n" });
      assert.strictEqual((yield* commit(shown)).at(-1)?.kind, "committed");
      yield* write(worktree.path, { "a.txt": "three\n" });
      const again = yield* show(worktree, "a.txt");
      yield* write(worktree.path, { "a.txt": "agent\n" });
      const failure = failureOf(yield* Effect.exit(commit(again)));
      assert.deepInclude(failure, { _tag: "COMMIT_STALE", moved: "a.txt" });
      assert.strictEqual(yield* sh(worktree.path, "show", "HEAD:a.txt"), "two\n");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("guards the default branch, and commits on a new branch instead", () =>
    Effect.gen(function* () {
      const worktree = yield* setup;
      // As if the worktree's branch were the repository's default one.
      yield* sh(
        worktree.clone,
        "update-ref",
        `refs/remotes/origin/${worktree.branch}`,
        "origin/main",
      );
      yield* sh(
        worktree.clone,
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        `refs/remotes/origin/${worktree.branch}`,
      );
      yield* write(worktree.path, { "a.txt": "two\n" });
      const shown = yield* show(worktree, "a.txt");
      assert.include(String(yield* Effect.exit(commit(shown))), "COMMIT_ON_DEFAULT_BRANCH");
      const events = yield* commit(shown, "code/fix");
      assert.deepInclude(events.at(-1), { kind: "committed", branch: "code/fix" });
      assert.strictEqual(yield* sh(worktree.path, "show", `${worktree.branch}:a.txt`), "one\n");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("takes a new branch only by a name Git takes, never as an option", () =>
    Effect.gen(function* () {
      const worktree = yield* setup;
      yield* write(worktree.path, { "a.txt": "two\n" });
      const shown = yield* show(worktree, "a.txt");
      for (const name of ["--orphan", "two words", "-c"]) {
        const failure = failureOf(yield* Effect.exit(commit(shown, name)));
        assert.deepInclude(failure, { _tag: "BRANCH_INVALID", branch: name });
      }
      assert.strictEqual((yield* sh(worktree.path, "branch", "--show-current")).trim(), "code/app");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("runs the person's hooks, and what a hook changes goes in", () =>
    Effect.gen(function* () {
      const worktree = yield* setup;
      hook(worktree, "echo formatted >> a.txt && git add a.txt");
      yield* write(worktree.path, { "a.txt": "two\n", "b.txt": "two\n" });
      const events = yield* commit(yield* show(worktree, "a.txt", "b.txt"));
      assert.strictEqual(yield* sh(worktree.path, "show", "HEAD:a.txt"), "two\nformatted\n");
      // The tree Code handed Git differs from the commit's by exactly what the hook changed.
      const committed = events.at(-1);
      if (committed?.kind !== "committed") throw new Error("not committed");
      assert.strictEqual(
        yield* sh(worktree.path, "diff", "--name-only", committed.handed, "HEAD^{tree}"),
        "a.txt\n",
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("leaves nothing staged against what a hook added to the commit", () =>
    Effect.gen(function* () {
      const worktree = yield* setup;
      hook(worktree, "echo made > generated.txt && git add generated.txt");
      yield* write(worktree.path, { "a.txt": "two\n" });
      yield* commit(yield* show(worktree, "a.txt"));
      assert.strictEqual(yield* sh(worktree.path, "show", "HEAD:generated.txt"), "made\n");
      assert.strictEqual(yield* sh(worktree.path, "diff", "--cached", "--name-only"), "");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("fails with Git's output when a hook refuses, the picked files still staged", () =>
    Effect.gen(function* () {
      const worktree = yield* setup;
      hook(worktree, "echo 'lint: 3 problems' >&2; exit 1");
      yield* write(worktree.path, { "a.txt": "two\n", "b.txt": "two\n" });
      const failure = failureOf(yield* Effect.exit(commit(yield* show(worktree, "a.txt"))));
      assert.strictEqual(failure._tag, "COMMIT_FAILED");
      assert.include((failure as CommitFailed).output, "lint: 3 problems");
      assert.strictEqual(yield* sh(worktree.path, "diff", "--cached", "--name-only"), "a.txt\n");
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "offers no command after a hook's failure: Try again commits the picked files alone",
    () =>
      Effect.gen(function* () {
        const worktree = yield* setup;
        const failed = join(worktree.clone, "..", "failed-once");
        hook(
          worktree,
          `[ -e '${failed}' ] && exit 0; touch '${failed}'; echo 'lint failed' >&2; exit 1`,
        );
        yield* write(worktree.path, { "a.txt": "two\n", "b.txt": "two\n" });
        // The person staged b.txt themselves; only a.txt is picked.
        yield* sh(worktree.path, "add", "b.txt");
        const shown = yield* show(worktree, "a.txt");
        const failure = failureOf(yield* Effect.exit(commit(shown)));
        assert.strictEqual(failure._tag, "COMMIT_FAILED");
        // Nothing to run by hand: a commit in a terminal would take b.txt too.
        assert.notProperty(failure, "command");
        // Try again: the same picked files, committed by Code again.
        assert.strictEqual((yield* commit(shown)).at(-1)?.kind, "committed");
        assert.strictEqual(
          yield* sh(worktree.path, "show", "--name-only", "--format=", "HEAD"),
          "a.txt\n",
        );
        assert.strictEqual(yield* sh(worktree.path, "diff", "--cached", "--name-only"), "b.txt\n");
      }).pipe(Effect.provide(layer)),
  );

  it.effect("refuses before the person trusts the repository, and its hooks never run", () =>
    Effect.gen(function* () {
      const worktree = yield* setupWith({ ".matter/code.json": '{"setup":"echo setup"}' });
      const ran = join(worktree.clone, "..", "hook-ran");
      hook(worktree, `touch '${ran}'`);
      yield* write(worktree.path, { "a.txt": "two\n" });
      const failure = failureOf(yield* Effect.exit(commit(yield* show(worktree, "a.txt"))));
      assert.isTrue(failure instanceof RepositoryUntrusted);
      assert.deepInclude(failure, {
        commands: "untrusted",
        hash: commandsHash('{"setup":"echo setup"}'),
      });
      assert.isFalse(existsSync(ran));
      assert.strictEqual((yield* sh(worktree.path, "rev-parse", "HEAD")).trim(), worktree.base);
    }).pipe(Effect.provide(layerTrusting([]))),
  );

  it.effect("refuses a commit on a new branch before the person trusts, leaving the branch", () =>
    Effect.gen(function* () {
      const worktree = yield* setupWith({ ".matter/code.json": '{"setup":"echo setup"}' });
      yield* write(worktree.path, { "a.txt": "two\n" });
      const failure = failureOf(
        yield* Effect.exit(commit(yield* show(worktree, "a.txt"), "code/fix")),
      );
      assert.isTrue(failure instanceof RepositoryUntrusted);
      assert.strictEqual(
        (yield* sh(worktree.path, "symbolic-ref", "--short", "HEAD")).trim(),
        worktree.branch,
      );
    }).pipe(Effect.provide(layerTrusting([]))),
  );

  it.effect(
    "refuses a commit on a new branch for a hook not trusted, leaving the branch and the index",
    () =>
      Effect.gen(function* () {
        const worktree = yield* setup;
        const ran = join(worktree.clone, "..", "hook-ran");
        hook(worktree, `touch '${ran}'`);
        yield* write(worktree.path, { "a.txt": "two\n" });
        const failure = failureOf(
          yield* Effect.exit(commit(yield* show(worktree, "a.txt"), "code/fix")),
        );
        assert.deepInclude(failure, { _tag: "GIT_SETTINGS_UNTRUSTED" });
        assert.strictEqual(
          (yield* sh(worktree.path, "symbolic-ref", "--short", "HEAD")).trim(),
          worktree.branch,
        );
        assert.strictEqual(yield* sh(worktree.path, "diff", "--cached", "--name-only"), "");
        assert.strictEqual(yield* sh(worktree.path, "branch", "--list", "code/fix"), "");
        assert.isFalse(existsSync(ran));
      }).pipe(
        // The repository is trusted; the hook in its clone isn't.
        Effect.provide(
          Commits.layer.pipe(
            Layer.provideMerge(trusting([null])),
            Layer.provideMerge(gitOver(untrusted)),
          ),
        ),
      ),
  );

  const said: (string | null)[] = [null];
  it.effect("asks trust for the commands text once there is one, not for the repository", () =>
    Effect.gen(function* () {
      const text = JSON.stringify({ setup: "true" });
      const worktree = yield* setupWith({ ".matter/code.json": text });
      yield* write(worktree.path, { "a.txt": "two\n" });
      const shown = yield* show(worktree, "a.txt");
      const refused = failureOf(yield* Effect.exit(commit(shown)));
      assert.deepInclude(refused, { commands: "untrusted", hash: commandsHash(text) });
      said.push(commandsHash(text));
      assert.strictEqual((yield* commit(shown)).at(-1)?.kind, "committed");
    }).pipe(Effect.provide(layerTrusting(said))),
  );

  it.effect("names the new branch the worktree is left on when its commit fails", () =>
    Effect.gen(function* () {
      const worktree = yield* setup;
      hook(worktree, "exit 1");
      yield* write(worktree.path, { "a.txt": "two\n" });
      const failure = failureOf(
        yield* Effect.exit(commit(yield* show(worktree, "a.txt"), "code/fix")),
      );
      assert.deepInclude(failure, { _tag: "COMMIT_FAILED", branch: "code/fix" });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("signs as the person's config says, and fails plainly when signing can't", () =>
    Effect.gen(function* () {
      const worktree = yield* setup;
      const signer = join(worktree.clone, "..", "sign.sh");
      writeFileSync(signer, "#!/bin/sh\necho 'no passphrase without a terminal' >&2\nexit 2\n");
      chmodSync(signer, 0o755);
      yield* sh(worktree.clone, "config", "commit.gpgSign", "true");
      yield* sh(worktree.clone, "config", "gpg.program", signer);
      yield* write(worktree.path, { "a.txt": "two\n" });
      const failure = failureOf(yield* Effect.exit(commit(yield* show(worktree, "a.txt"))));
      assert.strictEqual(failure._tag, "COMMIT_FAILED");
      assert.include((failure as CommitFailed).output, "no passphrase without a terminal");
      // Signing settings in the clone are its own, which the person trusted here.
    }).pipe(
      Effect.provide(
        Commits.layer.pipe(Layer.provideMerge(trusted), Layer.provideMerge(trustedGitLayer)),
      ),
    ),
  );
});

/** Commits whose `git commit` says when it started. */
const signalledCommits = Effect.gen(function* () {
  const started = yield* Deferred.make<void>();
  const real = yield* Effect.provide(Effect.service(Programs), nodePrograms);
  const programs = Layer.succeed(
    Programs,
    Programs.of({
      command: (file, args, options) =>
        real
          .command(file, args, options)
          .pipe(
            Effect.tap(() =>
              args.includes("commit") ? Deferred.succeed(started, undefined) : Effect.void,
            ),
          ),
    }),
  );
  return {
    started,
    layer: Commits.layer.pipe(
      Layer.provideMerge(trusting([null])),
      Layer.provideMerge(
        Git.layer.pipe(
          Layer.provide(
            trustOf(
              () => Effect.succeed(true),
              () => true,
            ),
          ),
          Layer.provideMerge(programs),
        ),
      ),
    ),
  };
});

describe("Commits, while Git waits", () => {
  it.effect("says it is still waiting after 10 s, then commits", () =>
    Effect.gen(function* () {
      const { started, layer: signalled } = yield* signalledCommits;
      const worktree = yield* setup.pipe(Effect.provide(gitLayer));
      const release = join(worktree.clone, "..", "release");
      hook(worktree, `while [ ! -f '${release}' ]; do sleep 0.05; done`);
      yield* write(worktree.path, { "a.txt": "two\n" });
      const shown = yield* show(worktree, "a.txt").pipe(Effect.provide([gitLayer, untrusted]));
      const events = yield* Queue.unbounded<CommitEvent>();
      const fiber = yield* Effect.forkScoped(
        Effect.gen(function* () {
          const commits = yield* Commits;
          yield* commits
            .commit(shown.worktree, {
              shown: {
                head: shown.head,
                branch: shown.branch,
                tree: shown.tree,
                files: shown.files,
              },
              message: "Waited",
            })
            .pipe(Stream.runForEach((event) => Queue.offer(events, event)));
        }).pipe(Effect.provide(signalled)),
      );
      yield* Deferred.await(started);
      yield* TestClock.adjust("10 seconds");
      assert.deepStrictEqual(yield* Queue.take(events), { kind: "still waiting" });
      writeFileSync(release, "");
      yield* Fiber.join(fiber);
      assert.strictEqual((yield* Queue.take(events)).kind, "committed");
    }),
  );

  it.effect("ends a waiting commit when it is cancelled, nothing committed", () =>
    Effect.gen(function* () {
      const { started, layer: signalled } = yield* signalledCommits;
      const worktree = yield* setup.pipe(Effect.provide(gitLayer));
      hook(worktree, "sleep 600");
      yield* write(worktree.path, { "a.txt": "two\n" });
      const shown = yield* show(worktree, "a.txt").pipe(Effect.provide([gitLayer, untrusted]));
      const fiber = yield* Effect.forkScoped(
        Effect.gen(function* () {
          const commits = yield* Commits;
          return yield* Stream.runCollect(
            commits.commit(shown.worktree, {
              shown: {
                head: shown.head,
                branch: shown.branch,
                tree: shown.tree,
                files: shown.files,
              },
              message: "Cancelled",
            }),
          );
        }).pipe(Effect.provide(signalled)),
      );
      yield* Deferred.await(started);
      // No time passes: the cancel alone ends it.
      yield* Fiber.interrupt(fiber);
      assert.strictEqual(
        (yield* sh(worktree.path, "rev-parse", "HEAD").pipe(Effect.provide(gitLayer))).trim(),
        worktree.base,
      );
    }),
  );

  it.effect("ends Git after 10 minutes, saying it can't tell whether Git committed", () =>
    Effect.gen(function* () {
      const { started, layer: signalled } = yield* signalledCommits;
      const worktree = yield* setup.pipe(Effect.provide(gitLayer));
      hook(worktree, "sleep 600");
      yield* write(worktree.path, { "a.txt": "two\n" });
      const shown = yield* show(worktree, "a.txt").pipe(Effect.provide([gitLayer, untrusted]));
      const fiber = yield* Effect.forkScoped(
        Effect.exit(
          Effect.gen(function* () {
            const commits = yield* Commits;
            return yield* Stream.runCollect(
              commits.commit(shown.worktree, {
                shown: {
                  head: shown.head,
                  branch: shown.branch,
                  tree: shown.tree,
                  files: shown.files,
                },
                message: "Never",
                newBranch: "code/timed",
              }),
            );
          }).pipe(Effect.provide(signalled)),
        ),
      );
      yield* Deferred.await(started);
      yield* TestClock.adjust("10 minutes");
      const failure = failureOf(yield* Fiber.join(fiber));
      assert.deepInclude(failure, { _tag: "COMMIT_TIMED_OUT", branch: "code/timed" });
      // A hook's own `update-ref` could have put HEAD back: the words don't claim.
      assert.notInclude(failure.message, "nothing was committed");
      assert.include(failure.message, "can't tell whether it committed");
      assert.strictEqual(
        (yield* sh(worktree.path, "rev-parse", "HEAD").pipe(Effect.provide(gitLayer))).trim(),
        worktree.base,
      );
    }),
  );
});
