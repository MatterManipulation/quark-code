import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { classify } from "../../../src/domain/git/failures.ts";
import { Git, type GitCall, reasonOf, SUBCOMMANDS } from "../../../src/domain/git/git.ts";
import { Programs } from "../../../src/domain/programs.ts";
import {
  clone,
  gitLayer,
  repo,
  sh,
  signalledPrograms,
  tempDir,
  trustedGitLayer,
  untrusted,
  write,
} from "../testing.ts";

const failureOf = <A, E>(exit: Exit.Exit<A, E>) => {
  assert.isTrue(Exit.isFailure(exit));
  const failure = Exit.isFailure(exit)
    ? exit.cause.reasons.find((r) => r._tag === "Fail")
    : undefined;
  return (failure as { error: E & { _tag: string } } | undefined)?.error;
};

/** A repository with a change Git shows through `program`, its external
 * diff, whose output and error go straight to Git's: so a command Code knows
 * (`diff --ext-diff`) runs a program of the test's, as Git's child. */
const through = (program: string, files: Readonly<Record<string, string>> = {}) =>
  Effect.gen(function* () {
    const dir = yield* repo({ f: "f\n", ...files });
    yield* write(dir, { f: "changed\n" });
    return { dir, args: ["-c", `diff.external=${program}; true`, "diff", "--ext-diff"] };
  });

