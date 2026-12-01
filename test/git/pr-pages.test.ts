// What an agent reads of a pull request, and the cards its Git calls show
// the person: pure, tested without a run.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  capabilitiesOf,
  gitHubViewerPermissions,
  type PrActivity,
  type PrDetail,
} from "../../src/domain/prs/detail.ts";
import { type PrRef, type PrStatus, ReadHead } from "../../src/domain/prs/model.ts";
import { checksLine, mergeCard, mergeFacts, resumeCard } from "../../src/git/cards.ts";
import {
  activityPage,
  activityStepOf,
  nextStepOf,
  pullRequestPage,
} from "../../src/git/pr-pages.ts";

const ref: PrRef = { repo: { host: "github.com", owner: "acme", name: "app" }, number: 7 };
const pr = { ref, branch: "code/fix", mergedAt: null } as const;
const feeds = ["issue", "inline", "review"] as const;
/** A comment of feed `id % 3`, written `minute` minutes into the day. */
const comment = (id: number, body: string, minute = id) => ({
  id: `${feeds[id % 3]}:${id}`,
  author: { id: "1", name: "octocat" },
  body,
  url: `https://github.com/acme/app/pull/7#comment-${id}`,
  at: new Date(Date.UTC(2026, 10, 13, 0, minute)).toISOString(),
  path: null,
  line: null,
});
const statusOf = (over: Partial<PrStatus> = {}): PrStatus => ({
  ref,
  title: "Fix the login",
  commits: 2,
  state: "open",
  head: ReadHead.make("a".repeat(40)),
  base: "main",
  checks: [],
  review: "approved",
  comments: [],
  unresolved: null,
  merge: { can: true },
  ...over,
});
const live = (status: PrStatus) => ({ status, readAt: 1_000, failure: null });
/** No detail read yet. */
const unread = { detail: null, detailFailure: null };

describe("A pull request read a page at a time", () => {
  it.effect("gives every comment once, newest first by its own time, across the host's feeds", () =>
    Effect.gen(function* () {
      // The host's three feeds, joined one after another: time is not their order.
      const minutes = [5, 40, 12, 33, 1, 27, 50, 8, 19, 44, 2, 36, 23, 15];
      const status = statusOf({
        comments: minutes.map((minute, at) => comment(at, "review ".repeat(1_500), minute)),
      });
      const first = yield* pullRequestPage({ pr, snapshot: live(status), watch: null, ...unread });
      assert.isAbove(first.more, 0);
      const ids = first.untrusted.comments.map((each) => each.id) ?? [];
      let next = first.next;
      while (next !== null) {
        const page = yield* pullRequestPage({
          pr,
          snapshot: live(status),
          watch: null,
          ...unread,
          after: next,
        });
        // A comments cursor continues the comments alone.
        assert.deepStrictEqual(page.untrusted.checks, []);
        ids.push(...(page.untrusted.comments.map((each) => each.id) ?? []));
        next = page.next;
      }
      const newestFirst = [...status.comments]
        .sort((one, other) => Date.parse(other.at) - Date.parse(one.at))
        .map((each) => each.id);
      assert.deepStrictEqual(ids, newestFirst);
      assert.strictEqual(ids[0], "issue:6");
      const newer = statusOf({ ...status, comments: [...status.comments, comment(99, "New")] });
      const stale = yield* Effect.flip(
        pullRequestPage({
          pr,
          snapshot: live(newer),
          watch: null,
          ...unread,
          after: first.next ?? "",
        }),
      );
      assert.strictEqual(stale._tag, "PAGE_STALE");
    }),
  );

  it.effect("fits the whole reply in what Matter takes, cutting a comment too large alone", () =>
    Effect.gen(function* () {
      const checks = Array.from({ length: 100 }, (_, at) => ({
        name: `check ${at} ${"x".repeat(150)}`,
        state: "passed" as const,
        url: `https://ci.example.invalid/run/${at}`,
      }));
      const status = statusOf({ checks, comments: [comment(1, "😀".repeat(20_001))] });
      const read = yield* pullRequestPage({ pr, snapshot: live(status), watch: "on", ...unread });
      assert.isAtMost(Buffer.byteLength(JSON.stringify(read)), 65_536);
      assert.lengthOf(read.untrusted.checks, 100);
      // The checks filled part of the page: the comment waits for the next one.
      assert.deepStrictEqual(read.untrusted.comments, []);
      assert.strictEqual(read.more, 1);
      const alone = yield* pullRequestPage({
        pr,
        snapshot: live(status),
        watch: "on",
        ...unread,
        after: read.next ?? "",
      });
      assert.isAtMost(Buffer.byteLength(JSON.stringify(alone)), 65_536);
      const [kept, note] = (alone.untrusted.comments[0]?.body ?? "").split("\n");
      // Cut at a character, never inside one, and said.
      assert.match(kept ?? "", /^(😀)+$/u);
      assert.isBelow([...(kept ?? "")].length, 20_001);
      assert.include(note ?? "", "url");
      assert.isNull(alone.next);
    }),
  );
});

