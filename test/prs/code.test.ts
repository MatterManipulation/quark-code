// The PR tab's Code and the review through both doors: the window's diff
// pages and viewed marks on the lane, and the review, the reply and the
// viewed ticks, each bound to the pull request shown, checked against what
// the host can and the viewer may, read now; an agent's approval and its
// viewed marks only on the person's card.
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { prService } from "../../src/prs/service.ts";
import { prToolsService } from "../../src/prs/tools-service.ts";
import { failureOf, fixture } from "../domain/testing.ts";
import { API, PR_HEAD, prAnswers } from "../git/git-testing.ts";
import { threadOf } from "../threads-testing.ts";
import { readUntil, withPr } from "./prs-testing.ts";

const GRAPHQL = "POST https://api.github.com/graphql";
const DIFF = [
  "diff --git a/.github/workflows/issue-triage.md b/.github/workflows/issue-triage.md",
  "index 1111111..2222222 100644",
  "--- a/.github/workflows/issue-triage.md",
  "+++ b/.github/workflows/issue-triage.md",
  "@@ -110,3 +110,3 @@",
  " keep",
  "-  spaced",
  "+    spaced",
  " end",
  "diff --git a/src/a.ts b/src/a.ts",
  "new file mode 100644",
  "index 0000000..3333333",
  "--- /dev/null",
  "+++ b/src/a.ts",
  "@@ -0,0 +1,2 @@",
  "+export const a = 1;",
  "+export const b = 2;",
  "",
].join("\n");

/** The viewer's standing: `over` on its pull request. */
const standing = (over: Record<string, unknown> = {}) => {
  const answer = JSON.parse(fixture("github/viewer-permissions-hand-built.json"));
  Object.assign(answer.data.repository.pullRequest, over);
  return { body: JSON.stringify(answer) };
};

const answersOf = () => ({
  ...prAnswers(),
  [`${API}/pulls/15001/commits?per_page=100`]: "github/commits-15001.json",
  [`${GRAPHQL}#ReviewThreads`]: "github/review-threads-15001-hand-built.json",
  [`${GRAPHQL}#PullRequestFileStats`]: {
    body: JSON.stringify({
      data: {
        repository: {
          pullRequest: { files: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } },
        },
      },
    }),
  },
  [`${API}/pulls/15001 application/vnd.github.diff`]: { body: DIFF },
  [`${GRAPHQL}#PullRequestFilesViewed`]: {
    body: JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            files: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ path: "src/a.ts", viewerViewedState: "VIEWED" }],
            },
          },
        },
      },
    }),
  },
  [`${GRAPHQL}#PullRequestId`]: {
    body: JSON.stringify({ data: { repository: { pullRequest: { id: "PR_1" } } } }),
  },
  [`${GRAPHQL}#SetFilesViewed`]: { body: JSON.stringify({ data: {} }) },
  [`POST ${API}/pulls/15001/reviews`]: { body: JSON.stringify({ id: 81, node_id: "PRR_81" }) },
  [`${API}/pulls/15001/reviews/81/comments?per_page=100`]: {
    body: JSON.stringify([{ node_id: "PRRC_81", path: "src/a.ts", line: null, position: 1 }]),
  },
  [`${GRAPHQL}#ReplyToThread`]: {
    body: JSON.stringify({
      data: { addPullRequestReviewThreadReply: { comment: { id: "PRRC_reply" } } },
    }),
  },
});

