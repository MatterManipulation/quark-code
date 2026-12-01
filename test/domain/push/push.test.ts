// A push sends exactly the commit the button showed, to the worktree's own
// branch on origin, as the person's Git does: their pre-push hook runs, only
// in a repository they trust; nothing is ever forced; a clone whose own
// settings would send it elsewhere is refused; the remote's refusals are its
// own words.
import { execFileSync } from "node:child_process";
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
import { commandLine, shellOf } from "../../../src/domain/command-line.ts";
import { Git } from "../../../src/domain/git/git.ts";
import { Programs } from "../../../src/domain/programs.ts";
import { type PushEvent, Pushes } from "../../../src/domain/push/push.ts";
import type { Worktree } from "../../../src/domain/thread.ts";
import type { Trust } from "../../../src/domain/trust.ts";
import { nodePrograms } from "../node-programs.ts";
import {
  failureOf,
  repo,
  sh,
  tempDir,
  trusted,
  trustOf,
  untrusted,
  worktreeOf,
  write,
} from "../testing.ts";

/** Every Git command line started, and a signal when a push starts. */
const recording = Effect.gen(function* () {
  const lines: (readonly string[])[] = [];
  const pushing = yield* Deferred.make<void>();
  const real = yield* Effect.provide(Effect.service(Programs), nodePrograms);
  const programs = Layer.succeed(
    Programs,
    Programs.of({
      command: (file, args, options) =>
        Effect.suspend(() => {
          if (file === "git") lines.push(args);
          return real
            .command(file, args, options)
            .pipe(
              Effect.tap(() =>
                args.includes("push") ? Deferred.succeed(pushing, undefined) : Effect.void,
              ),
            );
        }),
    }),
  );
  /** Push over that Git, with `trust` for its commands and its clone's own settings. */
  const over = (trust: Layer.Layer<Trust>) =>
    Pushes.layer.pipe(
      Layer.provideMerge(trust),
      Layer.provideMerge(Git.layer.pipe(Layer.provide(trust), Layer.provideMerge(programs))),
    );
  return { lines, pushing, over };
});

/** A bare origin, and a thread's worktree of it with one commit of its own. */
const setup = Effect.gen(function* () {
  const folder = yield* tempDir;
  const source = yield* repo({ "a.txt": "one\n" });
  const origin = join(folder, "origin.git");
  yield* sh(folder, "clone", "--quiet", "--bare", source, origin);
  const worktree = yield* worktreeOf(origin, folder);
  return { folder, origin, worktree, head: yield* committed(worktree, "a.txt", "two\n") };
});

const committed = (worktree: Worktree, path: string, content: string) =>
  Effect.gen(function* () {
    yield* write(worktree.path, { [path]: content });
    yield* sh(worktree.path, "commit", "--quiet", "-am", `${path} is ${content.trim()}`);
    return (yield* sh(worktree.path, "rev-parse", "HEAD")).trim();
  });

/** The commit `origin` has under `branch`, or none. */
const remoteAt = (origin: string, branch = "code/app") =>
  sh(origin, "for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`).pipe(
    Effect.map((out) => out.trim() || null),
  );

/** The address the repository was added from, as Code keeps it: the clone's origin here. */
const addressOf = (worktree: Worktree) =>
  Effect.sync((): string | null => {
    try {
      return execFileSync("git", ["-C", worktree.clone, "config", "--get", "remote.origin.url"], {
        encoding: "utf8",
      }).trim();
    } catch {
      // Made here: no address to push to.
      return null;
    }
  });

/** The push Code runs, as the person would run it again. */
const pushArgv = (folder: string, head: string, address: string | null) => [
  "git",
  "-C",
  folder,
  "push",
  "--porcelain",
  "--progress",
  "--no-recurse-submodules",
  "--no-follow-tags",
  "--end-of-options",
  address ?? "",
  `${head}:refs/heads/code/app`,
];

const pushed = (worktree: Worktree, head: string) =>
  Effect.gen(function* () {
    const address = yield* addressOf(worktree);
    return yield* Effect.flatMap(Pushes, (pushes) =>
      Stream.runCollect(pushes.push(worktree, { head }, address)),
    );
  });