describe("What a pull request's viewer may do, read with it", () => {
  const head = ReadHead.make("a".repeat(40));
  const detail: PrDetail = {
    ref,
    title: "Fix the login",
    body: "",
    author: { id: "1", name: "octocat" },
    state: "open",
    head,
    headBranch: "code/fix",
    base: "main",
    createdAt: "2026-11-13T00:00:00Z",
    updatedAt: "2026-11-13T00:00:00Z",
    mergedAt: null,
    closedAt: null,
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    reviewers: [
      {
        account: { id: "2", name: "hubot" },
        kind: "user",
        requested: false,
        verdict: "approved",
        at: "2026-11-13T00:01:00Z",
        commit: "b".repeat(40),
      },
      {
        account: { id: "team:web", name: "Web" },
        kind: "team",
        requested: true,
        verdict: null,
        at: null,
        commit: null,
      },
    ],
    labels: [{ name: "bug", color: "d73a4a", description: null }],
    mergeability: "mergeable",
    behindBy: 0,
    autoMerge: { _tag: "off" },
    mergeQueue: false,
    fork: null,
    workflowApprovals: 0,
    capabilities: capabilitiesOf("github.com"),
    viewer: {
      // The author, with write access, on a repository that allows no rebase.
      permissions: gitHubViewerPermissions({
        canWrite: true,
        canTriage: true,
        canUpdate: true,
        didAuthor: true,
        autoMergeAllowed: false,
      }),
      mergeMethods: { merge: true, squash: true, rebase: false },
    },
    me: { id: "1", name: "octocat" },
  };

  it.effect("says it beside the status, with what the host's users wrote under untrusted", () =>
    Effect.gen(function* () {
      const read = yield* pullRequestPage({
        pr,
        snapshot: live(statusOf()),
        watch: null,
        detail: { value: detail, readAt: 2_000 },
        detailFailure: null,
      });
      assert.deepInclude(read.viewer ?? {}, {
        readAt: 2_000,
        mergeability: "mergeable",
        mergeMethods: ["merge", "squash"],
        verdicts: ["comment"],
        requestReviewers: true,
        labels: true,
      });
      // What it may do now: an open one merges and closes, and isn't marked ready.
      assert.includeMembers([...(read.viewer?.may ?? [])], ["merge", "draft", "close"]);
      assert.notInclude([...(read.viewer?.may ?? [])], "ready");
      assert.notInclude([...(read.viewer?.may ?? [])], "enable-auto-merge");
      assert.strictEqual(read.untrusted.title, "Fix the login");
      assert.deepStrictEqual(read.untrusted.labels, ["bug"]);
      // An approval given on an earlier head says so.
      assert.deepStrictEqual(
        read.untrusted.reviewers.map((each) => [each.name, each.verdict, each.onHead]),
        [
          ["hubot", "approved", false],
          ["Web", null, null],
        ],
      );
      assert.notProperty(read.status ?? {}, "title");
    }),
  );
});

