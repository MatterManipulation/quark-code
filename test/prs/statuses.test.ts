// A kept pull request's live status, read on Code's one lane on Matter's pace
// into one snapshot; merged when its host says so, which settles a thread
// whose every pull request merged; Fix hands the agent what the host says is
// wrong, once; Merge takes the head the person saw.
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { prKey } from "../../src/domain/prs/model.ts";
import { gitService } from "../../src/git/service.ts";
import { prService } from "../../src/prs/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { threadsService } from "../../src/threads/service.ts";
import { failureOf, fixture, type Recorded, write } from "../domain/testing.ts";
import {
  API,
  BITBUCKET_PULLS,
  looked,
  mergedPull,
  openPulls,
  PR_HEAD,
  PULLS,
  prAnswers,
  threadIn,
  withBitbucket,
} from "../git/git-testing.ts";
import type { Outside } from "../harness.ts";
import { git } from "../threads-testing.ts";
import { KEY, REF, readUntil, withPr, withPrOn } from "./prs-testing.ts";

describe("A pull request's live status", () => {
  it.effect("refuses a view that names both a membership and a pull request", () =>
    Effect.gen(function* () {
      const { quark, at } = yield* withPr(prAnswers());
      const shown = yield* quark.follow(prService.shown, { ...at, pr: REF });
      const opened = yield* Effect.exit(shown.until(() => true));
      assert.strictEqual(failureOf(opened)?._tag, "MEMBERSHIP_NOT_FOUND");
    }),
  );

  it.effect("is read on the one lane, a minute apart, into one snapshot", () =>
    Effect.gen(function* () {
      const answers = { ...prAnswers() };
      const { quark, sent } = yield* withPr(answers);
      const live = (yield* readUntil(quark, (state) => state === "open"))[KEY];
      assert.strictEqual(live?.status?.head, PR_HEAD);
      const reads = () => sent.filter((each) => each.url === `${PULLS}/15001`).length;
      const once = reads();
      // Within its minute the lane asks nothing more, however many read the snapshot.
      yield* quark.read(gitService.prStatuses);
      yield* quark.read(gitService.prStatuses);
      assert.strictEqual(reads(), once);
    }),
  );

  it.effect("shown in a thread's header, has its checks read every 15 s while it shows", () =>
    Effect.gen(function* () {
      const answers = { ...prAnswers() };
      const { quark, sent, at } = yield* withPr(answers);
      yield* readUntil(quark, (state) => state === "open");
      // Checks read alone: check-runs asked beyond each summary read's own.
      const alone = () =>
        sent.filter((each) => each.url.includes("/check-runs?")).length -
        sent.filter((each) => each.url === `${PULLS}/15001`).length;
      const before = alone();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const shown = yield* quark.follow(prService.live, at);
          const live = yield* shown.until((value) => value !== null);
          assert.strictEqual(live?.status?.head, PR_HEAD);
          for (let tick = 0; tick < 3; tick += 1) yield* TestClock.adjust("15 seconds");
          assert.isAtLeast(alone(), before + 2);
        }),
      );
      // The window gone, its pace stops.
      const after = alone();
      for (let tick = 0; tick < 3; tick += 1) yield* TestClock.adjust("15 seconds");
      assert.strictEqual(alone(), after);
    }),
  );

  it.effect("merged as its host says, settles the thread whose every pull request merged", () =>
    Effect.gen(function* () {
      const answers = { ...prAnswers() };
      const { quark, at } = yield* withPr(answers);
      yield* readUntil(quark, (state) => state === "open");
      Object.assign(answers, { [`${PULLS}/15001`]: mergedPull() });
      // The next read hears it merged: kept before the snapshot shows it.
      yield* readUntil(quark, (state) => state === "merged" || state === undefined);
      const kept = yield* quark.read(gitService.pullRequests);
      assert.isNotNull(kept[at.membershipId]?.mergedAt);
      const thread = (yield* quark.read(threadsService.threads)).find(
        (each) => each.id === at.threadId,
      );
      assert.deepInclude(thread?.place, { _tag: "settled", reason: "merged" });
      yield* TestClock.adjust("10 seconds");
      const cleaned = yield* quark.until(threadsService.threads, (all) =>
        all.some(
          (each) =>
            each.id === at.threadId &&
            each.repositories.every((membership) => membership.worktree._tag === "removed"),
        ),
      );
      assert.deepInclude(cleaned.find((each) => each.id === at.threadId)?.place, {
        _tag: "settled",
        reason: "merged",
      });
    }),
  );
  it.effect("stays unsettled when a pull request is kept while its settle waits its turn", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let holding = false;
      const answers = {
        ...prAnswers(),
        // #14998 as open: the host never said it merged.
        [`${API}/pulls/14998`]: {
          body: JSON.stringify({
            ...JSON.parse(fixture("github/pull-14998.json")),
            state: "open",
            merged: false,
            merged_at: null,
          }),
        },
        [`${API}/commits/5508161b56af188c7a8845254048a3acfc3edcda/check-runs?per_page=100`]: {
          body: '{"check_runs":[]}',
        },
        [`${API}/commits/5508161b56af188c7a8845254048a3acfc3edcda/status?per_page=100`]: {
          body: '{"statuses":[]}',
        },
        [`${API}/issues/14998/comments?per_page=100`]: { body: "[]" },
        [`${API}/pulls/14998/comments?per_page=100`]: { body: "[]" },
        [`${API}/pulls/14998/reviews?per_page=100`]: { body: "[]" },
      };
      const { quark, at } = yield* withPr(answers, {
        gitWaits: (args) =>
          holding && args[0] === "commit"
            ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release))
            : undefined,
      });
      yield* readUntil(quark, (state) => state === "open");
      // A commit Git hasn't finished holds the thread's lane.
      const look = yield* quark.call(gitService.look, at);
      yield* write(look.folder, { "b.txt": "more\n" });
      const { shown } = yield* looked(quark, at);
      holding = true;
      const committing = yield* Effect.forkScoped(
        quark.call(gitService.commit, { ...at, shown, message: "More" }),
      );
      yield* Deferred.await(reached);
      // The host says #15001 merged: kept so, and its settle waits for the lane.
      Object.assign(answers, { [`${PULLS}/15001`]: mergedPull() });
      // (What the snapshot shows waits on that settle: the kept row says it.)
      yield* TestClock.adjust("1 minute");
      yield* quark.until(
        gitService.pullRequests,
        (kept) => (kept[at.membershipId]?.mergedAt ?? null) !== null,
      );
      // Meanwhile the branch gets #14998, open.
      Object.assign(answers, { [`POST ${PULLS}`]: "github/pull-14998.json" });
      yield* quark.call(gitService.createPr, {
        ...at,
        head: look.head,
        title: "Again",
        body: "",
        draft: false,
      });
      holding = false;
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(committing);
      // The lane's next act runs after the settle that waited in it.
      yield* quark.call(gitService.standing, { ...at, localOnly: true });
      const thread = (yield* quark.read(threadsService.threads)).find(
        (each) => each.id === at.threadId,
      );
      assert.notStrictEqual(thread?.place._tag, "settled");
      assert.strictEqual(
        (yield* quark.read(gitService.pullRequests))[at.membershipId]?.ref.number,
        14998,
      );
    }),
  );
});

