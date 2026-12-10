// The one button and what it does, as the window calls them: where a branch
// stands read from Git alone; the commit of exactly what was shown; a push
// of exactly the commit shown; one pull request a membership, never two.
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { commandLine, shellOf } from "../../src/domain/command-line.ts";
import { gitService } from "../../src/git/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { reviewService } from "../../src/review/service.ts";
import { threadsService } from "../../src/threads/service.ts";
import type { Recorded } from "../domain/testing.ts";
import { tempDir, write } from "../domain/testing.ts";
import {
  type Code,
  git,
  membershipOf,
  named,
  start,
  threadOf,
  unnamed,
  withCode,
} from "../threads-testing.ts";
import {
  API,
  looked,
  openPulls,
  PULLS,
  prAnswers,
  SOURCE,
  threadIn,
  withGitHub,
} from "./git-testing.ts";

const hook = (clone: string, name: string, script: string) => {
  const path = join(clone, ".git", "hooks", name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
};

describe("The branch a worktree is on", () => {
  it.live("is written in order: a read held after its capture never writes over a later one", () =>
    Effect.gen(function* () {
      // The first read that counts commits ahead stops there until let go:
      // it has captured the branch the worktree was on.
      const held = { first: true };
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const { quark, repository } = yield* withGitHub({
        gitWaits: (args) => {
          if (args[0] !== "rev-list" || !held.first) return undefined;
          held.first = false;
          return Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(release)));
        },
      });
      const { at, worktree } = yield* threadIn(quark, repository.id);
      git(worktree, "switch", "--quiet", "-c", "code/old-read");
      const first = yield* Effect.forkChild(quark.call(gitService.standing, at));
      yield* Deferred.await(reached);
      git(worktree, "switch", "--quiet", "-c", "code/new-read");
      const second = yield* Effect.forkChild(quark.call(gitService.standing, at));
      // A second read free to run ends long before this; one in order waits.
      yield* Effect.raceFirst(Fiber.await(second), Effect.sleep("400 millis"));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(first);
      yield* Fiber.join(second);
      const membership = yield* membershipOf(quark, at.threadId);
      assert.strictEqual(
        membership.worktree._tag === "present" ? membership.worktree.branch : null,
        "code/new-read",
      );
    }),
  );

  it.effect(
    "is kept as Git says it is each time its standing is read, and a detached one keeps the last",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withGitHub();
        const { at, worktree } = yield* threadIn(quark, repository.id);
        const kept = () =>
          Effect.map(membershipOf(quark, at.threadId), (membership) =>
            membership.worktree._tag === "present" ? membership.worktree.branch : null,
          );
        assert.strictEqual(yield* kept(), "code/fix-login");
        // The agent moves it, as `git switch -c` in its terminal does.
        git(worktree, "switch", "--quiet", "-c", "code/multiply");
        yield* quark.call(gitService.standing, at);
        assert.strictEqual(yield* kept(), "code/multiply");
        // Code's own commit on a new branch, then the read that follows it.
        yield* write(worktree, { "a.txt": "two\n" });
        const { shown } = yield* looked(quark, at);
        yield* quark.call(gitService.commit, {
          ...at,
          shown,
          message: "Fix it",
          newBranch: "code/next",
        });
        yield* quark.call(gitService.standing, at);
        assert.strictEqual(yield* kept(), "code/next");
        // On no branch, the last one it was on stays, for making it again;
        // its standing says it is on none, which its pull request follows.
        git(worktree, "switch", "--quiet", "--detach");
        assert.strictEqual((yield* quark.call(gitService.standing, at))._tag, "detached");
        assert.strictEqual(yield* kept(), "code/next");
        yield* write(worktree, { "b.txt": "detached\n" });
        assert.deepInclude(yield* quark.call(gitService.standing, { ...at, localOnly: true }), {
          _tag: "changes",
          branch: null,
        });
      }),
  );
});

