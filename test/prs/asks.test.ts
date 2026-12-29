// Each pull request act has one approval owner. A tool that declares `asks`
// shows the person its own card on every call, and the agent's mode asks
// nothing more of it: declined, nothing reaches the host; confirmed, what
// the card showed is sent, on that one card. A tool without `asks` follows
// the mode and never shows a card. No input shape fits both kinds. Code's
// other tools that declare `asks` each show their card too, and do nothing
// on a no.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { gitService } from "../../src/git/service.ts";
import { gitToolsService } from "../../src/git/tools-service.ts";
import definition from "../../src/index.ts";
import { threadListService } from "../../src/list/service.ts";
import { CARD_COMMENTS, CARD_TEXT, prToolsService } from "../../src/prs/tools-service.ts";
import { connectionsService, repositoriesService } from "../../src/repositories/service.ts";
import { reviewAgentService, reviewService } from "../../src/review/service.ts";
import { newMembershipId } from "../../src/stored/ids.ts";
import { threadsService } from "../../src/threads/service.ts";
import { failureOf, fixture, type Sent, write } from "../domain/testing.ts";
import { API, PR_HEAD } from "../git/git-testing.ts";
import { connected } from "../harness.ts";
import {
  cloned,
  folderOf,
  originRepo,
  settledWorktrees,
  startedThread,
  threadOf,
  withRepository,
} from "../threads-testing.ts";
import {
  anothers,
  type Code,
  closedWithBranch,
  forkRunWaiting,
  fromOwnFork,
  GRAPHQL,
  HEAD_BRANCH,
  type Own,
  SHORT,
  said,
  started,
  startedChanging,
  TITLE,
  waitingOnChecks,
  writes,
} from "./asks-testing.ts";
import { KEY } from "./prs-testing.ts";

/** One valid input shape of a tool, and how to tell its write. */
interface Shape {
  readonly name: string;
  /** The tool, by its member's name. */
  readonly tool: string;
  readonly asks: true | undefined;
  /** The host's answers where this shape needs others. */
  readonly answers?: Record<string, unknown>;
  /** The pull request's state once read, open unless said. */
  readonly state?: string;
  /** The allowed action it needs, pull requests' unless said. */
  readonly permission?: "pull-requests" | "git";
  readonly call: (own: Own, at: Code["at"]) => Effect.Effect<unknown, unknown>;
  readonly sends: (each: Sent) => boolean;
  /** Its card whole, given when the lane read the pull request (epoch ms). */
  readonly card?: (readAt: number) => unknown;
}

const reviews = (each: Sent) => each.method === "POST" && each.url.endsWith("/pulls/15001/reviews");

