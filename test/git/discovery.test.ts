// A thread's pull requests looked for on their hosts, every repository of it
// and not only the one its header acts on: through the lane at its pace, by
// the branch each standing last read, with no Git. A failed lookup is said,
// never read as no pull request.
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";
import { gitService } from "../../src/git/service.ts";
import { connectionsService, repositoriesService } from "../../src/repositories/service.ts";
import type { MembershipId, ThreadId } from "../../src/stored/ids.ts";
import { threadsService } from "../../src/threads/service.ts";
import { type Recorded, tempDir } from "../domain/testing.ts";
import { connect, connected, type Outside } from "../harness.ts";
import { eventually } from "../prs/prs-testing.ts";
import {
  type Code,
  cloned,
  commit,
  folderOf,
  git,
  membershipOf,
  named,
  originRepo,
  running,
  setupEnded,
  startedThread,
  threadOf,
  withCode,
} from "../threads-testing.ts";
import {
  BITBUCKET_PULLS,
  GITHUB_USER,
  openPulls,
  prAnswers,
  threadIn,
  withBitbucket,
  withGitHub,
} from "./git-testing.ts";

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

describe("A pull request the agent opened itself", () => {
  /** What Code started for a turn's end does, given time to be done. */
  const settling = Effect.promise(() => new Promise((done) => setTimeout(done, 300)));

  /** A turn of the thread's agent in which `work` runs in its shell. */
  const turnOf = (
    code: { readonly quark: Code; readonly turn: Effect.Success<typeof github>["turn"] },
    id: ThreadId,
    work: Effect.Effect<unknown> = Effect.void,
  ) =>
    Effect.gen(function* () {
      const { agentKey } = yield* threadOf(code.quark, id);
      yield* code.turn(agentKey, true);
      yield* running(code.quark, agentKey, true);
      yield* work;
      yield* code.turn(agentKey, false);
      yield* running(code.quark, agentKey, false);
    });

  /** Commits and pushes in the agent's own shell, to the test's own folder by
   * its path, leaving origin's branch in the clone as a push to it does. */
  const pushes = (worktree: string, origin: string, file = "own.txt") =>
    Effect.gen(function* () {
      yield* commit(worktree, { [file]: `${file}\n` });
      const branch = git(worktree, "symbolic-ref", "--short", "HEAD");
      git(worktree, "push", "--quiet", origin, `HEAD:refs/heads/${branch}`);
      git(worktree, "update-ref", `refs/remotes/origin/${branch}`, "HEAD");
    });

  /** A thread on GitHub's acme/app, whose host lists what `answers` says. */
  const answers: Record<string, string | Recorded> = {};
  let statusRuns = 0;
  const github = Effect.gen(function* () {
    for (const url of Object.keys(answers)) delete answers[url];
    Object.assign(answers, prAnswers(), { [openPulls("code/fix-login")]: { body: "[]" } });
    const code = yield* withGitHub({
      answers,
      gitWaits: (args) => {
        if (args.includes("status")) statusRuns++;
        return undefined;
      },
    });
    const { at, worktree } = yield* threadIn(code.quark, code.repository.id);
    const lookups = () => code.sent.filter((each) => each.url.includes("/pulls?state=open")).length;
    const known = Effect.map(
      code.quark.read(gitService.pullRequests),
      (all) => all[at.membershipId]?.ref.number,
    );
    return { ...code, id: at.threadId, at, worktree, lookups, known };
  });

  it.effect("is kept as its turn ends, with no window looking and no standing read", () =>
    Effect.gen(function* () {
      const code = yield* github;
      answers[openPulls("code/fix-login")] = "github/pulls-list.json";
      statusRuns = 0;
      yield* turnOf(code, code.id, pushes(code.worktree, code.origin));
      yield* eventually(
        () => Effect.map(code.known, (number) => number === 15001),
        "The agent's pull request being kept",
      );
      assert.strictEqual(code.lookups(), 1);
      assert.strictEqual(statusRuns, 0);
      // Known now: its later turns ask nothing.
      yield* turnOf(code, code.id, pushes(code.worktree, code.origin, "more.txt"));
      yield* TestClock.adjust("2 minutes");
      yield* settling;
      assert.strictEqual(code.lookups(), 1);
    }),
  );

  it.effect("is found a minute later when the host doesn't list it yet", () =>
    Effect.gen(function* () {
      const code = yield* github;
      yield* turnOf(code, code.id, pushes(code.worktree, code.origin));
      yield* eventually(() => code.lookups() === 1, "The first look");
      yield* settling;
      answers[openPulls("code/fix-login")] = "github/pulls-list.json";
      yield* TestClock.adjust("1 minute");
      yield* eventually(
        () => Effect.map(code.known, (number) => number === 15001),
        "The agent's pull request being kept",
      );
    }),
  );

  it.effect("is found with its pushed branch packed, as Git does by itself", () =>
    Effect.gen(function* () {
      const code = yield* github;
      answers[openPulls("code/fix-login")] = "github/pulls-list.json";
      const packed = Effect.sync(() => git(code.worktree, "pack-refs", "--all"));
      yield* turnOf(code, code.id, Effect.andThen(pushes(code.worktree, code.origin), packed));
      yield* eventually(
        () => Effect.map(code.known, (number) => number === 15001),
        "The agent's pull request being kept",
      );
    }),
  );

  it.effect("is found on the branch the agent switched to in its turn", () =>
    Effect.gen(function* () {
      const code = yield* github;
      answers[openPulls("feat/own")] = "github/pulls-list.json";
      yield* turnOf(
        code,
        code.id,
        Effect.suspend(() => {
          git(code.worktree, "switch", "--quiet", "-c", "feat/own");
          return pushes(code.worktree, code.origin);
        }),
      );
      yield* eventually(
        () => Effect.map(code.known, (number) => number === 15001),
        "The agent's pull request being kept",
      );
      const { worktree } = yield* membershipOf(code.quark, code.id);
      assert.strictEqual(worktree._tag === "present" && worktree.branch, "feat/own");
    }),
  );

  it.effect("is asked for never without a push, and ten times at most for each", () =>
    Effect.gen(function* () {
      const code = yield* github;
      const turns = (count: number) =>
        Effect.gen(function* () {
          for (let n = 0; n < count; n += 1) {
            yield* turnOf(code, code.id);
            yield* Effect.promise(() => new Promise((done) => setTimeout(done, 50)));
            yield* TestClock.adjust("2 minutes");
            yield* Effect.promise(() => new Promise((done) => setTimeout(done, 50)));
          }
        });
      yield* turnOf(code, code.id, commit(code.worktree, { "own.txt": "own\n" }));
      yield* turns(3);
      assert.strictEqual(code.lookups(), 0);
      yield* turnOf(code, code.id, pushes(code.worktree, code.origin));
      yield* turns(12);
      const first = code.lookups();
      assert.isAtLeast(first, 5);
      assert.isAtMost(first, 10);
      yield* turns(3);
      assert.strictEqual(code.lookups(), first);
      yield* turnOf(code, code.id, pushes(code.worktree, code.origin, "more.txt"));
      yield* eventually(() => code.lookups() > first, "A look after the next push");
    }),
  );

  /** Turns that end two minutes apart: past the second look, were there one. */
  const turnsApart = (code: Effect.Success<typeof github>, count: number) =>
    Effect.gen(function* () {
      for (let n = 0; n < count; n += 1) {
        yield* turnOf(code, code.id);
        yield* settling;
        yield* TestClock.adjust("2 minutes");
        yield* settling;
      }
    });

  it.effect("is looked for two at a time, which leaves the person's own look its place", () =>
    Effect.gen(function* () {
      const code = yield* github;
      const gate = yield* Deferred.make<void>();
      const all = [{ at: code.at, worktree: code.worktree }];
      for (let n = 2; n <= 10; n += 1) all.push(yield* threadIn(code.quark, code.repository.id));
      const own = yield* threadIn(code.quark, code.repository.id);
      answers[openPulls("code/fix-login-11")] = { body: "[]" };
      const branches = all.map((_, n) => (n === 0 ? "code/fix-login" : `code/fix-login-${n + 1}`));
      // A host that hangs, for as long as the gate is shut.
      for (const branch of branches)
        answers[openPulls(branch)] = { body: "[]", wait: Deferred.await(gate) };
      for (const { at, worktree } of all)
        yield* turnOf(code, at.threadId, pushes(worktree, code.origin));
      yield* eventually(() => code.lookups() === 2, "Two looks");
      // Turns that end again leave the looks under way theirs.
      for (const { at } of all) yield* turnOf(code, at.threadId);
      yield* settling;
      assert.strictEqual(code.lookups(), 2);
      yield* code.quark.call(gitService.discoverPrs, { threadId: own.at.threadId, again: true });
      assert.strictEqual(code.lookups(), 3);
      yield* Deferred.succeed(gate, undefined);
      yield* eventually(() => code.lookups() === 11, "Every thread's look");
    }),
  );

  it.effect("isn't asked for by looks that waited behind one its host refused", () =>
    Effect.gen(function* () {
      const code = yield* github;
      const gate = yield* Deferred.make<void>();
      const all = [{ at: code.at, worktree: code.worktree }];
      for (let n = 2; n <= 5; n += 1) all.push(yield* threadIn(code.quark, code.repository.id));
      for (const [n] of all.entries())
        answers[openPulls(n === 0 ? "code/fix-login" : `code/fix-login-${n + 1}`)] = {
          status: 404,
          body: '{"message":"Not Found"}',
          wait: Deferred.await(gate),
        };
      for (const { at, worktree } of all)
        yield* turnOf(code, at.threadId, pushes(worktree, code.origin));
      yield* eventually(() => code.lookups() === 2, "Two looks");
      yield* Deferred.succeed(gate, undefined);
      yield* settling;
      assert.strictEqual(code.lookups(), 2);
    }),
  );

  it.effect("is found while Bitbucket hangs, whose two looks leave GitHub's places free", () =>
    Effect.gen(function* () {
      const both: Record<string, string | Recorded> = {
        ...prAnswers(),
        [GITHUB_USER]: "github/user-octocat.json",
      };
      const code = yield* withBitbucket(both, undefined, undefined, { gh: "gho_from_gh" });
      const { quark } = code;
      const source = "https://github.com/acme/app";
      appendFileSync(code.gitConfig, `[url "${code.origin}"]\n\tinsteadOf = ${source}\n`);
      const app = yield* cloned(quark, source);
      yield* quark.call(repositoriesService.trust, { id: app.id });
      yield* connect(quark, "github-gh");
      const gate = yield* Deferred.make<void>();
      const hanging = [];
      for (const branch of ["code/fix-login", "code/fix-login-2"]) {
        const query = encodeURIComponent(`source.branch.name="${branch}" AND state="OPEN"`);
        both[`${BITBUCKET_PULLS}?pagelen=1&q=${query}`] = {
          body: '{"values":[]}',
          wait: Deferred.await(gate),
        };
        hanging.push(yield* threadIn(quark, code.repository.id));
      }
      for (const { at, worktree } of hanging)
        yield* turnOf(code, at.threadId, pushes(worktree, code.origin));
      yield* eventually(
        () => code.sent.filter(({ url }) => url.startsWith(BITBUCKET_PULLS)).length === 2,
        "Bitbucket's two looks",
      );
      const healthy = yield* threadIn(quark, app.id);
      const branch = git(healthy.worktree, "symbolic-ref", "--short", "HEAD");
      both[openPulls(branch)] = "github/pulls-list.json";
      const other = join(yield* tempDir, "app.git");
      git(healthy.worktree, "init", "--quiet", "--bare", other);
      yield* turnOf(code, healthy.at.threadId, pushes(healthy.worktree, other));
      yield* eventually(
        () =>
          Effect.map(
            quark.read(gitService.pullRequests),
            (all) => all[healthy.at.membershipId]?.ref.number === 15001,
          ),
        "GitHub's pull request being kept",
      );
      yield* Deferred.succeed(gate, undefined);
    }),
  );

  it.effect("is found after a limit that outlasted ten looks, none of which counted", () =>
    Effect.gen(function* () {
      const code = yield* github;
      answers[openPulls("code/fix-login")] = {
        status: 429,
        headers: { "retry-after": "30" },
        body: '{"message":"Slow down"}',
      };
      yield* turnOf(code, code.id, pushes(code.worktree, code.origin));
      yield* eventually(() => code.lookups() === 1, "The first look");
      yield* settling;
      // No second look follows one that failed.
      yield* TestClock.adjust("2 minutes");
      yield* settling;
      assert.strictEqual(code.lookups(), 1);
      yield* turnsApart(code, 11);
      assert.strictEqual(code.lookups(), 12);
      answers[openPulls("code/fix-login")] = "github/pulls-list.json";
      yield* turnOf(code, code.id);
      yield* eventually(
        () => Effect.map(code.known, (number) => number === 15001),
        "The agent's pull request being kept",
      );
    }),
  );

  for (const [refusal, answer] of Object.entries({
    "a missing scope": {
      status: 403,
      headers: { "x-accepted-github-permissions": "pull_requests=read" },
      body: '{"message":"Resource not accessible by personal access token"}',
    },
    "a repository it can't see": { status: 404, body: '{"message":"Not Found"}' },
    "a refused sign-in": { status: 401, body: '{"message":"Bad credentials"}' },
  } satisfies Record<string, Recorded>))
    it.effect(`is asked for once in fifteen minutes past ${refusal}, until it is mended`, () =>
      Effect.gen(function* () {
        const code = yield* github;
        const other = yield* threadIn(code.quark, code.repository.id);
        answers[openPulls("code/fix-login")] = answer;
        answers[openPulls("code/fix-login-2")] = answer;
        yield* turnOf(code, code.id, pushes(code.worktree, code.origin));
        yield* eventually(() => code.lookups() === 1, "The first look");
        yield* turnsApart(code, 6);
        // The repository's other threads would hear the same.
        yield* turnOf(code, other.at.threadId, pushes(other.worktree, code.origin));
        yield* settling;
        assert.strictEqual(code.lookups(), 1);
        yield* TestClock.adjust("4 minutes");
        yield* turnOf(code, code.id);
        yield* eventually(() => code.lookups() === 2, "A look fifteen minutes on");
        yield* settling;
        // Connected anew, it is asked at the next turn's end.
        answers[openPulls("code/fix-login")] = "github/pulls-list.json";
        const { id } = connected(
          yield* code.quark.call(connectionsService.connect, { way: "github-gh" }),
        );
        yield* code.quark.until(connectionsService.checking, (ids) => !ids.includes(id));
        yield* turnOf(code, code.id);
        yield* eventually(
          () => Effect.map(code.known, (number) => number === 15001),
          "The agent's pull request being kept",
        );
      }),
    );

  it.effect("asks nothing, nor runs Git, while no host is connected", () =>
    Effect.gen(function* () {
      const code = yield* github;
      const [connection] = yield* code.quark.read(connectionsService.connections);
      if (connection === undefined) throw new Error("no connection");
      yield* code.quark.call(connectionsService.remove, { id: connection.id });
      const before = code.sent.length;
      statusRuns = 0;
      // On a branch of the agent's own, which a look would read with Git first.
      yield* turnOf(
        code,
        code.id,
        Effect.suspend(() => {
          git(code.worktree, "switch", "--quiet", "-c", "feat/own");
          return pushes(code.worktree, code.origin);
        }),
      );
      yield* settling;
      yield* TestClock.adjust("2 minutes");
      yield* settling;
      assert.strictEqual(code.sent.length, before);
      assert.strictEqual(statusRuns, 0);
    }),
  );

  it.effect("is kept for the repository it is in, of several, and on Bitbucket", () =>
    Effect.gen(function* () {
      const both: Record<string, string | { body: string }> = {
        ...prAnswers(),
        [openPullsOf("web", "code/fix-login")]: { body: "[]" },
        [openPulls("code/fix-login")]: "github/pulls-list.json",
      };
      const code = yield* threadOnAll(["web", "app"], both);
      const [web, app] = code.memberships as [MembershipId, MembershipId];
      const second = yield* membershipOf(code.quark, code.threadId, 1);
      const folder = folderOf(code.quark, code.threadId, second);
      const other = join(yield* tempDir, "app.git");
      git(folder, "init", "--quiet", "--bare", other);
      yield* turnOf(code, code.threadId, pushes(folder, other));
      const kept = yield* code.quark.until(
        gitService.pullRequests,
        (all) => all[app] !== undefined,
      );
      assert.strictEqual(kept[app]?.ref.number, 15001);
      assert.isUndefined(kept[web]);

      const query = encodeURIComponent('source.branch.name="code/fix-login" AND state="OPEN"');
      const cloud = yield* withBitbucket({
        [`${BITBUCKET_PULLS}?pagelen=1&q=${query}`]: { body: '{"values":[{"id":7}]}' },
      });
      const { at, worktree } = yield* threadIn(cloud.quark, cloud.repository.id);
      yield* turnOf(cloud, at.threadId, pushes(worktree, cloud.origin));
      const there = yield* cloud.quark.until(
        gitService.pullRequests,
        (all) => all[at.membershipId] !== undefined,
      );
      assert.strictEqual(there[at.membershipId]?.ref.number, 7);
    }),
  );
});