describe("The button's state", () => {
  it.effect("is read for every repository of a thread in one call, each with its own failure", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withGitHub({}, {}, {}, false);
      const { at, worktree } = yield* threadIn(quark, repository.id);
      const all = () =>
        quark.call(gitService.standings, { threadId: at.threadId, localOnly: true });
      yield* write(worktree, { "b.txt": "new\n" });
      assert.deepStrictEqual(yield* all(), {
        [at.membershipId]: {
          _tag: "read",
          standing: { _tag: "changes", branch: "code/fix-login", files: 1, unpushed: null },
        },
      });
      // Its worktree gone: that repository says why, and the call still answers.
      rmSync(worktree, { recursive: true, force: true });
      const failed = (yield* all())[at.membershipId];
      assert.strictEqual(failed?._tag, "failed");
      assert.isString(failed?._tag === "failed" ? failed.failure.code : undefined);
    }),
  );
  it.effect("counts the files to commit as Changes lists them, and the commits to push", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withGitHub({}, {}, {}, false);
      const { at, worktree } = yield* threadIn(quark, repository.id);
      const standing = () => quark.call(gitService.standing, { ...at, localOnly: true });
      yield* write(worktree, { "b.txt": "new\n", "c.txt": "also\n" });
      assert.deepInclude(yield* standing(), { _tag: "changes", files: 2 });
      const { shown } = yield* looked(quark, at);
      const first = yield* quark.call(gitService.commit, { ...at, shown, message: "One" });
      yield* quark.call(gitService.push, { ...at, head: first.commit });
      // A rename is one file, as the review panel lists it.
      git(worktree, "mv", "b.txt", "d.txt");
      assert.deepInclude(yield* standing(), { _tag: "changes", files: 1 });
      const second = yield* quark.call(gitService.commit, {
        ...at,
        shown: (yield* looked(quark, at)).shown,
        message: "Two",
      });
      yield* write(worktree, { "c.txt": "again\n" });
      const third = yield* quark.call(gitService.commit, {
        ...at,
        shown: (yield* looked(quark, at)).shown,
        message: "Three",
      });
      assert.notStrictEqual(second.commit, third.commit);
      // Origin has the first: two go.
      assert.deepInclude(yield* standing(), { _tag: "unpushed", commits: 2 });
    }),
  );

  it.effect(
    "is read from Git each time: nothing, changes, unpushed, pushed, its PR, diverged",
    () =>
      Effect.gen(function* () {
        const { quark, origin, repository, sent } = yield* withGitHub(
          {},
          {},
          {
            [openPulls("code/fix-login")]: { body: "[]" },
            [`POST ${PULLS}`]: "github/pull-14998.json",
            [`${API}/pulls/14998`]: "github/pull-14998.json",
            [`${API}/commits/5508161b56af188c7a8845254048a3acfc3edcda/check-runs?per_page=100`]: {
              body: '{"check_runs":[]}',
            },
            [`${API}/commits/5508161b56af188c7a8845254048a3acfc3edcda/status?per_page=100`]: {
              body: '{"statuses":[]}',
            },
            [`${API}/issues/14998/comments?per_page=100`]: { body: "[]" },
            [`${API}/pulls/14998/comments?per_page=100`]: { body: "[]" },
            [`${API}/pulls/14998/reviews?per_page=100`]: { body: "[]" },
          },
        );
        const { at, worktree } = yield* threadIn(quark, repository.id);
        const standing = () => quark.call(gitService.standing, at);
        assert.strictEqual((yield* standing())._tag, "nothing");
        yield* write(worktree, { "a.txt": "two\n" });
        assert.strictEqual((yield* standing())._tag, "changes");
        const { shown } = yield* looked(quark, at);
        const committed = yield* quark.call(gitService.commit, { ...at, shown, message: "Fix it" });
        assert.deepStrictEqual(yield* standing(), {
          _tag: "unpushed",
          head: committed.commit,
          branch: "code/fix-login",
          commits: 1,
        });
        // A commit of part of the work: the rest stays changed, the commit waits to go.
        yield* write(worktree, { "a.txt": "not yet\n" });
        assert.deepStrictEqual(yield* standing(), {
          _tag: "changes",
          branch: "code/fix-login",
          files: 1,
          unpushed: { head: committed.commit, branch: "code/fix-login" },
        });
        yield* quark.call(gitService.push, { ...at, head: committed.commit });
        assert.deepInclude(yield* standing(), {
          _tag: "changes",
          unpushed: null,
          pushed: { head: committed.commit, branch: "code/fix-login", host: "github.com" },
        });
        yield* write(worktree, { "a.txt": "two\n" });
        assert.strictEqual(git(origin, "rev-parse", "refs/heads/code/fix-login"), committed.commit);
        assert.deepStrictEqual(yield* standing(), {
          _tag: "pushed",
          head: committed.commit,
          branch: "code/fix-login",
          host: "github.com",
        });
        const made = yield* quark.call(gitService.createPr, {
          ...at,
          head: committed.commit,
          title: "Fix the login",
          body: "",
          draft: true,
        });
        assert.deepStrictEqual(made, {
          number: 14998,
          page: "https://github.com/acme/app/pull/14998",
          made: true,
        });
        // The lane reads it in its own turn, after the call.
        yield* quark.until(
          gitService.prStatuses,
          (all) => all["github.com/acme/app#14998"]?.readAt != null,
        );
        const asked = sent.length;
        assert.deepStrictEqual(yield* standing(), {
          _tag: "pr",
          number: 14998,
          page: "https://github.com/acme/app/pull/14998",
          branch: "code/fix-login",
        });
        // Its PR is the one Code keeps: nothing more is asked of GitHub.
        assert.strictEqual(sent.length, asked);
        // Someone else moves origin's branch on; the worktree makes a commit of its own.
        const other = join(origin, "..", "other");
        git(origin, "clone", "--quiet", "--branch", "code/fix-login", origin, other);
        writeFileSync(join(other, "b.txt"), "theirs\n");
        git(
          other,
          "-c",
          "user.name=T",
          "-c",
          "user.email=t@t",
          "commit",
          "--quiet",
          "-am",
          "theirs",
        );
        git(other, "push", "--quiet", "origin", "code/fix-login");
        yield* write(worktree, { "c.txt": "mine\n" });
        const again = yield* looked(quark, at);
        yield* quark.call(gitService.commit, { ...at, shown: again.shown, message: "Mine" });
        const refusedPush = yield* Effect.flip(
          quark.call(gitService.push, { ...at, head: git(worktree, "rev-parse", "HEAD") }),
        );
        assert.strictEqual(refusedPush._tag, "PUSH_DIVERGED");
        // With Git's own command that merges origin's commits in, as the
        // person runs it; Code runs no such Git itself.
        assert.deepInclude(yield* standing(), {
          _tag: "diverged",
          branch: "code/fix-login",
          command: commandLine(shellOf(process.platform), [
            "git",
            "-C",
            worktree,
            "pull",
            "--no-rebase",
            "origin",
            "code/fix-login",
          ]),
        });
        const diverged = yield* standing();
        if (
          diverged._tag !== "diverged" ||
          diverged.head === undefined ||
          diverged.remote === undefined
        )
          return assert.fail("No reviewed merge target");
        yield* quark.call(gitService.mergeOrigin, {
          ...at,
          head: diverged.head,
          remote: diverged.remote,
          branch: diverged.branch,
        });
        assert.strictEqual((yield* standing())._tag, "unpushed");
        assert.strictEqual(
          git(worktree, "merge-base", "--is-ancestor", diverged.remote, "HEAD"),
          "",
        );
        assert.strictEqual(
          SOURCE,
          repository.source._tag === "remote" ? repository.source.url : "",
        );
      }),
  );

  it.effect(
    "says a failed lookup of the branch's pull request, and asks again now on Try again",
    () =>
      Effect.gen(function* () {
        const answers: Record<string, Recorded | string> = {
          ...prAnswers(),
          [openPulls("code/fix-login")]: { status: 503, body: '{"message":"Unavailable"}' },
        };
        const { quark, repository, sent } = yield* withGitHub({ answers }, {}, answers);
        const { at, worktree } = yield* threadIn(quark, repository.id);
        yield* write(worktree, { "a.txt": "two\n" });
        const { shown } = yield* looked(quark, at);
        const { commit } = yield* quark.call(gitService.commit, {
          ...at,
          shown,
          message: "Fix it",
        });
        yield* quark.call(gitService.push, { ...at, head: commit });
        // Before, a failed lookup read as "no pull request" and offered Create PR.
        const failed = yield* Effect.flip(quark.call(gitService.standing, at));
        assert.strictEqual(failed._tag, "HOST_REFUSED");
        const lookups = () =>
          sent.filter((each) => each.url === openPulls("code/fix-login")).length;
        // A failure isn't held: the next look asks again, and GitHub has none.
        answers[openPulls("code/fix-login")] = { body: "[]" };
        assert.strictEqual((yield* quark.call(gitService.standing, at))._tag, "pushed");
        const asked = lookups();
        // The pull request is made on GitHub meanwhile: a look within the
        // minute answers what was held, asking nothing...
        answers[openPulls("code/fix-login")] = "github/pulls-list.json";
        assert.strictEqual((yield* quark.call(gitService.standing, at))._tag, "pushed");
        assert.strictEqual(lookups(), asked);
        // ...and Try again asks GitHub now, and finds it.
        assert.deepInclude(yield* quark.call(gitService.standing, { ...at, again: true }), {
          _tag: "pr",
          number: 15001,
        });
        assert.strictEqual(lookups(), asked + 1);
      }),
  );

  it.effect(
    "takes a pull request GitHub already has for the branch, and never makes a second",
    () =>
      Effect.gen(function* () {
        const { quark, repository, sent } = yield* withGitHub(
          {},
          {},
          { ...prAnswers(), [openPulls("code/fix-login")]: "github/pulls-list.json" },
        );
        const { at, worktree } = yield* threadIn(quark, repository.id);
        yield* write(worktree, { "a.txt": "two\n" });
        const { shown } = yield* looked(quark, at);
        const { commit } = yield* quark.call(gitService.commit, {
          ...at,
          shown,
          message: "Fix it",
        });
        yield* quark.call(gitService.push, { ...at, head: commit });
        // A stop after GitHub made it and before Code kept it: the next look finds it.
        assert.deepStrictEqual(yield* quark.call(gitService.standing, at), {
          _tag: "pr",
          number: 15001,
          page: "https://github.com/acme/app/pull/15001",
          branch: "code/fix-login",
        });
        const made = yield* quark.call(gitService.createPr, {
          ...at,
          head: commit,
          title: "Fix the login",
          body: "",
          draft: false,
        });
        assert.deepInclude(made, { number: 15001, made: false });
        assert.isFalse(sent.some((each) => each.method === "POST"));
      }),
  );
});