describe("Git", () => {
  it.effect("names the command it ran without a URL's userinfo in its failure", () =>
    Effect.gen(function* () {
      const into = join(yield* tempDir, "app");
      // Nothing listens on this computer's port 9: Git fails at once, naming the command.
      const failure = yield* Effect.flip(
        (yield* Git).run(["clone", "https://user:secret@127.0.0.1:9/app.git", into], {
          cwd: yield* tempDir,
          repository: null,
          kind: "clone",
        }),
      );
      assert.deepInclude(failure, { command: "git clone https://127.0.0.1:9/app.git" });
    }).pipe(Effect.provide(gitLayer)),
  );

  it.effect(
    "starts no command in a clone whose own settings aren't trusted: a missing object is never fetched for",
    () =>
      Effect.gen(function* () {
        const at = yield* clone(yield* repo());
        const marker = join(yield* tempDir, "ran");
        // A clone made partial fetches an object it lacks, with the program its settings name.
        yield* sh(at, "config", "remote.origin.promisor", "true");
        yield* sh(at, "config", "remote.origin.partialclonefilter", "blob:none");
        yield* sh(at, "config", "remote.origin.uploadpack", `touch '${marker}'; git-upload-pack`);
        const missing = (git: Git["Service"]) =>
          git.run(["cat-file", "blob", "1".repeat(40)], {
            cwd: at,
            repository: "app",
            ok: [1, 128],
          });
        const refused = yield* Effect.flip(missing(yield* Git));
        assert.deepInclude(refused, {
          _tag: "GIT_SETTINGS_UNTRUSTED",
          keys: [
            "remote.origin.partialclonefilter",
            "remote.origin.promisor",
            "remote.origin.uploadpack",
          ],
        });
        assert.isFalse(existsSync(marker));
        // Trusted, the same read reaches that program: the settings are live.
        yield* Effect.flatMap(Git, missing).pipe(Effect.provide(trustedGitLayer));
        assert.isTrue(existsSync(marker));
      }).pipe(Effect.provide(gitLayer)),
  );

  it.live("ends Git and its children as soon as output passes its limit", () =>
    Effect.gen(function* () {
      const { dir, args } = yield* through("cat big.txt; sleep 1; echo done > after", {
        "big.txt": "x".repeat(10_000),
      });
      const failure = failureOf(
        yield* Effect.exit((yield* Git).run(args, { cwd: dir, repository: null, limit: 1000 })),
      );
      assert.strictEqual(failure?._tag, "GIT_OUTPUT_TOO_LARGE");
      assert.isFalse(existsSync(join(dir, "after")));
    }).pipe(Effect.provide(gitLayer)),
  );

  it.effect("lets a progressing fetch outlive its silence deadline", () =>
    Effect.gen(function* () {
      const folder = yield* tempDir;
      const first = join(folder, "first");
      const second = join(folder, "second");
      const { dir, args } = yield* through(
        `echo phase1 >&2; while [ ! -f '${first}' ]; do sleep 0.02; done; echo phase2 >&2; while [ ! -f '${second}' ]; do sleep 0.02; done`,
      );
      const heard = yield* Queue.unbounded<string>();
      const git = yield* Git;
      const fiber = yield* Effect.forkScoped(
        Effect.exit(
          git.run(args, {
            cwd: dir,
            repository: null,
            kind: "fetch",
            progress: (line) =>
              line.startsWith("phase") ? Queue.offer(heard, line).pipe(Effect.asVoid) : Effect.void,
          }),
        ),
      );
      yield* Queue.take(heard);
      yield* TestClock.adjust("4 minutes");
      writeFileSync(first, "");
      yield* Queue.take(heard);
      yield* TestClock.adjust("4 minutes");
      writeFileSync(second, "");
      assert.isTrue(Exit.isSuccess(yield* Fiber.join(fiber)));
    }).pipe(Effect.provide(gitLayer)),
  );

  it("a clone's reason leaves out the line that only names where Code clones into", () => {
    assert.strictEqual(
      reasonOf(
        "Cloning into '/data/c/.clone-Ux/new'...\nremote: Repository not found.\nfatal: repository 'https://example.invalid/a.git/' not found\n",
      ),
      "remote: Repository not found.\nfatal: repository 'https://example.invalid/a.git/' not found",
    );
    assert.strictEqual(reasonOf("fatal: not a git repository\n"), "fatal: not a git repository");
  });

  it.effect("answers what a command printed", () =>
    Effect.gen(function* () {
      const dir = yield* repo();
      const git = yield* Git;
      const branch = yield* git.read(["symbolic-ref", "--short", "HEAD"], {
        cwd: dir,
        repository: null,
      });
      assert.strictEqual(branch.trim(), "main");
    }).pipe(Effect.provide(gitLayer)),
  );

  it.effect("codes a failure from Git's own words and keeps them", () =>
    Effect.gen(function* () {
      const dir = yield* repo();
      const git = yield* Git;
      const failure = failureOf(
        yield* Effect.exit(git.read(["diff", "nowhere"], { cwd: dir, repository: null })),
      );
      assert.strictEqual(failure?._tag, "GIT_REF_NOT_FOUND");
      assert.match((failure as unknown as { output: string }).output, /unknown revision/);
    }).pipe(Effect.provide(gitLayer)),
  );

  it.effect("answers the exit codes a call names as answers", () =>
    Effect.gen(function* () {
      const dir = yield* repo();
      const git = yield* Git;
      const ran = yield* git.run(["merge-base", "--is-ancestor", "HEAD", "HEAD~0^{tree}"], {
        cwd: dir,
        repository: null,
        ok: [1, 128],
      });
      assert.notStrictEqual(ran.code, 0);
    }).pipe(Effect.provide(gitLayer)),
  );

  it.effect("refuses output past its limit rather than answering part of it", () =>
    Effect.gen(function* () {
      const dir = yield* repo({ "big.txt": "x".repeat(10_000) });
      const git = yield* Git;
      const failure = failureOf(
        yield* Effect.exit(
          git.read(["cat-file", "-p", "HEAD:big.txt"], { cwd: dir, repository: null, limit: 1000 }),
        ),
      );
      assert.strictEqual(failure?._tag, "GIT_OUTPUT_TOO_LARGE");
    }).pipe(Effect.provide(gitLayer)),
  );

  it.effect("says a missing folder is missing", () =>
    Effect.gen(function* () {
      const dir = yield* tempDir;
      const git = yield* Git;
      const failure = failureOf(
        yield* Effect.exit(git.read(["status"], { cwd: join(dir, "gone"), repository: null })),
      );
      assert.strictEqual(failure?._tag, "FOLDER_MISSING");
    }).pipe(Effect.provide(gitLayer)),
  );

  it.effect("ends a command at its deadline, and all it started", () =>
    Effect.gen(function* () {
      const { started, layer } = yield* signalledPrograms;
      const { dir, args } = yield* through("sleep 60").pipe(Effect.provide(gitLayer));
      const hang = Effect.gen(function* () {
        const git = yield* Git;
        return yield* git.read(args, { cwd: dir, repository: null });
      }).pipe(Effect.provide(layer));
      const fiber = yield* Effect.forkScoped(Effect.exit(hang));
      yield* Deferred.await(started);
      yield* TestClock.adjust("61 seconds");
      // Joining returns only once the sleep, Git's child, has ended too.
      const failure = failureOf(yield* Fiber.join(fiber));
      assert.strictEqual(failure?._tag, "GIT_TIMEOUT");
    }),
  );

  it.effect("runs all of many commands asked for at once, though Matter takes 32", () =>
    Effect.gen(function* () {
      const cwd = yield* tempDir;
      let running = 0;
      // Each takes 40 s: one that waits for two others would pass its deadline, had it begun.
      const slow = Layer.succeed(
        Programs,
        Programs.of({
          command: () =>
            Effect.gen(function* () {
              if (running === 32)
                return yield* Effect.fail({ _tag: "COMMAND_BUSY", message: "Too many commands" });
              yield* Effect.acquireRelease(
                Effect.sync(() => (running += 1)),
                () => Effect.sync(() => (running -= 1)),
              );
              const exited = Effect.as(Effect.sleep("40 seconds"), {
                kind: "exited",
                code: 0,
              } as const);
              return { stdout: Stream.empty, stderr: Stream.empty, exited };
            }),
        }),
      );
      const all = Effect.gen(function* () {
        const git = yield* Git;
        const one = git.run(["--version"], { cwd, repository: null });
        return yield* Effect.all(
          Array.from({ length: 40 }, () => one),
          { concurrency: "unbounded" },
        );
      }).pipe(
        Effect.provide(
          Layer.fresh(Git.layer).pipe(Layer.provide(untrusted), Layer.provideMerge(slow)),
        ),
      );
      const fiber = yield* Effect.forkScoped(all);
      yield* TestClock.adjust("5 minutes");
      assert.lengthOf(yield* Fiber.join(fiber), 40);
    }),
  );

  it.live("runs a write to its end when its caller goes away", () =>
    Effect.gen(function* () {
      const { started, layer } = yield* signalledPrograms;
      const { dir, args } = yield* through("sleep 0.5 && echo > done").pipe(
        Effect.provide(gitLayer),
      );
      const write = Effect.gen(function* () {
        const git = yield* Git;
        return yield* git.read(args, { cwd: dir, repository: null, kind: "write" });
      }).pipe(Effect.provide(layer));
      const fiber = yield* Effect.forkScoped(write);
      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);
      assert.isTrue(existsSync(join(dir, "done")));
    }),
  );

  it.live("ends a read when its caller goes away", () =>
    Effect.gen(function* () {
      const { started, layer } = yield* signalledPrograms;
      const { dir, args } = yield* through("sleep 2 && echo > done").pipe(Effect.provide(gitLayer));
      const read = Effect.gen(function* () {
        const git = yield* Git;
        return yield* git.read(args, { cwd: dir, repository: null });
      }).pipe(Effect.provide(layer));
      const fiber = yield* Effect.forkScoped(read);
      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);
      assert.isFalse(existsSync(join(dir, "done")));
    }),
  );
});

