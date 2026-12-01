// The Pull requests page names a pull request by itself (`{ pr }`), not by a
// thread's membership: it reads it whole and live, merges it by reference,
// and hands it to the thread whose worktree is on its head branch, or to a
// new thread made there. A fork's head can't be pushed to, so what pushes is
// refused for it, and Explain reads it on a branch of Code's.
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";
import { type PrRef, prKey } from "../../src/domain/prs/model.ts";
import { gitService } from "../../src/git/service.ts";
import { prService } from "../../src/prs/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { RepositoryId, ThreadId } from "../../src/stored/ids.ts";
import { threadsService } from "../../src/threads/service.ts";
import { fixture, type Recorded, tempDir } from "../domain/testing.ts";
import { API, PR_HEAD, PULLS, prAnswers, withGitHub } from "../git/git-testing.ts";
import type { Code } from "../threads-testing.ts";
import { folderOf, git, membershipOf, portOf, setupEnded } from "../threads-testing.ts";
import { eventually, REF } from "./prs-testing.ts";

const GRAPHQL = "POST https://api.github.com/graphql";
/** The head branch of GitHub's recorded pull request 15001. */
const HEAD_BRANCH = "sam-example/direct-triage-labels";
/** A pull request of a repository Code doesn't have. */
const ELSEWHERE: PrRef = {
  repo: { host: "github.com", owner: "other", name: "elsewhere" },
  number: 1,
};

/** What the page reads of 15001: its status, detail and activity. */
const pageAnswers = (): Record<string, Recorded | string> => ({
  ...prAnswers(),
  [`${API}/pulls/15001/commits?per_page=100`]: "github/commits-15001.json",
  [`${GRAPHQL}#ReviewThreads`]: "github/review-threads-15001-hand-built.json",
  [`${GRAPHQL}#PullRequestFileStats`]: {
    body: JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            files: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
          },
        },
      },
    }),
  },
});

/** 15001 as from a fork: GitHub says its head is another repository's, and
 * no workflow run of the fork's waits. */
const fromFork = (answers: Record<string, Recorded | string>) => {
  const standing = JSON.parse(fixture("github/viewer-permissions-hand-built.json"));
  Object.assign(standing.data.repository.pullRequest, {
    isCrossRepository: true,
    headRepository: { viewerPermission: "READ", nameWithOwner: "someone/app" },
  });
  Object.assign(answers, {
    [`${GRAPHQL}#ViewerPermissions`]: { body: JSON.stringify(standing) },
    [`${API}/actions/runs?head_sha=${PR_HEAD}&branch=${encodeURIComponent(HEAD_BRANCH)}&event=pull_request&status=action_required&per_page=100&page=1`]:
      { body: '{"total_count":0,"workflow_runs":[]}' },
  });
  return answers;
};

/** A commit of its own on origin under `ref`, pushed from a checkout of
 * the test's, and fetched into Code's clone: the pull request's head. */
const pushedTo = (quark: Code, repositoryId: RepositoryId, origin: string, ref: string) =>
  Effect.gen(function* () {
    const work = join(yield* tempDir, "work");
    git(origin, "clone", "--quiet", origin, work);
    git(work, "switch", "--quiet", "-c", "pr-head");
    git(
      work,
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@t",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "The head",
    );
    git(work, "push", "--quiet", "origin", `HEAD:${ref}`);
    const head = git(work, "rev-parse", "HEAD");
    const fetchedAt = (
      records: Record<string, { readonly fetchedAt: number | null } | undefined>,
    ) => records[repositoryId]?.fetchedAt ?? -1;
    const before = fetchedAt(yield* quark.read(repositoriesService.syncRecords));
    // A fetch is told from the clone's by the time it ended.
    yield* TestClock.adjust("1 millis");
    yield* quark.call(repositoriesService.retry, { id: repositoryId });
    yield* quark.until(repositoriesService.syncRecords, (all) => fetchedAt(all) > before);
    yield* quark.until(repositoriesService.progress, (all) => all.length === 0);
    return head;
  });

/** The new thread's worktree once its setup ended: its branch and commit. */
const worktreeOf = (quark: Code, threadId: ThreadId) =>
  Effect.gen(function* () {
    const membership = yield* setupEnded(
      quark,
      threadId,
      (yield* membershipOf(quark, threadId)).id,
    );
    portOf(membership);
    const folder = folderOf(quark, threadId, membership);
    return {
      membership,
      branch: git(folder, "rev-parse", "--abbrev-ref", "HEAD"),
      head: git(folder, "rev-parse", "HEAD"),
    };
  });