describe("The review panel", () => {
  it.effect("reads the thread again after a commit and after a push", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withGitHub();
      const { at, worktree } = yield* threadIn(quark, repository.id);
      const checked = () =>
        Effect.map(quark.read(reviewService.checked), (all) => all[at.threadId] ?? 0);
      const before = yield* checked();
      yield* write(worktree, { "a.txt": "two\n" });
      const { shown } = yield* looked(quark, at);
      const { commit } = yield* quark.call(gitService.commit, { ...at, shown, message: "Fix it" });
      assert.strictEqual(yield* checked(), before + 1);
      yield* quark.call(gitService.push, { ...at, head: commit });
      assert.strictEqual(yield* checked(), before + 2);
    }),
  );
});

describe("Commit and Push as acts on the thread", () => {
  /** Starts a turn of the thread's agent and waits until Matter lists it running. */
  const working = (
    code: { quark: Code; turn: (key: string, on: boolean) => Effect.Effect<void> },
    key: string,
  ) =>
    Effect.andThen(
      code.turn(key, true),
      code.quark.until(threadsService.agents, (agents) => {
        const agent = agents[key];
        return agent?._tag === "open" && agent.running;
      }),
    );

  it.effect("are refused while the thread's agent works, and write nothing", () =>
    Effect.gen(function* () {
      const code = yield* withGitHub();
      const { quark, origin, repository, turn } = code;
      const { at, worktree } = yield* threadIn(quark, repository.id);
      const { agentKey } = yield* threadOf(quark, at.threadId);
      yield* write(worktree, { "a.txt": "two\n" });
      const { shown } = yield* looked(quark, at);
      yield* working(code, agentKey);
      const refused = yield* Effect.flip(
        quark.call(gitService.commit, { ...at, shown, message: "Fix it" }),
      );
      assert.strictEqual(refused._tag, "AGENT_WORKING");
      assert.strictEqual(git(worktree, "rev-parse", "HEAD"), shown.head);
      yield* turn(agentKey, false);
      yield* quark.until(threadsService.agents, (agents) => {
        const agent = agents[agentKey];
        return agent?._tag === "open" && !agent.running;
      });
      const { commit } = yield* quark.call(gitService.commit, { ...at, shown, message: "Fix it" });
      yield* working(code, agentKey);
      const held = yield* Effect.flip(quark.call(gitService.push, { ...at, head: commit }));
      assert.strictEqual(held._tag, "AGENT_WORKING");
      assert.isFalse(git(origin, "branch", "--list", "code/fix-login").includes("fix-login"));
    }),
  );

  it.effect("stops a commit when a turn begins just before Git writes it", () =>
    Effect.gen(function* () {
      let armed = false;
      let begins: Effect.Effect<unknown> = Effect.void;
      const code = yield* withGitHub({
        // As Code builds what it hands Git, a turn of the thread's agent begins.
        gitWaits: (args) =>
          armed && args[0] === "write-tree"
            ? Effect.suspend(() => {
                armed = false;
                return Effect.asVoid(begins);
              })
            : undefined,
      });
      const { quark, repository } = code;
      const { at, worktree } = yield* threadIn(quark, repository.id);
      const { agentKey } = yield* threadOf(quark, at.threadId);
      begins = Effect.orDie(working(code, agentKey));
      yield* write(worktree, { "a.txt": "two\n" });
      const { shown } = yield* looked(quark, at);
      armed = true;
      const held = yield* Effect.flip(
        quark.call(gitService.commit, { ...at, shown, message: "Fix it" }),
      );
      assert.strictEqual(held._tag, "COMMIT_HELD");
      assert.strictEqual(git(worktree, "rev-parse", "HEAD"), shown.head);
    }),
  );
});

