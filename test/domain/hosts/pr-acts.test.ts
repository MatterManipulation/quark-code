// The acts on a pull request's words and people, and what the PR tab reads
// beside its detail: each host's request as sent, and what its answer reads
// as. Writes can't be recorded without a token, so their answers are built
// from the hosts' documented shapes here (a write's answer is read as
// nothing); reads replay recorded answers where there are some.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { Credential } from "../../../src/domain/hosts/api.ts";
import * as Bitbucket from "../../../src/domain/hosts/bitbucket.ts";
import * as GitHub from "../../../src/domain/hosts/github.ts";
import { breakdownOf, fileKindOf } from "../../../src/domain/prs/file-kind.ts";
import { failureOf, fixture, replay } from "../testing.ts";

const github: Credential = {
  host: "github.com",
  authorization: Redacted.make("Bearer gho_test"),
  secrets: [Redacted.make("gho_test")],
};
const bitbucket: Credential = {
  host: "bitbucket.org",
  authorization: Redacted.make("Basic dGVzdA=="),
  secrets: [Redacted.make("dGVzdA==")],
};
const cli = { repo: { host: "github.com", owner: "cli", name: "cli" }, number: 15001 } as const;
const aui = {
  repo: { host: "bitbucket.org", owner: "atlassian", name: "aui" },
  number: 5512,
} as const;
const API = "https://api.github.com/repos/cli/cli";
const GRAPHQL = "POST https://api.github.com/graphql";
const BB = "https://api.bitbucket.org/2.0/repositories/atlassian/aui/pullrequests/5512";
const NOTHING = { body: "" };
const ME = { id: "1", name: "octocat" };

const graphqlSent = (sent: ReturnType<typeof replay>["sent"]) =>
  sent
    .filter((each) => each.url.endsWith("/graphql"))
    .map((each) => each.body as { query: string; variables: Record<string, unknown> });

describe("What the PR tab reads of GitHub beside the detail", () => {
  it.effect("reads each comment's reactions and whether the viewer may edit it", () => {
    const threads = JSON.parse(fixture("github/review-threads-15001-hand-built.json"));
    const said = JSON.parse(fixture("github/reviews-15001-verdicts.json")) as {
      node_id: string;
    }[];
    // Hand-built from GitHub's schema: the approval has two thumbs up, one the viewer's.
    threads.data.repository.pullRequest.reviews = {
      nodes: said.map((review, index) => ({
        id: review.node_id,
        viewerCanUpdate: true,
        reactionGroups:
          index === said.length - 1
            ? [
                { content: "THUMBS_UP", viewerHasReacted: true, reactors: { totalCount: 2 } },
                { content: "EYES", viewerHasReacted: false, reactors: { totalCount: 0 } },
              ]
            : [],
      })),
    };
    threads.data.repository.pullRequest.comments = { nodes: [] };
    const host = replay({
      [`${API}/issues/15001/comments?per_page=100`]: "github/issuecomments-15001.json",
      [`${API}/pulls/15001/reviews?per_page=100`]: "github/reviews-15001-verdicts.json",
      [`${API}/pulls/15001/commits?per_page=100`]: "github/commits-15001.json",
      [`${GRAPHQL}#ReviewThreads`]: { body: JSON.stringify(threads) },
    });
    return Effect.gen(function* () {
      const activity = yield* GitHub.activityWith(github, cli, Effect.succeed(ME));
      const approval = activity.comments.at(-1);
      assert.strictEqual(approval?.verdict, "approved");
      // Its id is the node a reaction names; only reactions someone gave show.
      assert.strictEqual(approval?.id, said.at(-1)?.node_id);
      assert.deepStrictEqual(approval?.reactions, [
        { content: "thumbs-up", count: 2, viewerHasReacted: true },
      ]);
      // A review's own words are never edited here, whatever GitHub allows.
      assert.isTrue(activity.comments.every((each) => !each.canEdit));
      // The bot is marked so: the Comments filter hides it by default.
      assert.isTrue(activity.comments[0]?.author?.bot);
      assert.isUndefined(activity.comments.at(-1)?.author?.bot);
      const query = graphqlSent(host.sent)[0]?.query ?? "";
      assert.match(query, /comments\(last:100\)/);
      assert.match(query, /reviews\(last:100\)/);
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("reads how far the base moved on, only while it is open", () => {
    const standing = JSON.parse(fixture("github/viewer-permissions-hand-built.json"));
    standing.data.repository.pullRequest.baseRef = { compare: { behindBy: 3 } };
    const host = replay({
      [`${API}/pulls/14373`]: "github/pull-14373.json",
      [`${API}/pulls/14373/reviews?per_page=100`]: { body: "[]" },
      [`${GRAPHQL}#ViewerPermissions`]: { body: JSON.stringify(standing) },
    });
    return Effect.gen(function* () {
      const detail = yield* GitHub.detailOf(github, { ...cli, number: 14373 });
      assert.strictEqual(detail.behindBy, 3);
      const asked = graphqlSent(host.sent)[0];
      assert.strictEqual(asked?.variables.headRef, "patch-1");
      assert.match(asked?.query ?? "", /compare\(headRef:\$headRef\)\{behindBy\}/);
      // GitHub says whether the viewer may change its title and description.
      assert.isTrue(detail.viewer.permissions.editChangeRequest);
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("splits the diff stat by kind, and gives up past five pages of files", () => {
    const page = (files: readonly [string, number, number][], next: string | null) => ({
      body: JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              files: {
                pageInfo: { hasNextPage: next !== null, endCursor: next },
                nodes: files.map(([path, additions, deletions]) => ({
                  path,
                  additions,
                  deletions,
                })),
              },
            },
          },
        },
      }),
    });
    const one = replay({
      [`${GRAPHQL}#PullRequestFileStats`]: page(
        [
          ["src/a.ts", 10, 2],
          ["src/a.test.ts", 5, 0],
          ["package-lock.json", 300, 20],
          ["README.md", 4, 1],
          ["test/__mocks__/b.ts", 1, 1],
        ],
        null,
      ),
    });
    const endless = replay({ [`${GRAPHQL}#PullRequestFileStats`]: page([["a.ts", 1, 0]], "next") });
    return Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* GitHub.breakdownOf(github, cli).pipe(Effect.provide(one.layer)),
        {
          code: { additions: 10, deletions: 2 },
          tests: { additions: 5, deletions: 0 },
          mocks: { additions: 1, deletions: 1 },
          generated: { additions: 300, deletions: 20 },
          docs: { additions: 4, deletions: 1 },
        },
      );
      assert.isNull(yield* GitHub.breakdownOf(github, cli).pipe(Effect.provide(endless.layer)));
      assert.strictEqual(endless.sent.length, 5);
    });
  });
});