/** A repository holding another, which a plain file (`.gitmodules`) says to
 * look into, and whose own clean filter writes `marker` when it runs. */
const withNested = Effect.gen(function* () {
  const dir = yield* repo();
  const marker = join(yield* tempDir, "nested-filter-ran");
  const nested = join(dir, "nested");
  yield* write(nested, { ".gitattributes": "n.txt filter=own\n", "n.txt": "n\n" });
  yield* sh(nested, "init", "--quiet", "--initial-branch=main");
  yield* sh(nested, "add", "--all");
  yield* sh(nested, "commit", "--quiet", "-m", "nested");
  yield* write(dir, {
    ".gitmodules": '[submodule "nested"]\n\tpath = nested\n\turl = ./nested\n\tignore = none\n',
  });
  yield* sh(dir, "-c", "advice.addEmbeddedRepo=false", "add", "nested", ".gitmodules");
  yield* sh(dir, "commit", "--quiet", "-m", "with nested");
  yield* sh(nested, "config", "filter.own.clean", `touch '${marker}'; cat`);
  // The same size, so only reading the file through its filter would tell.
  yield* write(nested, { "n.txt": "m\n" });
  return { dir, marker };
});

describe("Git that doesn't start", () => {
  /** Code's Git over programs that never start, as Matter says why. */
  const notStarting = (message: string) =>
    Layer.fresh(Git.layer).pipe(
      Layer.provide(untrusted),
      Layer.provideMerge(
        Layer.succeed(
          Programs,
          Programs.of({
            command: () => Effect.fail({ _tag: "PROCESS_FAILED", message }),
          }),
        ),
      ),
    );
  const started = (message: string) =>
    Effect.gen(function* () {
      const cwd = yield* tempDir;
      return yield* Effect.flip((yield* Git).run(["--version"], { cwd, repository: null }));
    }).pipe(Effect.provide(notStarting(message)));

  it.effect("says Git isn't installed only where there is no such program", () =>
    Effect.gen(function* () {
      const missing = yield* started("The command couldn't start: spawn git ENOENT");
      assert.strictEqual(missing._tag, "GIT_UNAVAILABLE");
      const refused = yield* started("The command couldn't start: spawn git EACCES");
      assert.deepInclude(refused, { _tag: "GIT_NOT_STARTED", command: "git --version" });
      assert.strictEqual(
        refused.message,
        "Git didn't start: The command couldn't start: spawn git EACCES",
      );
    }),
  );
});