describe("The commit dialog", () => {
  it.effect("commits exactly the files picked, as they were shown, refused once one moved", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withGitHub();
      const { at, worktree } = yield* threadIn(quark, repository.id);
      yield* write(worktree, { "a.txt": "two\n", "b.txt": "two\n", "c.txt": "two\n" });
      const first = yield* looked(quark, at, ["a.txt", "b.txt"]);
      assert.deepStrictEqual(
        first.look.files.map((file) => [file.path, file.additions, file.deletions]),
        [
          ["a.txt", 1, 1],
          ["b.txt", 1, 1],
          ["c.txt", 1, 1],
        ],
      );
      // The agent changes a picked file after the look: nothing is committed.
      yield* write(worktree, { "a.txt": "agent's\n" });
      const stale = yield* Effect.flip(
        quark.call(gitService.commit, { ...at, shown: first.shown, message: "Two of three" }),
      );
      assert.deepInclude(stale, { _tag: "COMMIT_STALE", moved: "a.txt" });
      assert.strictEqual(git(worktree, "rev-parse", "HEAD"), first.look.head);
      // Read again: the two picked go in as shown; the third is still a change.
      const second = yield* looked(quark, at, ["a.txt", "b.txt"]);
      yield* quark.call(gitService.commit, { ...at, shown: second.shown, message: "Two of three" });
      assert.strictEqual(git(worktree, "show", "HEAD:a.txt"), "agent's");
      assert.strictEqual(git(worktree, "show", "HEAD:b.txt"), "two");
      assert.strictEqual(git(worktree, "show", "HEAD:c.txt"), "one");
      assert.strictEqual((yield* quark.call(gitService.standing, at))._tag, "changes");
    }),
  );

  it.effect("draws a listed file between the two sides the dialog shows", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withGitHub();
      const { at, worktree } = yield* threadIn(quark, repository.id);
      yield* write(worktree, { "a.txt": "two\n" });
      const { look } = yield* looked(quark, at);
      const [file] = look.files;
      if (file === undefined) throw new Error("no file");
      const drawn = yield* quark.call(gitService.file, {
        ...at,
        from: look.head,
        to: look.tree,
        file,
      });
      assert.deepStrictEqual(
        drawn.kind === "text"
          ? drawn.hunks.flatMap((hunk) => hunk.lines.map((line) => [line.kind, line.text]))
          : [],
        [
          ["del", "one"],
          ["add", "two"],
        ],
      );
    }),
  );

  it.effect("says which files a hook changed in the commit", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withGitHub();
      const { at, worktree } = yield* threadIn(quark, repository.id);
      const clone = join(quark.dataDir, "c", repository.id);
      hook(clone, "pre-commit", "printf 'formatted\\n' >> a.txt && git add a.txt");
      // The person reads the hook and trusts it.
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      yield* write(worktree, { "a.txt": "two\n", "b.txt": "two\n" });
      const { shown } = yield* looked(quark, at);
      const committed = yield* quark.call(gitService.commit, { ...at, shown, message: "Format" });
      assert.deepStrictEqual(
        committed.hookChanged.map((file) => [file.path, file.additions, file.deletions]),
        [["a.txt", 1, 0]],
      );
    }),
  );

  it.effect("pushes nothing past a pre-push hook written after the person trusted", () =>
    Effect.gen(function* () {
      let pushing = 0;
      const { quark, origin, repository } = yield* withGitHub({
        gitWaits: (args) => {
          if (args[0] === "push") pushing += 1;
          return undefined;
        },
      });
      const { at, worktree } = yield* threadIn(quark, repository.id);
      yield* write(worktree, { "a.txt": "two\n" });
      const { shown } = yield* looked(quark, at);
      const { commit } = yield* quark.call(gitService.commit, { ...at, shown, message: "Fix it" });
      const marker = join(quark.dataDir, "hook-ran");
      // An agent writes a hook into the clone after the person trusted it.
      hook(join(quark.dataDir, "c", repository.id), "pre-push", `touch '${marker}'`);
      const refused = yield* Effect.flip(quark.call(gitService.push, { ...at, head: commit }));
      assert.deepInclude(refused, { _tag: "GIT_SETTINGS_UNTRUSTED", keys: ["hooks/pre-push"] });
      assert.strictEqual(pushing, 0);
      assert.isFalse(existsSync(marker));
      assert.throws(() => git(origin, "rev-parse", "--verify", "refs/heads/code/fix-login"));
    }),
  );

  it.effect("runs no hook written after the person trusted, until they trust it as it is", () =>
    Effect.gen(function* () {
      let committing = 0;
      const { quark, repository } = yield* withGitHub({
        gitWaits: (args) => {
          if (args[0] === "commit") committing += 1;
          return undefined;
        },
      });
      const { at, worktree } = yield* threadIn(quark, repository.id);
      const clone = join(quark.dataDir, "c", repository.id);
      const marker = join(quark.dataDir, "hook-ran");
      // An agent writes a hook into the clone after the person trusted it.
      hook(clone, "pre-commit", `touch '${marker}'`);
      yield* write(worktree, { "a.txt": "two\n" });
      const { shown } = yield* looked(quark, at);
      const refused = yield* Effect.flip(
        quark.call(gitService.commit, { ...at, shown, message: "Not yet" }),
      );
      assert.deepInclude(refused, { _tag: "GIT_SETTINGS_UNTRUSTED", keys: ["hooks/pre-commit"] });
      assert.strictEqual(committing, 0);
      assert.isFalse(existsSync(marker));
      // Plain reads go on: only the person's own commands run hooks.
      assert.strictEqual((yield* quark.call(gitService.standing, at))._tag, "changes");
      // The card lists it by name, with what it says; trusted, it runs.
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const card = quark.asked.at(-1)?.input;
      assert.strictEqual(card?.title, `Trust ${repository.title}'s Git hooks?`);
      assert.deepStrictEqual(
        card?.rows?.map((row) => [row.label, row.value]),
        [["Hooks", "hooks/pre-commit"]],
      );
      yield* quark.call(gitService.commit, { ...at, shown, message: "Now" });
      assert.isTrue(existsSync(marker));
      // Changed since, it is asked about again.
      hook(clone, "pre-commit", `touch '${marker}'; echo changed`);
      yield* write(worktree, { "b.txt": "two\n" });
      const again = yield* looked(quark, at);
      const changed = yield* Effect.flip(
        quark.call(gitService.commit, { ...at, shown: again.shown, message: "Changed" }),
      );
      assert.strictEqual(changed._tag, "GIT_SETTINGS_UNTRUSTED");
    }),
  );

  it.effect("runs no hook in a repository the person hasn't trusted", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withGitHub({}, {}, {}, false);
      const { at, worktree } = yield* threadIn(quark, repository.id);
      const clone = join(quark.dataDir, "c", repository.id);
      const marker = join(quark.dataDir, "hook-ran");
      hook(clone, "pre-commit", `touch '${marker}'`);
      yield* write(worktree, { "a.txt": "two\n" });
      const { shown } = yield* looked(quark, at);
      const refused = yield* Effect.flip(
        quark.call(gitService.commit, { ...at, shown, message: "Not yet" }),
      );
      assert.strictEqual(refused._tag, "GIT_SETTINGS_UNTRUSTED");
      assert.isFalse(existsSync(marker));
    }),
  );

  it.effect("drafts a message from the picked changes alone", () =>
    Effect.gen(function* () {
      let asked = "";
      const { quark, repository } = yield* withGitHub(
        {},
        {
          generate: (request) => {
            if (request.purpose !== "Draft a commit message")
              return Effect.succeed({ name: "Fix login" });
            asked = request.prompt;
            return Effect.succeed({ message: "Fix the login form" });
          },
        },
      );
      const { at, worktree } = yield* threadIn(quark, repository.id);
      yield* write(worktree, { "a.txt": "two\n", "b.txt": "unpicked\n" });
      const { shown } = yield* looked(quark, at, ["a.txt"]);
      assert.strictEqual(
        yield* quark.call(gitService.draftCommit, { ...at, shown }),
        "Fix the login form",
      );
      assert.include(asked, "a.txt +1 -1");
      assert.notInclude(asked, "unpicked");
    }),
  );

  it.effect("drafts none when no model answers, and the commit still goes", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withGitHub({}, { generate: unnamed });
      const { at, worktree } = yield* threadIn(quark, repository.id);
      yield* write(worktree, { "a.txt": "two\n" });
      const { shown } = yield* looked(quark, at);
      assert.isNull(yield* quark.call(gitService.draftCommit, { ...at, shown }));
      yield* quark.call(gitService.commit, { ...at, shown, message: "Typed by hand" });
    }),
  );

  it.effect("tells the windows when Git has been on a commit for ten seconds", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const { quark, repository } = yield* withGitHub({
        gitWaits: (args) =>
          args[0] === "commit"
            ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release))
            : undefined,
      });
      const { at, worktree } = yield* threadIn(quark, repository.id);
      yield* write(worktree, { "a.txt": "two\n" });
      const { shown } = yield* looked(quark, at);
      const committing = yield* Effect.forkScoped(
        quark.call(gitService.commit, { ...at, shown, message: "Slow" }),
      );
      yield* Deferred.await(reached);
      yield* TestClock.adjust("10 seconds");
      yield* quark.until(gitService.stillWaiting, (ids) => ids.includes(at.membershipId));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(committing);
      yield* quark.until(gitService.stillWaiting, (ids) => ids.length === 0);
    }),
  );
});