/** Every valid input shape of the pull request tools whose owner is the person's card. */
const CARDED: readonly Shape[] = [
  {
    name: "approve",
    card: () => ({
      title: "Approve #15001 as yours?",
      summary: TITLE,
      rows: [
        {
          label: "Head",
          value: SHORT,
        },
      ],
      confirmLabel: "Approve",
    }),
    tool: "reviewPullRequest",
    asks: prToolsService.reviewPullRequest.spec.tool?.asks,
    answers: anothers(),
    call: (own, at) =>
      own.call(prToolsService.reviewPullRequest, { ...at, head: PR_HEAD, verdict: "approve" }),
    sends: reviews,
  },
  {
    name: "request changes with line comments",
    card: () => ({
      title: "Request changes on #15001 as yours?",
      summary: TITLE,
      rows: [
        {
          label: "Head",
          value: SHORT,
        },
        {
          label: "Summary",
          value: "Two things.",
        },
        {
          label: "Line comments",
          value: "1 comment on 1 file",
        },
      ],
      details: {
        label: "What is posted",
        items: [
          {
            title: "Summary",
            body: "Two things.",
          },
          {
            title: "src/a.ts, new line 1",
            body: "Name it.",
          },
        ],
      },
      confirmLabel: "Request changes",
    }),
    tool: "reviewPullRequest",
    asks: prToolsService.reviewPullRequest.spec.tool?.asks,
    answers: anothers(),
    call: (own, at) =>
      own.call(prToolsService.reviewPullRequest, {
        ...at,
        head: PR_HEAD,
        verdict: "request-changes",
        summary: "Two things.",
        comments: [{ path: "src/a.ts", line: 1, body: "Name it." }],
      }),
    sends: reviews,
  },
  {
    name: "let maintainers push",
    card: () => ({
      title: "Let maintainers push to #15001's branch?",
      summary:
        "Maintainers can push to this branch. If your fork has workflows, this can also give access to its secrets.",
      rows: [
        {
          label: "Pull request",
          value: `#15001 ${TITLE}`,
        },
        {
          label: "Fork",
          value: "sam/app",
        },
        {
          label: "Maintainer edits",
          value: "Allowed",
          warn: true,
        },
      ],
      confirmLabel: "Allow edits",
    }),
    tool: "setPullRequestMaintainerEdits",
    asks: prToolsService.setPullRequestMaintainerEdits.spec.tool?.asks,
    answers: fromOwnFork(false),
    call: (own, at) =>
      own.call(prToolsService.setPullRequestMaintainerEdits, { ...at, allowed: true }),
    sends: (each) => each.method === "PATCH" && said(each) === '{"maintainer_can_modify":true}',
  },
  {
    name: "stop maintainers pushing",
    card: () => ({
      title: "Stop maintainers pushing to #15001's branch?",
      rows: [
        {
          label: "Pull request",
          value: `#15001 ${TITLE}`,
        },
        {
          label: "Fork",
          value: "sam/app",
        },
        {
          label: "Maintainer edits",
          value: "Not allowed",
          warn: false,
        },
      ],
      confirmLabel: "Stop edits",
    }),
    tool: "setPullRequestMaintainerEdits",
    asks: prToolsService.setPullRequestMaintainerEdits.spec.tool?.asks,
    answers: fromOwnFork(true),
    call: (own, at) =>
      own.call(prToolsService.setPullRequestMaintainerEdits, { ...at, allowed: false }),
    sends: (each) => each.method === "PATCH" && said(each) === '{"maintainer_can_modify":false}',
  },
  {
    name: "turn auto-merge on",
    card: () => ({
      title: "Merge #15001 on its own once it may?",
      summary: `${TITLE} → trunk. GitHub merges it once checks and reviews pass, including commits pushed after auto-merge is turned on.`,
      rows: [
        {
          label: "Commit",
          value: SHORT,
        },
        {
          label: "Method",
          value: "Merge",
        },
      ],
      confirmLabel: "Turn on auto-merge",
      danger: true,
    }),
    tool: "enablePullRequestAutoMerge",
    asks: prToolsService.enablePullRequestAutoMerge.spec.tool?.asks,
    answers: waitingOnChecks(),
    call: (own, at) =>
      own.call(prToolsService.enablePullRequestAutoMerge, { ...at, head: PR_HEAD }),
    // Bound to the head the card showed: GitHub refuses it after a push.
    sends: (each) =>
      said(each).includes("EnablePullRequestAutoMerge") && said(each).includes(PR_HEAD),
  },
  {
    name: "turn auto-merge on, named by its short head",
    card: () => ({
      title: "Merge #15001 on its own once it may?",
      summary: `${TITLE} → trunk. GitHub merges it once checks and reviews pass, including commits pushed after auto-merge is turned on.`,
      rows: [
        {
          label: "Commit",
          value: SHORT,
        },
        {
          label: "Method",
          value: "Merge",
        },
      ],
      confirmLabel: "Turn on auto-merge",
      danger: true,
    }),
    tool: "enablePullRequestAutoMerge",
    asks: prToolsService.enablePullRequestAutoMerge.spec.tool?.asks,
    answers: waitingOnChecks(),
    call: (own, at) =>
      own.call(prToolsService.enablePullRequestAutoMerge, { ...at, head: PR_HEAD.slice(0, 7) }),
    // The whole head the card showed goes, never the agent's prefix of it.
    sends: (each) =>
      said(each).includes("EnablePullRequestAutoMerge") && said(each).includes(PR_HEAD),
  },
  {
    name: "mark files viewed",
    card: () => ({
      title: "Mark 1 file viewed as yours?",
      summary: `#15001 ${TITLE}`,
      rows: [
        {
          label: "Files",
          value: "src/a.ts",
        },
        {
          label: "Head",
          value: SHORT,
        },
      ],
      confirmLabel: "Mark viewed",
    }),
    tool: "markPullRequestFilesViewed",
    asks: prToolsService.markPullRequestFilesViewed.spec.tool?.asks,
    call: (own, at) =>
      own.call(prToolsService.markPullRequestFilesViewed, {
        ...at,
        head: PR_HEAD,
        files: ["src/a.ts"],
        viewed: true,
      }),
    sends: (each) => said(each).includes("SetFilesViewed"),
  },
  {
    name: "mark files not viewed",
    card: () => ({
      title: "Mark 1 file not viewed?",
      summary: `#15001 ${TITLE}`,
      rows: [
        {
          label: "Files",
          value: "src/a.ts",
        },
        {
          label: "Head",
          value: SHORT,
        },
      ],
      confirmLabel: "Mark not viewed",
    }),
    tool: "markPullRequestFilesViewed",
    asks: prToolsService.markPullRequestFilesViewed.spec.tool?.asks,
    call: (own, at) =>
      own.call(prToolsService.markPullRequestFilesViewed, {
        ...at,
        head: PR_HEAD,
        files: ["src/a.ts"],
        viewed: false,
      }),
    sends: (each) => said(each).includes("SetFilesViewed"),
  },
  {
    name: "delete a closed pull request's branch",
    card: () => ({
      title: `Delete branch ${HEAD_BRANCH}?`,
      summary: `This deletes ${HEAD_BRANCH} from acme/app. Local branches and worktrees are not changed.`,
      rows: [
        {
          label: "Pull request",
          value: `#15001 ${TITLE}`,
        },
        {
          label: "Commit",
          value: SHORT,
        },
      ],
      confirmLabel: "Delete branch",
      danger: true,
    }),
    tool: "deletePullRequestBranch",
    asks: prToolsService.deletePullRequestBranch.spec.tool?.asks,
    answers: closedWithBranch(),
    state: "closed",
    call: (own, at) => own.call(prToolsService.deletePullRequestBranch, { ...at, head: PR_HEAD }),
    sends: (each) => said(each).includes("DeletePullRequestBranch"),
  },
  {
    name: "approve a fork's workflows",
    card: () => ({
      title: "Let #15001's workflows run?",
      summary:
        "1 workflow run from its fork waits for a maintainer. They run the fork's code in this repository's Actions.",
      rows: [
        {
          label: "Pull request",
          value: `#15001 ${TITLE}`,
        },
        {
          label: "Fork",
          value: "kim/app",
        },
        {
          label: "Commit",
          value: SHORT,
        },
        {
          label: "Runs",
          value: "CI #12",
        },
      ],
      confirmLabel: "Approve",
      danger: true,
    }),
    tool: "approvePullRequestWorkflows",
    asks: prToolsService.approvePullRequestWorkflows.spec.tool?.asks,
    answers: forkRunWaiting(),
    call: (own, at) =>
      own.call(prToolsService.approvePullRequestWorkflows, { ...at, head: PR_HEAD }),
    sends: (each) => each.method === "POST" && each.url.endsWith("/actions/runs/7/approve"),
  },
  {
    name: "merge",
    card: (readAt) => ({
      title: "Merge pull request #15001?",
      summary: `${TITLE} → trunk · 1 commit. As its host said at ${new Date(readAt).toLocaleTimeString()}.`,
      rows: [
        {
          label: "Pull request",
          value: "https://github.com/acme/app/pull/15001",
        },
        {
          label: "Commit",
          value: SHORT,
        },
        {
          label: "Method",
          value: "Merge commit",
        },
        {
          label: "Checks",
          value: "Checks passed",
        },
        {
          label: "Review",
          value: "Waiting for review",
        },
      ],
      details: {
        label: "Every check",
        items: [
          {
            title: "24 checks",
            body: "check-requirements / close-unmet-requirements: passed\nclose-from-default-branch: passed\nclose-unmet-requirements: passed\ncheck-requirements / check-requirements: passed\nready-for-review: passed\nlabel-external: passed\nclose-no-help-wanted: passed\nCodeQL: passed\ncopilot-pull-request-reviewer: passed\ncheck-requirements / close-unmet-requirements: passed\nclose-no-help-wanted: passed\ncheck-requirements / check-requirements: passed\nclose-from-default-branch / close-from-default-branch: passed\nready-for-review: passed\nclose-unmet-requirements: passed\nlabel-external / label_issues: passed\nintegration-tests (windows-latest): passed\nbuild (ubuntu-latest): passed\nintegration-tests (ubuntu-latest): passed\nbuild (macos-latest): passed\nbuild (windows-latest): passed\nintegration-tests (macos-latest): passed\nCodeQL-Build (go, manual, ./.github/codeql/codeql-config.yml): passed\nCodeQL-Build (actions, none, security-and-quality): passed",
          },
        ],
      },
      confirmLabel: "Merge",
      danger: true,
    }),
    tool: "mergePullRequest",
    asks: gitToolsService.mergePullRequest.spec.tool?.asks,
    answers: { [`PUT ${API}/pulls/15001/merge`]: { body: "{}" } },
    permission: "git",
    call: (own, at) =>
      own.call(gitToolsService.mergePullRequest, { ...at, head: PR_HEAD, method: "merge" }),
    sends: (each) => each.method === "PUT" && each.url.endsWith("/pulls/15001/merge"),
  },
  {
    name: "merge, named by its short head",
    card: (readAt) => ({
      title: "Merge pull request #15001?",
      summary: `${TITLE} → trunk · 1 commit. As its host said at ${new Date(readAt).toLocaleTimeString()}.`,
      rows: [
        {
          label: "Pull request",
          value: "https://github.com/acme/app/pull/15001",
        },
        {
          label: "Commit",
          value: SHORT,
        },
        {
          label: "Method",
          value: "Merge commit",
        },
        {
          label: "Checks",
          value: "Checks passed",
        },
        {
          label: "Review",
          value: "Waiting for review",
        },
      ],
      details: {
        label: "Every check",
        items: [
          {
            title: "24 checks",
            body: "check-requirements / close-unmet-requirements: passed\nclose-from-default-branch: passed\nclose-unmet-requirements: passed\ncheck-requirements / check-requirements: passed\nready-for-review: passed\nlabel-external: passed\nclose-no-help-wanted: passed\nCodeQL: passed\ncopilot-pull-request-reviewer: passed\ncheck-requirements / close-unmet-requirements: passed\nclose-no-help-wanted: passed\ncheck-requirements / check-requirements: passed\nclose-from-default-branch / close-from-default-branch: passed\nready-for-review: passed\nclose-unmet-requirements: passed\nlabel-external / label_issues: passed\nintegration-tests (windows-latest): passed\nbuild (ubuntu-latest): passed\nintegration-tests (ubuntu-latest): passed\nbuild (macos-latest): passed\nbuild (windows-latest): passed\nintegration-tests (macos-latest): passed\nCodeQL-Build (go, manual, ./.github/codeql/codeql-config.yml): passed\nCodeQL-Build (actions, none, security-and-quality): passed",
          },
        ],
      },
      confirmLabel: "Merge",
      danger: true,
    }),
    tool: "mergePullRequest",
    asks: gitToolsService.mergePullRequest.spec.tool?.asks,
    answers: { [`PUT ${API}/pulls/15001/merge`]: { body: "{}" } },
    permission: "git",
    call: (own, at) =>
      own.call(gitToolsService.mergePullRequest, {
        ...at,
        head: PR_HEAD.slice(0, 7),
        method: "merge",
      }),
    // The whole head the card showed goes, never the agent's prefix of it.
    sends: (each) =>
      each.method === "PUT" &&
      each.url.endsWith("/pulls/15001/merge") &&
      (each.body as { sha?: unknown } | null)?.sha === PR_HEAD,
  },
];

