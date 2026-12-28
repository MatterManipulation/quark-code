import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import type { Credential } from "../../../src/domain/hosts/api.ts";
import * as Bitbucket from "../../../src/domain/hosts/bitbucket.ts";
import type { HostRefused } from "../../../src/domain/hosts/failures.ts";
import { ReadHead } from "../../../src/domain/prs/model.ts";
import { fixture, replay } from "../testing.ts";

const credential: Credential = {
  host: "bitbucket.org",
  authorization: Redacted.make("Basic dGVzdA=="),
  secrets: [Redacted.make("dGVzdA==")],
};
const extensions = {
  host: "bitbucket.org",
  owner: "atlassian",
  name: "atlassian-clientside-extensions",
} as const;
const aui = { host: "bitbucket.org", owner: "atlassian", name: "aui" } as const;
/** The account the recorded answers are read as: none of their authors. */
const ME = { id: "{00000000-0000-0000-0000-000000000000}", name: "Reader" };
const API = "https://api.bitbucket.org/2.0/repositories";
const MERGED = `${API}/atlassian/atlassian-clientside-extensions/pullrequests/1115`;
const OPEN = `${API}/atlassian/aui/pullrequests/5486`;

// Hand-built membership responses, documented beside the recorded fixtures.
const memberships = Object.fromEntries(
  (
    JSON.parse(fixture("bitbucket/memberships-hand-built.json")) as { user: { uuid: string } }[]
  ).map((each) => [
    `https://api.bitbucket.org/2.0/workspaces/atlassian/members/${encodeURIComponent(each.user.uuid)}`,
    { body: JSON.stringify(each) },
  ]),
);

const pullOf = (file: string) =>
  Schema.decodeUnknownSync(Bitbucket.Pull)(JSON.parse(fixture(`bitbucket/${file}`)));

