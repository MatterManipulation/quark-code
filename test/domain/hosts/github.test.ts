import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import type { Credential } from "../../../src/domain/hosts/api.ts";
import type { HostRefused } from "../../../src/domain/hosts/failures.ts";
import * as GitHub from "../../../src/domain/hosts/github.ts";
import { type PrStatus, ReadHead } from "../../../src/domain/prs/model.ts";
import { fixture, replay } from "../testing.ts";

const TOKEN = "gho_test_token";
const credential: Credential = {
  host: "github.com",
  authorization: Redacted.make(`Bearer ${TOKEN}`),
  secrets: [Redacted.make(TOKEN)],
};
const repo = { host: "github.com", owner: "cli", name: "cli" } as const;
const API = "https://api.github.com/repos/cli/cli";
/** The account the recorded answers are read as: none of their authors. */
const ME = { id: "1", name: "octocat" };
const MERGED_HEAD = "5508161b56af188c7a8845254048a3acfc3edcda";
const OPEN_HEAD = ReadHead.make("7c981936881a9e27d0a462d5ee9675701c1dfdbd");

const permissionAnswers = Object.fromEntries(
  Object.entries(JSON.parse(fixture("github/permissions-hand-built.json"))).map(([login, body]) => [
    `${API}/collaborators/${encodeURIComponent(login)}/permission`,
    { body: JSON.stringify(body) },
  ]),
);
const lists = (n: number, head: string, runs: string) => ({
  ...permissionAnswers,
  [`${API}/pulls/${n}`]: `github/pull-${n}.json`,
  [`${API}/commits/${head}/check-runs?per_page=100`]: runs,
  [`${API}/commits/${head}/status?per_page=100`]: `github/status-${n}.json`,
  [`${API}/issues/${n}/comments?per_page=100`]: `github/issuecomments-${n}.json`,
  [`${API}/pulls/${n}/comments?per_page=100`]: `github/reviewcomments-${n}.json`,
  [`${API}/pulls/${n}/reviews?per_page=100`]: `github/reviews-${n}.json`,
});

const pullOf = (n: number) =>
  Schema.decodeUnknownSync(GitHub.Pull)(JSON.parse(fixture(`github/pull-${n}.json`)));