describe("GitHub's acts on a pull request's words and people", () => {
  const ok = { body: '{"data":{}}' };

  it.effect("changes only what it is given of the title and description", () => {
    const host = replay({ [`PATCH ${API}/pulls/15001`]: NOTHING });
    return Effect.gen(function* () {
      yield* GitHub.editPr(github, cli, { title: "New title" });
      yield* GitHub.editPr(github, cli, { body: "" });
      assert.deepStrictEqual(
        host.sent.map((each) => each.body),
        [{ title: "New title" }, { body: "" }],
      );
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("comments on the conversation, answering the comment's node id", () => {
    const host = replay({
      [`POST ${API}/issues/15001/comments`]: { body: JSON.stringify({ id: 9, node_id: "IC_9" }) },
    });
    return Effect.gen(function* () {
      assert.strictEqual(yield* GitHub.commentOn(github, cli, "Looks good"), "IC_9");
      assert.deepStrictEqual(host.sent[0]?.body, { body: "Looks good" });
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("says GraphQL's refusal as a REST one: without the credential, cut short", () => {
    const words = `Could not resolve gho_test ${"x".repeat(400)}`;
    const host = replay({ [GRAPHQL]: { body: JSON.stringify({ errors: [{ message: words }] }) } });
    return Effect.gen(function* () {
      const refused = yield* Effect.exit(GitHub.resolveThread(github, "PRRT_1", true));
      const failure = failureOf(refused) as { _tag: string; said: string };
      assert.strictEqual(failure._tag, "HOST_REFUSED");
      assert.notInclude(failure.said, "gho_test");
      assert.isAtMost(failure.said.length, 200);
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("edits a comment by its node, by the mutation of its kind", () => {
    const host = replay({ [GRAPHQL]: ok });
    return Effect.gen(function* () {
      yield* GitHub.editComment(github, { id: "IC_1", kind: "issue-comment" }, "Again");
      yield* GitHub.editComment(github, { id: "PRRC_2", kind: "review-comment" }, "Again");
      const sent = graphqlSent(host.sent);
      assert.match(sent[0]?.query ?? "", /updateIssueComment/);
      assert.match(sent[1]?.query ?? "", /updatePullRequestReviewComment/);
      assert.deepStrictEqual(sent[1]?.variables, { id: "PRRC_2", body: "Again" });
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("gives and takes back a reaction by GitHub's name for it", () => {
    const host = replay({ [GRAPHQL]: ok });
    return Effect.gen(function* () {
      yield* GitHub.react(github, "IC_1", "thumbs-up", true);
      yield* GitHub.react(github, "IC_1", "hooray", false);
      const sent = graphqlSent(host.sent);
      assert.match(sent[0]?.query ?? "", /addReaction/);
      assert.deepStrictEqual(sent[0]?.variables, { id: "IC_1", content: "THUMBS_UP" });
      assert.match(sent[1]?.query ?? "", /removeReaction/);
      assert.strictEqual(sent[1]?.variables.content, "HOORAY");
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("says GitHub's refusal of a mutation in its words", () => {
    const host = replay({
      [GRAPHQL]: { body: '{"errors":[{"message":"Resource not accessible by integration"}]}' },
    });
    return Effect.gen(function* () {
      const failure = failureOf(yield* Effect.exit(GitHub.resolveThread(github, "PRRT_1", true)));
      assert.deepInclude(failure, {
        _tag: "HOST_REFUSED",
        said: "Resource not accessible by integration",
      });
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("asks people and teams apart, and takes the request back the same way", () => {
    const host = replay({
      [`POST ${API}/pulls/15001/requested_reviewers`]: NOTHING,
      [`DELETE ${API}/pulls/15001/requested_reviewers`]: NOTHING,
    });
    return Effect.gen(function* () {
      const who = [
        { id: "octocat", kind: "user" },
        { id: "web", kind: "team" },
      ] as const;
      yield* GitHub.requestReviewers(github, cli, who, true);
      yield* GitHub.requestReviewers(github, cli, who, false);
      assert.deepStrictEqual(
        host.sent.map((each) => [each.method, each.body]),
        [
          ["POST", { reviewers: ["octocat"], team_reviewers: ["web"] }],
          ["DELETE", { reviewers: ["octocat"], team_reviewers: ["web"] }],
        ],
      );
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("lists who may be asked without the author, those asked marked", () => {
    const host = replay({
      [`${GRAPHQL}#ReviewerCandidates`]: {
        body: JSON.stringify({
          data: {
            repository: {
              assignableUsers: {
                pageInfo: { hasNextPage: true },
                nodes: [{ login: "octocat" }, { login: "hubot" }, { login: "monalisa" }],
              },
              pullRequest: {
                author: { login: "octocat" },
                reviewRequests: {
                  nodes: [
                    { requestedReviewer: { login: "hubot" } },
                    { requestedReviewer: { slug: "web", combinedSlug: "cli/web" } },
                  ],
                },
              },
            },
          },
        }),
      },
    });
    return Effect.gen(function* () {
      const listed = yield* GitHub.reviewerCandidates(github, cli);
      assert.deepStrictEqual(
        listed.candidates.map((each) => [each.id, each.kind, each.name, each.requested]),
        [
          ["hubot", "user", "hubot", true],
          ["web", "team", "cli/web", true],
          ["monalisa", "user", "monalisa", false],
        ],
      );
      assert.isTrue(listed.truncated);
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("puts labels on at once and takes them off one by one, one gone already off", () => {
    const host = replay({
      [`POST ${API}/issues/15001/labels`]: NOTHING,
      [`DELETE ${API}/issues/15001/labels/good%20first%20issue`]: NOTHING,
      [`DELETE ${API}/issues/15001/labels/bug`]: { status: 404, body: "{}" },
    });
    return Effect.gen(function* () {
      yield* GitHub.setLabels(github, cli, ["bug", "docs"], true);
      yield* GitHub.setLabels(github, cli, ["good first issue", "bug"], false);
      assert.deepStrictEqual(
        host.sent.map((each) => [each.method, each.url.split("/issues/15001/")[1], each.body]),
        [
          ["POST", "labels", { labels: ["bug", "docs"] }],
          ["DELETE", "labels/good%20first%20issue", undefined],
          ["DELETE", "labels/bug", undefined],
        ],
      );
    }).pipe(Effect.provide(host.layer));
  });

  it.effect(
    "lists the repository's labels, those it has marked, and says when there are more",
    () => {
      const host = replay({
        [`${API}/labels?per_page=100`]: {
          body: JSON.stringify([
            { name: "bug", color: "d73a4a", description: "Something isn't working" },
            { name: "docs", color: null, description: null },
          ]),
          headers: { link: `<${API}/labels?per_page=100&page=2>; rel="next"` },
        },
      });
      return Effect.gen(function* () {
        const listed = yield* GitHub.labelCandidates(github, cli, new Set(["docs"]));
        assert.deepStrictEqual(
          listed.candidates.map((each) => [each.name, each.applied]),
          [
            ["bug", false],
            ["docs", true],
          ],
        );
        assert.isTrue(listed.truncated);
      }).pipe(Effect.provide(host.layer));
    },
  );
});

describe("Bitbucket's acts on a pull request's words and people", () => {
  const pull = (reviewers: readonly string[]) => ({
    body: JSON.stringify({
      author: { uuid: "{author}", display_name: "Author" },
      reviewers: reviewers.map((uuid) => ({ uuid, display_name: uuid })),
    }),
  });

  it.effect("changes the title or description by a partial PUT, and comments", () => {
    const host = replay({
      [`PUT ${BB}`]: NOTHING,
      [`POST ${BB}/comments`]: { body: JSON.stringify({ id: 77 }) },
    });
    return Effect.gen(function* () {
      yield* Bitbucket.editPr(bitbucket, aui, { body: "Why" });
      // Its number, as edits name it.
      assert.strictEqual(yield* Bitbucket.commentOn(bitbucket, aui, "Looks good"), "77");
      assert.deepStrictEqual(
        host.sent.map((each) => each.body),
        [{ description: "Why" }, { content: { raw: "Looks good" } }],
      );
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("edits a comment and resolves its conversation by its number", () => {
    const host = replay({
      [`PUT ${BB}/comments/77`]: NOTHING,
      [`POST ${BB}/comments/77/resolve`]: NOTHING,
      [`DELETE ${BB}/comments/77/resolve`]: NOTHING,
    });
    return Effect.gen(function* () {
      yield* Bitbucket.editComment(bitbucket, aui, "77", "Again");
      yield* Bitbucket.resolveThread(bitbucket, aui, "77", true);
      yield* Bitbucket.resolveThread(bitbucket, aui, "77", false);
      assert.deepStrictEqual(
        host.sent.map((each) => [each.method, each.url.slice(BB.length)]),
        [
          ["PUT", "/comments/77"],
          ["POST", "/comments/77/resolve"],
          ["DELETE", "/comments/77/resolve"],
        ],
      );
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("asks for reviews by sending the whole list, read just before", () => {
    const host = replay({ [`GET ${BB}`]: pull(["{a}", "{b}"]), [`PUT ${BB}`]: NOTHING });
    return Effect.gen(function* () {
      yield* Bitbucket.requestReviewers(bitbucket, aui, [{ id: "{c}" }], true);
      yield* Bitbucket.requestReviewers(bitbucket, aui, [{ id: "{a}" }], false);
      const sent = host.sent.filter((each) => each.method === "PUT").map((each) => each.body);
      assert.deepStrictEqual(sent, [
        { reviewers: [{ uuid: "{a}" }, { uuid: "{b}" }, { uuid: "{c}" }] },
        { reviewers: [{ uuid: "{b}" }] },
      ]);
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("lists the workspace's members without the author, as T3 does", () => {
    const host = replay({
      [`GET ${BB}`]: pull(["{b}"]),
      "https://api.bitbucket.org/2.0/workspaces/atlassian/members?pagelen=50": {
        body: JSON.stringify({
          values: ["{author}", "{b}", "{c}"].map((uuid) => ({
            user: { uuid, display_name: `Name ${uuid}` },
          })),
          next: "https://api.bitbucket.org/2.0/workspaces/atlassian/members?page=2",
        }),
      },
    });
    return Effect.gen(function* () {
      const listed = yield* Bitbucket.reviewerCandidates(bitbucket, aui);
      assert.deepStrictEqual(
        listed.candidates.map((each) => [each.id, each.name, each.requested]),
        [
          ["{b}", "Name {b}", true],
          ["{c}", "Name {c}", false],
        ],
      );
      assert.isTrue(listed.truncated);
    }).pipe(Effect.provide(host.layer));
  });
});

describe("A changed file's kind, as T3 reads it from its path", () => {
  it("tells code, tests, mocks, generated files and docs apart", () => {
    assert.deepStrictEqual(
      [
        "src/a.ts",
        "src/a.test.ts",
        "src/FooTest.java",
        "src/Latest.java",
        "__mocks__/fs.ts",
        "yarn.lock",
        "dist/__generated__/x.js",
        "docs/guide.md",
        "requirements.txt",
      ].map(fileKindOf),
      ["code", "tests", "tests", "code", "mocks", "generated", "generated", "docs", "code"],
    );
    assert.deepStrictEqual(breakdownOf([]).code, { additions: 0, deletions: 0 });
  });
});