describe("The Code tab's reads", () => {
  it.effect("reads a page of the diff on the lane, its whitespace hidden when asked", () =>
    Effect.gen(function* () {
      const { quark, at } = yield* withPr(answersOf());
      yield* readUntil(quark, (state) => state === "open");
      const input = { ...at, head: PR_HEAD, commit: null, cursor: null } as const;
      const shown = yield* Effect.scoped(
        Effect.gen(function* () {
          const page = yield* quark.follow(prService.diff, { ...input, whitespace: "shown" });
          return yield* page.until((part) => part.value !== null);
        }),
      );
      assert.deepStrictEqual(
        shown.value?.files.map((file) => [file.path, file.additions, file.deletions]),
        [
          [".github/workflows/issue-triage.md", 1, 1],
          ["src/a.ts", 2, 0],
        ],
      );
      assert.isNull(shown.value?.next);
      const hidden = yield* Effect.scoped(
        Effect.gen(function* () {
          const page = yield* quark.follow(prService.diff, { ...input, whitespace: "hidden" });
          return yield* page.until((part) => part.value !== null);
        }),
      );
      assert.deepStrictEqual(hidden.value?.files[0]?.lines, { kind: "whitespace" });
      assert.strictEqual(hidden.value?.files[1]?.additions, 2);
    }),
  );

  it.effect("reads the viewer's marks, and a tick writes GitHub's own marks in one request", () =>
    Effect.gen(function* () {
      const { quark, at, sent } = yield* withPr(answersOf());
      yield* readUntil(quark, (state) => state === "open");
      const marks = yield* Effect.scoped(
        Effect.gen(function* () {
          const viewed = yield* quark.follow(prService.viewed, at);
          return yield* viewed.until((part) => part.value !== null);
        }),
      );
      assert.deepStrictEqual(marks.value?.files, [{ path: "src/a.ts", state: "viewed" }]);
      yield* quark.call(prService.markViewed, {
        ...at,
        files: [
          { path: "src/a.ts", viewed: false },
          { path: ".github/workflows/issue-triage.md", viewed: true, revision: "2222222" },
        ],
      });
      const write = sent.find((each) =>
        String((each.body as { query?: string })?.query).startsWith("mutation SetFilesViewed"),
      );
      assert.deepStrictEqual((write?.body as { variables: unknown } | undefined)?.variables, {
        pr: "PR_1",
        p0: "src/a.ts",
        p1: ".github/workflows/issue-triage.md",
      });
    }),
  );
});

describe("A review from the window", () => {
  it.effect("goes as one request on the head shown, its line comments with it", () =>
    Effect.gen(function* () {
      const answers = {
        ...answersOf(),
        [`${GRAPHQL}#ViewerPermissions`]: standing({ viewerDidAuthor: false }),
      };
      const { quark, at, sent } = yield* withPr(answers);
      yield* readUntil(quark, (state) => state === "open");
      yield* quark.call(prService.review, {
        ...at,
        head: PR_HEAD,
        verdict: "approve",
        body: "",
        comments: [{ path: "src/a.ts", position: { _tag: "added", newLine: 2 }, body: "Nice." }],
      });
      const review = sent.find((each) => each.url === `${API}/pulls/15001/reviews`);
      assert.deepStrictEqual(review?.body, {
        event: "APPROVE",
        body: "",
        commit_id: PR_HEAD,
        comments: [{ path: "src/a.ts", line: 2, side: "RIGHT", body: "Nice." }],
      });
    }),
  );

  it.effect("is refused once the pull request was pushed to past the head shown", () =>
    Effect.gen(function* () {
      const { quark, at, sent } = yield* withPr(answersOf());
      yield* readUntil(quark, (state) => state === "open");
      const moved = yield* Effect.exit(
        quark.call(prService.review, {
          ...at,
          head: "0".repeat(40),
          verdict: "comment",
          body: "Hi",
          comments: [],
        }),
      );
      assert.strictEqual(failureOf(moved)?._tag, "PR_HEAD_MOVED");
      assert.isFalse(sent.some((each) => each.url.endsWith("/reviews") && each.method === "POST"));
    }),
  );

  it.effect("is refused before the host for an author's approval or an empty one", () =>
    Effect.gen(function* () {
      const { quark, at, sent } = yield* withPr(answersOf());
      yield* readUntil(quark, (state) => state === "open");
      const base = { ...at, head: PR_HEAD, comments: [] };
      const author = yield* Effect.exit(
        quark.call(prService.review, { ...base, verdict: "approve", body: "" }),
      );
      assert.strictEqual(failureOf(author)?._tag, "PR_VERDICT_NOT_ALLOWED");
      const empty = yield* Effect.exit(
        quark.call(prService.review, { ...base, verdict: "comment", body: "  " }),
      );
      assert.strictEqual(failureOf(empty)?._tag, "PR_REVIEW_EMPTY");
      assert.isFalse(sent.some((each) => each.url.endsWith("/reviews") && each.method === "POST"));
    }),
  );

  it.effect("replies only in a thread of the pull request shown", () =>
    Effect.gen(function* () {
      const { quark, at, sent } = yield* withPr(answersOf());
      yield* readUntil(quark, (state) => state === "open");
      const unknown = yield* Effect.exit(
        quark.call(prService.reply, { ...at, conversationId: "PRRT_other", body: "Hi" }),
      );
      assert.strictEqual(failureOf(unknown)?._tag, "PR_COMMENT_NOT_FOUND");
      assert.isFalse(
        sent.some((each) =>
          String((each.body as { query?: string })?.query).includes("ReplyToThread"),
        ),
      );
      const id = yield* quark.call(prService.reply, {
        ...at,
        conversationId: "PRRT_hand_built_1",
        body: "Done.",
      });
      assert.strictEqual(id, "PRRC_reply");
    }),
  );
});