describe("A hand-off from the Pull requests page", () => {
  it.effect(
    "starts a thread on the pull request's head branch, the hand-off its first message",
    () =>
      Effect.gen(function* () {
        const code = yield* withGitHub({ answers: pageAnswers() });
        const { quark, repository, origin, told } = code;
        const head = yield* pushedTo(quark, repository.id, origin, `refs/heads/${HEAD_BRANCH}`);
        const handed = yield* quark.call(prService.explain, { pr: REF });
        assert.isTrue(handed.started);
        const made = yield* worktreeOf(quark, handed.threadId);
        // Exactly the head branch, at origin's commit: a push goes back to it.
        assert.strictEqual(made.branch, HEAD_BRANCH);
        assert.strictEqual(made.head, head);
        yield* eventually(
          () => told.some((each) => each.text === "Explain pull request #15001."),
          "the hand-off sent as the thread's first message",
        );
        assert.lengthOf(yield* quark.read(prService.handedOff), 1);
      }),
  );

  it.effect("goes to the thread whose worktree is on the head branch already", () =>
    Effect.gen(function* () {
      const code = yield* withGitHub({ answers: pageAnswers() });
      const { quark, repository, origin, quarkTold } = code;
      yield* pushedTo(quark, repository.id, origin, `refs/heads/${HEAD_BRANCH}`);
      const first = yield* quark.call(prService.explain, { pr: REF });
      yield* worktreeOf(quark, first.threadId);
      const second = yield* quark.call(prService.resolveConflicts, { pr: REF });
      assert.deepStrictEqual(second, { threadId: first.threadId, started: false });
      // No thread more, and the thread's agent is told.
      assert.lengthOf(yield* quark.read(threadsService.threads), 1);
      assert.isTrue(
        quarkTold.some((each) => each.text === "Resolve the conflicts on pull request #15001."),
      );
    }),
  );

  it.effect("refuses Fix findings for a pull request from a fork", () =>
    Effect.gen(function* () {
      const { quark } = yield* withGitHub({ answers: fromFork(pageAnswers()) });
      const refused = yield* Effect.flip(quark.call(prService.fixFindings, { pr: REF }));
      assert.strictEqual(refused._tag, "PR_FROM_FORK");
      assert.lengthOf(yield* quark.read(threadsService.threads), 0);
    }),
  );

  it.effect(
    "explains a pull request from a fork on a branch of Code's, from GitHub's pull ref",
    () =>
      Effect.gen(function* () {
        const code = yield* withGitHub({ answers: fromFork(pageAnswers()) });
        const { quark, repository, origin } = code;
        const head = yield* pushedTo(quark, repository.id, origin, "refs/pull/15001/head");
        const handed = yield* quark.call(prService.explain, { pr: REF });
        assert.isTrue(handed.started);
        const made = yield* worktreeOf(quark, handed.threadId);
        assert.strictEqual(made.branch, "code/pr-15001");
        assert.strictEqual(made.head, head);
      }),
  );

  it.effect("never pushes the branch a fork's Explain made, nor opens a pull request from it", () =>
    Effect.gen(function* () {
      const code = yield* withGitHub({ answers: fromFork(pageAnswers()) });
      const { quark, repository, origin, sent } = code;
      yield* pushedTo(quark, repository.id, origin, "refs/pull/15001/head");
      const handed = yield* quark.call(prService.explain, { pr: REF });
      const made = yield* worktreeOf(quark, handed.threadId);
      const at = { threadId: handed.threadId, membershipId: made.membership.id };
      const pushed = yield* Effect.flip(quark.call(gitService.push, { ...at, head: made.head }));
      assert.strictEqual(pushed._tag, "PUSH_FORK_HEAD");
      const requests = sent.length;
      const opened = yield* Effect.flip(
        quark.call(gitService.createPr, {
          ...at,
          head: made.head,
          title: "Mine",
          body: "",
          draft: false,
        }),
      );
      assert.strictEqual(opened._tag, "PUSH_FORK_HEAD");
      // Refused before GitHub is asked anything, and origin never got the branch.
      assert.strictEqual(sent.length, requests);
      assert.strictEqual(git(origin, "branch", "--list", "code/pr-15001"), "");
    }),
  );

  it.effect(
    "makes its thread's worktree on the head branch again when the first setup failed",
    () =>
      Effect.gen(function* () {
        let fails = true;
        const code = yield* withGitHub({
          answers: pageAnswers(),
          // The new thread's first worktree add fails, once.
          gitFails: (args) => {
            if (!fails || args[0] !== "worktree" || args[1] !== "add") return undefined;
            fails = false;
            return "fatal: could not create leading directories";
          },
        });
        const { quark, repository, origin } = code;
        const head = yield* pushedTo(quark, repository.id, origin, `refs/heads/${HEAD_BRANCH}`);
        const handed = yield* quark.call(prService.explain, { pr: REF });
        const first = yield* setupEnded(
          quark,
          handed.threadId,
          (yield* membershipOf(quark, handed.threadId)).id,
        );
        assert.strictEqual(first.worktree._tag, "planned");
        assert.isFalse(fails);
        yield* quark.call(threadsService.runSetup, { membershipId: first.id });
        const made = yield* worktreeOf(quark, handed.threadId);
        assert.strictEqual(made.branch, HEAD_BRANCH);
        assert.strictEqual(made.head, head);
      }),
  );

  it.effect("refuses a pull request of a repository Code doesn't have", () =>
    Effect.gen(function* () {
      const { quark } = yield* withGitHub({ answers: pageAnswers() });
      const refused = yield* Effect.flip(quark.call(prService.explain, { pr: ELSEWHERE }));
      assert.strictEqual(refused._tag, "PR_NOT_IN_CODE");
      assert.lengthOf(yield* quark.read(threadsService.threads), 0);
    }),
  );
});

