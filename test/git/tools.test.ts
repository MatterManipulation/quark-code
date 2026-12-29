// Git's two doors: the person's Commit, Push and Update work whatever agents
// are allowed, and an agent reaches the same acts through its tools, behind
// "git", as the thread's own agent or another, with only the cards a commit
// needs.
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { gitService } from "../../src/git/service.ts";
import { gitToolsService } from "../../src/git/tools-service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { threadsService } from "../../src/threads/service.ts";
import { tempDir, write } from "../domain/testing.ts";
import { git, named, threadOf, withRepository } from "../threads-testing.ts";
import { acted, looked, threadIn, withGitHub } from "./git-testing.ts";

/** Every allowed action Code declares, off: how a person's Code starts. */
const NONE_ALLOWED = {
  "start-threads": false,
  "message-threads": false,
  repositories: false,
  git: false,
} as const;

const hook = (clone: string, name: string, script: string) => {
  const path = join(clone, ".git", "hooks", name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
};

/** Someone else's commit on origin's `branch`, from a clone of their own. */
const theirs = (origin: string, branch: string, file: string) => {
  const other = join(origin, "..", `other-${file}`);
  git(origin, "clone", "--quiet", "--branch", branch, origin, other);
  writeFileSync(join(other, file), "theirs\n");
  git(other, "add", file);
  git(other, "-c", "user.name=T", "-c", "user.email=t@t", "commit", "--quiet", "-m", file);
  git(other, "push", "--quiet", "origin", branch);
};

describe("The person's Git with every allowed action off", () => {
  it.effect("commits, pushes and updates from origin from the window", () =>
    Effect.gen(function* () {
      const { quark, repository, origin } = yield* withGitHub({}, { permissions: NONE_ALLOWED });
      const { at, worktree } = yield* threadIn(quark, repository.id);
      yield* write(worktree, { "a.txt": "mine\n" });
      const { shown } = yield* looked(quark, at);
      const made = yield* quark.call(gitService.commit, { ...at, shown, message: "Mine" });
      yield* quark.call(gitService.push, { ...at, head: made.commit });
      assert.strictEqual(git(origin, "rev-parse", `refs/heads/${made.branch}`), made.commit);
      theirs(origin, made.branch, "b.txt");
      yield* write(worktree, { "c.txt": "more\n" });
      const again = yield* looked(quark, at);
      const more = yield* quark.call(gitService.commit, {
        ...at,
        shown: again.shown,
        message: "More",
      });
      // A refused push fetches: the window then shows the divergence.
      const refused = yield* Effect.flip(quark.call(gitService.push, { ...at, head: more.commit }));
      assert.strictEqual(refused._tag, "PUSH_DIVERGED");
      const read = yield* quark.call(gitService.standing, at);
      if (read._tag !== "diverged" || read.head === undefined || read.remote === undefined)
        return assert.fail(`Not diverged: ${read._tag}`);
      yield* quark.call(gitService.mergeOrigin, {
        ...at,
        head: read.head,
        remote: read.remote,
        branch: read.branch,
      });
      assert.strictEqual(git(worktree, "merge-base", "--is-ancestor", read.remote, "HEAD"), "");
    }),
  );
});

describe("A hook that takes five minutes", () => {
  it.effect("ends neither a push nor an update from origin, from the window or an agent", () =>
    Effect.gen(function* () {
      let slow: Deferred.Deferred<void> | undefined;
      const { quark, repository, origin } = yield* withGitHub(
        {
          gitWaits: (args) =>
            slow !== undefined && ["push", "merge"].includes(args[0] ?? "")
              ? Effect.andThen(Deferred.succeed(slow, undefined), Effect.sleep("5 minutes"))
              : undefined,
        },
        { permissions: { git: true } },
      );
      const { at, worktree } = yield* threadIn(quark, repository.id);
      const head = () => git(worktree, "rev-parse", "HEAD");
      const branch = git(worktree, "symbolic-ref", "--short", "HEAD");
      git(worktree, "commit", "--quiet", "--allow-empty", "-m", "Mine");
      yield* quark.call(gitService.push, { ...at, head: head() });
      const held = <A, E, R>(act: Effect.Effect<A, E, R>) =>
        Effect.gen(function* () {
          slow = yield* Deferred.make<void>();
          const running = yield* Effect.forkScoped(act);
          yield* Deferred.await(slow);
          yield* TestClock.adjust("5 minutes");
          yield* Fiber.join(running);
          slow = undefined;
        });
      for (const by of ["window", "agent"] as const) {
        theirs(origin, branch, `${by}.txt`);
        const ref = `refs/remotes/origin/${branch}`;
        git(worktree, "fetch", "--quiet", origin, `refs/heads/${branch}:${ref}`);
        const to = {
          ...at,
          head: head(),
          remote: git(worktree, "rev-parse", `origin/${branch}`),
          branch,
        };
        yield* held(
          by === "window"
            ? quark.call(gitService.mergeOrigin, to)
            : acted(quark.agent.call(gitToolsService.updateFromOrigin, to)),
        );
        git(worktree, "commit", "--quiet", "--allow-empty", "-m", by);
        const pushed = { ...at, head: head() };
        yield* held(
          by === "window"
            ? quark.call(gitService.push, pushed)
            : acted(quark.agent.call(gitToolsService.push, pushed)),
        );
        assert.strictEqual(git(origin, "rev-parse", `refs/heads/${branch}`), head());
      }
    }),
  );
});

describe("Git's tools", () => {
  it.effect("use an explicit id exactly, and wait for another thread's agent to rest", () =>
    Effect.gen(function* () {
      const { quark, repository, turn } = yield* withGitHub({}, { permissions: { git: true } });
      const { at, worktree } = yield* threadIn(quark, repository.id);
      const { agentKey } = yield* threadOf(quark, at.threadId);
      yield* write(worktree, { "a.txt": "changed\n" });
      const { shown } = yield* looked(quark, at);
      const missing = yield* Effect.flip(
        quark.ownAgent(agentKey).call(gitToolsService.readThreadGit, { threadId: "t00000000000" }),
      );
      assert.strictEqual(missing._tag, "THREAD_NOT_FOUND");
      assert.strictEqual(
        (yield* Effect.flip(quark.agent.call(gitToolsService.readThreadGit, {})))._tag,
        "THREAD_REQUIRED",
      );
      yield* turn(agentKey, true);
      yield* quark.until(
        threadsService.agents,
        (all) => all[agentKey]?._tag === "open" && all[agentKey]?.running === true,
      );
      const asked = quark.asked.length;
      assert.strictEqual(
        (yield* Effect.flip(
          quark.agent.call(gitToolsService.commit, { ...at, shown, message: "Elsewhere" }),
        ))._tag,
        "AGENT_WORKING",
      );
      assert.strictEqual(quark.asked.length, asked);
      yield* turn(agentKey, false);
      yield* quark.until(
        threadsService.agents,
        (all) => all[agentKey]?._tag === "open" && all[agentKey]?.running === false,
      );
      yield* acted(
        quark.agent.call(gitToolsService.commit, { ...at, shown, message: "Elsewhere" }),
      );
      assert.strictEqual(git(worktree, "log", "-1", "--format=%s"), "Elsewhere");
    }),
  );

  it.effect(
    "refuse every write while git is off, before a card or a change; reads still answer",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withGitHub({}, { permissions: NONE_ALLOWED });
        const { at, worktree } = yield* threadIn(quark, repository.id);
        yield* write(worktree, { "a.txt": "changed\n" });
        const { shown, look } = yield* looked(quark, at);
        const asked = quark.asked.length;
        const refused = [
          yield* Effect.flip(quark.agent.call(gitToolsService.commit, { ...at, shown })),
          yield* Effect.flip(quark.agent.call(gitToolsService.push, { ...at, head: look.head })),
          yield* Effect.flip(
            quark.agent.call(gitToolsService.updateFromOrigin, {
              ...at,
              head: look.head,
              remote: look.head,
              branch: look.branch ?? "",
            }),
          ),
        ];
        for (const failure of refused) assert.strictEqual(failure._tag, "PERMISSION_OFF");
        assert.strictEqual(git(worktree, "rev-parse", "HEAD"), look.head);
        assert.strictEqual(quark.asked.length, asked);
        yield* acted(quark.agent.call(gitToolsService.readThreadGit, { threadId: at.threadId }));
      }),
  );

  it.effect("commit asking only for the hooks it runs, never for the repository's commands", () =>
    Effect.gen(function* () {
      // Never trusted on the page: a repository with no commands file needs no commands trust.
      const { quark, repository } = yield* withGitHub(
        {},
        { permissions: { git: true } },
        {},
        false,
      );
      const { at, worktree } = yield* threadIn(quark, repository.id);
      hook(join(quark.dataDir, "c", repository.id), "pre-commit", "exit 0");
      yield* write(worktree, { "a.txt": "changed\n" });
      const { shown } = yield* looked(quark, at);
      const asked = quark.asked.length;
      yield* acted(
        quark.agent.call(gitToolsService.commit, { ...at, shown, message: "Trusted hooks" }),
      );
      assert.strictEqual(git(worktree, "log", "-1", "--format=%s"), "Trusted hooks");
      assert.deepStrictEqual(
        quark.asked.slice(asked).map((each) => each.input.title),
        [`Trust ${repository.title}'s Git hooks?`],
      );
      // Its commands' trust is still the person's to give, on the Repositories page.
      const row = (yield* quark.read(repositoriesService.repositories)).find(
        (each) => each.id === repository.id,
      );
      assert.strictEqual(row?.trust._tag, "untrusted");
    }),
  );

  it.effect("commit refuses while the repository's commands aren't trusted, asking nothing", () =>
    Effect.gen(function* () {
      const gitConfig = join(yield* tempDir, "gitconfig");
      writeFileSync(gitConfig, "[user]\n\tname = Pat\n\temail = pat@example.invalid\n");
      // A commands file the person never trusted: committing runs hooks as
      // them, which only a repository they trust may (`asPersonTrusted`).
      const { quark, repository } = yield* withRepository(
        { ".matter/code.json": JSON.stringify({ setup: "echo set" }) },
        { permissions: { git: true }, generate: named("Fix login") },
        { gitConfig },
      );
      const { at, worktree } = yield* threadIn(quark, repository.id);
      yield* write(worktree, { "README.md": "changed\n" });
      const { shown, look } = yield* looked(quark, at);
      const asked = quark.asked.length;
      const refused = yield* Effect.flip(
        quark.agent.call(gitToolsService.commit, { ...at, shown, message: "Untrusted" }),
      );
      assert.strictEqual(refused._tag, "REPOSITORY_UNTRUSTED");
      assert.strictEqual(quark.asked.length, asked);
      assert.strictEqual(git(worktree, "rev-parse", "HEAD"), look.head);
    }),
  );

  it.effect("keep a commit to the capture read, and a declined hooks card commits nothing", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withGitHub(
        {},
        {
          permissions: { git: true },
          answer: (asked) => (asked.title.includes("hooks") ? "cancelled" : "confirmed"),
        },
      );
      const { at, worktree } = yield* threadIn(quark, repository.id);
      yield* write(worktree, { "a.txt": "changed\n" });
      const { shown, look } = yield* looked(quark, at);
      yield* write(worktree, { "a.txt": "moved\n" });
      const stale = yield* Effect.flip(
        quark.agent.call(gitToolsService.commit, { ...at, shown, message: "Stale" }),
      );
      assert.strictEqual(stale._tag, "COMMIT_STALE");
      const latest = yield* looked(quark, at);
      hook(join(quark.dataDir, "c", repository.id), "pre-commit", "echo checked");
      const declined = yield* Effect.exit(
        quark.agent.call(gitToolsService.commit, { ...at, shown: latest.shown, message: "No" }),
      );
      assert.strictEqual(declined._tag, "Failure");
      assert.strictEqual(git(worktree, "rev-parse", "HEAD"), look.head);
    }),
  );

  it.effect("update merges the commits read, though origin moved on since", () =>
    Effect.gen(function* () {
      const { quark, repository, origin } = yield* withGitHub({}, { permissions: { git: true } });
      const { at, worktree } = yield* threadIn(quark, repository.id);
      const head = () => git(worktree, "rev-parse", "HEAD");
      yield* write(worktree, { "a.txt": "mine\n" });
      const first = yield* looked(quark, at);
      yield* acted(
        quark.agent.call(gitToolsService.commit, { ...at, shown: first.shown, message: "Mine" }),
      );
      const branch = git(worktree, "symbolic-ref", "--short", "HEAD");
      yield* acted(quark.agent.call(gitToolsService.push, { ...at, head: head() }));
      theirs(origin, branch, "b.txt");
      yield* write(worktree, { "c.txt": "more\n" });
      const again = yield* looked(quark, at);
      yield* acted(
        quark.agent.call(gitToolsService.commit, { ...at, shown: again.shown, message: "More" }),
      );
      // A refused push fetches what origin has.
      const refused = yield* Effect.flip(
        quark.agent.call(gitToolsService.push, { ...at, head: head() }),
      );
      assert.strictEqual(refused._tag, "PUSH_DIVERGED");
      // What read_thread_git answers as the standing: the window's own read.
      const standing = yield* quark.call(gitService.standing, at);
      if (standing._tag !== "diverged" || standing.head === undefined || !standing.remote)
        return assert.fail(`Not diverged: ${standing._tag}`);
      // Origin moves on again; Code fetches nothing for the update, which
      // merges the two commits the agent read.
      theirs(origin, branch, "d.txt");
      yield* acted(
        quark.agent.call(gitToolsService.updateFromOrigin, {
          ...at,
          head: standing.head,
          remote: standing.remote,
          branch: standing.branch,
        }),
      );
      assert.strictEqual(git(worktree, "rev-parse", "HEAD^1"), standing.head);
      assert.strictEqual(git(worktree, "rev-parse", "HEAD^2"), standing.remote);
    }),
  );
});