describe("An agent's review", () => {
  it.effect("reads the diff as untrusted patches with each line's numbers", () =>
    Effect.gen(function* () {
      const { quark, at } = yield* withPr(answersOf());
      yield* readUntil(quark, (state) => state === "open");
      const own = quark.ownAgent((yield* threadOf(quark, at.threadId)).agentKey);
      const answer = yield* own.call(prToolsService.readPullRequestDiff, at);
      assert.strictEqual(answer.head, PR_HEAD);
      assert.isNull(answer.next);
      const [first, second] = answer.untrusted.files;
      assert.strictEqual(
        first?.patch,
        "@@ -110,3 +110,3 @@\n110\t110\t keep\n111\t\t-  spaced\n\t111\t+    spaced\n112\t112\t end",
      );
      assert.strictEqual(first?.viewed, false);
      assert.strictEqual(second?.viewed, true);
      assert.match(answer.nextStep, /review_pull_request/);
    }),
  );

  it.effect("is refused an approval it may not give before any card asks the person", () =>
    Effect.gen(function* () {
      const { quark, at, sent } = yield* withPr(answersOf());
      yield* readUntil(quark, (state) => state === "open");
      yield* quark.permit("pull-requests", true);
      const own = quark.ownAgent((yield* threadOf(quark, at.threadId)).agentKey);
      const asked = quark.asked.length;
      const author = yield* Effect.exit(
        own.call(prToolsService.reviewPullRequest, {
          ...at,
          head: PR_HEAD,
          verdict: "approve",
        }),
      );
      assert.strictEqual(failureOf(author)?._tag, "PR_VERDICT_NOT_ALLOWED");
      assert.strictEqual(quark.asked.length, asked);
      assert.isFalse(sent.some((each) => each.url.endsWith("/reviews") && each.method === "POST"));
    }),
  );

  it.effect("approves only on the person's yes, and refuses lines that aren't on the diff", () =>
    Effect.gen(function* () {
      const answers = {
        ...answersOf(),
        [`${GRAPHQL}#ViewerPermissions`]: standing({ viewerDidAuthor: false }),
      };
      const { quark, at, sent } = yield* withPr(answers);
      yield* readUntil(quark, (state) => state === "open");
      yield* quark.permit("pull-requests", true);
      const own = quark.ownAgent((yield* threadOf(quark, at.threadId)).agentKey);
      const off = yield* Effect.exit(
        own.call(prToolsService.commentOnPullRequestLines, {
          ...at,
          head: PR_HEAD,
          comments: [{ path: "src/a.ts", line: 9, body: "Here?" }],
        }),
      );
      assert.strictEqual(failureOf(off)?._tag, "PR_LINE_NOT_IN_DIFF");
      const moved = yield* Effect.exit(
        own.call(prToolsService.reviewPullRequest, {
          ...at,
          head: "0".repeat(40),
          verdict: "approve",
        }),
      );
      assert.strictEqual(failureOf(moved)?._tag, "PR_HEAD_MOVED");
      const asked = quark.asked.length;
      const posted = yield* own.call(prToolsService.reviewPullRequest, {
        ...at,
        head: PR_HEAD,
        verdict: "approve",
        summary: "Ready.",
        comments: [{ path: "src/a.ts", line: 1, body: "Good name." }],
      });
      // The review and its comments by id, and what acts on them.
      assert.strictEqual(posted.review, "PRR_81");
      assert.deepStrictEqual(posted.untrusted.comments, [
        { id: "PRRC_81", path: "src/a.ts", line: 1 },
      ]);
      assert.match(posted.nextStep, /comment_on_pull_request with edit/);
      const [card] = quark.asked.slice(asked).map((each) => each.input);
      assert.strictEqual(card?.title, "Approve #15001 as yours?");
      assert.strictEqual(card?.confirmLabel, "Approve");
      assert.includeDeepMembers(card?.rows ?? [], [
        { label: "Line comments", value: "1 comment on 1 file" },
      ]);
      assert.lengthOf(
        sent.filter((each) => each.url.endsWith("/reviews") && each.method === "POST"),
        1,
      );
    }),
  );

  it.effect("marks files viewed only on the person's yes, and only files of the diff", () =>
    Effect.gen(function* () {
      const { quark, at, sent } = yield* withPr(answersOf());
      yield* readUntil(quark, (state) => state === "open");
      yield* quark.permit("pull-requests", true);
      const own = quark.ownAgent((yield* threadOf(quark, at.threadId)).agentKey);
      const missing = yield* Effect.exit(
        own.call(prToolsService.markPullRequestFilesViewed, {
          ...at,
          head: PR_HEAD,
          files: ["README.md"],
          viewed: true,
        }),
      );
      assert.strictEqual(failureOf(missing)?._tag, "PR_FILE_NOT_IN_DIFF");
      const asked = quark.asked.length;
      yield* own.call(prToolsService.markPullRequestFilesViewed, {
        ...at,
        head: PR_HEAD,
        files: ["src/a.ts"],
        viewed: true,
      });
      const [card] = quark.asked.slice(asked).map((each) => each.input);
      assert.strictEqual(card?.title, "Mark 1 file viewed as yours?");
      assert.isTrue(
        sent.some((each) =>
          String((each.body as { query?: string })?.query).startsWith("mutation SetFilesViewed"),
        ),
      );
    }),
  );
});