/** Every valid input shape of the pull request tools split from those, whose owner is the mode. */
const MODED: readonly Shape[] = [
  {
    name: "edit a title",
    tool: "editPullRequest",
    asks: prToolsService.editPullRequest.spec.tool?.asks,
    call: (own, at) => own.call(prToolsService.editPullRequest, { ...at, title: "Dark mode" }),
    sends: (each) => each.method === "PATCH" && said(each) === '{"title":"Dark mode"}',
  },
  {
    name: "edit a description",
    tool: "editPullRequest",
    asks: prToolsService.editPullRequest.spec.tool?.asks,
    call: (own, at) =>
      own.call(prToolsService.editPullRequest, { ...at, body: "Adds a dark theme." }),
    sends: (each) => each.method === "PATCH" && said(each) === '{"body":"Adds a dark theme."}',
  },
  {
    name: "edit a title and description",
    tool: "editPullRequest",
    asks: prToolsService.editPullRequest.spec.tool?.asks,
    call: (own, at) =>
      own.call(prToolsService.editPullRequest, { ...at, title: "Dark mode", body: "Adds it." }),
    sends: (each) =>
      each.method === "PATCH" && said(each) === '{"title":"Dark mode","body":"Adds it."}',
  },
  {
    name: "comment on lines",
    tool: "commentOnPullRequestLines",
    asks: prToolsService.commentOnPullRequestLines.spec.tool?.asks,
    call: (own, at) =>
      own.call(prToolsService.commentOnPullRequestLines, {
        ...at,
        head: PR_HEAD,
        summary: "One question.",
        comments: [{ path: "src/a.ts", line: 1, body: "Why a?" }],
      }),
    sends: reviews,
  },
  {
    name: "turn auto-merge off",
    tool: "setPullRequestState",
    asks: prToolsService.setPullRequestState.spec.tool?.asks,
    call: (own, at) =>
      own.call(prToolsService.setPullRequestState, { ...at, act: "disable-auto-merge" }),
    sends: (each) => said(each).includes("DisablePullRequestAutoMerge"),
  },
];

describe("A pull request tool that declares asks", () => {
  for (const shape of CARDED)
    it.effect(`${shape.name}: a card first, nothing sent on a no, one card for a yes`, () =>
      Effect.gen(function* () {
        assert.isTrue(shape.asks);
        const { quark, at, sent, own, decision } = yield* started(
          shape.answers,
          shape.state,
          shape.permission,
        );
        const written = writes(sent).length;
        const asked = quark.asked.length;
        // When the lane read it, as a card says it.
        const readAt = (yield* quark.read(gitService.prStatuses))[KEY]?.readAt ?? 0;
        decision.now = "cancelled";
        const declined = yield* Effect.exit(shape.call(own, at));
        assert.strictEqual(failureOf(declined)._tag, "DECLINED");
        assert.strictEqual(quark.asked.length, asked + 1);
        assert.lengthOf(writes(sent), written);
        decision.now = "confirmed";
        yield* shape.call(own, at);
        assert.strictEqual(quark.asked.length, asked + 2);
        // Exactly the one write the card showed, and nothing beside it.
        const after = writes(sent).slice(written);
        assert.lengthOf(after, 1);
        assert.isTrue(shape.sends(after[0] as Sent));
        // Both cards whole, the declined one and the one confirmed.
        assert.isDefined(shape.card);
        assert.deepStrictEqual(quark.asked.at(-2)?.input, shape.card?.(readAt));
        assert.deepStrictEqual(quark.asked.at(-1)?.input, shape.card?.(readAt));
      }),
    );
});