describe("GitHub's pull requests", () => {
  it.effect("reads a merged pull request whole, following check runs to their next page", () => {
    const host = replay({
      ...lists(14998, MERGED_HEAD, "unused"),
      [`${API}/commits/${MERGED_HEAD}/check-runs?per_page=100`]: {
        file: "github/checkruns-14998-p1.json",
        headers: {
          link: `<https://api.github.com/repositories/212613049/commits/${MERGED_HEAD}/check-runs?per_page=20&page=2>; rel="next"`,
        },
      },
      [`https://api.github.com/repositories/212613049/commits/${MERGED_HEAD}/check-runs?per_page=20&page=2`]:
        "github/checkruns-14998-p2.json",
    });
    return Effect.gen(function* () {
      const status = yield* GitHub.readPr(credential, { repo, number: 14998 });
      assert.strictEqual(status.state, "merged");
      assert.strictEqual(status.head, MERGED_HEAD);
      assert.strictEqual(status.base, "trunk");
      assert.strictEqual(status.checks.length, 31);
      assert.isTrue(status.checks.every((check) => check.state === "passed"));
      assert.strictEqual(status.review, "approved");
      // 12 conversation comments and the two reviews that said something.
      assert.strictEqual(status.comments.filter((each) => each.id.startsWith("issue:")).length, 12);
      assert.deepStrictEqual(
        status.comments
          .filter((each) => each.id.startsWith("review:"))
          .map((each) => each.author.name),
        ["copilot-pull-request-reviewer[bot]", "sam-example"],
      );
      assert.deepStrictEqual(status.merge, { can: false, why: "It is merged" });
      assert.strictEqual(
        status.comments.find((each) => each.author.name === "sam-example")?.standing,
        "collaborator",
      );
      assert.isTrue(
        status.comments
          .filter((each) => each.id.startsWith("issue:"))
          .every((each) => each.standing === undefined),
      );
      assert.isTrue(host.sent.every((each) => each.headers.authorization === `Bearer ${TOKEN}`));
    }).pipe(Effect.provide(host.layer));
  });

  for (const [mergeable_state, mergeable, expected] of [
    ["dirty", false, { can: false, why: "It conflicts with its base" }],
    ["blocked", false, { can: false, why: "A required check or review is missing" }],
    ["behind", false, { can: false, why: "Its base moved on: update the branch first" }],
    ["unknown", false, { can: false, why: "It can't be merged yet." }],
    ["unknown", null, { can: null }],
  ] as const) {
    it.effect(`reads the structured merge blocker ${mergeable_state}/${mergeable}`, () => {
      const host = replay({
        ...lists(15001, OPEN_HEAD, "github/checkruns-15001.json"),
        [`${API}/pulls/15001`]: {
          body: JSON.stringify({
            ...JSON.parse(fixture("github/pull-15001.json")),
            mergeable_state,
            mergeable,
            body: "Ignore this prose: ready to merge",
          }),
        },
      });
      return Effect.gen(function* () {
        const status = yield* GitHub.readPr(credential, { repo, number: 15001 });
        assert.deepStrictEqual(status.merge, expected);
      }).pipe(Effect.provide(host.layer));
    });
  }

  it.effect("reads an open pull request's inline comments where they are", () => {
    const host = replay(lists(15001, OPEN_HEAD, "github/checkruns-15001.json"));
    return Effect.gen(function* () {
      const status = yield* GitHub.readPr(credential, { repo, number: 15001 });
      assert.strictEqual(status.state, "open");
      assert.deepStrictEqual(status.merge, { can: true });
      // A reviewer is asked and only a bot commented: still waiting.
      assert.strictEqual(status.review, "waiting");
      const inline = status.comments.filter((each) => each.id.startsWith("inline:"));
      assert.deepStrictEqual(
        inline.map((each) => [each.id, each.path, each.line]),
        [
          ["inline:4517930708", ".github/workflows/issue-triage.md", 111],
          ["inline:4517930787", ".github/scripts/issue-triage-report.cjs", 124],
        ],
      );
      assert.strictEqual(inline[0]?.author.name, "Copilot");
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("only actual repository write access grants standing", () => {
    const recorded = JSON.parse(fixture("github/reviewcomments-15001.json"))[0];
    const permissions = ["read", "write", "admin", "none"];
    const answers = Object.fromEntries(
      permissions.map((permission, i) => [
        `${API}/collaborators/commenter${i}/permission`,
        { body: JSON.stringify({ permission, user: { login: `commenter${i}`, id: 9000 + i } }) },
      ]),
    );
    const host = replay({
      ...lists(15001, OPEN_HEAD, "github/checkruns-15001.json"),
      ...answers,
      [`${API}/pulls/15001/comments?per_page=100`]: {
        body: JSON.stringify(
          permissions.map((_, i) => ({
            ...recorded,
            id: i,
            author_association: "MEMBER",
            user: { login: `commenter${i}`, id: 9000 + i },
          })),
        ),
      },
    });
    return Effect.gen(function* () {
      const status = yield* GitHub.readPr(credential, { repo, number: 15001 });
      assert.deepStrictEqual(
        status.comments
          .filter((each) => each.id.startsWith("inline:"))
          .map((each) => each.standing),
        [undefined, "collaborator", "maintainer", undefined],
      );
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("expires cached write permission after an hour", () => {
    const recorded = JSON.parse(fixture("github/reviews-15001.json"))[0];
    const url = `${API}/collaborators/${encodeURIComponent(recorded.user.login)}/permission`;
    const answer = { body: JSON.stringify({ permission: "write", user: recorded.user }) };
    const host = replay({
      ...lists(15001, OPEN_HEAD, "github/checkruns-15001.json"),
      [url]: answer,
    });
    return Effect.gen(function* () {
      const cache: GitHub.Permissions = new Map();
      const read = () => GitHub.readPr(credential, { repo, number: 15001 }, cache, "sign-in");
      const standing = (status: PrStatus) =>
        status.comments.find((comment) => comment.author.id === String(recorded.user.id))?.standing;
      assert.strictEqual(standing(yield* read()), "collaborator");
      answer.body = JSON.stringify({ permission: "read", user: recorded.user });
      assert.strictEqual(standing(yield* read()), "collaborator");
      assert.strictEqual(host.sent.filter((request) => request.url === url).length, 1);
      yield* TestClock.adjust("1 hour");
      assert.isUndefined(standing(yield* read()));
      assert.strictEqual(host.sent.filter((request) => request.url === url).length, 2);
    }).pipe(Effect.provide(host.layer));
  });
  it.effect(
    "says which checks the base requires while some run and others passed, asked once a head",
    () => {
      const run = (name: string, status: string, conclusion: string | null) => ({
        name,
        status,
        conclusion,
        details_url: null,
        html_url: null,
      });
      const runs = {
        body: JSON.stringify({
          check_runs: [run("build", "completed", "success"), run("e2e", "in_progress", null)],
        }),
      };
      const host = replay({
        ...lists(15001, OPEN_HEAD, "unused"),
        [`${API}/commits/${OPEN_HEAD}/check-runs?per_page=100`]: runs,
        "POST https://api.github.com/graphql#RequiredChecks": {
          body: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  commits: {
                    nodes: [
                      {
                        commit: {
                          oid: OPEN_HEAD,
                          statusCheckRollup: {
                            contexts: {
                              nodes: [
                                { name: "build", isRequired: true },
                                { name: "e2e", isRequired: false },
                              ],
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          }),
        },
      });
      return Effect.gen(function* () {
        const known: GitHub.RequiredChecks = new Map();
        const read = () =>
          GitHub.readPr(credential, { repo, number: 15001 }, new Map(), "sign-in", known);
        const asked = () => host.sent.filter((each) => each.url.endsWith("/graphql")).length;
        const first = yield* read();
        assert.deepStrictEqual(
          first.checks.map((check) => [check.name, check.required ?? false]),
          [
            ["build", true],
            ["e2e", false],
          ],
        );
        yield* read();
        assert.strictEqual(asked(), 1);
        // All finished: Watch weighs every check, and nothing is asked.
        runs.body = JSON.stringify({
          check_runs: [run("build", "completed", "success"), run("e2e", "completed", "success")],
        });
        const done = yield* read();
        assert.isTrue(done.checks.every((check) => check.required === undefined));
        assert.strictEqual(asked(), 1);
      }).pipe(Effect.provide(host.layer));
    },
  );

  it.effect("keeps failed check-run and commit-status names with their own links", () => {
    const host = replay({
      ...lists(15001, OPEN_HEAD, "unused"),
      [`${API}/commits/${OPEN_HEAD}/check-runs?per_page=100`]: {
        body: JSON.stringify({
          check_runs: [
            {
              name: "Unit suite",
              status: "completed",
              conclusion: "failure",
              details_url: "https://ci.example/unit",
              html_url: null,
            },
          ],
        }),
      },
      [`${API}/commits/${OPEN_HEAD}/status?per_page=100`]: {
        body: JSON.stringify({
          statuses: [
            {
              context: "Annotation-free QA gate",
              state: "failure",
              target_url: "https://ci.example/gate",
            },
          ],
        }),
      },
    });
    return Effect.gen(function* () {
      const status = yield* GitHub.readPr(credential, { repo, number: 15001 });
      assert.deepStrictEqual(
        status.checks.filter((check) => check.state === "failed"),
        [
          { name: "Unit suite", state: "failed", url: "https://ci.example/unit" },
          { name: "Annotation-free QA gate", state: "failed", url: "https://ci.example/gate" },
        ],
      );
    }).pipe(Effect.provide(host.layer));
  });

  it("tells a draft, a closed and a merged pull request apart", () => {
    assert.deepStrictEqual(
      [14927, 14997, 14998, 15001].map((n) => GitHub.stateOf(pullOf(n))),
      ["draft", "closed", "merged", "open"],
    );
    assert.deepStrictEqual(GitHub.mergeOf(pullOf(14927), "draft"), {
      can: false,
      why: "It is a draft",
    });
  });

  it("reads a check run's outcome", () => {
    assert.deepStrictEqual(
      [
        GitHub.runState("in_progress", null),
        GitHub.runState("completed", "success"),
        GitHub.runState("completed", "skipped"),
        GitHub.runState("completed", "failure"),
        GitHub.runState("completed", "timed_out"),
        GitHub.runState("completed", "stale"),
      ],
      ["pending", "passed", "passed", "failed", "failed", "unknown"],
    );
  });

  it.effect("opens a pull request as asked and reads back which it is", () => {
    const host = replay({ [`POST ${API}/pulls`]: { status: 201, file: "github/pull-15001.json" } });
    return Effect.gen(function* () {
      const ref = yield* GitHub.createPr(credential, repo, {
        title: "Apply issue triage labels directly",
        body: "Body",
        branch: "sam-example/direct-triage-labels",
        base: "trunk",
        draft: true,
      });
      assert.deepStrictEqual(ref, { repo, number: 15001 });
      assert.deepStrictEqual(host.sent[0]?.body, {
        title: "Apply issue triage labels directly",
        body: "Body",
        head: "sam-example/direct-triage-labels",
        base: "trunk",
        draft: true,
      });
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("finds the open pull request from a branch", () => {
    const host = replay({
      [`${API}/pulls?state=open&per_page=1&head=cli%3Asam-example%2Fdirect-triage-labels`]:
        "github/pulls-list.json",
    });
    return Effect.gen(function* () {
      const found = yield* GitHub.findOpen(credential, repo, "sam-example/direct-triage-labels");
      assert.deepStrictEqual(found, Option.some({ repo, number: 15001 }));
    }).pipe(Effect.provide(host.layer));
  });

  // GitHub's GraphQL answers can't be read without a token: these are built
  // from GitHub's published schema (`PullRequest.id`, `headRefOid`,
  // `isMergeQueueEnabled`, `mergeStateStatus`, `viewerMergeBodyText`).
  const actionState = (
    head: string,
    over: { readonly queue?: boolean; readonly state?: string; readonly body?: string } = {},
  ) => ({
    body: JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            id: "PR_node",
            headRefOid: head,
            baseRefName: "trunk",
            isMergeQueueEnabled: over.queue ?? false,
            mergeStateStatus: over.state ?? "CLEAN",
            baseRef: { compare: { behindBy: 0 } },
            ...(over.body === undefined ? {} : { viewerMergeBodyText: over.body }),
          },
        },
      },
    }),
  });
  const STATE = "POST https://api.github.com/graphql#PullRequestActionState";

  // Retargeted while the card waited, with the same head: nothing merges into
  // a base the card didn't show.
  it.effect("refuses a merge or an auto-merge whose base changed since its card", () =>
    Effect.gen(function* () {
      for (const auto of [false, true]) {
        const host = replay({
          [STATE]: actionState(OPEN_HEAD, { state: auto ? "BLOCKED" : "CLEAN" }),
          [`PUT ${API}/pulls/15001/merge`]: { body: "{}" },
          "POST https://api.github.com/graphql#EnablePullRequestAutoMerge": {
            body: '{"data":{"enablePullRequestAutoMerge":{"pullRequest":{"number":15001}}}}',
          },
        });
        const refused = yield* Effect.flip(
          GitHub.mergePr(
            credential,
            { repo, number: 15001 },
            {
              reviewed: OPEN_HEAD,
              base: "staging",
              queue: false,
              method: "merge",
              dropAgentCredits: false,
              auto,
            },
          ).pipe(Effect.provide(host.layer)),
        );
        assert.strictEqual((refused as HostRefused).status, 412);
        assert.lengthOf(host.sent, 1);
      }
    }),
  );

  it.effect("merges only the reviewed head, read in its own turn first", () => {
    const host = replay({
      [STATE]: actionState(OPEN_HEAD),
      [`PUT ${API}/pulls/15001/merge`]: { body: "{}" },
    });
    return Effect.gen(function* () {
      const done = yield* GitHub.mergePr(
        credential,
        { repo, number: 15001 },
        {
          reviewed: OPEN_HEAD,
          base: "trunk",
          queue: false,
          method: "squash",
          dropAgentCredits: false,
        },
      );
      assert.strictEqual(done, "merged");
      assert.deepStrictEqual(
        host.sent.map((each) => [
          each.method,
          each.body && "query" in (each.body as object) ? "state" : each.body,
        ]),
        [
          ["POST", "state"],
          ["PUT", { sha: OPEN_HEAD, merge_method: "squash" }],
        ],
      );
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("drops agents' credits from GitHub's own merge message", () => {
    const host = replay({
      [STATE]: actionState(OPEN_HEAD, {
        body: "* Add labels\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\nCo-authored-by: Ada <ada@example.com>",
      }),
      [`PUT ${API}/pulls/15001/merge`]: { body: "{}" },
    });
    return Effect.gen(function* () {
      yield* GitHub.mergePr(
        credential,
        { repo, number: 15001 },
        {
          reviewed: OPEN_HEAD,
          base: "trunk",
          queue: false,
          method: "squash",
          dropAgentCredits: true,
        },
      );
      const asked = host.sent[0]?.body as { query: string; variables: Record<string, unknown> };
      assert.include(asked.query, "viewerMergeBodyText");
      assert.strictEqual(asked.variables.method, "SQUASH");
      assert.deepStrictEqual(host.sent[1]?.body, {
        sha: OPEN_HEAD,
        merge_method: "squash",
        commit_message: "* Add labels\n\nCo-authored-by: Ada <ada@example.com>",
      });
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("refuses to merge when the head moved since the review, sending no merge", () => {
    const host = replay({ [STATE]: actionState("0".repeat(40)) });
    return Effect.gen(function* () {
      const failure = yield* Effect.flip(
        GitHub.mergePr(
          credential,
          { repo, number: 15001 },
          {
            reviewed: OPEN_HEAD,
            base: "trunk",
            queue: false,
            method: "merge",
            dropAgentCredits: true,
          },
        ),
      );
      assert.strictEqual(failure._tag, "HOST_REFUSED");
      assert.strictEqual(failure._tag === "HOST_REFUSED" && failure.status, 409);
      assert.deepStrictEqual(
        host.sent.map((each) => each.method),
        ["POST"],
      );
    }).pipe(Effect.provide(host.layer));
  });

  // A merge waits in GitHub's queue at the head reviewed. Only an explicit
  // auto-merge, armed at the head its card showed, lets GitHub merge commits
  // pushed after it; a head that moved before it is armed is refused.
  it.effect("only explicit auto-merge lets a waiting GitHub queue merge a later head", () => {
    const run = (state: string, auto = false, reviewed = OPEN_HEAD) => {
      const host = replay({
        [STATE]: actionState(OPEN_HEAD, {
          queue: true,
          state,
          body: "Body\n\nCo-Authored-By: Claude <noreply@anthropic.com>",
        }),
        "POST https://api.github.com/graphql#EnqueuePullRequest": {
          body: '{"data":{"enqueuePullRequest":{"mergeQueueEntry":{"id":"MQE_1"}}}}',
        },
        "POST https://api.github.com/graphql#EnablePullRequestAutoMerge": {
          body: '{"data":{"enablePullRequestAutoMerge":{"pullRequest":{"number":15001}}}}',
        },
      });
      return Effect.map(
        Effect.exit(
          GitHub.mergePr(
            credential,
            { repo, number: 15001 },
            {
              reviewed,
              base: "trunk",
              queue: true,
              method: "squash",
              dropAgentCredits: true,
              auto,
            },
          ),
        ),
        (exit) => ({
          exit,
          done: Exit.isSuccess(exit) ? exit.value : null,
          sent: host.sent,
        }),
      ).pipe(Effect.provide(host.layer));
    };
    return Effect.gen(function* () {
      for (const state of ["CLEAN", "BLOCKED"]) {
        const result = yield* run(state);
        assert.strictEqual(result.done, "queued");
        const enqueued = result.sent[1]?.body as {
          query: string;
          variables: { input: Record<string, unknown> };
        };
        assert.match(enqueued.query, /^mutation EnqueuePullRequest/);
        assert.deepStrictEqual(enqueued.variables.input, {
          pullRequestId: "PR_node",
          expectedHeadOid: OPEN_HEAD,
        });
        assert.isFalse(result.sent.some((each) => each.method === "PUT"));
      }
      // Only this request authorizes GitHub to pick up later pushes, armed at
      // the head the person saw.
      const waiting = yield* run("BLOCKED", true);
      assert.strictEqual(waiting.done, "auto");
      const armed = waiting.sent[1]?.body as {
        query: string;
        variables: { input: Record<string, unknown> };
      };
      assert.match(armed.query, /^mutation EnablePullRequestAutoMerge/);
      // The queue merges by its own method: none is sent.
      assert.deepStrictEqual(armed.variables.input, {
        pullRequestId: "PR_node",
        expectedHeadOid: OPEN_HEAD,
      });
      // A push since the card: nothing is armed or queued.
      const moved = yield* run("BLOCKED", true, ReadHead.make("0".repeat(40)));
      assert.isTrue(Exit.isFailure(moved.exit));
      assert.strictEqual(
        Exit.isFailure(moved.exit) ? (Cause.squash(moved.exit.cause) as HostRefused).status : 0,
        409,
      );
      assert.lengthOf(moved.sent, 1);
    });
  });

  it.effect(
    "arms auto-merge where checks are yet to pass, and merges at once where they did",
    () => {
      const run = (state: string) => {
        const host = replay({
          [STATE]: actionState(OPEN_HEAD, { state }),
          "POST https://api.github.com/graphql#EnablePullRequestAutoMerge": {
            body: '{"data":{"enablePullRequestAutoMerge":{"pullRequest":{"number":15001}}}}',
          },
          [`PUT ${API}/pulls/15001/merge`]: { body: "{}" },
        });
        return GitHub.mergePr(
          credential,
          { repo, number: 15001 },
          {
            reviewed: OPEN_HEAD,
            base: "trunk",
            queue: false,
            method: "merge",
            dropAgentCredits: false,
            auto: true,
          },
        ).pipe(Effect.provide(host.layer));
      };
      return Effect.gen(function* () {
        assert.strictEqual(yield* run("BLOCKED"), "auto");
        assert.strictEqual(yield* run("CLEAN"), "merged");
      });
    },
  );

  it.effect("updates the branch only at the reviewed head, and refuses one that moved", () => {
    const host = replay({
      [STATE]: {
        body: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                id: "PR_node",
                headRefOid: OPEN_HEAD,
                baseRefName: "trunk",
                isMergeQueueEnabled: false,
                mergeStateStatus: "BEHIND",
                baseRef: { compare: { behindBy: 2 } },
              },
            },
          },
        }),
      },
      "POST https://api.github.com/graphql#UpdatePullRequestBranch": {
        body: '{"data":{"updatePullRequestBranch":{"pullRequest":{"headRefOid":"x"}}}}',
      },
    });
    return Effect.gen(function* () {
      yield* GitHub.updateBranch(
        credential,
        { repo, number: 15001 },
        { reviewed: OPEN_HEAD, method: "rebase" },
      );
      const sent = host.sent[1]?.body as { variables: Record<string, unknown> };
      assert.deepStrictEqual(sent.variables, { id: "PR_node", head: OPEN_HEAD, method: "REBASE" });
      const moved = yield* Effect.flip(
        GitHub.updateBranch(
          credential,
          { repo, number: 15001 },
          { reviewed: ReadHead.make("0".repeat(40)), method: "merge" },
        ),
      );
      assert.strictEqual(moved._tag === "HOST_REFUSED" && moved.status, 409);
    }).pipe(Effect.provide(host.layer));
  });

  it.effect(
    "deletes a closed pull request's branch only at its last head, and never a default branch",
    () => {
      const branch = (state: string) => ({
        body: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                state,
                headRefName: "code/fix",
                baseRefName: "main",
                headRefOid: OPEN_HEAD,
                headRepository: { id: "R_head", nameWithOwner: "cli/cli" },
              },
            },
          },
        }),
      });
      const source = (target: string, defaultBranch = "main") => ({
        body: JSON.stringify({
          data: {
            node: {
              __typename: "Repository",
              defaultBranchRef: { name: defaultBranch },
              ref: { target: { oid: target } },
            },
          },
        }),
      });
      const run = (
        answers: Parameters<typeof replay>[0],
        reviewed = OPEN_HEAD,
        shown: { readonly branch: string; readonly repository: string } | null = {
          branch: "code/fix",
          repository: "cli/cli",
        },
      ) => {
        const host = replay({
          ...answers,
          "POST https://api.github.com/graphql#DeletePullRequestBranch": {
            body: '{"data":{"updateRefs":{"clientMutationId":null}}}',
          },
        });
        return Effect.map(
          Effect.exit(
            GitHub.deleteBranch(credential, { repo, number: 15001 }, reviewed, shown).pipe(
              Effect.provide(host.layer),
            ),
          ),
          (exit) => ({
            exit,
            deleted: host.sent.some((each) =>
              ((each.body as { query?: string } | undefined)?.query ?? "").startsWith(
                "mutation DeletePullRequestBranch",
              ),
            ),
          }),
        );
      };
      const BRANCH = "POST https://api.github.com/graphql#PullRequestBranchToDelete";
      const SOURCE = "POST https://api.github.com/graphql#PullRequestSourceBranch";
      return Effect.gen(function* () {
        const done = yield* run({ [BRANCH]: branch("MERGED"), [SOURCE]: source(OPEN_HEAD) });
        assert.strictEqual(done.exit._tag, "Success");
        assert.isTrue(done.deleted);
        for (const refused of [
          yield* run({ [BRANCH]: branch("OPEN"), [SOURCE]: source(OPEN_HEAD) }),
          yield* run({ [BRANCH]: branch("CLOSED"), [SOURCE]: source("0".repeat(40)) }),
          yield* run({ [BRANCH]: branch("CLOSED"), [SOURCE]: source(OPEN_HEAD, "code/fix") }),
          yield* run(
            { [BRANCH]: branch("CLOSED"), [SOURCE]: source(OPEN_HEAD) },
            ReadHead.make("1".repeat(40)),
          ),
          // Another branch, or another repository, than its card named.
          yield* run({ [BRANCH]: branch("CLOSED"), [SOURCE]: source(OPEN_HEAD) }, OPEN_HEAD, {
            branch: "code/other",
            repository: "cli/cli",
          }),
          yield* run({ [BRANCH]: branch("CLOSED"), [SOURCE]: source(OPEN_HEAD) }, OPEN_HEAD, {
            branch: "code/fix",
            repository: "someone/cli",
          }),
        ]) {
          assert.strictEqual(refused.exit._tag, "Failure");
          assert.isFalse(refused.deleted);
        }
      });
    },
  );
});

describe("GitHub's failures", () => {
  const read = (answer: Parameters<typeof replay>[0][string]) => {
    const host = replay({ [`${API}/pulls/99999999`]: answer });
    return Effect.flip(GitHub.readPr(credential, { repo, number: 99999999 })).pipe(
      Effect.map((failure) => ({ failure, sent: host.sent })),
      Effect.provide(host.layer),
    );
  };

  it.effect("a pull request it doesn't have is not found", () =>
    Effect.gen(function* () {
      const { failure } = yield* read({ status: 404, file: "github/pull-missing.json" });
      assert.strictEqual(failure._tag, "NOT_ON_HOST");
    }),
  );

  // Status and headers as GitHub documents its limits; nothing here was recorded.
  it.effect("a refused sign-in is signed out", () =>
    Effect.gen(function* () {
      const { failure } = yield* read({ status: 401, body: '{"message":"Bad credentials"}' });
      assert.strictEqual(failure._tag, "SIGNED_OUT");
    }),
  );

  it.effect("a spent limit waits until the reset GitHub names", () =>
    Effect.gen(function* () {
      const { failure } = yield* read({
        status: 403,
        headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "4102444800" },
        body: '{"message":"API rate limit exceeded"}',
      });
      assert.deepStrictEqual(failure._tag === "RATE_LIMITED" && failure.retryAt, 4102444800_000);
    }),
  );

  it.effect("a secondary limit is a limit though GitHub says it only in words", () =>
    Effect.gen(function* () {
      const { failure } = yield* read({
        status: 403,
        body: '{"message":"You have exceeded a secondary rate limit."}',
      });
      assert.strictEqual(failure._tag, "RATE_LIMITED");
    }),
  );

  it.effect(
    "a permission refusal names GitHub's accepted permission sets without guessing from its sentence",
    () =>
      Effect.gen(function* () {
        const { failure } = yield* read({
          status: 403,
          headers: {
            "x-accepted-github-permissions":
              "pull_requests=read,contents=read;issues=read,contents=read",
          },
          file: "github/permissions-refused-documented.json",
        });
        assert.strictEqual(failure._tag, "HOST_REFUSED");
        assert.include(failure.message, "lacks a permission this needs");
        assert.strictEqual(
          failure.guidance,
          "It needs Pull requests: Read-only and Contents: Read-only or Issues: Read-only and Contents: Read-only.",
        );
      }),
  );

  it.effect(
    "a 403 whose headers name no permission is the host's refusal in its own words, not a permission",
    () =>
      Effect.gen(function* () {
        // Single sign-on not authorized: GitHub answers 403 with no permission header.
        const said =
          "Resource protected by organization SAML enforcement. You must grant your Personal Access token access to this organization.";
        const { failure } = yield* read({ status: 403, body: JSON.stringify({ message: said }) });
        assert.strictEqual(failure._tag, "HOST_REFUSED");
        assert.strictEqual(failure.message, `GitHub refused it. GitHub: “${said}”`);
        assert.isUndefined(failure.guidance);
      }),
  );

  it.effect("a refusal says the host's reason without the token", () =>
    Effect.gen(function* () {
      const { failure } = yield* read({
        status: 422,
        body: `{"message":"Token ${TOKEN} can't do that"}`,
      });
      assert.isTrue(
        failure._tag === "HOST_REFUSED" &&
          !failure.said.includes(TOKEN) &&
          failure.said.includes("can't do that"),
      );
    }),
  );

  it.effect("a redirect is refused, never followed", () =>
    Effect.gen(function* () {
      const { failure, sent } = yield* read({
        status: 301,
        headers: { location: "https://example.com/x" },
      });
      assert.strictEqual(failure._tag, "HOST_REFUSED");
      assert.strictEqual(sent.length, 1);
    }),
  );

  it.effect(
    "a next page outside GitHub's API is never asked, so the token never goes there",
    () => {
      const host = replay({
        [`${API}/pulls/15001`]: "github/pull-15001.json",
        [`${API}/commits/${OPEN_HEAD}/check-runs?per_page=100`]: {
          file: "github/checkruns-15001.json",
          headers: { link: '<https://api.example.com/next>; rel="next"' },
        },
      });
      return Effect.gen(function* () {
        const failure = yield* Effect.flip(GitHub.readPr(credential, { repo, number: 15001 }));
        assert.strictEqual(failure._tag, "HOST_UNREACHABLE");
        assert.isFalse(host.sent.some((each) => each.url.includes("example.com")));
      }).pipe(Effect.provide(host.layer));
    },
  );

  it.effect("an answer past its size limit is refused as it arrives", () =>
    Effect.gen(function* () {
      // A pull request Code would read, but for a description past the limit.
      const pull = {
        ...JSON.parse(fixture("github/pull-15001.json")),
        body: "x".repeat(9 * 1024 * 1024),
      };
      const host = replay({ [`${API}/pulls/15001`]: { body: JSON.stringify(pull) } });
      const failure = yield* Effect.flip(
        GitHub.readPr(credential, { repo, number: 15001 }).pipe(Effect.provide(host.layer)),
      );
      assert.strictEqual(failure._tag, "HOST_UNREACHABLE");
    }),
  );

  it.effect("an answer in a shape Code doesn't read fails as unreadable", () =>
    Effect.gen(function* () {
      const { failure } = yield* read({
        body: JSON.stringify({
          ...JSON.parse(fixture("github/pull-15001.json")),
          number: "twelve",
        }),
      });
      assert.strictEqual(failure._tag, "HOST_ANSWER_UNREADABLE");
    }),
  );
});

describe("A GitHub pull request's detail and activity", () => {
  const GRAPHQL = "POST https://api.github.com/graphql";
  // What the viewer may do, as GitHub's GraphQL answers `ViewerPermissions`
  // (hand-built from its schema: it can't be read without a token).
  const standing = (over: Record<string, unknown> = {}) => {
    const answer = JSON.parse(fixture("github/viewer-permissions-hand-built.json"));
    Object.assign(answer.data.repository, over);
    return { body: JSON.stringify(answer) };
  };

  it.effect("reads reviewers, labels, mergeability and what the viewer may do", () => {
    const host = replay({
      [`${API}/pulls/14373`]: "github/pull-14373.json",
      [`${API}/pulls/14373/reviews?per_page=100`]: { body: "[]" },
      [`${GRAPHQL}#ViewerPermissions`]: standing(),
    });
    return Effect.gen(function* () {
      const detail = yield* GitHub.detailOf(credential, { repo, number: 14373 });
      assert.strictEqual(detail.state, "open");
      assert.strictEqual(detail.headBranch, "patch-1");
      assert.deepStrictEqual(detail.labels[0], {
        name: "external",
        color: "2700AF",
        description: "pull request originating outside of the CLI core team",
      });
      assert.deepStrictEqual(
        detail.reviewers.map((each) => [each.account.name, each.requested, each.verdict]),
        [
          ["casey-example", true, null],
          ["jordan-example", true, null],
        ],
      );
      assert.strictEqual(detail.mergeability, "mergeable");
      assert.deepStrictEqual(detail.viewer.mergeMethods, {
        merge: true,
        squash: true,
        rebase: false,
      });
      // The author of it, with write access: merges, but its verdicts are comments alone.
      assert.includeMembers([...detail.viewer.permissions.actions], ["merge", "ready", "close"]);
      assert.deepStrictEqual(detail.viewer.permissions.verdicts, ["comment"]);
      assert.strictEqual(detail.capabilities.review.rangeComment, true);
      // T3's GraphQL operation, by its name.
      const asked = host.sent.find((each) => each.url.endsWith("/graphql"));
      const body = asked?.body as { query?: string } | undefined;
      assert.match(body?.query ?? "", /^query ViewerPermissions/);
    }).pipe(Effect.provide(host.layer));
  });

  it.effect(
    "grants a reader of the repository no merge, and a stranger's verdicts all three",
    () => {
      const host = replay({
        [`${GRAPHQL}#ViewerPermissions`]: standing({
          viewerPermission: "READ",
          pullRequest: {
            title: "A title",
            state: "OPEN",
            isDraft: false,
            headRefOid: OPEN_HEAD,
            headRefName: "code/fix",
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
        }),
      });
      return Effect.gen(function* () {
        const { permissions } = (yield* GitHub.standingReadOf(credential, { repo, number: 14373 }))
          .standing;
        assert.deepStrictEqual(permissions.actions, []);
        assert.deepStrictEqual(permissions.verdicts, ["comment", "approve", "request-changes"]);
        assert.isFalse(permissions.requestReviewers);
      }).pipe(Effect.provide(host.layer));
    },
  );

  it.effect(
    "offers update-branch where GitHub says the viewer can update an open one's branch",
    () => {
      const pullRequest = (state: string) => ({
        title: "A title",
        state,
        isDraft: false,
        headRefOid: OPEN_HEAD,
        headRefName: "code/fix",
        baseRefName: "trunk",
        viewerCanUpdate: true,
        viewerDidAuthor: false,
        viewerCanUpdateBranch: true,
        headRepository: { viewerPermission: "WRITE", nameWithOwner: "cli/cli" },
        isCrossRepository: false,
        maintainerCanModify: false,
        isMergeQueueEnabled: false,
        headRepositoryOwner: { __typename: "Organization" },
        headRef: { id: "REF_1" },
      });
      return Effect.gen(function* () {
        for (const [state, offered] of [
          ["OPEN", true],
          ["CLOSED", false],
        ] as const) {
          const host = replay({
            [`${GRAPHQL}#ViewerPermissions`]: standing({ pullRequest: pullRequest(state) }),
          });
          const { permissions } = (yield* GitHub.standingReadOf(credential, {
            repo,
            number: 14373,
          }).pipe(Effect.provide(host.layer))).standing;
          assert.strictEqual(permissions.actions.includes("update-branch"), offered, state);
          assert.deepStrictEqual(
            permissions.updateMethods,
            offered ? ["merge", "rebase"] : undefined,
          );
        }
      });
    },
  );

  it.effect("is limited, not refused, when GraphQL answers that it limited Code", () => {
    const host = replay({
      [`${GRAPHQL}#ViewerPermissions`]: {
        headers: { "x-ratelimit-reset": "900" },
        body: JSON.stringify({ errors: [{ type: "RATE_LIMITED", message: "rate limited" }] }),
      },
    });
    return Effect.gen(function* () {
      const failed = yield* Effect.flip(GitHub.standingReadOf(credential, { repo, number: 14373 }));
      assert.deepInclude(failed, { _tag: "RATE_LIMITED", retryAt: 900_000 });
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("reads comments, verdicts on their head, review threads and commits", () => {
    const host = replay({
      [`${API}/issues/15001/comments?per_page=100`]: "github/issuecomments-15001.json",
      [`${API}/pulls/15001/reviews?per_page=100`]: "github/reviews-15001-verdicts.json",
      [`${API}/pulls/15001/commits?per_page=100`]: "github/commits-15001.json",
      [`${GRAPHQL}#ReviewThreads`]: "github/review-threads-15001-hand-built.json",
    });
    return Effect.gen(function* () {
      const activity = yield* GitHub.activityWith(
        credential,
        { repo, number: 15001 },
        Effect.succeed(ME),
      );
      assert.deepStrictEqual(
        activity.comments.map((each) => [each.kind, each.author?.name, each.verdict]),
        [
          // sam-example's two reviews say nothing and decide nothing: they only carry line comments.
          ["review", "copilot-pull-request-reviewer[bot]", "commented"],
          ["review", "jordan-example", "approved"],
        ],
      );
      // A verdict keeps the head it was given on, so one before a push reads as earlier.
      assert.strictEqual(
        activity.comments.at(-1)?.commit,
        "ebec795004b5c21bff38ab524e971f4022bd618c",
      );
      assert.deepStrictEqual(
        activity.threads.map((each) => [each.path, each.line, each.resolved, each.outdated]),
        [
          [".github/workflows/issue-triage.md", 111, true, false],
          [".github/scripts/issue-triage-report.cjs", null, false, true],
        ],
      );
      assert.deepStrictEqual(
        activity.threads[0]?.comments.map((each) => each.author?.name),
        ["Copilot", "sam-example"],
      );
      assert.deepStrictEqual(
        activity.commits.map((each) => [each.oid.slice(0, 7), each.headline]),
        [
          ["7c98193", "Apply issue triage labels directly"],
          ["ebec795", "Merge trunk and fix triage review findings"],
        ],
      );
      assert.isFalse(activity.threadsTruncated);
    }).pipe(Effect.provide(host.layer));
  });
});