const hook = (worktree: Worktree, name: string, script: string) => {
  const path = join(worktree.clone, ".git", "hooks", name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
};

/** The person trusts the repository (it has no commands file) and its clone's own
 * settings and hooks. */
const trusting = trusted;
/** The person trusts the repository's commands, and no setting of its clone's own. */
const commandsOnly = trustOf(() => Effect.succeed(true));

describe("Pushes", () => {
  it.effect("sends exactly the shown commit to the worktree's branch, never forced", () =>
    Effect.gen(function* () {
      const { lines, over } = yield* recording;
      const { origin, worktree, head } = yield* setup;
      const events = yield* pushed(worktree, head).pipe(Effect.provide(over(commandsOnly)));
      assert.deepStrictEqual(events, [{ kind: "pushed", commit: head, branch: "code/app" }]);
      assert.strictEqual(yield* remoteAt(origin), head);
      const push = lines.filter((args) => args.includes("push"));
      assert.strictEqual(push.length, 1);
      const args = push[0] ?? [];
      assert.deepStrictEqual(args.slice(args.indexOf("push")), [
        "push",
        "--porcelain",
        "--progress",
        "--no-recurse-submodules",
        "--no-follow-tags",
        "--end-of-options",
        // The repository's own address, never a remote's name read from the clone's settings.
        origin,
        `${head}:refs/heads/code/app`,
      ]);
      for (const word of args.slice(args.indexOf("push")))
        assert.notMatch(
          word,
          /^(?:\+|-f$|--force|--mirror|--all|--tags|--delete|-u$|--set-upstream)/,
        );
      // No upstream is written: the button reads origin's branch by its name.
      assert.strictEqual(
        yield* sh(worktree.path, "config", "--get-regexp", "^branch\\.code/app\\.").pipe(
          Effect.catchDefect(() => Effect.succeed("")),
        ),
        "",
      );
    }),
  );

  it.effect("refuses a commit made after the read, the remote unchanged", () =>
    Effect.gen(function* () {
      const { over } = yield* recording;
      const { origin, worktree, head } = yield* setup;
      yield* committed(worktree, "a.txt", "three\n");
      const failure = failureOf(
        yield* Effect.exit(pushed(worktree, head).pipe(Effect.provide(over(commandsOnly)))),
      );
      assert.strictEqual(failure._tag, "PUSH_STALE");
      assert.isNull(yield* remoteAt(origin));
      // Nor a worktree on no branch.
      yield* sh(worktree.path, "switch", "--quiet", "--detach", head);
      const detached = failureOf(
        yield* Effect.exit(pushed(worktree, head).pipe(Effect.provide(over(commandsOnly)))),
      );
      assert.strictEqual(detached._tag, "PUSH_STALE");
    }),
  );

  it.effect("refuses where the remote's branch has commits this one doesn't, never forcing", () =>
    Effect.gen(function* () {
      const { over } = yield* recording;
      const { folder, origin, worktree, head } = yield* setup;
      yield* pushed(worktree, head).pipe(Effect.provide(over(commandsOnly)));
      // Someone else moves origin's branch on from what was pushed.
      const other = join(folder, "other");
      yield* sh(folder, "clone", "--quiet", "--branch", "code/app", origin, other);
      yield* write(other, { "b.txt": "theirs\n" });
      yield* sh(other, "add", "b.txt");
      yield* sh(other, "commit", "--quiet", "-m", "theirs");
      yield* sh(other, "push", "--quiet", "origin", "code/app");
      const theirs = yield* remoteAt(origin);
      const mine = yield* committed(worktree, "a.txt", "mine\n");
      const failure = failureOf(
        yield* Effect.exit(pushed(worktree, mine).pipe(Effect.provide(over(commandsOnly)))),
      );
      assert.deepInclude(failure, { _tag: "PUSH_DIVERGED", branch: "code/app" });
      assert.strictEqual(yield* remoteAt(origin), theirs);
    }),
  );

  it.effect(
    "refuses a clone whose own settings would send the push elsewhere, trusted or not",
    () =>
      Effect.gen(function* () {
        const { over } = yield* recording;
        const redirects: ((
          elsewhere: string,
          origin: string,
        ) => { key: string; value: string; shown?: string })[] = [
          (elsewhere) => ({ key: "remote.origin.pushurl", value: elsewhere }),
          // Git lists a setting's last part in lower case.
          (elsewhere, origin) => ({ key: `url.${elsewhere}.insteadof`, value: origin }),
          // One whose name holds a password is named without it.
          (_, origin) => ({
            key: "url.https://user:secret@example.invalid/.insteadof",
            value: origin,
            shown: "url.https://example.invalid/.insteadof",
          }),
        ];
        for (const redirect of redirects) {
          const { folder, origin, worktree, head } = yield* setup;
          const elsewhere = join(folder, "elsewhere.git");
          yield* sh(folder, "init", "--quiet", "--bare", elsewhere);
          const { key, value, shown = key } = redirect(elsewhere, origin);
          yield* sh(worktree.clone, "config", key, value);
          // Trusted, the settings let Git work in the clone: Push's own check refuses.
          const failure = failureOf(
            yield* Effect.exit(pushed(worktree, head).pipe(Effect.provide(over(trusting)))),
          );
          assert.deepInclude(failure, { _tag: "PUSH_REDIRECTED", key: shown });
          // Untrusted, Code's Git starts nothing there at all.
          const refused = failureOf(
            yield* Effect.exit(pushed(worktree, head).pipe(Effect.provide(over(commandsOnly)))),
          );
          assert.strictEqual(refused._tag, "GIT_SETTINGS_UNTRUSTED");
          assert.include("keys" in refused ? refused.keys : [], shown);
          assert.notInclude(JSON.stringify([failure, refused]), "secret");
          assert.isNull(yield* remoteAt(origin));
          assert.isNull(yield* remoteAt(elsewhere));
        }
      }),
  );

  it.effect("refuses the default branch and a repository with no remote", () =>
    Effect.gen(function* () {
      const { over } = yield* recording;
      const { origin, worktree, head } = yield* setup;
      yield* sh(worktree.path, "push", "--quiet", origin, `${head}:refs/heads/code/app`);
      yield* sh(worktree.clone, "fetch", "--quiet", "origin");
      yield* sh(
        worktree.clone,
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/code/app",
      );
      const onDefault = failureOf(
        yield* Effect.exit(pushed(worktree, head).pipe(Effect.provide(over(commandsOnly)))),
      );
      assert.deepInclude(onDefault, { _tag: "PUSH_ON_DEFAULT_BRANCH", branch: "code/app" });
      yield* sh(worktree.clone, "remote", "remove", "origin");
      const nowhere = failureOf(
        yield* Effect.exit(pushed(worktree, head).pipe(Effect.provide(over(commandsOnly)))),
      );
      assert.strictEqual(nowhere._tag, "NO_REMOTE");
    }),
  );

  it.effect(
    "runs the person's pre-push hook, whose failure is its own output, not a network's",
    () =>
      Effect.gen(function* () {
        const { over } = yield* recording;
        const { origin, worktree, head } = yield* setup;
        hook(worktree, "pre-push", "echo 'connection refused: tests failed' >&2; exit 1");
        const failure = failureOf(
          yield* Effect.exit(pushed(worktree, head).pipe(Effect.provide(over(trusting)))),
        );
        assert.strictEqual(failure._tag, "PUSH_FAILED");
        assert.strictEqual(
          (failure as unknown as { command: string }).command,
          commandLine(
            shellOf(process.platform),
            pushArgv(worktree.path, head, yield* addressOf(worktree)),
          ),
        );
        assert.include(
          (failure as unknown as { output: string }).output,
          "connection refused: tests failed",
        );
        assert.isNull(yield* remoteAt(origin));
      }),
  );

  it.effect("never runs a pre-push hook in a repository the person hasn't trusted", () =>
    Effect.gen(function* () {
      const { over } = yield* recording;
      const { folder, origin, worktree, head } = yield* setup;
      const marker = join(folder, "hook-ran");
      hook(worktree, "pre-push", `touch '${marker}'`);
      const failure = failureOf(
        yield* Effect.exit(pushed(worktree, head).pipe(Effect.provide(over(untrusted)))),
      );
      assert.strictEqual(failure._tag, "GIT_SETTINGS_UNTRUSTED");
      assert.isFalse(existsSync(marker));
      assert.isNull(yield* remoteAt(origin));
    }),
  );

  it.effect("says what the remote said when it declines", () =>
    Effect.gen(function* () {
      const { over } = yield* recording;
      const { origin, worktree, head } = yield* setup;
      const declining = join(origin, "hooks", "pre-receive");
      writeFileSync(
        declining,
        "#!/bin/sh\necho 'branch names must start with feat/' >&2\nexit 1\n",
      );
      chmodSync(declining, 0o755);
      const failure = failureOf(
        yield* Effect.exit(pushed(worktree, head).pipe(Effect.provide(over(commandsOnly)))),
      );
      assert.strictEqual(failure._tag, "PUSH_REJECTED");
      assert.strictEqual(
        (failure as unknown as { command: string }).command,
        commandLine(
          shellOf(process.platform),
          pushArgv(worktree.path, head, yield* addressOf(worktree)),
        ),
      );
      assert.include(
        (failure as unknown as { said: string }).said,
        "branch names must start with feat/",
      );
    }),
  );

  it.effect("takes only an object id as what was shown", () =>
    Effect.gen(function* () {
      const { lines, over } = yield* recording;
      const { worktree } = yield* setup;
      const failure = failureOf(
        yield* Effect.exit(
          pushed(worktree, "--receive-pack=touch /tmp/x").pipe(Effect.provide(over(commandsOnly))),
        ),
      );
      assert.strictEqual(failure._tag, "GIT_INPUT_INVALID");
      // Only Git's start-up look at its own version ran.
      assert.deepStrictEqual(
        lines.filter((args) => !args.includes("--version")),
        [],
      );
    }),
  );

  it.effect("says it is still waiting after 10 s, and ends when cancelled", () =>
    Effect.gen(function* () {
      const { pushing, over } = yield* recording;
      const { origin, worktree, head } = yield* setup;
      hook(worktree, "pre-push", "sleep 600");
      const events = yield* Queue.unbounded<PushEvent>();
      const address = yield* addressOf(worktree);
      const fiber = yield* Effect.forkScoped(
        Effect.flatMap(Pushes, (pushes) =>
          pushes
            .push(worktree, { head }, address)
            .pipe(Stream.runForEach((event) => Queue.offer(events, event))),
        ).pipe(Effect.provide(over(trusting))),
      );
      yield* Deferred.await(pushing);
      yield* TestClock.adjust("10 seconds");
      assert.deepStrictEqual(yield* Queue.take(events), { kind: "still waiting" });
      yield* Fiber.interrupt(fiber);
      assert.isNull(yield* remoteAt(origin));
    }),
  );
});
