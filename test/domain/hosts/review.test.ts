// The Code tab's reads and the review's writes against recorded host
// answers: GitHub's from review-sandbox #12, Bitbucket's diff from
// atlassian/aui's public pull request, its writes as documented (Bitbucket
// can't be connected for this stage: what it answers to writes is hand-built).
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Bitbucket from "../../../src/domain/hosts/bitbucket.ts";
import * as GitHub from "../../../src/domain/hosts/github.ts";
import { ReadHead } from "../../../src/domain/prs/model.ts";
import { refusedForAgents } from "../../../src/prs/name.ts";
import {
  bitbucketCredential as bitbucket,
  fixture,
  githubCredential as github,
  replay,
} from "../testing.ts";

const pr = {
  repo: { host: "github.com", owner: "pat-example", name: "review-sandbox" },
  number: 12,
} as const;
const API = "https://api.github.com/repos/pat-example/review-sandbox";
const HEAD = ReadHead.make("681bbb254bad3786271090dc2c12493d352500e5");
const GRAPHQL = "https://api.github.com/graphql";

describe("GitHub's diff of a pull request", () => {
  it.effect("reads the whole diff in one request where it fits", () => {
    const host = replay({ [`${API}/pulls/12`]: "github/diff-12.diff" });
    return Effect.gen(function* () {
      const diff = yield* GitHub.diffOf(github, pr, { commit: null, page: null });
      assert.strictEqual(diff.files.length, 6);
      assert.isNull(diff.next);
      assert.isTrue(diff.withheldReadable);
      assert.strictEqual(host.sent[0]?.headers.accept, "application/vnd.github.diff");
    }).pipe(Effect.provide(host.layer));
  });

  it.effect(
    "past its limit, or past what GitHub draws (406), reads the list of files a page at a time",
    () => {
      const listed = JSON.parse(fixture("github/files-12-p1.json")) as unknown[];
      const full = Array.from({ length: 100 }, (_, index) => ({
        ...(listed[0] as object),
        filename: `f${index}.md`,
      }));
      const host = replay({
        [`${API}/pulls/12`]: {
          status: 406,
          body: JSON.stringify({
            message: "Sorry, the diff exceeded the maximum number of files (300).",
          }),
        },
        [`${API}/pulls/12/files?per_page=100&page=1`]: { body: JSON.stringify(full) },
        [`${API}/pulls/12/files?per_page=100&page=2`]: "github/files-12-p1.json",
      });
      return Effect.gen(function* () {
        const first = yield* GitHub.diffOf(github, pr, { commit: null, page: null });
        assert.strictEqual(first.files.length, 100);
        assert.strictEqual(first.next, 2);
        // The refusal covers one file's read too.
        assert.isFalse(first.withheldReadable);
        const second = yield* GitHub.diffOf(github, pr, { commit: null, page: 2 });
        assert.strictEqual(second.files.length, 6);
        assert.isNull(second.next);
      }).pipe(Effect.provide(host.layer));
    },
  );

  it.effect("reads one commit by its list of files, and refuses what isn't a commit", () => {
    const host = replay({
      [`${API}/commits/${HEAD}?per_page=100&page=1`]: "github/commit-12-681bbb2.json",
    });
    return Effect.gen(function* () {
      const diff = yield* GitHub.diffOf(github, pr, { commit: HEAD, page: null });
      assert.deepStrictEqual(
        diff.files.map((file) => [file.path, file.additions, file.deletions]),
        [["src/greet.ts", 7, 3]],
      );
      const refused = yield* Effect.flip(
        GitHub.diffOf(github, pr, { commit: "../../pulls", page: null }),
      );
      assert.strictEqual(refused._tag, "HOST_REFUSED");
      assert.strictEqual(host.sent.length, 1);
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("shows less of a long line in a withheld file, often a bundle of them", () => {
    const patch = `diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -0,0 +1 @@\n+${"x".repeat(3000)}\n`;
    const host = replay({ [`${API}/pulls/12`]: { body: patch } });
    return Effect.gen(function* () {
      const { lines } = yield* GitHub.diffFileOf(github, pr, null, "a.js");
      assert.strictEqual(
        lines.kind === "text" ? lines.hunks[0]?.lines[0]?.text : null,
        `${"x".repeat(1000)} … 2,000 more characters`,
      );
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("cuts one withheld file from the whole diff, refusing a path not in it", () => {
    const host = replay({ [`${API}/pulls/12`]: "github/diff-12.diff" });
    return Effect.gen(function* () {
      const file = yield* GitHub.diffFileOf(github, pr, null, "src/words.ts");
      assert.strictEqual(file.additions, 6);
      const missing = yield* Effect.flip(GitHub.diffFileOf(github, pr, null, "src/nope.ts"));
      assert.strictEqual(missing._tag, "HOST_REFUSED");
    }).pipe(Effect.provide(host.layer));
  });
});

describe("GitHub's viewed marks", () => {
  it.effect("reads the viewer's own marks", () => {
    const host = replay({
      [`POST ${GRAPHQL}#PullRequestFilesViewed`]: "github/files-viewed-12.json",
    });
    return Effect.gen(function* () {
      const viewed = yield* GitHub.filesViewedOf(github, pr);
      assert.isFalse(viewed.truncated);
      assert.deepStrictEqual(
        viewed.files.filter((file) => file.state !== "unviewed").map((file) => file.path),
        ["README.md", "src/greet.ts", "src/words.ts"],
      );
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("ticks and unticks in one request, in the order pressed", () => {
    const host = replay({
      [`POST ${GRAPHQL}#PullRequestId`]: {
        body: JSON.stringify({ data: { repository: { pullRequest: { id: "PR_1" } } } }),
      },
      [`POST ${GRAPHQL}#SetFilesViewed`]: { body: JSON.stringify({ data: {} }) },
    });
    return Effect.gen(function* () {
      yield* GitHub.setFilesViewed(github, pr, [
        { path: "README.md", viewed: true },
        { path: "src/greet.ts", viewed: false },
      ]);
      const sent = host.sent[1]?.body as { query: string; variables: Record<string, unknown> };
      assert.match(sent.query, /f0:markFileAsViewed\(input:\{pullRequestId:\$pr,path:\$p0\}\)/);
      assert.match(sent.query, /f1:unmarkFileAsViewed/);
      assert.deepStrictEqual(sent.variables, { pr: "PR_1", p0: "README.md", p1: "src/greet.ts" });
    }).pipe(Effect.provide(host.layer));
  });
});

describe("A review on GitHub", () => {
  it.effect("is one request on the head the person read, a range from its start", () => {
    const host = replay({
      [`POST ${API}/pulls/12/reviews`]: { body: JSON.stringify({ id: 81, node_id: "PRR_81" }) },
      [`${API}/pulls/12/reviews/81/comments?per_page=100`]: {
        body: JSON.stringify([
          // As GitHub answers it: diff positions, no line.
          { node_id: "PRRC_1", path: "docs/guide.md", line: null, position: 8 },
        ]),
      },
    });
    return Effect.gen(function* () {
      const posted = yield* GitHub.submitReview(github, pr, {
        verdict: "request-changes",
        body: "Two things.",
        head: HEAD,
        comments: [
          {
            path: "docs/guide.md",
            position: { _tag: "added", newLine: 8 },
            start: { _tag: "added", newLine: 6 },
            body: "An example?",
          },
          { path: "README.md", position: { _tag: "deleted", oldLine: 2 }, body: "Keep this?" },
          {
            path: "src/greet.ts",
            position: { _tag: "added", newLine: 3 },
            start: { _tag: "added", newLine: 3 },
            body: "One line.",
          },
        ],
      });
      assert.deepStrictEqual(host.sent[0]?.body, {
        event: "REQUEST_CHANGES",
        body: "Two things.",
        commit_id: HEAD,
        comments: [
          {
            path: "docs/guide.md",
            start_line: 6,
            start_side: "RIGHT",
            line: 8,
            side: "RIGHT",
            body: "An example?",
          },
          { path: "README.md", line: 2, side: "LEFT", body: "Keep this?" },
          // GitHub refuses a start that is the end itself.
          { path: "src/greet.ts", line: 3, side: "RIGHT", body: "One line." },
        ],
      });
      // GitHub's answer names the review alone: the write is that one request.
      assert.deepStrictEqual(posted, { review: "PRR_81", comments: null, reviewNumber: 81 });
      assert.strictEqual(host.sent.length, 1);
      // Its comments, read apart: ids and paths, no lines.
      assert.deepStrictEqual(yield* GitHub.reviewCommentsOf(github, pr, 81), [
        { id: "PRRC_1", path: "docs/guide.md", line: null },
      ]);
    }).pipe(Effect.provide(host.layer));
  });

  it.effect(
    "replies in a thread, answering the reply's id, and says a refusal in GitHub's words",
    () => {
      const host = replay({
        [`POST ${GRAPHQL}#ReplyToThread`]: {
          body: JSON.stringify({
            data: { addPullRequestReviewThreadReply: { comment: { id: "PRRC_9" } } },
          }),
        },
      });
      const refusing = replay({
        [`POST ${GRAPHQL}#ReplyToThread`]: {
          body: JSON.stringify({
            data: { addPullRequestReviewThreadReply: null },
            errors: [{ message: "Could not resolve to a node" }],
          }),
        },
      });
      return Effect.gen(function* () {
        assert.strictEqual(
          yield* GitHub.replyToThread(github, "PRRT_1", "Done.").pipe(Effect.provide(host.layer)),
          "PRRC_9",
        );
        const refused = yield* Effect.flip(
          GitHub.replyToThread(github, "PRRT_1", "Done.").pipe(Effect.provide(refusing.layer)),
        );
        assert.strictEqual(refused._tag, "HOST_REFUSED");
      });
    },
  );

  it.effect("reads a thread's further comments only for this pull request's thread", () => {
    const page = (number: number) => ({
      body: JSON.stringify({
        data: {
          node: {
            pullRequest: { number },
            comments: {
              totalCount: 12,
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: "c11",
                  author: null,
                  body: "late",
                  createdAt: "2026-11-18T00:00:00Z",
                  url: "u",
                },
              ],
            },
          },
        },
      }),
    });
    const host = replay({ [`POST ${GRAPHQL}#ThreadComments`]: page(12) });
    const other = replay({ [`POST ${GRAPHQL}#ThreadComments`]: page(7) });
    return Effect.gen(function* () {
      const more = yield* GitHub.threadCommentsOf(github, pr, "PRRT_1", "c").pipe(
        Effect.provide(host.layer),
      );
      assert.deepStrictEqual([more.comments.map((each) => each.id), more.next], [["c11"], null]);
      const refused = yield* Effect.flip(
        GitHub.threadCommentsOf(github, pr, "PRRT_1", "c").pipe(Effect.provide(other.layer)),
      );
      assert.strictEqual(refused._tag, "NOT_ON_HOST");
    });
  });

  it.effect(
    "searches who `@` completes and what `#` does, declaring only the variables each uses",
    () => {
      const host = replay({
        [`POST ${GRAPHQL}#RepositoryAuthors`]: {
          body: JSON.stringify({
            data: {
              repository: {
                mentionableUsers: { nodes: [{ login: "octo", name: " Octo Cat ", databaseId: 5 }] },
              },
            },
          }),
        },
        [`POST ${GRAPHQL}#RepositoryReferences`]: {
          body: JSON.stringify({
            data: {
              repository: {
                issueOrPullRequest: {
                  __typename: "PullRequest",
                  number: 12,
                  title: "Stage 5",
                  pullRequestState: "OPEN",
                },
              },
              search: {
                nodes: [
                  { __typename: "Issue", number: 12, title: "dup", issueState: "OPEN" },
                  { __typename: "Issue", number: 120, title: "Old", issueState: "CLOSED" },
                ],
              },
            },
          }),
        },
      });
      return Effect.gen(function* () {
        const people = yield* GitHub.mentionsOf(github, pr, "oc");
        assert.deepStrictEqual(people, [{ id: "5", login: "octo", name: "Octo Cat" }]);
        const references = yield* GitHub.referencesOf(github, pr, "12");
        assert.deepStrictEqual(
          references.map((each) => [each.number, each.kind, each.state]),
          [
            [12, "pull-request", "open"],
            [120, "issue", "closed"],
          ],
        );
        // GitHub refuses a query declaring a variable it doesn't use.
        for (const sent of host.sent) {
          const { query } = sent.body as { query: string };
          const declared = [...(query.split("{")[0] ?? "").matchAll(/\$(\w+):/g)].map((m) => m[1]);
          for (const name of declared) assert.include(query.slice(query.indexOf("{")), `$${name}`);
        }
        const search = (host.sent[1]?.body as { variables: { q: string } } | undefined)?.variables
          .q;
        assert.strictEqual(search, "repo:pat-example/review-sandbox sort:updated-desc");
      }).pipe(Effect.provide(host.layer));
    },
  );

  it.effect("a typed number GitHub doesn't have leaves what the search found", () => {
    // GitHub's answer to such a number, as recorded 2026-12-29, with invented titles.
    const host = replay({
      [`POST ${GRAPHQL}#RepositoryReferences`]: {
        body: JSON.stringify({
          data: {
            search: {
              nodes: [{ __typename: "Issue", number: 120, title: "Old", issueState: "CLOSED" }],
            },
            repository: { issueOrPullRequest: null },
          },
          errors: [
            {
              type: "NOT_FOUND",
              path: ["repository", "issueOrPullRequest"],
              message: "Could not resolve to an issue or pull request with the number of 999.",
            },
          ],
        }),
      },
    });
    return Effect.gen(function* () {
      const references = yield* GitHub.referencesOf(github, pr, "999");
      assert.deepStrictEqual(
        references.map((each) => each.number),
        [120],
      );
      assert.strictEqual(host.sent.length, 1);
    }).pipe(Effect.provide(host.layer));
  });
});

const bbPr = {
  repo: { host: "bitbucket.org", owner: "atlassian", name: "aui" },
  number: 5486,
} as const;
const BB = "https://api.bitbucket.org/2.0/repositories/atlassian/aui";

describe("Bitbucket's diff and review", () => {
  it.effect(
    "a scope refusal from the repository diff tells the agent how to replace the token",
    () => {
      const host = replay({
        [`${BB}/pullrequests/5486`]: "bitbucket/pull-5486.json",
        [`${BB}/diff/732c48f0e4fa..280d938504e0`]: {
          status: 403,
          file: "bitbucket/lacks-scopes-reported.json",
        },
      });
      return Effect.gen(function* () {
        const refused = yield* Effect.flip(
          refusedForAgents(Bitbucket.diffOf(bitbucket, bbPr, null)),
        );
        assert.strictEqual(refused._tag, "PR_HOST_REFUSED");
        assert.include(refused.message, "User: Read");
        assert.include(refused.message, "Workspaces: Read");
        assert.include(refused.message, "Repositories: Read");
        assert.include(refused.message, "Pull requests: Read");
        assert.include(refused.message, "Pull requests: Write");
        assert.include(refused.agentGuidance, "Replace the token in Code's Settings");
      }).pipe(Effect.provide(host.layer));
    },
  );

  it.effect(
    "reads the diff of the head against its base, never the pull request's redirect",
    () => {
      const host = replay({
        [`${BB}/pullrequests/5486`]: "bitbucket/pull-5486.json",
        [`${BB}/diff/732c48f0e4fa..280d938504e0`]: "bitbucket/diff-5486.diff",
      });
      return Effect.gen(function* () {
        const files = yield* Bitbucket.diffOf(bitbucket, bbPr, null);
        assert.strictEqual(files.length, 10);
        assert.strictEqual(files[0]?.path, "CHANGELOG.md");
        assert.strictEqual(files[0]?.revision, "920260528");
        assert.isFalse(host.sent.some((each) => each.url.endsWith("/pullrequests/5486/diff")));
      }).pipe(Effect.provide(host.layer));
    },
  );

  it.effect(
    "posts line comments, then the summary, then the verdict last, answering their ids",
    () => {
      const host = replay({
        [`${BB}/pullrequests/5486`]: "bitbucket/pull-5486.json",
        [`POST ${BB}/pullrequests/5486/comments`]: {
          body: JSON.stringify({ id: 1 }),
          after: { body: JSON.stringify({ id: 2 }), after: { body: JSON.stringify({ id: 3 }) } },
        },
        [`POST ${BB}/pullrequests/5486/approve`]: { body: "{}" },
      });
      return Effect.gen(function* () {
        const posted = yield* Bitbucket.submitReview(bitbucket, bbPr, {
          verdict: "approve",
          body: "Looks right.",
          head: ReadHead.make("732c48f0e4fa"),
          comments: [
            { path: "pom.xml", position: { _tag: "added", newLine: 7 }, body: "New version?" },
            { path: "CHANGELOG.md", position: { _tag: "deleted", oldLine: 3 }, body: "Gone?" },
          ],
        });
        assert.deepStrictEqual(
          host.sent.map((each) => [each.url.slice(BB.length), each.body]),
          // The head read again before each part: a push between them stops it.
          [
            ["/pullrequests/5486", undefined],
            [
              "/pullrequests/5486/comments",
              { content: { raw: "New version?" }, inline: { path: "pom.xml", to: 7 } },
            ],
            ["/pullrequests/5486", undefined],
            [
              "/pullrequests/5486/comments",
              { content: { raw: "Gone?" }, inline: { path: "CHANGELOG.md", from: 3 } },
            ],
            ["/pullrequests/5486", undefined],
            ["/pullrequests/5486/comments", { content: { raw: "Looks right." } }],
            ["/pullrequests/5486", undefined],
            ["/pullrequests/5486/approve", undefined],
          ],
        );
        assert.deepStrictEqual(posted, {
          review: "3",
          comments: [
            { id: "1", path: "pom.xml", line: 7 },
            { id: "2", path: "CHANGELOG.md", line: 3 },
          ],
        });
      }).pipe(Effect.provide(host.layer));
    },
  );

  it.effect("stops a review whose head moved between its parts, saying what was posted", () => {
    const pull = JSON.parse(fixture("bitbucket/pull-5486.json"));
    const pushed = { ...pull, source: { ...pull.source, commit: { hash: "f".repeat(12) } } };
    // The head holds for the first comment, then a push lands.
    const host = replay({
      [`${BB}/pullrequests/5486`]: {
        body: JSON.stringify(pull),
        after: { body: JSON.stringify(pushed) },
      },
      [`POST ${BB}/pullrequests/5486/comments`]: { body: JSON.stringify({ id: 1 }) },
      [`POST ${BB}/pullrequests/5486/approve`]: { body: "{}" },
    });
    return Effect.gen(function* () {
      const refused = yield* Effect.flip(
        Bitbucket.submitReview(bitbucket, bbPr, {
          verdict: "approve",
          body: "Looks right.",
          head: ReadHead.make("732c48f0e4fa"),
          comments: [
            { path: "pom.xml", position: { _tag: "added", newLine: 7 }, body: "New version?" },
          ],
        }),
      );
      assert.deepInclude(refused, {
        _tag: "HOST_REFUSED",
        status: 409,
        said: "1 line comment was posted; no verdict was given.",
      });
      assert.isFalse(host.sent.some((each) => each.url.endsWith("/approve")));
      assert.lengthOf(
        host.sent.filter((each) => each.method === "POST"),
        1,
      );
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("never leaves an approval when a comment before it was refused", () => {
    const host = replay({
      [`${BB}/pullrequests/5486`]: "bitbucket/pull-5486.json",
      [`POST ${BB}/pullrequests/5486/comments`]: {
        status: 400,
        body: JSON.stringify({ error: { message: "Bad inline" } }),
      },
      [`POST ${BB}/pullrequests/5486/approve`]: { body: "{}" },
    });
    return Effect.gen(function* () {
      const refused = yield* Effect.flip(
        Bitbucket.submitReview(bitbucket, bbPr, {
          verdict: "approve",
          body: "",
          head: ReadHead.make("732c48f0e4fa"),
          comments: [{ path: "pom.xml", position: { _tag: "added", newLine: 7 }, body: "x" }],
        }),
      );
      assert.strictEqual(refused._tag, "HOST_REFUSED");
      assert.isFalse(host.sent.some((each) => each.url.endsWith("/approve")));
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("replies under the comment that starts the thread", () => {
    const host = replay({
      [`POST ${BB}/pullrequests/5486/comments`]: { body: JSON.stringify({ id: 77 }) },
    });
    return Effect.gen(function* () {
      assert.strictEqual(yield* Bitbucket.replyToThread(bitbucket, bbPr, "41", "Done."), "77");
      assert.deepStrictEqual(host.sent[0]?.body, { content: { raw: "Done." }, parent: { id: 41 } });
    }).pipe(Effect.provide(host.layer));
  });
});