describe("Create PR's draft", () => {
  it.effect(
    "follows the repository's template, which stays with the commit's subject when no model answers",
    () =>
      Effect.gen(function* () {
        let asked = "";
        const template = "## What changed\n\n## How it was tested\n";
        const drafting = (answers: boolean) =>
          withGitHub(
            {},
            {
              generate: (request) => {
                if (request.purpose !== "Draft a pull request")
                  return Effect.succeed({ name: "Fix login" });
                asked = request.prompt;
                return answers
                  ? Effect.succeed({ title: "Fix the login form", body: "## What changed\nIt." })
                  : unnamed(request);
              },
            },
          );
        for (const answers of [true, false]) {
          const { quark, repository } = yield* drafting(answers);
          const { at, worktree } = yield* threadIn(quark, repository.id);
          yield* write(worktree, {
            ".github/pull_request_template.md": template,
            "a.txt": "two\n",
          });
          const { shown } = yield* looked(quark, at);
          yield* quark.call(gitService.commit, { ...at, shown, message: "Fix the login form" });
          const draft = yield* quark.call(gitService.draftPr, at);
          assert.include(asked, "How it was tested");
          assert.include(asked, "Fix the login form");
          assert.deepInclude(
            draft,
            answers
              ? { title: "Fix the login form", body: "## What changed\nIt.", drafted: true }
              : // No model: the commit's subject is the title.
                { title: "Fix the login form", body: template, drafted: false },
          );
          assert.strictEqual(yield* quark.call(gitService.prSubject, at), "Fix the login form");
        }
      }),
  );
});