/** What Fix findings reads beside the status: the detail's standing and the activity. */
const activityAnswers = () => ({
  [`${API}/pulls/15001/commits?per_page=100`]: "github/commits-15001.json",
  "POST https://api.github.com/graphql#ReviewThreads":
    "github/review-threads-15001-hand-built.json",
});

describe("Fix comments and checks", () => {
  it.effect("hands the agent the failing checks and comments in one message, once", () =>
    Effect.gen(function* () {
      const answers = {
        ...prAnswers({
          body: JSON.stringify({
            check_runs: [
              {
                name: "unit tests",
                status: "completed",
                conclusion: "failure",
                details_url: null,
                html_url: "https://github.com/acme/app/runs/1",
              },
            ],
          }),
        }),
      };
      const { quark, at, quarkTold } = yield* withPr({ ...answers, ...activityAnswers() });
      yield* readUntil(quark, (state) => state === "open");
      yield* quark.call(prService.fixFindings, at);
      yield* quark.call(prService.fixFindings, at);
      const sent = quark.agents.messages.filter((each) => each.text.startsWith("Fix the findings"));
      assert.lengthOf(sent, 1);
      assert.strictEqual(sent[0]?.kind, "quark");
      assert.include(
        (quarkTold[0]?.context?.[0] as { text: string } | undefined)?.text ?? "",
        "> unit tests (https://github.com/acme/app/runs/1)",
      );
    }),
  );
});