describe("A pull request tool without asks", () => {
  for (const shape of MODED)
    it.effect(`${shape.name}: follows the mode, with no card`, () =>
      Effect.gen(function* () {
        assert.isUndefined(shape.asks);
        const { quark, at, sent, own, decision } = yield* started(shape.answers);
        // A card would be declined: the call goes through only because none shows.
        decision.now = "cancelled";
        const written = writes(sent).length;
        const asked = quark.asked.length;
        yield* shape.call(own, at);
        assert.strictEqual(quark.asked.length, asked);
        // Exactly its one write, and nothing beside it.
        const after = writes(sent).slice(written);
        assert.lengthOf(after, 1);
        assert.isTrue(shape.sends(after[0] as Sent));
      }),
    );
});

describe("The two kinds' input shapes", () => {
  /** A tool's input decoded as the wire decodes it: strictly, so a missing,
   * mistyped or unknown key fails. Matter refuses such a call
   * (`INVALID_INPUT`) before it reaches the quark; the test kit's started
   * quark has no main, and a decode failure there dies, so the decode is
   * checked here as it is. */
  const decodes = (
    member: PropertyKey,
    input: Record<string, unknown>,
    service: object = prToolsService,
  ) => {
    const ref = (service as Record<PropertyKey, unknown>)[member] as {
      readonly spec: { readonly input?: Schema.Struct.Fields };
    };
    return Exit.isSuccess(
      Schema.decodeUnknownExit(
        Schema.Struct(ref.spec.input ?? {}) as unknown as Schema.Decoder<unknown>,
        { onExcessProperty: "error" },
      )(input),
    );
  };
  const comment = { path: "src/a.ts", line: 1, body: "Fine." };
  /** Each tool's own shapes, which it takes. */
  const OWN: readonly (readonly [keyof typeof prToolsService, Record<string, unknown>])[] = [
    ["reviewPullRequest", { head: PR_HEAD, verdict: "approve" }],
    ["reviewPullRequest", { head: PR_HEAD, verdict: "request-changes", comments: [comment] }],
    ["editPullRequest", { title: "Dark mode" }],
    ["commentOnPullRequestLines", { head: PR_HEAD, comments: [comment] }],
    ["enablePullRequestAutoMerge", { head: PR_HEAD, method: "squash" }],
    ["setPullRequestState", { act: "disable-auto-merge" }],
    ["setPullRequestMaintainerEdits", { allowed: false }],
  ];
  /** Each shape one kind's tool takes, given to a tool of the other kind. */
  const CROSSED: readonly (readonly [keyof typeof prToolsService, Record<string, unknown>])[] = [
    ["reviewPullRequest", { head: PR_HEAD, verdict: "comment", summary: "Hm." }],
    ["editPullRequest", { maintainerEdits: true }],
    ["editPullRequest", { title: "Dark mode", maintainerEdits: false }],
    ["commentOnPullRequestLines", { head: PR_HEAD, verdict: "approve", comments: [comment] }],
    ["commentOnPullRequestLines", { head: PR_HEAD, summary: "Looks good.", comments: [] }],
    ["enablePullRequestAutoMerge", { on: false }],
    ["enablePullRequestAutoMerge", {}],
    ["setPullRequestState", { act: "disable-auto-merge", head: PR_HEAD, method: "merge" }],
    ["setPullRequestMaintainerEdits", { allowed: true, title: "Dark mode" }],
  ];

  it("are refused by the other kind's tools, and taken by their own", () => {
    for (const [member, input] of OWN) assert.isTrue(decodes(member, input), String(member));
    for (const [member, input] of CROSSED) assert.isFalse(decodes(member, input), String(member));
  });

  it("refuse a head shorter than a commit's seven characters wherever one is checked", () => {
    const checked: readonly (readonly [keyof typeof prToolsService, Record<string, unknown>])[] = [
      ["reviewPullRequest", { verdict: "approve" }],
      ["commentOnPullRequestLines", { comments: [comment] }],
      ["markPullRequestFilesViewed", { files: ["src/a.ts"], viewed: true }],
      ["enablePullRequestAutoMerge", {}],
      ["updatePullRequestBranch", { method: "merge" }],
      ["deletePullRequestBranch", {}],
      ["approvePullRequestWorkflows", {}],
    ];
    for (const [member, input] of checked) {
      assert.isFalse(decodes(member, { ...input, head: PR_HEAD.slice(0, 6) }), String(member));
      assert.isTrue(decodes(member, { ...input, head: PR_HEAD.slice(0, 7) }), String(member));
    }
    const merge = { membershipId: newMembershipId(), method: "merge" };
    const short = { ...merge, head: PR_HEAD.slice(0, 6) };
    assert.isFalse(decodes("mergePullRequest", short, gitToolsService));
    assert.isTrue(
      decodes("mergePullRequest", { ...merge, head: PR_HEAD.slice(0, 7) }, gitToolsService),
    );
  });

  it("refuse a comment that names no act, as the tester sent it", () => {
    assert.isFalse(decodes("commentOnPullRequest", { commentId: "IC_1", body: "Edited" }));
    assert.isFalse(decodes("commentOnPullRequest", { conversationId: "PRRT_1", body: "Reply" }));
    assert.isTrue(decodes("commentOnPullRequest", { act: "comment", body: "New" }));
  });

  it.effect("leave a comment whose ids belong to another act refused before any request", () =>
    Effect.gen(function* () {
      const { quark, at, sent, own } = yield* started(undefined);
      const requests = sent.length;
      const asked = quark.asked.length;
      for (const input of [
        { act: "comment", commentId: "IC_1", body: "x" },
        { act: "comment", conversationId: "PRRT_1", body: "x" },
        { act: "reply", body: "x" },
        { act: "reply", conversationId: "PRRT_1", commentId: "IC_1", body: "x" },
        { act: "edit", body: "x" },
        { act: "edit", commentId: "IC_1", conversationId: "PRRT_1", body: "x" },
      ] as const) {
        const refused = yield* Effect.exit(
          own.call(prToolsService.commentOnPullRequest, { ...at, ...input }),
        );
        assert.strictEqual(failureOf(refused)._tag, "PR_COMMENT_FIELDS", JSON.stringify(input));
      }
      assert.strictEqual(quark.asked.length, asked);
      assert.lengthOf(sent, requests);
    }),
  );

  it.effect("leave an edit that names nothing refused before it is sent", () =>
    Effect.gen(function* () {
      const { quark, at, sent, own } = yield* started(undefined);
      const written = writes(sent).length;
      const asked = quark.asked.length;
      const empty = yield* Effect.exit(own.call(prToolsService.editPullRequest, at));
      assert.strictEqual(failureOf(empty)._tag, "PR_EDIT_EMPTY");
      assert.strictEqual(quark.asked.length, asked);
      assert.lengthOf(writes(sent), written);
    }),
  );

  it.effect("leave marks on a head that moved refused before any card", () =>
    Effect.gen(function* () {
      const { quark, at, sent, own } = yield* started(undefined);
      const written = writes(sent).length;
      const asked = quark.asked.length;
      const moved = yield* Effect.exit(
        own.call(prToolsService.markPullRequestFilesViewed, {
          ...at,
          head: "0".repeat(40),
          files: ["src/a.ts"],
          viewed: true,
        }),
      );
      assert.strictEqual(failureOf(moved)._tag, "PR_HEAD_MOVED");
      assert.strictEqual(quark.asked.length, asked);
      assert.lengthOf(writes(sent), written);
    }),
  );

  it.effect("leave a review its card can't show whole refused before any request", () =>
    Effect.gen(function* () {
      const { quark, at, sent, own } = yield* started(anothers());
      const requests = sent.length;
      const asked = quark.asked.length;
      const many = Array.from({ length: CARD_COMMENTS + 1 }, () => ({ ...comment, line: 1 }));
      const large = yield* Effect.exit(
        own.call(prToolsService.reviewPullRequest, {
          ...at,
          head: PR_HEAD,
          verdict: "request-changes",
          comments: many,
        }),
      );
      assert.strictEqual(failureOf(large)._tag, "PR_REVIEW_TOO_LARGE");
      // A summary past the card's text: shortened, or posted as a comment.
      const long = yield* Effect.exit(
        own.call(prToolsService.reviewPullRequest, {
          ...at,
          head: PR_HEAD,
          verdict: "approve",
          summary: "x".repeat(CARD_TEXT + 1),
        }),
      );
      const refused = failureOf(long) as { _tag: string; agentGuidance?: string };
      assert.strictEqual(refused._tag, "PR_REVIEW_TOO_LARGE");
      assert.include(refused.agentGuidance ?? "", "shorten it");
      assert.include(refused.agentGuidance ?? "", "with comment_on_pull_request and");
      assert.strictEqual(quark.asked.length, asked);
      assert.lengthOf(sent, requests);
    }),
  );

  it.effect("leave a request for changes that says nothing refused before any request", () =>
    Effect.gen(function* () {
      const { quark, at, sent, own } = yield* started(anothers());
      const requests = sent.length;
      const asked = quark.asked.length;
      const empty = yield* Effect.exit(
        own.call(prToolsService.reviewPullRequest, {
          ...at,
          head: PR_HEAD,
          verdict: "request-changes",
        }),
      );
      assert.strictEqual(failureOf(empty)._tag, "PR_REVIEW_EMPTY");
      assert.strictEqual(quark.asked.length, asked);
      assert.lengthOf(sent, requests);
    }),
  );

  /** Each tool bound to the head it shows, named by another head. */
  const ELSEWHERE_HEAD = "0".repeat(40);
  const MOVED: readonly Omit<Shape, "asks" | "sends" | "tool">[] = [
    {
      name: "auto-merge",
      answers: waitingOnChecks(),
      call: (own, at) =>
        own.call(prToolsService.enablePullRequestAutoMerge, { ...at, head: ELSEWHERE_HEAD }),
    },
    {
      name: "merge",
      answers: { [`PUT ${API}/pulls/15001/merge`]: { body: "{}" } },
      permission: "git",
      call: (own, at) =>
        own.call(gitToolsService.mergePullRequest, {
          ...at,
          head: ELSEWHERE_HEAD,
          method: "merge",
        }),
    },
    {
      name: "delete branch",
      answers: closedWithBranch(),
      state: "closed",
      call: (own, at) =>
        own.call(prToolsService.deletePullRequestBranch, { ...at, head: ELSEWHERE_HEAD }),
    },
    {
      name: "approve workflows",
      answers: forkRunWaiting(),
      call: (own, at) =>
        own.call(prToolsService.approvePullRequestWorkflows, { ...at, head: ELSEWHERE_HEAD }),
    },
  ];
  for (const shape of MOVED)
    it.effect(`leave ${shape.name} on another head refused before any card`, () =>
      Effect.gen(function* () {
        const { quark, at, sent, own } = yield* started(
          shape.answers,
          shape.state,
          shape.permission,
        );
        const written = writes(sent).length;
        const asked = quark.asked.length;
        const moved = yield* Effect.exit(shape.call(own, at));
        assert.strictEqual(failureOf(moved)._tag, "PR_HEAD_MOVED");
        assert.strictEqual(quark.asked.length, asked);
        assert.lengthOf(writes(sent), written);
      }),
    );

  it.effect("leave marks their card can't show whole refused before any request", () =>
    Effect.gen(function* () {
      const { quark, at, sent, own } = yield* started(undefined);
      const requests = sent.length;
      const asked = quark.asked.length;
      const large = yield* Effect.exit(
        own.call(prToolsService.markPullRequestFilesViewed, {
          ...at,
          head: PR_HEAD,
          files: ["a", "b", "c"].map((name) => `${name}/${"x".repeat(3000)}`),
          viewed: true,
        }),
      );
      assert.strictEqual(failureOf(large)._tag, "PR_MARKS_TOO_LARGE");
      assert.strictEqual(quark.asked.length, asked);
      assert.lengthOf(sent, requests);
    }),
  );
});