describe("A repository made here", () => {
  it.effect("commits from the dialog with no origin, its own HEAD the default branch", () =>
    Effect.gen(function* () {
      const gitConfig = join(yield* tempDir, "gitconfig");
      writeFileSync(gitConfig, "[user]\n\tname = Pat\n\temail = pat@example.invalid\n");
      const { quark } = yield* withCode(
        { generate: named("Start notes"), answer: () => "confirmed" },
        { gitConfig },
      );
      const made = yield* quark.call(repositoriesService.create, { title: "Notes" });
      yield* quark.call(repositoriesService.trust, { id: made.id });
      const { at, worktree } = yield* threadIn(quark, made.id);
      yield* write(worktree, { "notes.md": "first\n" });
      const { shown } = yield* looked(quark, at);
      const committed = yield* quark.call(gitService.commit, { ...at, shown, message: "Notes" });
      assert.strictEqual(git(worktree, "rev-parse", "HEAD"), committed.commit);
      assert.strictEqual((yield* quark.call(gitService.standing, at))._tag, "local");
      // Its default branch is its clone's own HEAD, which Code never commits on.
      git(worktree, "switch", "--quiet", "--ignore-other-worktrees", "main");
      yield* write(worktree, { "notes.md": "second\n" });
      const again = yield* looked(quark, at);
      const refused = yield* Effect.flip(
        quark.call(gitService.commit, { ...at, shown: again.shown, message: "On main" }),
      );
      assert.deepInclude(refused, { _tag: "COMMIT_ON_DEFAULT_BRANCH", branch: "main" });
    }),
  );
});

