// What the person's own commit, push or merge holds up while its hook or the
// network takes its time: another of those in the repository, and nothing else.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { gitService } from "../../src/git/service.ts";
import { threadListService } from "../../src/list/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { threadsService } from "../../src/threads/service.ts";
import { tempDir, write } from "../domain/testing.ts";
import { commit, git, settledWorktrees, startedThread } from "../threads-testing.ts";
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