/** Code with one repository, agents allowed what these tools need, gh signed
 * in and GitHub answering who it is, and the person answering as `decision`
 * says: a typed value goes with a yes. */
const elsewhere = () =>
  Effect.gen(function* () {
    const decision = { now: "confirmed" as "confirmed" | "cancelled" };
    const code = yield* withRepository(
      { "a.txt": "first\n" },
      {
        permissions: { repositories: true, "change-threads": true, "message-threads": true },
        answer: (card) =>
          card.input !== undefined && decision.now === "confirmed"
            ? { decision: "confirmed", inputValue: "made-up" }
            : decision.now,
      },
      {
        gh: "made-up-cli-token",
        answers: { "https://api.github.com/user": "github/user-octocat.json" },
      },
    );
    return { ...code, decision };
  });
type Elsewhere = Effect.Success<ReturnType<typeof elsewhere>>;

/** A thread whose agent wrote `a.txt` in two turns, each a point. */
const twoTurns = (code: Elsewhere) =>
  Effect.gen(function* () {
    const { id, membership } = yield* startedThread(code.quark, code.repository.id);
    const { agentKey } = yield* threadOf(code.quark, id);
    const folder = folderOf(code.quark, id, membership);
    for (let n = 1; n <= 2; n++) {
      yield* code.turn(agentKey, true);
      yield* code.quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= n * 2 - 1);
      writeFileSync(join(folder, "a.txt"), `turn ${n}\n`);
      yield* code.turn(agentKey, false);
      yield* code.quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= n * 2);
    }
    return { id, folder, agentKey };
  });

