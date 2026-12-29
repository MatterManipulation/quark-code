// What the person's own commit, push or merge holds up while its hook or the
// network takes its time: another of those in the repository, a new worktree's
// setup, and a subagent's worktree of the same thread. No start, restore or fetch.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { gitService } from "../../src/git/service.ts";
import { threadListService } from "../../src/list/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { threadsService } from "../../src/threads/service.ts";
import { copyFolder, opened, planned } from "../copies-testing.ts";
import { tempDir, write } from "../domain/testing.ts";
import {
  commit,
  folderOf,
  git,
  membershipOf,
  settledWorktrees,
  setupEnded,
  start,
  startedThread,
  threadOf,
  withRepository,
} from "../threads-testing.ts";
import { looked, threadIn, withGitHub } from "./git-testing.ts";

/** Someone else's commit on origin's `branch`, from a clone of their own. */
const theirs = (origin: string, branch: string) =>
  Effect.gen(function* () {
    const other = yield* tempDir;
    git(other, "clone", "--quiet", "--branch", branch, origin, ".");
    yield* commit(other, { "theirs.txt": branch });
    git(other, "push", "--quiet", "origin", branch);
    return git(other, "rev-parse", "HEAD");
  });

describe("While Git is on a thread's", () => {
  for (const act of ["commit", "push", "merge"] as const)
    it.effect(`${act}, a worktree is made, another restored and a fetch ends; a commit waits`, () =>
      Effect.gen(function* () {
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let holds = false;
        let commits = 0;
        const { quark, repository, origin } = yield* withGitHub({
          gitWaits: (args) => {
            if (args[0] === "commit") commits += 1;
            // The clone's own fast-forward is a merge too, and not the person's.
            if (!holds || args[0] !== act || args.includes("--ff-only")) return undefined;
            holds = false;
            return Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release));
          },
        });
        const clone = join(quark.dataDir, "c", repository.id);
        const one = yield* threadIn(quark, repository.id);
        const two = yield* threadIn(quark, repository.id);
        const away = yield* threadIn(quark, repository.id);
        yield* settledWorktrees(quark, away.at.threadId);
        assert.isFalse(existsSync(away.worktree));

        const committing = (at: typeof one, name: string) =>
          Effect.gen(function* () {
            yield* write(at.worktree, { [name]: "mine\n" });
            const { shown } = yield* looked(quark, at.at);
            return quark.call(gitService.commit, { ...at.at, shown, message: name });
          });
        const held = yield* Effect.gen(function* () {
          const first = yield* committing(one, "one.txt");
          if (act === "commit") return first;
          const made = yield* first;
          const push = quark.call(gitService.push, { ...one.at, head: made.commit });
          if (act === "push") return push;
          yield* push;
          const remote = yield* theirs(origin, made.branch);
          const ref = `refs/remotes/origin/${made.branch}`;
          git(clone, "fetch", "--quiet", origin, `refs/heads/${made.branch}:${ref}`);
          return quark.call(gitService.mergeOrigin, {
            ...one.at,
            head: made.commit,
            remote,
            branch: made.branch,
          });
        });
        const next = yield* committing(two, "two.txt");
        const before = commits;
        holds = true;
        const slow = yield* Effect.forkScoped(held);
        yield* Deferred.await(reached);
        const waiting = yield* Effect.forkScoped(next);

        const made = yield* startedThread(quark, repository.id, "Meanwhile");
        assert.strictEqual(made.membership.worktree._tag, "present");
        yield* quark.call(threadListService.unsettle, { threadId: away.at.threadId });
        yield* quark.until(
          threadsService.threads,
          (threads) =>
            threads.find(({ id }) => id === away.at.threadId)?.repositories[0]?.worktree._tag ===
            "present",
        );
        assert.isTrue(existsSync(away.worktree));
        const tip = yield* theirs(origin, "main");
        yield* quark.call(repositoriesService.retry, { id: repository.id });
        yield* quark.until(repositoriesService.syncRecords, (records) => {
          const files = records[repository.id]?.files;
          return files?.commit === tip && files.files._tag === "current";
        });
        assert.strictEqual(git(clone, "rev-parse", "HEAD"), tip);

        // All that ended with the first act still held, and the second commit behind it.
        const own = act === "commit" ? 1 : 0;
        assert.isUndefined(slow.pollUnsafe());
        assert.strictEqual(commits - before, own);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(slow);
        yield* Fiber.join(waiting);
        assert.strictEqual(commits - before, own + 1);
      }),
    );
});

/** Rewrites the clone's one pre-commit hook with a path of its own worktree,
 * as `pre-commit install` does; the hook changes the file it commits. */
const INSTALLS_HOOK = [
  'hook="$(git rev-parse --git-common-dir)/hooks/pre-commit"',
  'printf \'#!/bin/sh\\n# %s\\necho hooked >> mine.txt\\ngit add mine.txt\\n\' "$PWD" > "$hook"',
  'chmod +x "$hook"',
  "echo ran > setup-ran.txt",
].join("; ");

