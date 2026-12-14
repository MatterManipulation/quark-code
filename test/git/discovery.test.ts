// A thread's pull requests looked for on their hosts, every repository of it
// and not only the one its header acts on: through the lane at its pace, by
// the branch each standing last read, with no Git. A failed lookup is said,
// never read as no pull request.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { gitService } from "../../src/git/service.ts";
import { connectionsService, repositoriesService } from "../../src/repositories/service.ts";
import type { MembershipId } from "../../src/stored/ids.ts";
import { threadsService } from "../../src/threads/service.ts";
import { tempDir } from "../domain/testing.ts";
import { connected, type Outside } from "../harness.ts";
import {
  cloned,
  git,
  named,
  originRepo,
  setupEnded,
  startedThread,
  withCode,
} from "../threads-testing.ts";
import { openPulls, prAnswers } from "./git-testing.ts";

/** GitHub's open pull requests from `branch` of `acme/<name>`. */
const openPullsOf = (name: string, branch: string) =>
  `https://api.github.com/repos/acme/${name}/pulls?state=open&per_page=1&head=${encodeURIComponent(`acme:${branch}`)}`;

/** Code with GitHub's `acme/<name>` for each of `names`, each a bare origin
 * of the test's that the person's own Git rewrites the address to, trusted,
 * and GitHub connected through gh; and a thread on all of them, in order. */
const threadOnAll = (
  names: readonly string[],
  answers: NonNullable<Outside["answers"]>,
  outside: Outside = {},
) =>
  Effect.gen(function* () {
    const config = join(yield* tempDir, "gitconfig");
    let rewrites = "[user]\n\tname = Pat\n\temail = pat@example.invalid\n";
    for (const name of names) {
      const from = yield* originRepo({ "a.txt": `${name}\n` });
      const origin = join(yield* tempDir, `${name}.git`);
      git(from, "clone", "--quiet", "--bare", from, origin);
      rewrites += `[url "${origin}"]\n\tinsteadOf = https://github.com/acme/${name}\n`;
    }
    writeFileSync(config, rewrites);
    const code = yield* withCode(
      { generate: named("Fix login") },
      {
        ...outside,
        gitConfig: config,
        gh: "gho_from_gh",
        answers: Object.assign(answers, {
          "https://api.github.com/user": "github/user-octocat.json",
        }),
      },
    );
    const { quark } = code;
    const repositories = [];
    for (const name of names) {
      const repository = yield* cloned(quark, `https://github.com/acme/${name}`);
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      repositories.push(repository);
    }
    const { id: connection } = connected(
      yield* quark.call(connectionsService.connect, { way: "github-gh" }),
    );
    yield* quark.until(connectionsService.checking, (ids) => !ids.includes(connection));
    const [first, ...rest] = repositories;
    if (first === undefined) return yield* Effect.die(new Error("No repository"));
    const { id: threadId, membership } = yield* startedThread(quark, first.id, "Fix the login");
    const memberships = [membership.id];
    for (const repository of rest) {
      const added = yield* quark.call(threadsService.addRepository, {
        threadId,
        repositoryId: repository.id,
      });
      yield* setupEnded(quark, threadId, added.id);
      memberships.push(added.id);
    }
    return { ...code, threadId, memberships };
  });