/** One call of a tool outside pull requests, and what its act would change. */
interface Ready {
  readonly call: Effect.Effect<unknown, unknown>;
  readonly state: Effect.Effect<unknown, unknown>;
  /** Its card whole, as the person reads it. */
  readonly card: unknown;
}

/** One always-card tool outside pull requests, by its member's name, and how
 * Code is made ready for one call of it. */
interface Other {
  readonly tool: string;
  readonly asks: true | undefined;
  readonly ready: (code: Elsewhere) => Effect.Effect<Ready, unknown, Scope.Scope>;
}

const repositoriesNow = (code: Elsewhere) => code.quark.read(repositoriesService.repositories);
const connectionsNow = (code: Elsewhere) => code.quark.read(connectionsService.connections);

/** Every tool outside pull requests whose owner is the person's card. */
const ELSEWHERE: readonly Other[] = [
  {
    tool: "add",
    asks: repositoriesService.add.spec.tool?.asks,
    ready: (code) =>
      Effect.map(originRepo({ "b.txt": "b\n" }), (source) => ({
        call: code.quark.agent.call(repositoriesService.add, { sources: [source] }),
        state: repositoriesNow(code),
        card: {
          title: "Add 1 repository?",
          summary: "Code makes its own copy of each repository, one at a time.",
          rows: [{ label: basename(source), value: source }],
          confirmLabel: "Add repository",
        },
      })),
  },
  {
    tool: "cloneRepositoryAgain",
    asks: repositoriesService.cloneRepositoryAgain.spec.tool?.asks,
    ready: (code) =>
      Effect.sync(() => {
        const only = join(code.quark.dataDir, "c", code.repository.id, "only.txt");
        writeFileSync(only, "keep");
        return {
          call: code.quark.agent.call(repositoriesService.cloneRepositoryAgain, {
            id: code.repository.id,
          }),
          state: Effect.all([
            repositoriesNow(code),
            code.quark.read(repositoriesService.progress),
            Effect.sync(() => readFileSync(only, "utf8")),
          ]),
          card: {
            title: `Clone ${code.repository.title} again?`,
            summary:
              "Code replaces its clone with a fresh one, and what only this clone holds goes.",
            rows: [{ label: "Only in the clone", value: '"only.txt"', warn: true }],
            confirmLabel: "Clone again",
            danger: true,
          },
        };
      }),
  },
  {
    tool: "removeRepository",
    asks: repositoriesService.removeRepository.spec.tool?.asks,
    ready: (code) =>
      Effect.succeed({
        call: code.quark.agent.call(repositoriesService.removeRepository, {
          id: code.repository.id,
        }),
        state: Effect.all([
          repositoriesNow(code),
          Effect.sync(() => existsSync(join(code.quark.dataDir, "c", code.repository.id))),
        ]),
        card: {
          title: `Remove ${code.repository.title}?`,
          summary: "Code deletes its clone; everything in it is on its remote.",
          confirmLabel: "Remove",
          danger: true,
          rows: [],
        },
      }),
  },
  {
    tool: "connectHost",
    asks: connectionsService.connectHost.spec.tool?.asks,
    ready: (code) =>
      Effect.succeed({
        call: code.quark.agent.call(connectionsService.connectHost, { way: "bitbucket-token" }),
        state: connectionsNow(code),
        card: {
          title: "Connect Bitbucket",
          summary: "Enter the email of the Atlassian account you will create the token with.",
          confirmLabel: "Next",
          input: {
            label: "Atlassian account email",
            placeholder: "you@example.com",
            pattern: "^[^@\\s]+@[^@\\s]+$",
          },
          rows: [],
        },
      }),
  },
  {
    tool: "disconnectHost",
    asks: connectionsService.disconnectHost.spec.tool?.asks,
    ready: (code) =>
      Effect.gen(function* () {
        const { id } = connected(
          yield* code.quark.call(connectionsService.connect, { way: "github-token" }),
        );
        yield* code.quark.until(connectionsService.checking, (ids) => !ids.includes(id));
        return {
          call: code.quark.agent.call(connectionsService.disconnectHost, { id }),
          state: connectionsNow(code),
          card: {
            title: "Disconnect GitHub?",
            summary: "Code deletes its stored token.",
            rows: [
              { label: "Sign-in", value: "GitHub · Personal access token" },
              { label: "Account", value: "octocat" },
            ],
            confirmLabel: "Disconnect",
            danger: true,
          },
        };
      }),
  },
  {
    tool: "deleteThread",
    asks: threadListService.deleteThread.spec.tool?.asks,
    ready: (code) =>
      Effect.map(startedThread(code.quark, code.repository.id), ({ id, membership }) => ({
        call: code.quark.agent.call(threadListService.deleteThread, { threadId: id }),
        state: Effect.all([
          Effect.map(threadOf(code.quark, id), (thread) => thread.id),
          Effect.sync(() => [...code.deleted]),
          Effect.sync(() => existsSync(folderOf(code.quark, id, membership))),
        ]),
        card: {
          title: "Delete Go?",
          summary:
            "Its conversation, checkpoints and worktrees go, uncommitted work included. Its branches stay in Code's clones, and what you pushed stays where you pushed it.",
          rows: [{ label: code.repository.title, value: "code/go: Nothing uncommitted" }],
          confirmLabel: "Delete",
          danger: true,
        },
      })),
  },
  {
    tool: "addToThread",
    asks: threadsService.addToThread.spec.tool?.asks,
    ready: (code) =>
      Effect.gen(function* () {
        const source = yield* originRepo({ "b.txt": "b\n" });
        const other = yield* cloned(code.quark, source);
        const { id } = yield* startedThread(code.quark, code.repository.id);
        return {
          call: code.quark.agent.call(threadsService.addToThread, {
            threadId: id,
            repositoryId: other.id,
          }),
          state: Effect.map(threadOf(code.quark, id), (thread) =>
            thread.repositories.map((each) => each.repositoryId),
          ),
          card: {
            title: `Add ${other.title} to Go?`,
            summary: "Makes a branch and worktree of its own for this thread.",
            rows: [
              { label: "Thread", value: "Go" },
              { label: "Repository", value: other.title },
              { label: "Source", value: source },
            ],
            confirmLabel: "Add repository",
          },
        };
      }),
  },
  {
    tool: "deleteWorktree",
    asks: threadsService.deleteWorktree.spec.tool?.asks,
    ready: (code) =>
      Effect.gen(function* () {
        const { id, membership } = yield* startedThread(code.quark, code.repository.id);
        const path = folderOf(code.quark, id, membership);
        yield* write(path, { "work.txt": "keep" });
        yield* settledWorktrees(code.quark, id);
        const [row] = (yield* code.quark.call(threadsService.listWorktrees, {})).worktrees;
        if (row === undefined || row.facts._tag !== "read") throw new Error("No kept worktree");
        return {
          call: code.quark.agent.call(threadsService.deleteWorktree, {
            membershipId: membership.id,
            revision: row.facts.revision,
          }),
          state: Effect.sync(() => [
            existsSync(path),
            readFileSync(join(path, "work.txt"), "utf8"),
          ]),
          card: {
            title: `Delete ${code.repository.title}'s worktree?`,
            summary:
              "1 untracked file will be deleted for good. The branch code/go stays in Code's clone.",
            rows: [{ label: "Thread", value: "Go" }],
            danger: true,
            confirmLabel: "Delete now",
          },
        };
      }),
  },
  {
    tool: "cleanUpWorktrees",
    asks: threadsService.cleanUpWorktrees.spec.tool?.asks,
    ready: (code) =>
      Effect.gen(function* () {
        const { id, membership } = yield* startedThread(code.quark, code.repository.id);
        const path = folderOf(code.quark, id, membership);
        yield* write(path, { "work.txt": "keep" });
        yield* settledWorktrees(code.quark, id);
        yield* code.quark.call(threadsService.setStorageRules, {
          rules: { mergedCopies: true, keptAfterDays: 0, keepWhen: "tracked" },
        });
        return {
          call: code.quark.agent.call(threadsService.cleanUpWorktrees),
          state: Effect.sync(() => [
            existsSync(path),
            readFileSync(join(path, "work.txt"), "utf8"),
          ]),
          card: {
            title: "Clean up worktrees now?",
            rows: [],
            summary:
              "Removes subagents' worktrees merged into their thread's branch once the thread is quiet an hour, unless they have uncommitted changes or commits on no branch, and worktrees settling kept, unless they have edited tracked files or commits on no branch. Branches and thread history stay.",
            danger: true,
            confirmLabel: "Clean up now",
          },
        };
      }),
  },
  {
    tool: "markReviewed",
    asks: reviewAgentService.markReviewed.spec.tool?.asks,
    ready: (code) =>
      Effect.map(startedThread(code.quark, code.repository.id), ({ id }) => ({
        call: code.quark.agent.call(reviewAgentService.markReviewed, {
          threadId: id,
          mark: {
            _tag: "files",
            files: [{ repositoryId: code.repository.id, path: "a.txt", pair: "a:1>b:2" }],
            viewed: true,
          },
        }),
        state: code.quark.call(reviewService.viewed, { threadId: id }),
        card: {
          title: "Mark 1 file viewed as yours?",
          rows: [{ label: code.repository.title, value: "a.txt" }],
          details: {
            label: "Every file, by the pair of sides it is marked for",
            items: [{ title: code.repository.title, body: "a:1>b:2  a.txt", code: true }],
          },
          confirmLabel: "Mark viewed",
        },
      })),
  },
  {
    tool: "restoreFiles",
    asks: reviewAgentService.restoreFiles.spec.tool?.asks,
    ready: (code) =>
      Effect.map(twoTurns(code), ({ id, folder }) => ({
        call: code.quark.agent.call(reviewAgentService.restoreFiles, {
          threadId: id,
          target: { kind: "thread", point: 1 },
        }),
        state: Effect.sync(() => readFileSync(join(folder, "a.txt"), "utf8")),
        card: {
          title: "Restore this thread’s files to Turn 1?",
          summary:
            "Code keeps a checkpoint of the files as they are now first, so this can be undone.",
          rows: [
            { label: "Turn 1", value: "Go" },
            { label: code.repository.title, value: "a.txt changes" },
          ],
          confirmLabel: "Restore",
          danger: true,
        },
      })),
  },
  {
    tool: "continueAfterTurn",
    asks: reviewAgentService.continueAfterTurn.spec.tool?.asks,
    ready: (code) =>
      Effect.map(twoTurns(code), ({ id }) => ({
        call: code.quark.agent.call(reviewAgentService.continueAfterTurn, {
          threadId: id,
          point: 2,
          files: false,
        }),
        state: Effect.all([
          Effect.map(threadOf(code.quark, id), (thread) => thread.agentKey),
          Effect.sync(() => code.forks.length),
        ]),
        card: {
          title: "Continue Go after Turn 2?",
          summary:
            "The conversation goes back to the end of that turn; the files stay as they are.",
          rows: [
            { label: "Turn 2", value: "Go" },
            { label: "Goes back over", value: "nothing after it" },
          ],
          confirmLabel: "Go back",
          danger: true,
        },
      })),
  },
];