/** A thread's commit held as Git begins it, in a repository whose setup
 * rewrites its shared hook. */
const heldCommit = Effect.gen(function* () {
  const reached = yield* Deferred.make<void>();
  const release = yield* Deferred.make<void>();
  let holds = false;
  const gitConfig = join(yield* tempDir, "gitconfig");
  writeFileSync(gitConfig, "[user]\n\tname = Pat\n\temail = pat@example.invalid\n");
  const { quark, repository } = yield* withRepository(
    {
      ".gitignore": "setup-ran.txt\n",
      ".matter/code.json": JSON.stringify({ setup: INSTALLS_HOOK }),
    },
    { answer: () => "confirmed" },
    {
      gitConfig,
      gitWaits: (args) =>
        holds && args[0] === "commit"
          ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release))
          : undefined,
    },
  );
  yield* quark.call(repositoriesService.trust, { id: repository.id });
  const one = yield* threadIn(quark, repository.id);
  // The hook its setup left, trusted as the person would.
  yield* quark.call(repositoriesService.trust, { id: repository.id });
  yield* write(one.worktree, { "mine.txt": "mine\n" });
  const { shown } = yield* looked(quark, one.at);
  holds = true;
  const slow = yield* Effect.forkScoped(
    quark.call(gitService.commit, { ...one.at, shown, message: "mine" }),
  );
  yield* Deferred.await(reached);
  return { quark, repository, one, slow, release: Deferred.succeed(release, undefined) };
});

/** A thread started meanwhile, once its setup is all that is left. */
const meanwhile = ({ quark, repository }: Effect.Success<typeof heldCommit>) =>
  Effect.gen(function* () {
    const id = yield* start(quark, repository.id, "Meanwhile");
    const membership = yield* membershipOf(quark, id);
    yield* quark.until(
      threadsService.settingUp,
      (running) => running[membership.id]?.step === "setup",
    );
    const ran = join(folderOf(quark, id, membership), "setup-ran.txt");
    return { id, membership, ran };
  });

describe.skipIf(process.platform === "win32")("A setup begun while a commit runs", () => {
  it.effect("waits for it, its worktree there and its agent told already", () =>
    Effect.gen(function* () {
      const held = yield* heldCommit;
      const { quark, one, slow } = held;
      const { id, membership, ran } = yield* meanwhile(held);
      yield* quark.until(
        threadsService.threads,
        (threads) => threads.find((each) => each.id === id)?.held === null,
      );
      assert.strictEqual((yield* membershipOf(quark, id)).worktree._tag, "present");
      assert.include(
        quark.agents.messages.map((each) => each.text),
        "Meanwhile",
      );
      // Deleting its thread is refused as during any setup, never stuck behind the commit.
      const refused = yield* Effect.flip(quark.call(threadListService.delete, { threadIds: [id] }));
      assert.strictEqual(refused._tag, "SETUP_RUNNING");
      assert.isUndefined(slow.pollUnsafe());
      assert.isFalse(existsSync(ran));

      yield* held.release;
      const made = yield* Fiber.join(slow);
      assert.deepStrictEqual(
        made.hookChanged.map(({ path }) => path),
        ["mine.txt"],
      );
      assert.strictEqual(git(one.worktree, "status", "--porcelain"), "");
      const { setup } = yield* setupEnded(quark, id, membership.id);
      assert.deepStrictEqual(setup, { _tag: "done", command: "ran", notes: [] });
      assert.isTrue(existsSync(ran));
      yield* quark.call(threadListService.delete, { threadIds: [id] });
      assert.isFalse(existsSync(ran));
    }),
  );

  it.effect("and is stopped waiting with Code: it never ran, and runs when asked again", () =>
    Effect.gen(function* () {
      const held = yield* heldCommit;
      const { quark } = held;
      const { id, membership, ran } = yield* meanwhile(held);
      yield* quark.restart;
      assert.isNull((yield* threadOf(quark, id)).repositories[0]?.setup);
      assert.isFalse(existsSync(ran));
      yield* quark.call(threadsService.runSetup, { membershipId: membership.id });
      assert.strictEqual((yield* setupEnded(quark, id, membership.id)).setup?._tag, "done");
      assert.isTrue(existsSync(ran));
    }),
  );
});

describe("A subagent's worktree", () => {
  it.effect("asked for while its thread's commit runs starts from that commit", () =>
    Effect.gen(function* () {
      const held = yield* heldCommit;
      const { quark, one, slow } = held;
      const asked = yield* Effect.forkScoped(planned(quark, one.at.threadId));
      // Long enough to have taken its branch, had it not waited.
      yield* Effect.promise(() => new Promise((later) => setTimeout(later, 500)));
      yield* held.release;
      const { commit: made } = yield* Fiber.join(slow);
      const { copy } = yield* Fiber.join(asked);
      yield* opened(quark, copy);
      assert.strictEqual(git(copyFolder(quark, copy), "rev-parse", "HEAD"), made);
    }),
  );
});