describe("A thread's pull requests", () => {
  it.effect(
    "are looked for once for each of thirteen repositories as the thread arrives, and not again within the minute",
    () =>
      Effect.gen(function* () {
        const names = Array.from({ length: 13 }, (_, n) => `service-${n + 1}`);
        const answers: Record<string, string | { body: string }> = {};
        for (const name of names) answers[openPullsOf(name, "code/fix-login")] = { body: "[]" };
        const { quark, sent, threadId } = yield* threadOnAll(names, answers);
        const lookups = () => sent.filter((each) => each.url.includes("/pulls?state=open")).length;
        const before = lookups();
        assert.deepStrictEqual(yield* quark.call(gitService.discoverPrs, { threadId }), {});
        // One request for each repository on a branch of its own, through the lane.
        assert.strictEqual(lookups() - before, 13);
        // Back to the window within the minute: what was held answers.
        yield* quark.call(gitService.discoverPrs, { threadId });
        assert.strictEqual(lookups() - before, 13);
      }),
  );

  it.effect("are kept for a repository the header doesn't act on, opened outside Code", () =>
    Effect.gen(function* () {
      // web is the thread's first, which the header acts on; app's pull
      // request was opened on GitHub, outside Code.
      const answers: Record<string, string | { body: string }> = {
        ...prAnswers(),
        [openPullsOf("web", "code/fix-login")]: { body: "[]" },
        [openPulls("code/fix-login")]: "github/pulls-list.json",
      };
      const { quark, threadId, memberships } = yield* threadOnAll(["web", "app"], answers);
      yield* quark.call(gitService.discoverPrs, { threadId });
      const [web, app] = memberships as [MembershipId, MembershipId];
      const kept = yield* quark.until(gitService.pullRequests, (all) => all[app] !== undefined);
      assert.strictEqual(kept[app]?.ref.number, 15001);
      assert.isUndefined(kept[web]);
    }),
  );

  it.effect("say a lookup that failed, by repository, and a Try again asks now", () =>
    Effect.gen(function* () {
      const answers: Record<string, string | { body: string; status?: number }> = {
        [openPullsOf("web", "code/fix-login")]: { status: 503, body: '{"message":"Unavailable"}' },
      };
      const { quark, sent, threadId, memberships } = yield* threadOnAll(["web"], answers);
      const [web] = memberships as [MembershipId];
      const failed = yield* quark.call(gitService.discoverPrs, { threadId });
      assert.strictEqual(failed[web]?.code, "HOST_REFUSED");
      answers[openPullsOf("web", "code/fix-login")] = { body: "[]" };
      const asked = sent.length;
      assert.deepStrictEqual(
        yield* quark.call(gitService.discoverPrs, {
          threadId,
          membershipId: web,
          again: true,
        }),
        {},
      );
      assert.isAbove(sent.length, asked);
    }),
  );

  it.effect("are looked for with no Git: a return to the window reads Git once", () =>
    Effect.gen(function* () {
      let gitRuns = 0;
      let statusRuns = 0;
      const answers: Record<string, string | { body: string }> = {
        [openPullsOf("web", "code/fix-login")]: { body: "[]" },
      };
      const { quark, threadId, memberships } = yield* threadOnAll(["web"], answers, {
        gitWaits: (args) => {
          gitRuns++;
          if (args.includes("status")) statusRuns++;
          return undefined;
        },
      });
      const [web] = memberships as [MembershipId];
      const at = { threadId, membershipId: web };
      const runsOf = <A, E, R>(work: Effect.Effect<A, E, R>) =>
        Effect.gen(function* () {
          const before = gitRuns;
          const beforeStatus = statusRuns;
          yield* work;
          return { total: gitRuns - before, status: statusRuns - beforeStatus };
        });
      const local = yield* runsOf(quark.call(gitService.standing, { ...at, localOnly: true }));
      assert.strictEqual(local.status, 1);
      // The look for pull requests starts no Git process.
      assert.strictEqual(
        (yield* runsOf(quark.call(gitService.discoverPrs, { threadId }))).total,
        0,
      );
      // A return to the window, as the Git button makes it now: its one
      // local read, and the look. Before, it read the worktree three times.
      const returned = yield* runsOf(
        Effect.all([
          quark.call(gitService.standing, { ...at, localOnly: true }),
          quark.call(gitService.discoverPrs, { threadId }),
        ]),
      );
      assert.strictEqual(returned.status, 1);
      assert.isAtMost(returned.total, local.total);
    }),
  );
});