describe("What the window sends", () => {
  it.effect("acts only on a membership of the thread it names, and only on a shown commit", () =>
    Effect.gen(function* () {
      let started = 0;
      const { quark, repository } = yield* withGitHub({
        gitWaits: (args) => {
          if (args[0] === "commit" || args[0] === "push") started += 1;
          return undefined;
        },
      });
      const { at, worktree } = yield* threadIn(quark, repository.id);
      const other = yield* start(quark, null, "Elsewhere");
      yield* write(worktree, { "a.txt": "two\n" });
      const { shown, look } = yield* looked(quark, at);
      const elsewhere = { ...at, threadId: other };
      assert.strictEqual(
        (yield* Effect.flip(quark.call(gitService.commit, { ...elsewhere, shown, message: "x" })))
          ._tag,
        "MEMBERSHIP_NOT_FOUND",
      );
      assert.strictEqual(
        (yield* Effect.flip(quark.call(gitService.push, { ...elsewhere, head: look.head })))._tag,
        "MEMBERSHIP_NOT_FOUND",
      );
      // Not an object id: refused before it reaches Code.
      const option = yield* Effect.exit(
        quark.call(gitService.push, { ...at, head: "--receive-pack=touch x" }),
      );
      assert.isTrue(Exit.isFailure(option));
      assert.strictEqual(started, 0);
      assert.strictEqual((yield* threadOf(quark, other)).repositories.length, 0);
    }),
  );

  it.effect("holds a second commit or push in the thread's lane, then refuses it as moved", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const { quark, repository } = yield* withGitHub({
        gitWaits: (args) =>
          args[0] === "commit"
            ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release))
            : undefined,
      });
      const { at, worktree } = yield* threadIn(quark, repository.id);
      yield* write(worktree, { "a.txt": "two\n" });
      const { shown, look } = yield* looked(quark, at);
      const first = yield* Effect.forkScoped(
        quark.call(gitService.commit, { ...at, shown, message: "First" }),
      );
      yield* Deferred.await(reached);
      // Both wait for the commit under way, then find what they were shown moved.
      const second = yield* Effect.forkScoped(
        Effect.flip(quark.call(gitService.commit, { ...at, shown, message: "Second" })),
      );
      const push = yield* Effect.forkScoped(
        Effect.flip(quark.call(gitService.push, { ...at, head: look.head })),
      );
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(first);
      assert.strictEqual((yield* Fiber.join(second))._tag, "COMMIT_STALE");
      assert.strictEqual((yield* Fiber.join(push))._tag, "PUSH_STALE");
    }),
  );
});