describe("The Pull requests page's pull request", () => {
  it.effect("is read live by itself, null until its status is read", () =>
    Effect.gen(function* () {
      const { quark } = yield* withGitHub({ answers: pageAnswers() });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const live = yield* quark.follow(prService.live, { pr: REF });
          const read = yield* live.until((value) => value?.status != null);
          assert.strictEqual(read?.status?.state, "open");
          assert.isAbove(read?.status?.checks.length ?? 0, 0);
        }),
      );
    }),
  );

  it.effect("is shown whole by itself", () =>
    Effect.gen(function* () {
      const { quark } = yield* withGitHub({ answers: pageAnswers() });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const shown = yield* quark.follow(prService.shown, { pr: REF });
          const whole = yield* shown.until(
            (value) => value?.detail.value != null && value.activity.value != null,
          );
          assert.strictEqual(prKey(whole?.ref ?? ELSEWHERE), prKey(REF));
          assert.strictEqual(whole?.detail.value?.headBranch, HEAD_BRANCH);
        }),
      );
    }),
  );

  it.effect("is refused live, shown or refreshed outside Code's repositories", () =>
    Effect.gen(function* () {
      const { quark } = yield* withGitHub({ answers: pageAnswers() });
      const [live, shown] = yield* Effect.scoped(
        Effect.all([
          Effect.flatMap(quark.follow(prService.live, { pr: ELSEWHERE }), (each) =>
            Effect.flip(each.until(() => true)),
          ),
          Effect.flatMap(quark.follow(prService.shown, { pr: ELSEWHERE }), (each) =>
            Effect.flip(each.until(() => true)),
          ),
        ]),
      );
      const refreshed = yield* Effect.flip(quark.call(prService.refresh, { pr: ELSEWHERE }));
      assert.deepStrictEqual(
        [live._tag, shown._tag, refreshed._tag],
        ["PR_NOT_IN_CODE", "PR_NOT_IN_CODE", "PR_NOT_IN_CODE"],
      );
    }),
  );

  it.effect("is read again now on Refresh by itself", () =>
    Effect.gen(function* () {
      const { quark, sent } = yield* withGitHub({ answers: pageAnswers() });
      const reads = () => sent.filter((each) => each.url === `${PULLS}/15001`).length;
      const before = reads();
      yield* quark.call(prService.refresh, { pr: REF });
      yield* eventually(() => reads() > before, "the pull request read again");
    }),
  );

  it.effect("is merged by its reference alone", () =>
    Effect.gen(function* () {
      const answers = { ...pageAnswers(), [`PUT ${PULLS}/15001/merge`]: { body: "{}" } };
      const { quark, sent } = yield* withGitHub({ answers });
      const done = yield* quark.call(prService.merge, {
        pr: REF,
        head: PR_HEAD,
        method: "squash",
        auto: false,
      });
      assert.strictEqual(done.outcome, "merged");
      assert.deepStrictEqual(sent.find((each) => each.method === "PUT")?.body, {
        sha: PR_HEAD,
        merge_method: "squash",
      });
    }),
  );
});