describe("What a read of a pull request leads to next", () => {
  it("names one act, by what the read says", () => {
    const failing = { name: "test", state: "failed" as const, url: null };
    const step = (over: Partial<PrStatus>, may: readonly string[] | null = ["merge"]) =>
      nextStepOf(statusOf({ review: "none", ...over }), may);
    assert.include(step({ checks: [failing] }) ?? "", "Fix the failing checks");
    assert.include(step({ review: "changes_requested" }) ?? "", "read_pull_request_activity");
    assert.include(step({ unresolved: 2 }) ?? "", "read_pull_request_activity");
    assert.include(step({ merge: { can: true } }) ?? "", "merge_pull_request");
    // Not a merge the viewer may make, nor one the host would take now: Watch.
    assert.include(step({ merge: { can: true } }, []) ?? "", "watch_pull_requests");
    assert.include(step({ merge: { can: null } }) ?? "", "watch_pull_requests");
    assert.isNull(step({ state: "merged" }));
    assert.isNull(nextStepOf(null, null));
    // Watch is named for what it does: checks, conflicts, comments and reviews, no more.
    const watch = step({ merge: { can: null } }) ?? "";
    for (const what of ["checks fail or pass", "conflicts", "comment or review"])
      assert.include(watch, what);
    // A conflict comes before failing checks: their run is on a branch that can't merge.
    assert.include(step({ conflicting: true }) ?? "", "conflicts with its base");
  });

  it("leads from its activity to the changes asked for, to a review of another's, and says when it closed", () => {
    const quiet: PrActivity = { comments: [], threads: [], commits: [], threadsTruncated: false };
    // A review asking for changes with no line threads: address them, not Watch.
    assert.include(
      activityStepOf(quiet, { state: "open", review: "changes_requested" }),
      "Address the changes asked for",
    );
    assert.include(activityStepOf(quiet, { state: "open", review: "none" }), "watch_pull_requests");
    assert.include(activityStepOf(quiet, null), "watch_pull_requests");
    // Another's pull request, reached by its link: reviewed, not fixed.
    assert.include(
      activityStepOf(quiet, { state: "open", review: "changes_requested" }, false),
      "review_pull_request",
    );
    // Every answer names what comes next, even once nothing does.
    for (const state of ["merged", "closed"] as const)
      assert.include(
        activityStepOf(quiet, { state, review: "changes_requested" }),
        `It is ${state}`,
        state,
      );
  });
});

describe("A pull request's activity read a page at a time", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 10, 13, 0, minute)).toISOString();
  const activity = (body = "Looks good"): PrActivity => ({
    comments: [
      {
        id: "issue:1",
        kind: "issue-comment",
        author: { id: "1", name: "octocat" },
        body,
        at: at(1),
        url: null,
        verdict: null,
        commit: null,
        reactions: [],
        canEdit: false,
      },
      {
        id: "review:2",
        kind: "review",
        author: { id: "2", name: "hubot" },
        body: "",
        at: at(5),
        url: null,
        verdict: "changes_requested",
        commit: "a".repeat(40),
        reactions: [],
        canEdit: false,
      },
    ],
    threads: [
      {
        id: "PRRT_1",
        path: "a.ts",
        line: 3,
        side: "right",
        resolved: false,
        outdated: false,
        comments: [
          {
            id: "c1",
            author: null,
            body: "Why?",
            at: at(2),
            url: null,
            reactions: [],
            canEdit: false,
          },
          {
            id: "c2",
            author: null,
            body: "Because.",
            at: at(9),
            url: null,
            reactions: [],
            canEdit: false,
          },
        ],
        commentCount: 12,
        moreComments: null,
      },
    ],
    commits: [],
    threadsTruncated: false,
  });

  it.effect("gives comments, verdicts and threads newest first, a thread by its latest word", () =>
    Effect.gen(function* () {
      const page = yield* activityPage({
        pr,
        activity: { value: activity(), readAt: 1 },
        head: ReadHead.make("a".repeat(40)),
        status: null,
      });
      assert.deepStrictEqual(
        page.untrusted.items.map((each) => [each._tag, each.id]),
        [
          ["thread", "PRRT_1"],
          ["verdict", "review:2"],
          ["comment", "issue:1"],
        ],
      );
      const thread = page.untrusted.items[0];
      assert.strictEqual(thread?._tag === "thread" ? thread.more : -1, 10);
      const verdict = page.untrusted.items[1];
      assert.isTrue(verdict?._tag === "verdict" && verdict.onHead === true);
      assert.isNull(page.next);
      // An unresolved thread is what acts on it next.
      assert.include(page.nextStep, "unresolved threads");
    }),
  );

  it.effect(
    "cuts an item too large for a page by itself, and refuses a cursor once it changed",
    () =>
      Effect.gen(function* () {
        const long = activity("é".repeat(70_000));
        const first = yield* activityPage({
          pr,
          activity: { value: long, readAt: 1 },
          head: null,
          status: null,
        });
        assert.isAtMost(Buffer.byteLength(JSON.stringify(first)), 65_536);
        const rest = yield* activityPage({
          pr,
          activity: { value: long, readAt: 1 },
          head: null,
          status: null,
          after: first.next ?? "",
        });
        assert.isAtMost(Buffer.byteLength(JSON.stringify(rest)), 65_536);
        const cut = rest.untrusted.items.at(-1);
        assert.include(cut?._tag === "comment" ? cut.body : "", "[Cut here to fit");
        const changed = yield* Effect.flip(
          activityPage({
            pr,
            activity: { value: activity("Changed"), readAt: 2 },
            head: null,
            status: null,
            after: first.next ?? "",
          }),
        );
        assert.strictEqual(changed._tag, "PAGE_STALE");
      }),
  );
});

