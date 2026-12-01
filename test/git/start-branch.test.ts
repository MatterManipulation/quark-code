// A thread that starts from a branch other than the default, as on a
// git-flow repository: cut from origin's develop, measured against it, and
// its pull request into it. Code never commits or pushes onto it.
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { gitService } from "../../src/git/service.ts";
import { threadListService } from "../../src/list/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { threadsService } from "../../src/threads/service.ts";
import { tempDir, write } from "../domain/testing.ts";
import {
  folderOf,
  git,
  membershipOf,
  setupEnded,
  start,
  startedIn,
  threadOf,
  withRepository,
} from "../threads-testing.ts";
import { API, looked, openPulls, PULLS, withGitHub } from "./git-testing.ts";

describe("A thread started from develop", () => {
  it.effect(
    "is cut from origin's develop, diffed against it, refused onto it, and asks its PR into it",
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
        // Someone pushes develop, a commit past main.
        const other = join(yield* tempDir, "other");
        git(origin, "clone", "--quiet", origin, other);
        git(other, "switch", "--quiet", "-c", "develop");
        yield* write(other, { "DEV.md": "develop\n" });
        git(other, "add", "--all");
        git(other, "-c", "user.name=T", "-c", "user.email=t@t", "commit", "--quiet", "-m", "dev");
        git(other, "push", "--quiet", "origin", "develop");
        const develop = git(other, "rev-parse", "HEAD");
        const clone = join(quark.dataDir, "c", repository.id);

        // Not fetched yet: refused, naming the branches origin has as last fetched.
        yield* quark.permit("start-threads", true);
        const missing = yield* Effect.flip(
          quark.agent.call(threadListService.startThread, {
            repositoryId: repository.id,
            message: "Fix the login",
            branch: "develop",
          }),
        );
        assert.strictEqual(missing._tag, "START_BRANCH_MISSING");
        assert.deepInclude(missing, { branches: ["main"], more: 0 });
        assert.lengthOf(yield* quark.read(threadsService.threads), 0);

        // As a fetch leaves it, which the setup's own fetch keeps.
        git(clone, "fetch", "--quiet", origin, "develop:refs/remotes/origin/develop");
        assert.deepStrictEqual(
          yield* quark.call(repositoriesService.branches, { id: repository.id }),
          ["main", "develop"],
        );
        const [id] = startedIn(
          yield* quark.call(threadsService.begin, {
            repositoryId: repository.id,
            message: { id: crypto.randomUUID(), text: "Fix the login" },
            targets: [{ engine: "claude" }],
            branch: "develop",
          }),
        );
        if (id === undefined) throw new Error("the thread didn't start");
        const first = (yield* threadOf(quark, id)).repositories[0];
        if (first === undefined) throw new Error("no membership");
        const membership = yield* setupEnded(quark, id, first.id);
        assert.strictEqual(membership.start, "develop");
        assert.include(membership.worktree, { _tag: "present", base: develop });
        const worktree = folderOf(quark, id, membership);
        const at = { threadId: id, membershipId: membership.id };

        // Its diff is its own work, not develop's commit past main.
        yield* write(worktree, { "a.txt": "two\n" });
        const diff = yield* quark.agent.call(threadListService.readThreadDiff, { threadId: id });
        assert.deepStrictEqual(
          diff._tag === "files" ? diff.repositories[0]?.files?.map(({ path }) => path) : diff,
          ["a.txt"],
        );

        // A worktree made keeps its start.
        yield* quark.permit("change-threads", true);
        const kept = yield* Effect.flip(
          quark.agent.call(threadsService.setUpWorktree, {
            membershipId: membership.id,
            branch: "main",
          }),
        );
        assert.strictEqual(kept._tag, "START_BRANCH_KEPT");

        // On develop itself, Code commits only on a new branch.
        git(worktree, "switch", "--quiet", "develop");
        const onDevelop = yield* looked(quark, at);
        assert.strictEqual(onDevelop.look.startBranch, "develop");
        const refused = yield* Effect.flip(
          quark.call(gitService.commit, { ...at, shown: onDevelop.shown, message: "Fix it" }),
        );
        assert.strictEqual(refused._tag, "COMMIT_ON_DEFAULT_BRANCH");
        assert.strictEqual(refused.message, "develop is the branch this thread started from.");
        git(worktree, "switch", "--quiet", "code/fix-login");
        // Nor onto it as a new branch of that name.
        git(worktree, "branch", "--quiet", "-D", "develop");
        const asNew = yield* looked(quark, at);
        const named = yield* Effect.flip(
          quark.call(gitService.commit, {
            ...at,
            shown: asNew.shown,
            message: "Fix it",
            newBranch: "develop",
          }),
        );
        assert.strictEqual(named._tag, "COMMIT_ON_DEFAULT_BRANCH");
        assert.strictEqual(git(worktree, "branch", "--list", "develop"), "");

        const { shown } = yield* looked(quark, at);
        const committed = yield* quark.call(gitService.commit, { ...at, shown, message: "Fix it" });
        // One commit ahead of develop: nothing of develop's own counts.
        assert.strictEqual((yield* quark.call(gitService.standing, at))._tag, "unpushed");
        yield* quark.call(gitService.push, { ...at, head: committed.commit });
        yield* quark.call(gitService.createPr, {
          ...at,
          head: committed.commit,
          title: "Fix the login",
          body: "",
          draft: true,
        });
        assert.deepInclude(sent.find((each) => each.method === "POST")?.body, {
          head: "code/fix-login",
          base: "develop",
        });

        // Its own start named again changes nothing.
        yield* quark.agent.call(threadsService.setUpWorktree, {
          membershipId: membership.id,
          branch: "develop",
        });
        yield* setupEnded(quark, id, membership.id);
        // develop merged and deleted on origin, pruned at the next fetch: the
        // thread is still read against the commit it started from.
        git(clone, "update-ref", "-d", "refs/remotes/origin/develop");
        yield* write(worktree, { "b.txt": "two\n" });
        const after = yield* quark.agent.call(threadListService.readThreadDiff, { threadId: id });
        assert.deepStrictEqual(
          after._tag === "files" ? after.repositories[0]?.files?.map(({ path }) => path) : after,
          ["a.txt", "b.txt"],
        );
      }),
  );

  it.effect("is added to a thread from develop as the start is, the person shown the branch", () =>
    Effect.gen(function* () {
      const { quark, origin, repository } = yield* withRepository(
        {},
        { answer: () => "confirmed" },
      );
      git(origin, "branch", "develop");
      const develop = git(origin, "rev-parse", "develop");
      const clone = join(quark.dataDir, "c", repository.id);
      git(clone, "fetch", "--quiet", origin, "develop:refs/remotes/origin/develop");
      const id = yield* start(quark, null, "Notes");
      yield* quark.permit("message-threads", true);
      const missing = yield* Effect.flip(
        quark.agent.call(threadsService.addToThread, {
          threadId: id,
          repositoryId: repository.id,
          branch: "develp",
        }),
      );
      assert.strictEqual(missing._tag, "START_BRANCH_MISSING");
      // Refused before the person is asked anything.
      assert.lengthOf(quark.asked, 0);
      yield* quark.agent.call(threadsService.addToThread, {
        threadId: id,
        repositoryId: repository.id,
        branch: "develop",
      });
      assert.deepInclude(quark.asked[0]?.input.rows ?? [], { label: "From", value: "develop" });
      const membership = yield* setupEnded(quark, id, (yield* membershipOf(quark, id)).id);
      assert.strictEqual(membership.start, "develop");
      assert.include(membership.worktree, { _tag: "present", base: develop });
    }),
  );

  it.effect("is added on the new branch its call names, from the branch it starts at", () =>
    Effect.gen(function* () {
      const { quark, origin, repository } = yield* withRepository(
        {},
        { answer: () => "confirmed", permissions: { "message-threads": true } },
      );
      git(origin, "branch", "develop");
      const develop = git(origin, "rev-parse", "develop");
      const clone = join(quark.dataDir, "c", repository.id);
      git(clone, "fetch", "--quiet", origin, "develop:refs/remotes/origin/develop");
      const id = yield* start(quark, null, "Notes");
      const add = (newBranch: string) =>
        quark.agent.call(threadsService.addToThread, {
          threadId: id,
          repositoryId: repository.id,
          branch: "develop",
          newBranch,
        });
      // Refused before the person is asked anything: not a name, or one there
      // already, in the clone or on origin.
      git(clone, "branch", "kept");
      for (const [name, code] of [
        ["two words", "BRANCH_INVALID"],
        ["-x", "BRANCH_INVALID"],
        ["kept", "BRANCH_EXISTS"],
        ["develop", "BRANCH_EXISTS"],
      ] as const) {
        const refused = yield* Effect.flip(add(name));
        assert.strictEqual(refused._tag, code, name);
        assert.include(refused.message, name);
      }
      assert.lengthOf(quark.asked, 0);
      yield* add("feature/ORD-1");
      assert.includeDeepMembers(
        [...(quark.asked[0]?.input.rows ?? [])],
        [
          { label: "From", value: "develop" },
          { label: "New branch", value: "feature/ORD-1" },
        ],
      );
      const membership = yield* setupEnded(quark, id, (yield* membershipOf(quark, id)).id);
      assert.include(membership.worktree, {
        _tag: "present",
        branch: "feature/ORD-1",
        base: develop,
      });
      // A push goes to its own name, and its pull request into develop.
      assert.strictEqual(membership.start, "develop");
    }),
  );

  it.effect(
    "a new branch taken since its check fails its setup, named no other way, and keeps its name for Try again",
    () =>
      Effect.gen(function* () {
        let clone = "";
        const { quark, repository } = yield* withRepository(
          {},
          {
            permissions: { "message-threads": true },
            // Another makes it while the person decides.
            answer: () => {
              git(clone, "branch", "feature/x");
              return "confirmed";
            },
          },
        );
        clone = join(quark.dataDir, "c", repository.id);
        const id = yield* start(quark, null, "Notes");
        const added = yield* quark.agent.call(threadsService.addToThread, {
          threadId: id,
          repositoryId: repository.id,
          newBranch: "feature/x",
        });
        const failed = yield* setupEnded(quark, id, added.id);
        assert.strictEqual(failed.worktree._tag, "planned");
        assert.deepInclude(failed.setup, { _tag: "failed" });
        assert.include(JSON.stringify(failed.setup), "BRANCH_EXISTS");
        assert.strictEqual(git(clone, "branch", "--list", "feature/x*").trim(), "feature/x");
        git(clone, "branch", "-D", "feature/x");
        yield* quark.call(threadsService.runSetup, { membershipId: added.id });
        const made = yield* setupEnded(quark, id, added.id);
        assert.include(made.worktree, { _tag: "present", branch: "feature/x" });
      }),
  );
});
