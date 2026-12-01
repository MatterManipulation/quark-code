// Reviewers named as a pull request is opened: in the request that makes it
// where the host takes them there (Bitbucket), else asked right after, and
// never at the price of the pull request made.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { gitService } from "../../src/git/service.ts";
import { gitToolsService } from "../../src/git/tools-service.ts";
import { type Recorded, write } from "../domain/testing.ts";
import {
  API,
  BITBUCKET_PULLS,
  looked,
  openPulls,
  PULLS,
  prAnswers,
  threadIn,
  withBitbucket,
  withGitHub,
} from "./git-testing.ts";

const PERMISSIONS = { git: true, "pull-requests": true } as const;
const REQUESTED = `POST ${API}/pulls/14998/requested_reviewers`;
const refused = (words: string): Recorded => ({
  status: 422,
  body: JSON.stringify({ message: words }),
});

/** A thread whose branch is pushed, for a pull request to be opened from. */
const pushed = (code: Effect.Success<ReturnType<typeof withGitHub>>) =>
  Effect.gen(function* () {
    const { at, worktree } = yield* threadIn(code.quark, code.repository.id);
    yield* write(worktree, { "a.txt": "two\n" });
    const { shown } = yield* looked(code.quark, at);
    const { commit } = yield* code.quark.call(gitService.commit, {
      ...at,
      shown,
      message: "Fix it",
    });
    yield* code.quark.call(gitService.push, { ...at, head: commit });
    const open = (reviewers: readonly string[]) =>
      code.quark.agent.call(gitToolsService.openPullRequest, {
        ...at,
        head: commit,
        title: "Fix the login",
        body: "Why",
        draft: false,
        reviewers,
      });
    return { ...code, at, open };
  });

const onGitHub = (
  answers: Readonly<Record<string, Recorded | string>>,
  permissions: Partial<Record<keyof typeof PERMISSIONS, boolean>> = PERMISSIONS,
) =>
  Effect.gen(function* () {
    const code = yield* withGitHub(
      {},
      { permissions },
      {
        ...prAnswers(),
        [openPulls("code/fix-login")]: { body: "[]" },
        [`POST ${PULLS}`]: "github/pull-14998.json",
        [`${API}/pulls/14998`]: "github/pull-14998.json",
        ...answers,
      },
    );
    return yield* pushed(code);
  });

const posts = (sent: readonly { method: string; url: string; body?: unknown }[], url: string) =>
  sent.filter((each) => each.method === "POST" && each.url === url).map((each) => each.body);

describe("Reviewers as a pull request is opened", () => {
  it.effect("GitHub, which takes none there, is asked right after it made it", () =>
    Effect.gen(function* () {
      const { open, sent } = yield* onGitHub({ [REQUESTED]: { status: 201, body: "{}" } });
      const opened = yield* open(["@octocat", "acme/web"]);
      assert.deepInclude(opened, {
        number: 14998,
        made: true,
        asked: ["octocat", "acme/web"],
      });
      assert.notProperty(opened, "notAsked");
      assert.notProperty(posts(sent, PULLS)[0], "reviewers");
      assert.deepStrictEqual(posts(sent, `${API}/pulls/14998/requested_reviewers`), [
        { reviewers: ["octocat"], team_reviewers: ["web"] },
      ]);
    }),
  );

  it.effect("refused, they are named with GitHub's words, and the pull request stays", () =>
    Effect.gen(function* () {
      const said = "Reviews may only be requested from collaborators.";
      const { open, sent } = yield* onGitHub({
        [REQUESTED]: refused(said),
      });
      const opened = yield* open(["octocat", "ghost"]);
      assert.deepStrictEqual(opened, {
        number: 14998,
        page: "https://github.com/acme/app/pull/14998",
        made: true,
        asked: [],
        notAsked: ["octocat", "ghost"].map((reviewer) => ({
          reviewer,
          why: "GitHub refused it.",
          untrusted: { said },
        })),
      });
      assert.lengthOf(posts(sent, PULLS), 1);
      assert.lengthOf(posts(sent, `${API}/pulls/14998/requested_reviewers`), 1);
    }),
  );

  it.effect("a limit as they are asked leaves it made, and says who wasn't", () =>
    Effect.gen(function* () {
      const { open } = yield* onGitHub({
        [REQUESTED]: { status: 429, headers: { "retry-after": "600" }, body: "{}" },
      });
      const opened = yield* open(["octocat", "ada"]);
      assert.deepInclude(opened, { made: true, asked: [] });
      assert.deepStrictEqual(
        opened.notAsked?.map(({ reviewer, why }) => [reviewer, why]),
        ["octocat", "ada"].map((name) => [name, "GitHub asks Code to wait before asking again."]),
      );
    }),
  );

  it.effect("a limit a minute off is waited out, and it is made once", () =>
    Effect.gen(function* () {
      const { open, sent } = yield* onGitHub({
        [REQUESTED]: { status: 201, body: "{}" },
        [`POST ${PULLS}`]: {
          status: 403,
          headers: { "retry-after": "50" },
          body: "{}",
          after: { file: "github/pull-14998.json" },
        },
      });
      const opening = yield* Effect.forkChild(open(["octocat"]));
      // The test's clock moves only once the refusal is in.
      while (posts(sent, PULLS).length === 0)
        yield* Effect.promise(() => new Promise((done) => setTimeout(done, 20)));
      yield* Effect.promise(() => new Promise((done) => setTimeout(done, 100)));
      assert.lengthOf(posts(sent, PULLS), 1);
      yield* TestClock.adjust("50 seconds");
      assert.deepInclude(yield* Fiber.join(opening), { number: 14998, made: true });
      assert.lengthOf(posts(sent, PULLS), 2);
    }),
  );

  it.effect("one open already is taken, and its reviewers asked", () =>
    Effect.gen(function* () {
      const { open, sent } = yield* onGitHub({
        [openPulls("code/fix-login")]: "github/pulls-list.json",
        [`POST ${API}/pulls/15001/requested_reviewers`]: { status: 201, body: "{}" },
      });
      assert.deepInclude(yield* open(["octocat"]), {
        number: 15001,
        made: false,
        asked: ["octocat"],
      });
      assert.lengthOf(posts(sent, PULLS), 0);
    }),
  );

  it.effect("a team of another organization, or the permission off, makes nothing", () =>
    Effect.gen(function* () {
      const first = yield* onGitHub({});
      const elsewhere = yield* Effect.flip(first.open(["other/web"]));
      assert.strictEqual(elsewhere._tag, "PR_TEAMS_ELSEWHERE");
      assert.lengthOf(posts(first.sent, PULLS), 0);
      const off = yield* onGitHub({}, { git: true, "pull-requests": false });
      const denied = yield* Effect.flip(off.open(["octocat"]));
      assert.strictEqual(denied._tag, "PERMISSION_OFF");
      assert.lengthOf(posts(off.sent, PULLS), 0);
    }),
  );
});