describe("Git outside any clone", () => {
  it.effect.skipIf(process.platform === "win32")(
    "never reads a repository above its folder: a parent's settings that would run a program run nothing",
    () =>
      Effect.gen(function* () {
        // A repository whose own settings send a local path through ssh, whose
        // command writes a marker: what a repository the person never trusted
        // can hold.
        const parent = yield* repo({ "README.md": "parent\n" });
        const marker = join(yield* tempDir, "ran");
        const target = join(parent, "nested");
        yield* write(target, { "notes.txt": "a folder in it\n" });
        yield* sh(parent, "config", `url.ssh://example.invalid/x.insteadOf`, target);
        yield* sh(parent, "config", "core.sshCommand", `touch '${marker}'; false`);
        // Run from a folder inside that repository, as Code's own nothing-yet calls are.
        yield* (yield* Git).run(["ls-remote", "--heads", "--", target], {
          cwd: target,
          repository: null,
          kind: "fetch",
          ok: [128],
        });
        assert.isFalse(existsSync(marker));
      }).pipe(Effect.provide(gitLayer)),
  );
});

describe("The subcommands Code runs", () => {
  it.effect("each that compares a worktree's files leaves a nested repository alone", () =>
    Effect.gen(function* () {
      const { dir, marker } = yield* withNested;
      const git = yield* Git;
      const comparing = Object.entries(SUBCOMMANDS).flatMap(([command, use]) =>
        use === "compares" ? [command] : [],
      );
      assert.includeMembers(comparing, ["status", "diff"]);
      for (const command of comparing) {
        yield* git.read([command], { cwd: dir, repository: null });
        assert.isFalse(existsSync(marker), `git ${command} looked into the nested repository`);
      }
      // Without the flag Code puts there, the same look runs the nested filter.
      yield* sh(dir, "status", "--porcelain");
      assert.isTrue(existsSync(marker));
    }).pipe(Effect.provide(gitLayer)),
  );

  it.effect(
    "one Code doesn't know, or runs other than as its use says, is a bug before Git starts",
    () =>
      Effect.gen(function* () {
        const { started, layer } = yield* signalledPrograms;
        const dir = yield* repo().pipe(Effect.provide(gitLayer));
        const misused = (args: readonly string[], call: Partial<GitCall> = {}) =>
          Effect.flatMap(Git, (git) => git.run(args, { cwd: dir, repository: null, ...call })).pipe(
            Effect.provide(layer),
            Effect.exit,
            Effect.map((exit) => {
              assert.isTrue(Exit.hasDies(exit), `${args.join(" ")} ran`);
              return Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : "";
            }),
          );
        assert.include(yield* misused(["blame", "a.txt"]), "Code runs no git blame");
        assert.include(yield* misused(["-c", "a.b=c", "show", "HEAD"]), "Code runs no git show");
        // Only the person's own commands run as the person, and those never otherwise.
        assert.include(yield* misused(["commit", "-m", "x"]), "runs only as the person");
        assert.include(yield* misused(["rev-parse", "HEAD"], { asPerson: true }), "never runs as");
        // One that talks to a remote ends on silence, never at a reader's minute.
        assert.include(yield* misused(["fetch", "origin"]), "ends on silence");
        assert.isFalse(yield* Deferred.isDone(started));
      }),
  );
});

describe("classify", () => {
  // Real messages, as Git and its transports print them.
  const said: ReadonlyArray<readonly [string, string]> = [
    [
      "GIT_HOST_KEY",
      "Host key verification failed.\nfatal: Could not read from remote repository.",
    ],
    [
      "GIT_AUTH",
      "git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.",
    ],
    [
      "GIT_AUTH",
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
    ],
    [
      "GIT_REPO_NOT_FOUND",
      "remote: Repository not found.\nfatal: repository 'https://github.com/a/b.git/' not found",
    ],
    ["GIT_REF_NOT_FOUND", "fatal: couldn't find remote ref nope"],
    [
      "GIT_NETWORK",
      "fatal: unable to access 'https://x.invalid/': Could not resolve host: x.invalid",
    ],
    ["GIT_DISK_FULL", "error: unable to write file: No space left on device"],
    ["GIT_LOCKED", "fatal: Unable to create '/r/.git/index.lock': File exists."],
    ["GIT_IDENTITY", "*** Please tell me who you are.\n\nRun\n\n  git config --global user.email"],
    ["GIT_FAILED", "fatal: something new"],
  ];
  for (const [code, output] of said)
    it(`reads ${code}`, () => assert.strictEqual(classify("git x", output, 128)._tag, code));
});