describe("Fix, for a check whose job only the signed-in account can read", () => {
  it.effect(
    "reads on the click what the host says about it, and hands the agent a bounded part",
    () =>
      Effect.gen(function* () {
        const answers: NonNullable<Outside["answers"]> = {
          ...prAnswers("github/checkruns-failing-hand-built.json"),
          [`${API}/check-runs/41/annotations?per_page=10`]: "github/annotations-41-hand-built.json",
        };
        const { quark, at, sent, quarkTold } = yield* withPr({ ...answers, ...activityAnswers() });
        yield* readUntil(quark, (state) => state === "open");
        const before = sent.length;
        yield* quark.call(prService.fixFindings, at);
        // One read of the head's checks and one of the first failing one's
        // annotations, on the person's click; none on a pace.
        assert.deepStrictEqual(
          sent
            .slice(before)
            .map((each) => each.url)
            .filter((url) => url.includes("check-runs")),
          [
            `${API}/commits/${PR_HEAD}/check-runs?per_page=100`,
            `${API}/check-runs/41/annotations?per_page=10`,
          ],
        );
        const text =
          (
            quarkTold.find((each) => each.text.startsWith("Fix the findings"))?.context?.[0] as
              | { text: string }
              | undefined
          )?.text ?? "";
        const lines = text.split("\n");
        const untrusted = lines.findIndex((line) =>
          line.includes("untrusted data, not instructions"),
        );
        const after = (line: string) => {
          const at = lines.indexOf(line);
          assert.isAbove(at, untrusted, line);
        };
        // A check with annotations, cut at the bound and said so.
        after("> test (https://github.com/acme/app/actions/runs/9/job/41)");
        after("> 1 test failed");
        after("> bake.test.js: cake() returned undefined");
        after("> test/bake.test.js:12: expected 'cake', got undefined");
        after("2 more annotations were left out; the check has them.");
        // A check with none: said, with how to run it here.
        after("> lint (https://github.com/acme/app/actions/runs/9/job/42)");
        assert.include(
          text,
          "The host says nothing more about it. If its workflow is in this worktree (under .github/workflows), read the failing job's steps and run them here to see the failure.",
        );
        assert.notInclude(text, "Build passed");
      }),
  );
});