describe("Reviewers as a Bitbucket pull request is opened", () => {
  const MEMBERS = "https://api.bitbucket.org/2.0/workspaces/atlassian/members?pagelen=50";
  const FOUND = `${BITBUCKET_PULLS}?pagelen=1&q=${encodeURIComponent('source.branch.name="code/fix-login" AND state="OPEN"')}`;
  const PULL = `${BITBUCKET_PULLS}/5520`;
  const members = JSON.stringify({
    values: [
      { user: { uuid: "{1}", display_name: "Ada" } },
      { user: { uuid: "{2}", display_name: "Grace Hopper" } },
      { user: { uuid: "{3}", display_name: "Alan" } },
    ],
  });
  const onBitbucket = (answers: Record<string, Recorded | string>) =>
    Effect.gen(function* () {
      const code = yield* withBitbucket({
        [MEMBERS]: { body: members },
        [FOUND]: { body: '{"values":[]}' },
        ...answers,
      });
      yield* code.quark.permit("git", true);
      yield* code.quark.permit("pull-requests", true);
      return yield* pushed(code as never);
    });

  it.effect("go in the one request that makes it, by their accounts", () =>
    Effect.gen(function* () {
      const { open, sent } = yield* onBitbucket({
        [`POST ${BITBUCKET_PULLS}`]: "bitbucket/pull-5520.json",
        [PULL]: "bitbucket/pull-5520.json",
      });
      assert.deepInclude(yield* open(["grace hopper", "Alan"]), {
        number: 5520,
        made: true,
        asked: ["Grace Hopper", "Alan"],
      });
      const [body, ...others] = posts(sent, BITBUCKET_PULLS);
      assert.deepInclude(body, { reviewers: [{ uuid: "{2}" }, { uuid: "{3}" }] });
      assert.lengthOf(others, 0);
      assert.isFalse(sent.some((each) => each.method === "PUT"));
    }),
  );

  it.effect("refused there, it is made without them, and they are asked after it", () =>
    Effect.gen(function* () {
      const said = "Alan can't see this repository.";
      const no: Recorded = { status: 400, body: JSON.stringify({ error: { message: said } }) };
      const { open, sent } = yield* onBitbucket({
        [`POST ${BITBUCKET_PULLS}`]: { ...no, after: { file: "bitbucket/pull-5520.json" } },
        [PULL]: "bitbucket/pull-5520.json",
        [`PUT ${PULL}`]: no,
      });
      const opened = yield* open(["Grace Hopper", "Alan"]);
      assert.deepInclude(opened, {
        number: 5520,
        made: true,
        asked: [],
        notAsked: ["Grace Hopper", "Alan"].map((reviewer) => ({
          reviewer,
          why: "Bitbucket refused it.",
          untrusted: { said },
        })),
      });
      const bodies = posts(sent, BITBUCKET_PULLS);
      assert.lengthOf(bodies, 2);
      assert.notProperty(bodies[1], "reviewers");
    }),
  );

  it.effect("a name no member has makes nothing", () =>
    Effect.gen(function* () {
      const { open, sent } = yield* onBitbucket({});
      const unknown = yield* Effect.flip(open(["Nobody"]));
      assert.strictEqual(unknown._tag, "PR_REVIEWERS_UNKNOWN");
      assert.lengthOf(posts(sent, BITBUCKET_PULLS), 0);
    }),
  );
});