describe("A review the host took", () => {
  it.effect(
    "answers taken though the action went off after, its ids read apart from the write",
    () =>
      Effect.gen(function* () {
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const answers = {
          ...answersOf(),
          [`${GRAPHQL}#ViewerPermissions`]: standing({ viewerDidAuthor: false }),
          [`POST ${API}/pulls/15001/reviews`]: {
            body: JSON.stringify({ id: 81, node_id: "PRR_81" }),
            wait: Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release)),
          },
        };
        const { quark, at } = yield* withPr(answers);
        yield* readUntil(quark, (state) => state === "open");
        yield* quark.permit("pull-requests", true);
        const own = quark.ownAgent((yield* threadOf(quark, at.threadId)).agentKey);
        const reviewing = yield* Effect.forkScoped(
          own.call(prToolsService.commentOnPullRequestLines, {
            ...at,
            head: PR_HEAD,
            comments: [{ path: "src/a.ts", line: 1, body: "Good name." }],
          }),
        );
        yield* Deferred.await(reached);
        // The person turns the action off while GitHub takes the review.
        yield* quark.permit("pull-requests", false);
        yield* Deferred.succeed(release, undefined);
        const posted = yield* Fiber.join(reviewing);
        assert.strictEqual(posted.review, "PRR_81");
        assert.deepStrictEqual(posted.untrusted.comments, [
          { id: "PRRC_81", path: "src/a.ts", line: 1 },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect("stays posted when its comments' ids can't be read", () =>
    Effect.gen(function* () {
      const answers = {
        ...answersOf(),
        [`${API}/pulls/15001/reviews/81/comments?per_page=100`]: { status: 502, body: "{}" },
      };
      const { quark, at } = yield* withPr(answers);
      yield* readUntil(quark, (state) => state === "open");
      yield* quark.permit("pull-requests", true);
      const own = quark.ownAgent((yield* threadOf(quark, at.threadId)).agentKey);
      const posted = yield* own.call(prToolsService.commentOnPullRequestLines, {
        ...at,
        head: PR_HEAD,
        comments: [{ path: "src/a.ts", line: 1, body: "x" }],
      });
      assert.strictEqual(posted.review, "PRR_81");
      assert.isNull(posted.untrusted.comments);
      assert.match(posted.nextStep, /read_pull_request_activity/);
    }),
  );
});