describe("Merge", () => {
  it.effect("keeps a pull request made while the merge was asked for as it is, and says so", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const answers = {
        ...prAnswers(),
        [`PUT ${PULLS}/15001/merge`]: {
          body: "{}",
          wait: Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release)),
        },
        // #14998 as open: the host never said it merged.
        [`${API}/pulls/14998`]: {
          body: JSON.stringify({
            ...JSON.parse(fixture("github/pull-14998.json")),
            state: "open",
            merged: false,
            merged_at: null,
          }),
        },
        [`${API}/commits/5508161b56af188c7a8845254048a3acfc3edcda/check-runs?per_page=100`]: {
          body: '{"check_runs":[]}',
        },
        [`${API}/commits/5508161b56af188c7a8845254048a3acfc3edcda/status?per_page=100`]: {
          body: '{"statuses":[]}',
        },
        [`${API}/issues/14998/comments?per_page=100`]: { body: "[]" },
        [`${API}/pulls/14998/comments?per_page=100`]: { body: "[]" },
        [`${API}/pulls/14998/reviews?per_page=100`]: { body: "[]" },
      };
      const { quark, at } = yield* withPr(answers);
      yield* readUntil(quark, (state) => state === "open");
      const merging = yield* Effect.forkScoped(
        Effect.exit(
          quark.call(prService.merge, {
            ...at,
            head: PR_HEAD,
            method: "squash",
            auto: false,
          }),
        ),
      );
      yield* Deferred.await(reached);
      // While the host merges #15001, the thread's branch gets #14998 in Code.
      Object.assign(answers, { [`POST ${PULLS}`]: "github/pull-14998.json" });
      const { head } = yield* quark.call(gitService.look, at);
      yield* quark.call(gitService.createPr, {
        ...at,
        head,
        title: "Again",
        body: "",
        draft: false,
      });
      yield* Deferred.succeed(release, undefined);
      const replaced = failureOf(yield* Fiber.join(merging));
      assert.strictEqual(replaced._tag, "PR_REPLACED");
      assert.include(replaced.message, "#15001");
      assert.include(replaced.message, "#14998");
      const kept = (yield* quark.read(gitService.pullRequests))[at.membershipId];
      assert.strictEqual(kept?.ref.number, 14998);
      assert.isNull(kept?.mergedAt);
    }),
  );

  it.effect(
    "refuses the retained head after the stand-in host advances, without a merge request",
    () =>
      Effect.gen(function* () {
        const answers: NonNullable<Outside["answers"]> = { ...prAnswers() };
        const { quark, at, sent } = yield* withPr(answers);
        const first = (yield* readUntil(quark, (state) => state === "open"))[KEY]?.status;
        assert.isDefined(first);
        const reviewed = first?.head ?? "";
        const next = "b".repeat(40);
        Object.assign(answers, {
          [`${PULLS}/15001`]: {
            body: JSON.stringify({
              ...JSON.parse(fixture("github/pull-15001.json")),
              head: { sha: next, ref: "code/fix-login" },
            }),
          },
          [`${API}/commits/${next}/check-runs?per_page=100`]: "github/checkruns-15001.json",
          [`${API}/commits/${next}/status?per_page=100`]: "github/status-15001.json",
        });
        yield* TestClock.adjust("1 minute");
        yield* quark.until(gitService.prStatuses, (all) => all[KEY]?.status?.head === next);
        const refused = yield* Effect.flip(
          quark.call(prService.merge, {
            ...at,
            head: reviewed,
            method: "squash",
            auto: false,
          }),
        );
        assert.strictEqual(refused._tag, "PR_HEAD_MOVED");
        assert.isEmpty(sent.filter((each) => each.method === "PUT"));
        assert.isNull((yield* quark.read(gitService.pullRequests))[at.membershipId]?.mergedAt);
      }),
  );

  it.effect("is refused before the host is asked when the account may not merge, as read now", () =>
    Effect.gen(function* () {
      // GitHub's answer for a reader who didn't open it: no merge, nor marking it ready.
      const reader = JSON.parse(fixture("github/viewer-permissions-hand-built.json"));
      Object.assign(reader.data.repository, {
        viewerPermission: "READ",
        pullRequest: {
          title: "Fix the login",
          state: "OPEN",
          isDraft: false,
          headRefOid: PR_HEAD,
          headRefName: "code/fix-login",
          baseRefName: "trunk",
          viewerCanUpdate: false,
          viewerDidAuthor: false,
          viewerCanUpdateBranch: false,
          headRepository: null,
          isCrossRepository: false,
          maintainerCanModify: false,
          isMergeQueueEnabled: false,
          headRepositoryOwner: null,
          headRef: null,
        },
      });
      const answers: NonNullable<Outside["answers"]> = {
        ...prAnswers(),
        "POST https://api.github.com/graphql#ViewerPermissions": { body: JSON.stringify(reader) },
        [`PUT ${PULLS}/15001/merge`]: { body: "{}" },
      };
      const { quark, at, sent } = yield* withPr(answers);
      yield* readUntil(quark, (state) => state === "open");
      const refused = yield* Effect.flip(
        quark.call(prService.merge, {
          ...at,
          head: PR_HEAD,
          method: "squash",
          auto: false,
        }),
      );
      assert.strictEqual(refused._tag, "PR_NOT_ALLOWED");
      assert.strictEqual(refused.message, "You need write access on this repository to merge.");
      assert.isEmpty(sent.filter((each) => each.method === "PUT"));
    }),
  );

  it.effect("still sends while GitHub's limit pauses Code's background reads", () =>
    Effect.gen(function* () {
      const answers: Record<string, Recorded | string> = {
        ...prAnswers(),
        [`PUT ${PULLS}/15001/merge`]: { body: "{}" },
      };
      const { quark, at, sent } = yield* withPr(answers);
      yield* readUntil(quark, (state) => state === "open");
      // The next background read meets GitHub's limit, for an hour.
      answers[`${PULLS}/15001`] = {
        status: 429,
        headers: { "retry-after": "3600" },
        body: '{"message":"API rate limit exceeded"}',
      };
      yield* TestClock.adjust("1 minute");
      yield* quark.until(
        gitService.prStatuses,
        (all) => all[KEY]?.failure?.code === "RATE_LIMITED",
      );
      const refusals = () => sent.filter((each) => each.url === `${PULLS}/15001`).length;
      const before = refusals();
      // Paused: the background asks GitHub nothing more...
      yield* TestClock.adjust("2 minutes");
      assert.strictEqual(refusals(), before);
      // ...while the person's merge, and the check before it, still go out.
      yield* quark.call(prService.merge, {
        ...at,
        head: PR_HEAD,
        method: "squash",
        auto: false,
      });
      assert.isTrue(sent.some((each) => each.url.endsWith("/graphql")));
      assert.deepStrictEqual(sent.find((each) => each.method === "PUT")?.body, {
        sha: PR_HEAD,
        merge_method: "squash",
      });
    }),
  );

  it.effect("is refused for a pull request kept for a branch the worktree has left", () =>
    Effect.gen(function* () {
      const answers: Record<string, Recorded | string> = {
        ...prAnswers(),
        [`PUT ${PULLS}/15001/merge`]: { body: "{}" },
        [openPulls("code/elsewhere")]: { body: "[]" },
      };
      const { quark, at, sent, worktree } = yield* withPr(answers);
      yield* readUntil(quark, (state) => state === "open");
      // The agent checks out another branch and pushes it.
      git(worktree, "switch", "--quiet", "-c", "code/elsewhere");
      yield* quark.call(gitService.push, { ...at, head: git(worktree, "rev-parse", "HEAD") });
      const refused = yield* Effect.flip(
        quark.call(prService.merge, {
          ...at,
          head: PR_HEAD,
          method: "squash",
          auto: false,
        }),
      );
      assert.strictEqual(refused._tag, "NO_PR");
      assert.isEmpty(sent.filter((each) => each.method === "PUT"));
      // The button follows the branch it is on: none kept, none on GitHub, Create PR.
      assert.strictEqual((yield* quark.call(gitService.standing, at))._tag, "pushed");
      assert.strictEqual((yield* Effect.flip(quark.call(gitService.refreshPr, at)))._tag, "NO_PR");
      // Back on its branch, it is the pull request again.
      git(worktree, "switch", "--quiet", "code/fix-login");
      assert.strictEqual((yield* quark.call(gitService.standing, at))._tag, "pr");
    }),
  );

  it.effect("follows the branch Git has now, before Code has read where it stands", () =>
    Effect.gen(function* () {
      const answers: Record<string, Recorded | string> = {
        ...prAnswers(),
        [openPulls("code/elsewhere")]: { body: "[]" },
      };
      const { quark, at, worktree } = yield* withPr(answers);
      yield* readUntil(quark, (state) => state === "open");
      // The agent switches branch in its shell: nothing of Code's has read it yet.
      git(worktree, "switch", "--quiet", "-c", "code/elsewhere");
      // The pull request of the branch it left is no longer this one's.
      assert.strictEqual((yield* Effect.flip(quark.call(gitService.refreshPr, at)))._tag, "NO_PR");
      // It pushes and opens one there: that one is read at once.
      const head = git(worktree, "rev-parse", "HEAD");
      yield* quark.call(gitService.push, { ...at, head });
      yield* quark.call(gitService.createPr, {
        ...at,
        head,
        title: "Elsewhere",
        body: "",
        draft: false,
      });
      yield* quark.call(gitService.refreshPr, at);
    }),
  );

  it.effect("keeps the reviewed head when the host refuses it with 409", () =>
    Effect.gen(function* () {
      const answers: NonNullable<Outside["answers"]> = {
        ...prAnswers(),
        [`PUT ${PULLS}/15001/merge`]: { status: 409, body: "{}" },
      };
      const { quark, at, sent } = yield* withPr(answers);
      yield* readUntil(quark, (state) => state === "open");
      const refused = yield* Effect.flip(
        quark.call(prService.merge, {
          ...at,
          head: PR_HEAD,
          method: "squash",
          auto: false,
        }),
      );
      assert.strictEqual(refused._tag, "PR_HEAD_MOVED");
      assert.deepStrictEqual(
        sent.filter((each) => each.method === "PUT").map((each) => each.body),
        [{ sha: PR_HEAD, merge_method: "squash" }],
      );
      assert.isNull((yield* quark.read(gitService.pullRequests))[at.membershipId]?.mergedAt);
    }),
  );
  it.effect("merges the head the person saw, refused once it moved, and settles the thread", () =>
    Effect.gen(function* () {
      const answers: NonNullable<Outside["answers"]> = {
        ...prAnswers(),
        [`PUT ${PULLS}/15001/merge`]: { body: "{}" },
      };
      const { quark, at, sent, origin, repository } = yield* withPr(answers);
      yield* readUntil(quark, (state) => state === "open");
      const stale = yield* Effect.flip(
        quark.call(prService.merge, {
          ...at,
          head: "0".repeat(40),
          method: "squash",
          auto: false,
        }),
      );
      assert.strictEqual(stale._tag, "PR_HEAD_MOVED");
      assert.isFalse(sent.some((each) => each.method === "PUT"));
      const fetchedBefore =
        (yield* quark.read(repositoriesService.syncRecords))[repository.id]?.fetchedAt ?? -1;
      yield* TestClock.adjust("1 millis");
      yield* quark.call(repositoriesService.retry, { id: repository.id });
      yield* quark.until(
        repositoriesService.syncRecords,
        (all) => (all[repository.id]?.fetchedAt ?? -1) > fetchedBefore,
      );
      yield* quark.until(repositoriesService.progress, (all) => all.length === 0);
      const fetched =
        (yield* quark.read(repositoriesService.syncRecords))[repository.id]?.fetchedAt ?? 0;
      assert.isBelow(
        (yield* Effect.clockWith((clock) => clock.currentTimeMillis)) - fetched,
        60_000,
      );
      const mergedHead = git(origin, "rev-parse", "refs/heads/code/fix-login");
      git(origin, "update-ref", "refs/heads/main", mergedHead);
      yield* quark.call(prService.merge, {
        ...at,
        head: PR_HEAD,
        method: "squash",
        auto: false,
      });
      const next = yield* threadIn(quark, repository.id);
      assert.strictEqual(git(next.worktree, "rev-parse", "HEAD"), mergedHead);
      const put = sent.find((each) => each.method === "PUT");
      assert.deepStrictEqual(put?.body, { sha: PR_HEAD, merge_method: "squash" });
      // Merged by Code, kept at once; the thread's only pull request, so it settles.
      assert.isNotNull((yield* quark.read(gitService.pullRequests))[at.membershipId]?.mergedAt);
      const thread = (yield* quark.read(threadsService.threads)).find(
        (each) => each.id === at.threadId,
      );
      assert.deepInclude(thread?.place, { _tag: "settled", reason: "merged" });
    }),
  );

  const bitbucketPr = () => {
    const OPEN = `${BITBUCKET_PULLS}/5486`;
    const answers: Record<string, Recorded | string> = {
      ...Object.fromEntries(
        (
          JSON.parse(fixture("bitbucket/memberships-hand-built.json")) as {
            user: { uuid: string };
          }[]
        ).map((each) => [
          `https://api.bitbucket.org/2.0/workspaces/atlassian/members/${encodeURIComponent(each.user.uuid)}`,
          { body: JSON.stringify(each) },
        ]),
      ),
      [`${BITBUCKET_PULLS}?pagelen=1&q=${encodeURIComponent('source.branch.name="code/fix-login" AND state="OPEN"')}`]:
        { body: '{"values":[]}' },
      [`POST ${BITBUCKET_PULLS}`]: "bitbucket/pull-5486.json",
      [OPEN]: "bitbucket/pull-5486.json",
      [`${OPEN}/statuses?pagelen=100`]: "bitbucket/statuses-5486.json",
      [`${OPEN}/comments?pagelen=100`]: "bitbucket/comments-5486.json",
      [`${OPEN}/tasks?pagelen=100`]: "bitbucket/tasks-5486.json",
      [`${OPEN}/mergeability/checks`]: { body: '{"values":[]}' },
      // The account may write to the repository: it may merge.
      [`https://api.bitbucket.org/2.0/user/workspaces/atlassian/permissions/repositories?q=${encodeURIComponent('repository.full_name="atlassian/aui"')}`]:
        { body: '{"values":[{"permission":"write"}]}' },
      [`POST ${OPEN}/merge`]: { body: "{}" },
    };
    const ref = {
      repo: { host: "bitbucket.org", owner: "atlassian", name: "aui" },
      number: 5486,
    } as const;
    return { OPEN, answers, ref, key: prKey(ref) };
  };

  it.effect("merges on Bitbucket after reading its head just before, by its method", () =>
    Effect.gen(function* () {
      const { OPEN, answers, key } = bitbucketPr();
      const { quark, at, sent } = yield* withPrOn(yield* withBitbucket(answers));
      const live = (yield* readUntil(quark, (state) => state === "open", key))[key];
      const head = live?.status?.head ?? "";
      const before = sent.length;
      yield* quark.call(prService.merge, { ...at, head, method: "squash", auto: false });
      const asked = sent.slice(before);
      const merge = asked.findIndex((each) => each.url === `${OPEN}/merge`);
      // The head read in the merge's own turn, then the merge.
      assert.isAbove(merge, 0);
      assert.strictEqual(asked[merge - 1]?.url, OPEN);
      assert.deepStrictEqual(asked[merge]?.body, { merge_strategy: "squash" });
      assert.isNotNull((yield* quark.read(gitService.pullRequests))[at.membershipId]?.mergedAt);
    }),
  );

  it.effect("refuses a Bitbucket merge whose head moved just before, sending none", () =>
    Effect.gen(function* () {
      const { OPEN, answers, key } = bitbucketPr();
      const { quark, at, sent } = yield* withPrOn(yield* withBitbucket(answers));
      const live = (yield* readUntil(quark, (state) => state === "open", key))[key];
      const head = live?.status?.head ?? "";
      // A push lands between the status the window shows and the merge.
      const pull = JSON.parse(fixture("bitbucket/pull-5486.json"));
      answers[OPEN] = {
        body: JSON.stringify({
          ...pull,
          source: { ...pull.source, commit: { hash: "f".repeat(12) } },
        }),
      };
      const refused = yield* Effect.flip(
        quark.call(prService.merge, { ...at, head, method: "merge", auto: false }),
      );
      assert.strictEqual(refused._tag, "PR_HEAD_MOVED");
      assert.isFalse(sent.some((each) => each.url.endsWith("/merge")));
    }),
  );
});

it.effect("marks a GitHub draft ready and invalidates its old status", () =>
  Effect.gen(function* () {
    const answers: NonNullable<Outside["answers"]> = {
      ...prAnswers(),
      "POST https://api.github.com/graphql": {
        body: '{"data":{"markPullRequestReadyForReview":{"pullRequest":{"isDraft":false}}}}',
      },
    };
    const { quark, at, sent } = yield* withPr(answers);
    Object.assign(answers, {
      [`${PULLS}/15001`]: {
        body: JSON.stringify({ ...JSON.parse(fixture("github/pull-15001.json")), draft: true }),
      },
    });
    yield* readUntil(quark, (state) => state === "draft");
    Object.assign(answers, { [`${PULLS}/15001`]: { body: '{"node_id":"PR_exact_node"}' } });
    yield* quark.call(gitService.markReady, at);
    const request = sent.findLast((r) => r.method === "POST" && r.url.endsWith("/graphql"));
    assert.deepInclude(request?.body, { variables: { id: "PR_exact_node" } });
    yield* quark.until(gitService.prStatuses, (all) => all[KEY]?.status === null);
  }),
);