describe("Bitbucket's pull requests", () => {
  it.effect(
    "says of a failing check what its status describes, and no more: there are no annotations",
    () => {
      // The recorded status, failed: as Bitbucket answers it for a build that broke.
      const recorded = JSON.parse(fixture("bitbucket/statuses-1115.json")) as {
        values: { state: string }[];
      };
      const failed = {
        ...recorded,
        values: recorded.values.map((each) => ({ ...each, state: "FAILED" })),
      };
      const host = replay({ [`${MERGED}/statuses?pagelen=100`]: { body: JSON.stringify(failed) } });
      return Effect.gen(function* () {
        const reports = yield* Bitbucket.checkReports(credential, {
          repo: extensions,
          number: 1115,
        });
        assert.deepStrictEqual(reports, [
          {
            name: "Atlassian Client-side Extensions - Create release branch (CREATERELEASEBRANCH)",
            title: null,
            summary: "No tests found",
            annotations: [],
            annotationsTotal: 0,
          },
        ]);
      }).pipe(Effect.provide(host.layer));
    },
  );

  it.effect("reads a merged pull request whole, following comments to their last page", () => {
    const host = replay({
      ...memberships,
      [MERGED]: "bitbucket/pull-1115.json",
      [`${MERGED}/statuses?pagelen=100`]: "bitbucket/statuses-1115.json",
      [`${MERGED}/comments?pagelen=100`]: "bitbucket/comments-1115-p1.json",
      [`${MERGED}/comments?pagelen=3&page=2`]: "bitbucket/comments-1115-p2.json",
      [`${MERGED}/comments?pagelen=3&page=3`]: "bitbucket/comments-1115-p3.json",
      [`${MERGED}/tasks?pagelen=100`]: "bitbucket/tasks-1115.json",
    });
    return Effect.gen(function* () {
      const status = yield* Bitbucket.readPr(credential, { repo: extensions, number: 1115 });
      assert.strictEqual(status.state, "merged");
      assert.strictEqual(status.head, "8cd033ff559e");
      assert.strictEqual(status.base, "master");
      assert.deepStrictEqual(
        status.checks.map((check) => check.state),
        ["passed"],
      );
      assert.strictEqual(status.review, "approved");
      assert.strictEqual(status.comments.length, 7);
      const inline = status.comments.find((each) => each.path !== null);
      assert.deepStrictEqual([inline?.path, inline?.line], ["renovate.json", 3]);
      assert.isTrue(status.comments.every((each) => each.author.id.startsWith("{")));
      assert.strictEqual(status.unresolved, 0);
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("counts an open pull request's unresolved tasks", () => {
    const host = replay({
      ...memberships,
      [OPEN]: "bitbucket/pull-5486.json",
      [`${OPEN}/statuses?pagelen=100`]: "bitbucket/statuses-5486.json",
      [`${OPEN}/comments?pagelen=100`]: "bitbucket/comments-5486.json",
      [`${OPEN}/tasks?pagelen=100`]: "bitbucket/tasks-5486.json",
      [`${OPEN}/mergeability/checks`]: "bitbucket/mergeability-5512.json",
    });
    return Effect.gen(function* () {
      const status = yield* Bitbucket.readPr(credential, { repo: aui, number: 5486 });
      assert.strictEqual(status.state, "open");
      assert.deepStrictEqual(status.checks, []);
      assert.strictEqual(status.unresolved, 5);
      assert.strictEqual(status.review, "none");
      assert.deepStrictEqual(status.merge, { can: null });
      assert.deepStrictEqual(
        status.comments.map((each) => each.author.name),
        ["dc-core-bot", "dc-core-bot", "dc-core-bot"],
      );
    }).pipe(Effect.provide(host.layer));
  });

  it("tells a draft and a declined pull request apart", () => {
    assert.deepStrictEqual(
      ["pull-5520.json", "pull-669.json", "pull-1115.json", "pull-5486.json"].map((file) =>
        Bitbucket.stateOf(pullOf(file)),
      ),
      ["draft", "closed", "merged", "open"],
    );
  });

  it.effect("a pull request it doesn't have is not found", () => {
    const host = replay({
      [`${MERGED.replace("1115", "99999999")}`]: {
        status: 404,
        file: "bitbucket/pull-missing.txt",
      },
    });
    return Effect.gen(function* () {
      const failure = yield* Effect.flip(
        Bitbucket.readPr(credential, { repo: extensions, number: 99999999 }),
      );
      assert.strictEqual(failure._tag, "NOT_ON_HOST");
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("opens a pull request that keeps its branch", () => {
    const host = replay({
      [`POST ${API}/atlassian/aui/pullrequests`]: { status: 201, file: "bitbucket/pull-5520.json" },
    });
    return Effect.gen(function* () {
      const ref = yield* Bitbucket.createPr(credential, aui, {
        title: "Fix the stale AUI 9.3 iconfont lockfile",
        body: "Why",
        branch: "issue/release/9.3.x/NONE-iconfont-lockfile",
        base: "release/9.3.x",
        draft: true,
      });
      assert.deepStrictEqual(ref, { repo: aui, number: 5520 });
      assert.deepStrictEqual(host.sent[0]?.body, {
        title: "Fix the stale AUI 9.3 iconfont lockfile",
        description: "Why",
        source: { branch: { name: "issue/release/9.3.x/NONE-iconfont-lockfile" } },
        destination: { branch: { name: "release/9.3.x" } },
        draft: true,
        close_source_branch: false,
      });
    }).pipe(Effect.provide(host.layer));
  });

  it.effect(
    "keeps member and non-member comments visible, reading each membership once an hour",
    () => {
      const comments = JSON.parse(fixture("bitbucket/comments-5486.json"));
      const member = comments.values[0].user;
      comments.values.push({
        ...comments.values[0],
        id: 999,
        user: { uuid: "{outsider}", display_name: "outsider" },
      });
      const outsiderUrl =
        "https://api.bitbucket.org/2.0/workspaces/atlassian/members/%7Boutsider%7D";
      const host = replay({
        ...memberships,
        [OPEN]: "bitbucket/pull-5486.json",
        [`${OPEN}/statuses?pagelen=100`]: "bitbucket/statuses-5486.json",
        [`${OPEN}/comments?pagelen=100`]: { body: JSON.stringify(comments) },
        [`${OPEN}/tasks?pagelen=100`]: "bitbucket/tasks-5486.json",
        [`${OPEN}/mergeability/checks`]: "bitbucket/mergeability-5512.json",
        [outsiderUrl]: { status: 404, body: "{}" },
      });
      return Effect.gen(function* () {
        const cache: Bitbucket.Memberships = new Map();
        const reads = () => host.sent.filter((each) => each.url.includes("/members/")).length;
        for (let i = 0; i < 3; i++) {
          if (i === 2) {
            assert.strictEqual(reads(), 2);
            yield* TestClock.adjust(Bitbucket.MEMBERSHIP_MS);
          }
          const status = yield* Bitbucket.readPr(credential, { repo: aui, number: 5486 }, cache);
          assert.strictEqual(
            status.comments.find((each) => each.author.id === member.uuid)?.standing,
            "member",
          );
          assert.isUndefined(
            status.comments.find((each) => each.author.id === "{outsider}")?.standing,
          );
          assert.strictEqual(status.comments.length, 4);
        }
        assert.strictEqual(reads(), 4);
      }).pipe(Effect.provide(host.layer));
    },
  );

  it.effect(
    "finds an open pull request by its branch from a list answer, which carries no participants",
    () => {
      // Bitbucket's list answer, recorded: its items leave out what `fields=`
      // doesn't ask for, `participants` and `reviewers` among them.
      const listed = JSON.parse(fixture("bitbucket/pulls-by-branch.json")) as {
        values: Record<string, unknown>[];
      };
      assert.notProperty(listed.values[0], "participants");
      assert.isTrue(Schema.is(Bitbucket.Pull)(listed.values[0]) === false);
      const branch = "issue/renovate-master-yargs-18.n";
      const query = encodeURIComponent(`source.branch.name="${branch}" AND state="OPEN"`);
      const host = replay({
        [`${API}/atlassian/aui/pullrequests?pagelen=1&q=${query}`]:
          "bitbucket/pulls-by-branch.json",
      });
      return Effect.gen(function* () {
        const found = yield* Bitbucket.findOpen(credential, aui, branch);
        assert.deepStrictEqual(found, Option.some({ repo: aui, number: 5512 }));
      }).pipe(Effect.provide(host.layer));
    },
  );
});

describe("A Bitbucket pull request's detail and activity", () => {
  const PULL = `${API}/atlassian/aui/pullrequests/5512`;
  const PERMISSION = `https://api.bitbucket.org/2.0/user/workspaces/atlassian/permissions/repositories?q=${encodeURIComponent('repository.full_name="atlassian/aui"')}`;

  it.effect("reads reviewers, mergeability and what a reader of the repository may do", () => {
    const host = replay({
      [PULL]: "bitbucket/pull-5512.json",
      [`${PULL}/mergeability/checks`]: "bitbucket/mergeability-5512.json",
      // Where the pull request's own diffstat redirects, which Code doesn't follow.
      [`${API}/atlassian/aui/diffstat/0d2876c12425..62a30f5236e2?pagelen=50`]:
        "bitbucket/diffstat-5512.json",
      // Built from Bitbucket's documented example: this account may read it.
      [PERMISSION]: "bitbucket/permissions-hand-built.json",
    });
    return Effect.gen(function* () {
      const detail = yield* Bitbucket.detailOf(credential, { repo: aui, number: 5512 });
      assert.strictEqual(detail.state, "open");
      // Its lines and files are its diffstat's, as T3 reads them.
      assert.deepStrictEqual(
        [detail.additions, detail.deletions, detail.changedFiles],
        [37, 15, 3],
      );
      assert.strictEqual(detail.mergeability, "mergeable");
      assert.deepStrictEqual(
        detail.reviewers.map((each) => [each.account.name, each.requested, each.verdict]),
        [
          ["Sam Example", true, null],
          ["Jordan Example", true, null],
          ["Casey", true, null],
          ["Robin Example", true, null],
        ],
      );
      assert.deepStrictEqual(detail.labels, []);
      // A reader may still decline: Bitbucket lets an author decline their own.
      assert.deepStrictEqual(detail.viewer.permissions.actions, ["close"]);
      assert.deepStrictEqual(detail.capabilities.actions, ["merge", "close"]);
    }).pipe(Effect.provide(host.layer));
  });

  it.effect(
    "says a pull request conflicts when Git's check does, in its status and its detail",
    () => {
      const pull = "bitbucket/pull-5512.json";
      const empty = { body: '{"values":[]}' };
      const conflicting = (reason: string) =>
        Effect.gen(function* () {
          const at = { repo: aui, number: 5512 };
          const status = yield* Bitbucket.readPr(credential, at, new Map(), "", {
            standing: false,
          });
          const detail = yield* Bitbucket.detailOf(credential, at);
          return [status.conflicting ?? false, detail.mergeability];
        }).pipe(
          Effect.provide(
            replay({
              [PULL]: pull,
              [`${PULL}/statuses?pagelen=100`]: empty,
              [`${PULL}/comments?pagelen=100`]: empty,
              [`${PULL}/tasks?pagelen=100`]: empty,
              [`${PULL}/mergeability/checks`]: {
                body: JSON.stringify({ values: [{ type: "git_mergeability_check", reason }] }),
              },
              [`${API}/atlassian/aui/diffstat/0d2876c12425..62a30f5236e2?pagelen=50`]: empty,
              [PERMISSION]: "bitbucket/permissions-hand-built.json",
            }).layer,
          ),
        );
      return Effect.gen(function* () {
        assert.deepStrictEqual(yield* conflicting("conflicts"), [true, "conflicting"]);
        assert.deepStrictEqual(yield* conflicting("merge_impossible"), [true, "conflicting"]);
        assert.deepStrictEqual(yield* conflicting("clean"), [false, "mergeable"]);
      });
    },
  );

  it.effect("dates a merge and a decline when Bitbucket says, else at its last change", () => {
    const pull = JSON.parse(fixture("bitbucket/pull-5512.json"));
    const settled = (state: string, more: Record<string, unknown> = {}) =>
      replay({
        [PULL]: { body: JSON.stringify({ ...pull, state, ...more }) },
        [`${PULL}/mergeability/checks`]: "bitbucket/mergeability-5512.json",
        [`${API}/atlassian/aui/diffstat/0d2876c12425..62a30f5236e2?pagelen=50`]:
          "bitbucket/diffstat-5512.json",
        [PERMISSION]: "bitbucket/permissions-hand-built.json",
      });
    const read = (state: string, more?: Record<string, unknown>) =>
      Bitbucket.detailOf(credential, { repo: aui, number: 5512 }).pipe(
        Effect.map((detail) => [detail.state, detail.mergedAt, detail.closedAt]),
        Effect.provide(settled(state, more).layer),
      );
    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* read("MERGED"), ["merged", pull.updated_on, pull.updated_on]);
      assert.deepStrictEqual(yield* read("DECLINED", { closed_on: "2026-11-18T00:00:00Z" }), [
        "closed",
        null,
        "2026-11-18T00:00:00Z",
      ]);
      assert.deepStrictEqual(yield* read("OPEN"), ["open", null, null]);
    });
  });

  it.effect("lets writes enforce access where the permission read is refused", () => {
    const host = replay({ [PERMISSION]: { status: 403, body: "{}" } });
    return Effect.gen(function* () {
      const { permissions } = yield* Bitbucket.standingOf(credential, { repo: aui, number: 5512 });
      assert.deepStrictEqual(permissions.actions, ["merge", "close"]);
    }).pipe(Effect.provide(host.layer));
  });

  it.effect(
    "assembles review threads from replies on every page, and reads votes as verdicts",
    () => {
      const host = replay({
        [MERGED]: "bitbucket/pull-1115.json",
        [`${MERGED}/comments?pagelen=100`]: "bitbucket/comments-1115-p1.json",
        [`${MERGED}/comments?pagelen=3&page=2`]: "bitbucket/comments-1115-p2.json",
        [`${MERGED}/comments?pagelen=3&page=3`]: "bitbucket/comments-1115-p3.json",
        [`${MERGED}/commits?pagelen=50`]: { body: '{"values":[]}' },
      });
      return Effect.gen(function* () {
        const activity = yield* Bitbucket.activityWith(
          credential,
          { repo: extensions, number: 1115 },
          Effect.succeed(ME),
        );
        assert.deepStrictEqual(
          activity.threads.map((each) => [each.id, each.path, each.line, each.comments.length]),
          [["2012338318", "renovate.json", 3, 4]],
        );
        assert.deepStrictEqual(
          activity.comments.map((each) => [each.kind, each.author?.name, each.verdict]),
          [
            ["review", "Jordan Example", "approved"],
            ["issue-comment", "Code Reviewer", null],
            ["review", "Sam Example", "approved"],
            ["issue-comment", "Robin Example", null],
            ["issue-comment", "Robin Example", null],
          ],
        );
      }).pipe(Effect.provide(host.layer));
    },
  );

  it.effect("reads its commits oldest first", () => {
    const host = replay({
      [PULL]: "bitbucket/pull-5512.json",
      [`${PULL}/comments?pagelen=100`]: "bitbucket/comments-5512.json",
      [`${PULL}/commits?pagelen=50`]: "bitbucket/commits-5512.json",
    });
    return Effect.gen(function* () {
      const activity = yield* Bitbucket.activityWith(
        credential,
        { repo: aui, number: 5512 },
        Effect.succeed(ME),
      );
      assert.deepStrictEqual(
        activity.commits.map((each) => each.oid.slice(0, 7)),
        ["504c83f", "6d48696", "0d2876c"],
      );
      // Deleted comments are gone; the one left is the bot's.
      assert.deepStrictEqual(
        activity.comments.map((each) => each.author?.name),
        ["atlassian-renovate-bot", "dc-core-bot"],
      );
    }).pipe(Effect.provide(host.layer));
  });
});

describe("A Bitbucket merge and decline", () => {
  const pull = JSON.parse(fixture("bitbucket/pull-5486.json"));
  const head = ReadHead.make(pull.source.commit.hash as string);
  const commits = (messages: readonly string[]) => ({
    body: JSON.stringify({
      values: messages.map((message, at) => ({
        hash: `c${at}`,
        message,
        date: "2026-11-10T00:00:00+00:00",
        author: { raw: "Ada <ada@example.com>" },
      })),
    }),
  });

  // Retargeted while the card waited, with the same head: nothing merges into
  // a base the card didn't show.
  it.effect("refuses a merge whose base changed since its card, merging nothing", () => {
    const host = replay({
      [OPEN]: { body: JSON.stringify(pull) },
      [`POST ${OPEN}/merge`]: { body: "{}" },
    });
    return Effect.gen(function* () {
      const refused = yield* Effect.flip(
        Bitbucket.mergePr(
          credential,
          { repo: aui, number: 5486 },
          {
            reviewed: head,
            base: "staging",
            queue: false,
            method: "merge",
            dropAgentCredits: false,
          },
        ),
      );
      assert.strictEqual((refused as HostRefused).status, 412);
      assert.deepStrictEqual(
        host.sent.map((each) => [each.method, each.url]),
        [["GET", OPEN]],
      );
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("reads the head just before merging, and merges by its own name for the method", () => {
    const host = replay({
      [OPEN]: { body: JSON.stringify(pull) },
      [`POST ${OPEN}/merge`]: { body: "{}" },
    });
    return Effect.gen(function* () {
      const done = yield* Bitbucket.mergePr(
        credential,
        { repo: aui, number: 5486 },
        {
          reviewed: head,
          base: pull.destination.branch.name,
          queue: false,
          method: "rebase",
          dropAgentCredits: true,
        },
      );
      assert.strictEqual(done, "merged");
      assert.deepStrictEqual(
        host.sent.map((each) => [each.method, each.url]),
        [
          ["GET", OPEN],
          ["POST", `${OPEN}/merge`],
        ],
      );
      // A fast-forward keeps each commit as it is: no message to clean.
      assert.deepStrictEqual(host.sent[1]?.body, { merge_strategy: "rebase_fast_forward" });
    }).pipe(Effect.provide(host.layer));
  });

  it.effect("refuses a head pushed to since, sending no merge", () => {
    const host = replay({
      [OPEN]: {
        body: JSON.stringify({
          ...pull,
          source: { ...pull.source, commit: { hash: "f".repeat(12) } },
        }),
      },
    });
    return Effect.gen(function* () {
      const failure = yield* Effect.flip(
        Bitbucket.mergePr(
          credential,
          { repo: aui, number: 5486 },
          {
            reviewed: head,
            base: pull.destination.branch.name,
            queue: false,
            method: "merge",
            dropAgentCredits: false,
          },
        ),
      );
      assert.strictEqual(failure._tag === "HOST_REFUSED" && failure.status, 409);
      assert.isFalse(host.sent.some((each) => each.url.endsWith("/merge")));
    }).pipe(Effect.provide(host.layer));
  });

  it.effect(
    "writes Bitbucket's own message without agents' credits, only where there were some",
    () => {
      const run = (messages: readonly string[]) => {
        const host = replay({
          [OPEN]: { body: JSON.stringify(pull) },
          [`${OPEN}/commits?pagelen=50`]: commits(messages),
          [`POST ${OPEN}/merge`]: { body: "{}" },
        });
        return Effect.map(
          Bitbucket.mergePr(
            credential,
            { repo: aui, number: 5486 },
            {
              reviewed: head,
              base: pull.destination.branch.name,
              queue: false,
              method: "squash",
              dropAgentCredits: true,
            },
          ).pipe(Effect.provide(host.layer)),
          () => ({
            ...(host.sent.at(-1)?.body as { merge_strategy: string; message?: string }),
            order: host.sent.map((each) => `${each.method} ${each.url}`),
          }),
        );
      };
      return Effect.gen(function* () {
        const credited = yield* run([
          "Second\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>",
          "First",
        ]);
        assert.strictEqual(credited.merge_strategy, "squash");
        // The message is built first; the head is read last, right before the merge.
        assert.deepStrictEqual(credited.order, [
          `GET ${OPEN}`,
          `GET ${OPEN}/commits?pagelen=50`,
          `GET ${OPEN}`,
          `POST ${OPEN}/merge`,
        ]);
        assert.include(credited.message ?? "", `(pull request #5486)`);
        assert.include(credited.message ?? "", "* First");
        assert.notInclude(credited.message ?? "", "noreply@anthropic.com");
        // Oldest first, as Bitbucket lists the newest first.
        assert.isBelow(
          (credited.message ?? "").indexOf("* First"),
          (credited.message ?? "").indexOf("* Second"),
        );
        const plain = yield* run(["Only a person wrote this"]);
        assert.isUndefined(plain.message);
      });
    },
  );

  it.effect("declines it for a close", () => {
    const host = replay({ [`POST ${OPEN}/decline`]: { body: "{}" } });
    return Effect.gen(function* () {
      yield* Bitbucket.decline(credential, { repo: aui, number: 5486 });
      assert.deepStrictEqual(
        host.sent.map((each) => [each.method, each.url]),
        [["POST", `${OPEN}/decline`]],
      );
    }).pipe(Effect.provide(host.layer));
  });
});