describe("The merge card", () => {
  it("says a failed check in its row, every check in its details, and asks to merge anyway", () => {
    const checks = Array.from({ length: 400 }, (_, at) => ({
      name: `check ${at} ${"x".repeat(40)}`,
      state: at === 3 ? ("failed" as const) : ("passed" as const),
      url: null,
    }));
    const card = mergeCard({
      ref,
      facts: mergeFacts(statusOf({ checks, review: "changes_requested" }), false, true),
      method: "merge",
      readAt: 0,
    });
    assert.deepInclude(card.rows ?? [], {
      label: "Checks",
      value: `check 3 ${"x".repeat(40)} failed`,
      warn: true,
    });
    assert.deepInclude(card.rows ?? [], {
      label: "Review",
      value: "Changes requested",
      warn: true,
    });
    assert.deepInclude(card.rows ?? [], { label: "Method", value: "Merge commit" });
    const body = card.details?.items[0]?.body ?? "";
    // Within Matter's 8,000 code points for a details body, saying where the rest is.
    assert.isAtMost([...body].length, 8_000);
    // The failed one first, though it is the fourth.
    assert.isTrue(body.startsWith(`check 3 ${"x".repeat(40)}: failed\n`));
    assert.include(body, "pull request's page");
    assert.strictEqual(card.confirmLabel, "Merge anyway");
    assert.isTrue(card.danger);
  });

  it("names the first failed checks and counts the rest, within what a card takes", () => {
    const failing = Array.from({ length: 400 }, (_, at) => ({
      name: `check ${at} ${"x".repeat(40)}`,
      state: "failed" as const,
      url: null,
    }));
    const card = mergeCard({
      ref,
      facts: mergeFacts(statusOf({ checks: failing }), false, false),
      method: "squash",
      readAt: 0,
    });
    const x = "x".repeat(40);
    assert.deepInclude(card.rows ?? [], {
      label: "Checks",
      value: `check 0 ${x}, check 1 ${x}, check 2 ${x} and 397 more failed`,
      warn: true,
    });
    // Matter shows no card with a row, summary or details body past 8,000 code points.
    for (const row of card.rows ?? []) assert.isAtMost([...row.value].length, 8_000);
    for (const item of card.details?.items ?? []) assert.isAtMost([...item.body].length, 8_000);
    const two = statusOf({ checks: failing.slice(0, 2) });
    assert.strictEqual(checksLine(two), `check 0 ${x} and check 1 ${x} failed`);
    assert.strictEqual(
      checksLine(statusOf({ checks: failing.slice(0, 1) })),
      `check 0 ${x} failed`,
    );
  });

  // A queue merges by its own method and message: Code sends the pull
  // request and its head alone, and the card promises nothing more.
  it("for a base with a merge queue, says the queue merges it and promises no method", () => {
    const card = mergeCard({
      ref,
      facts: mergeFacts(statusOf(), true, true),
      method: "squash",
      readAt: 0,
    });
    assert.strictEqual(card.title, `Add #${ref.number} to its merge queue?`);
    assert.include(
      card.summary ?? "",
      "The repository's merge queue merges it, by the queue's own method and message.",
    );
    assert.deepStrictEqual(
      (card.rows ?? []).map((row) => row.label),
      ["Pull request", "Commit", "Checks", "Review"],
    );
    assert.strictEqual(card.confirmLabel, "Add to queue");
  });

  it("says no checks were reported, with no details", () => {
    const card = mergeCard({
      ref,
      facts: mergeFacts(statusOf(), false, false),
      method: "squash",
      readAt: 0,
    });
    assert.deepInclude(card.rows ?? [], { label: "Checks", value: "No checks reported" });
    assert.isUndefined(card.details);
    assert.strictEqual(card.confirmLabel, "Merge");
  });

  it("asks to lift a paused Watch, naming its pull requests", () => {
    const card = resumeCard({ thread: "Fix the login", prs: [ref] });
    assert.strictEqual(card.title, "Resume Watch PR in Fix the login?");
    assert.deepStrictEqual(card.rows, [{ label: "Pull requests", value: "acme/app#7" }]);
  });
});