describe("Code's other tools that declare asks", () => {
  for (const shape of ELSEWHERE)
    it.effect(`${shape.tool}: a card first, nothing done on a no`, () =>
      Effect.gen(function* () {
        assert.isTrue(shape.asks);
        const code = yield* elsewhere();
        const { call, state, card } = yield* shape.ready(code);
        const before = yield* state;
        const asked = code.quark.asked.length;
        code.decision.now = "cancelled";
        const declined = yield* Effect.exit(call);
        assert.strictEqual(failureOf(declined)._tag, "DECLINED");
        assert.strictEqual(code.quark.asked.length, asked + 1);
        assert.deepStrictEqual(yield* state, before);
        assert.deepStrictEqual(code.quark.asked.at(-1)?.input, card);
      }),
    );
});

/** GitHub's answers with 15001 changed: `pull` over its own, `viewer` over the
 * same pull request beside the viewer's standing, `repository` over its repository. */
const changedTo =
  (pull: object, viewer: object, repository: object = {}) =>
  (all: Record<string, unknown>) => {
    const at = { pull: `${API}/pulls/15001`, viewer: `${GRAPHQL}#ViewerPermissions` };
    const parsed = (answer: unknown) =>
      JSON.parse(typeof answer === "string" ? fixture(answer) : (answer as { body: string }).body);
    const [own, standing] = [parsed(all[at.pull]), parsed(all[at.viewer])];
    const { head, base } = { head: {}, base: {}, ...pull };
    Object.assign(own, pull, {
      head: { ...own.head, ...head },
      base: { ...own.base, ...base },
    });
    Object.assign(standing.data.repository, repository);
    Object.assign(standing.data.repository.pullRequest, viewer);
    all[at.pull] = { body: JSON.stringify(own) };
    all[at.viewer] = { body: JSON.stringify(standing) };
  };

describe("A fact a pull request's card shows, changed while the card waits", () => {
  const merge = (own: Own, at: Code["at"]) =>
    own.call(gitToolsService.mergePullRequest, { ...at, head: PR_HEAD, method: "merge" });
  const autoMerge = (own: Own, at: Code["at"]) =>
    own.call(prToolsService.enablePullRequestAutoMerge, { ...at, head: PR_HEAD });
  const pushed = "f".repeat(40);
  const checks = {
    [`${API}/commits/${pushed}/check-runs?per_page=100`]: "github/checkruns-15001.json",
    [`${API}/commits/${pushed}/status?per_page=100`]: "github/status-15001.json",
  };
  const changed = (fact: string) => ({ _tag: "PR_CHANGED", fact });
  const other = { viewerPermission: "ADMIN", nameWithOwner: "sam/other" };
  // biome-ignore format: one fact a row
  const FACTS = [
    { fact: "head", call: merge, answers: checks, git: true, change: changedTo({ head: { sha: pushed } }, { headRefOid: pushed }), refused: { _tag: "PR_HEAD_MOVED" } },
    { fact: "base", call: merge, git: true, change: changedTo({ base: { ref: "staging" } }, { baseRefName: "staging" }), refused: { _tag: "PR_BASE_MOVED" } },
    { fact: "state", call: merge, git: true, change: changedTo({ state: "closed", closed_at: "2026-11-10T18:00:00Z" }, { state: "CLOSED" }), refused: changed("state") },
    { fact: "queue", call: merge, git: true, change: changedTo({}, { isMergeQueueEnabled: true }), refused: changed("merge queue") },
    { fact: "method", call: autoMerge, answers: waitingOnChecks(), change: changedTo({}, {}, { mergeCommitAllowed: false }), refused: changed("merge method") },
    { fact: "fork", answers: fromOwnFork(false), change: changedTo({}, { headRepository: other }), refused: changed("fork"),
      call: (own: Own, at: Code["at"]) => own.call(prToolsService.setPullRequestMaintainerEdits, { ...at, allowed: true }) },
    { fact: "branch", answers: closedWithBranch(), state: "closed", change: changedTo({ head: { ref: "code/other" } }, { headRefName: "code/other" }), refused: changed("branch"),
      call: (own: Own, at: Code["at"]) => own.call(prToolsService.deletePullRequestBranch, { ...at, head: PR_HEAD }) },
  ];
  for (const { fact, call, answers = {}, state, git: byGit, change, refused } of FACTS)
    it.effect(`its ${fact}: refused after the yes, nothing written`, () =>
      Effect.gen(function* () {
        const code = yield* startedChanging(answers, change, state, byGit ? "git" : undefined);
        const written = writes(code.sent).length;
        const asked = code.quark.asked.length;
        const after = yield* Effect.exit<unknown, unknown, never>(call(code.own, code.at));
        assert.strictEqual(code.quark.asked.length, asked + 1);
        assert.deepInclude(failureOf(after), refused);
        assert.lengthOf(writes(code.sent), written);
      }),
    );
});

describe("Code's tools that declare asks", () => {
  /** Every tool of Code's that shows the person its own card, by tool name.
   * A tool that gains or loses `asks` fails here until this list says so. */
  const ASKING = [
    "add",
    "add_to_thread",
    "approve_pull_request_workflows",
    "clean_up_worktrees",
    "clone_repository_again",
    "connect_host",
    "continue_after_turn",
    "delete_pull_request_branch",
    "delete_thread",
    "delete_worktree",
    "disconnect_host",
    "enable_pull_request_auto_merge",
    "mark_pull_request_files_viewed",
    "mark_reviewed",
    "merge_pull_request",
    "remove_repository",
    "restore_files",
    "review_pull_request",
    "set_pull_request_maintainer_edits",
  ];
  type Ref = {
    readonly kind?: string;
    readonly spec?: { readonly tool?: { asks?: true; read?: true } };
  };
  const declared = definition.services.flatMap((service) =>
    Object.entries(service as unknown as Record<string, Ref>).flatMap(([member, ref]) =>
      ref?.kind === "method" && ref.spec?.tool !== undefined
        ? [{ member, asks: ref.spec.tool.asks === true, read: ref.spec.tool.read === true }]
        : [],
    ),
  );
  const snake = (member: string) =>
    member.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

  it("are exactly those the list names", () => {
    assert.deepStrictEqual(
      declared
        .filter((each) => each.asks)
        .map((each) => snake(each.member))
        .toSorted(),
      ASKING,
    );
  });

  it("never also declare read", () => {
    assert.deepStrictEqual(
      declared.filter((each) => each.asks && each.read).map((each) => snake(each.member)),
      [],
    );
  });

  it("each have a shape above whose card is shown", () => {
    const shown = new Set([...CARDED, ...ELSEWHERE].map((shape) => shape.tool));
    for (const each of declared.filter((one) => one.asks))
      assert.isTrue(shown.has(each.member), each.member);
  });
});
