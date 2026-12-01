// What the PR tab works out before it draws, T3's rules over Code's shapes.
import { describe, expect, it } from "vitest";
import {
  capabilitiesOf,
  gitHubViewerPermissions,
  type PrActivity,
  type PrComment,
} from "../../src/domain/prs/detail.ts";
import {
  approvalsOf,
  buildTimeline,
  checkoutCommand,
  checksSummary,
  conversationItems,
  filterItems,
  freshnessOf,
  groupTimeline,
  latestOutcomes,
  menuShows,
  mergeMethodOf,
  pageItems,
  primaryControlOf,
  prOnScreen,
  reactionTooltip,
  reviewerEntries,
  selectionChanges,
  setTaskChecked,
  toggleSelection,
  withPending,
} from "../../ui/pr/logic.ts";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 13, 0, minute)).toISOString();
const said = (
  id: string,
  name: string,
  minute: number,
  over: Partial<PrComment> = {},
): PrComment => ({
  id,
  kind: "issue-comment",
  // One account per name, as a host's id is per person.
  author: { id: name.toLowerCase(), name },
  body: `${name} says`,
  at: at(minute),
  url: null,
  verdict: null,
  commit: null,
  reactions: [],
  canEdit: false,
  ...over,
});
const activity = (over: Partial<PrActivity> = {}): PrActivity => ({
  comments: [],
  threads: [],
  commits: [],
  threadsTruncated: false,
  ...over,
});

describe("Verdicts", () => {
  it("keep each reviewer's latest by time, faded before the newest commit, dismissed ones gone", () => {
    const comments = [
      said("r2", "Mona", 9, { kind: "review", verdict: "approved" }),
      // Hosts answer out of order: an earlier verdict listed later doesn't win.
      said("r1", "mona", 2, { kind: "review", verdict: "changes_requested" }),
      said("r3", "hubot", 3, { kind: "review", verdict: "approved" }),
      said("r4", "pat", 4, { kind: "review", verdict: "dismissed" }),
    ];
    const commits = [{ oid: "a", headline: "Fix", at: at(5), author: null }];
    expect(
      latestOutcomes(comments, commits).map((each) => [each.key, each.outcome, each.stale]),
    ).toEqual([
      ["mona", "approved", false],
      ["hubot", "approved", true],
    ]);
  });

  it("tell two people of one display name apart by their accounts", () => {
    const comments = [
      said("r1", "Sam", 1, {
        kind: "review",
        verdict: "approved",
        author: { id: "{uuid-1}", name: "Sam" },
      }),
      said("r2", "Sam", 2, {
        kind: "review",
        verdict: "changes_requested",
        author: { id: "{uuid-2}", name: "Sam" },
      }),
    ];
    expect(latestOutcomes(comments, []).map((each) => [each.key, each.outcome])).toEqual([
      ["{uuid-1}", "approved"],
      ["{uuid-2}", "changes-requested"],
    ]);
  });

  it("count approvals by each reviewer's latest verdict, none from before the newest push", () => {
    const comments = [
      said("r1", "Mona", 1, { kind: "review", verdict: "approved" }),
      // Pat approved, then asked for changes: no approval.
      said("r2", "Pat", 2, { kind: "review", verdict: "approved" }),
      said("r3", "Pat", 3, { kind: "review", verdict: "changes_requested" }),
      said("r4", "Lee", 6, { kind: "review", verdict: "approved" }),
    ];
    // Mona approved before the push at minute 5.
    const commits = [{ oid: "a", headline: "Fix", at: at(5), author: null }];
    expect(approvalsOf({ comments, commits })).toBe(1);
  });

  it("put those asked first, then those who answered without being asked", () => {
    const entries = reviewerEntries(
      {
        reviewers: [
          {
            account: { id: "1", name: "Mona" },
            kind: "user",
            requested: true,
            verdict: null,
            at: null,
            commit: null,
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
      },
      activity({
        comments: [
          said("r1", "mona", 1, {
            kind: "review",
            verdict: "changes_requested",
            author: { id: "1", name: "mona" },
          }),
          said("r2", "Pat", 2, { kind: "review", verdict: "approved" }),
        ],
      }),
    );
    expect(entries.map((each) => [each.actor?.name, each.team, each.outcome])).toEqual([
      ["Mona", false, "changes-requested"],
      ["Web", true, null],
      ["Pat", false, "approved"],
    ]);
  });
});

describe("The conversation", () => {
  const thread = (id: string, minute: number, resolved: boolean, names: string[]) => ({
    id,
    path: "a.ts",
    line: 3,
    side: "right" as const,
    resolved,
    outdated: false,
    comments: names.map((name, index) => ({
      id: `${id}:${index}`,
      author: { id: name, name, ...(name.endsWith("[bot]") ? { bot: true } : {}) },
      body: "Why?",
      at: at(minute + index),
      url: null,
      reactions: [],
      canEdit: false,
    })),
    commentCount: names.length + 2,
    moreComments: null,
  });

  it("places each thread at its first comment's time among the loose comments", () => {
    const items = conversationItems(
      activity({
        comments: [said("c1", "Mona", 1), said("c2", "Pat", 5)],
        threads: [thread("t1", 3, false, ["Mona", "Pat"])],
      }),
    );
    expect(items.map((each) => each.id)).toEqual(["c1", "t1", "c2"]);
    const [, middle] = items;
    expect(middle?.kind === "thread" && middle.moreReplies).toBe(2);
  });

  it("hides bots and finished conversations unless asked, keeping a bot's verdict", () => {
    const items = conversationItems(
      activity({
        comments: [
          said("c1", "ci[bot]", 1, { author: { id: "b", name: "ci[bot]", bot: true } }),
          said("c2", "lint[bot]", 2, {
            kind: "review",
            verdict: "approved",
            author: { id: "l", name: "lint[bot]", bot: true },
          }),
          said("c3", "Mona", 3, { kind: "review", verdict: "dismissed" }),
        ],
        threads: [thread("t1", 4, true, ["Mona"]), thread("t2", 6, false, ["ci[bot]", "Pat"])],
      }),
    );
    expect(filterItems(items, { bots: false, resolved: false }).map((each) => each.id)).toEqual([
      "c2",
      // A person's reply keeps a bot's finding in view.
      "t2",
    ]);
    expect(filterItems(items, { bots: true, resolved: true })).toHaveLength(5);
    const { shown, hidden } = pageItems(items, 2);
    expect([shown.map((each) => each.id), hidden]).toEqual([["t1", "t2"], 3]);
  });
});

describe("The timeline", () => {
  it("is newest first, merged winning over closed, plain comments grouped between other events", () => {
    const events = buildTimeline(
      {
        createdAt: at(0),
        author: { id: "1", name: "octocat" },
        mergedAt: at(20),
        closedAt: at(20),
        state: "merged",
      },
      activity({
        comments: [
          said("c1", "Mona", 1),
          said("c2", "Pat", 2),
          said("r1", "Mona", 6, { kind: "review", verdict: "approved" }),
          said("c3", "Pat", 7),
        ],
        commits: [{ oid: "abc1234", headline: "Fix", at: at(5), author: "Pat" }],
      }),
    );
    expect(events.map((each) => each.kind)).toEqual([
      "merged",
      "comment",
      "review",
      "commit",
      "comment",
      "comment",
      "opened",
    ]);
    const rows = groupTimeline(events.toReversed());
    expect(
      rows.map((row) => (row.kind === "comments" ? row.events.length : row.event.kind)),
    ).toEqual(["opened", 2, "commit", "review", 1, "merged"]);
  });
});

describe("The header's words", () => {
  it("summarise checks as T3 does", () => {
    const check = (state: "passed" | "failed" | "pending") => ({ name: state, state, url: null });
    expect(checksSummary([])).toBe("No checks reported");
    expect(checksSummary([check("passed"), check("failed"), check("pending")])).toBe(
      "1 of 3 failing",
    );
    expect(checksSummary([check("passed"), check("pending")])).toBe("1 of 2 running");
    expect(checksSummary([check("passed"), check("passed")])).toBe("All checks passed");
  });

  it("say the base moved on only while open, mergeable and behind", () => {
    const base = { state: "open", mergeability: "mergeable", behindBy: 1, base: "main" } as const;
    expect(freshnessOf(base)).toBe("This branch is out-of-date with main by 1 commit.");
    expect(freshnessOf({ ...base, behindBy: 0 })).toBeNull();
    expect(freshnessOf({ ...base, mergeability: "conflicting" })).toBeNull();
    expect(freshnessOf({ ...base, state: "merged" })).toBeNull();
  });

  it("check out with GitHub's CLI, or Bitbucket's one branch, refusing words a shell would read", () => {
    const repo = { owner: "acme", name: "app" };
    expect(checkoutCommand({ repo: { host: "github.com", ...repo }, number: 7 }, "x")).toBe(
      "gh pr checkout 7",
    );
    expect(checkoutCommand({ repo: { host: "bitbucket.org", ...repo }, number: 7 }, "code/x")).toBe(
      "git clone --single-branch --branch code/x https://bitbucket.org/acme/app.git code-pr-7",
    );
    expect(
      checkoutCommand({ repo: { host: "bitbucket.org", ...repo }, number: 7 }, "x;rm -rf ~"),
    ).toBeNull();
  });
});

describe("Ticks and picks", () => {
  it("tick the box on its own line, keeping each line's ending, and nothing on a line with none", () => {
    const body = "- [ ] one\r\n```\r\n- [ ] in code\r\n```\r\n  - [x] two\r\n1. [ ] three";
    expect(setTaskChecked(body, 4, false)).toBe(
      "- [ ] one\r\n```\r\n- [ ] in code\r\n```\r\n  - [ ] two\r\n1. [ ] three",
    );
    expect(setTaskChecked(body, 5, true)).toContain("1. [x] three");
    expect(setTaskChecked(body, 1, true)).toBe(body);
  });

  it("lay a press over the host's reactions until it answers, saying who reacted", () => {
    const thumbs = { content: "thumbs-up", count: 2, viewerHasReacted: false } as const;
    expect(withPending([thumbs], new Map([["thumbs-up", true]]))).toEqual([
      { content: "thumbs-up", count: 3, viewerHasReacted: true },
    ]);
    expect(withPending([], new Map([["heart", true]]))).toEqual([
      { content: "heart", count: 1, viewerHasReacted: true },
    ]);
    expect(reactionTooltip(thumbs)).toBe("2 people reacted with thumbs up emoji");
    expect(reactionTooltip({ ...thumbs, viewerHasReacted: true })).toBe(
      "You and 1 other reacted with thumbs up emoji",
    );
  });

  it("send only what differs from the host's latest when the picker closes", () => {
    let draft = toggleSelection(new Map(), "a", "a", false);
    draft = toggleSelection(draft, "b", "b", true);
    draft = toggleSelection(draft, "c", "c", false);
    draft = toggleSelection(draft, "c", "c", false);
    // "a" was asked meanwhile by someone else: nothing to send for it.
    expect(selectionChanges(draft, (key) => key === "a" || key === "b")).toEqual({
      add: [],
      remove: ["b"],
    });
  });
});

describe("The pull request on screen", () => {
  it("is the PR tab's own or chosen one, not the header's repository's", () => {
    const pr = (number: number, branch: string) => ({
      ref: { repo: { host: "github.com" as const, owner: "acme", name: "app" }, number },
      branch,
      mergedAt: null,
    });
    const on = (branch: string) => ({ _tag: "present", branch }) as const;
    const thread = {
      repositories: [
        { id: "ma", worktree: on("a") },
        { id: "mb", worktree: on("b") },
      ],
    } as never;
    const kept = { ma: pr(1, "a"), mb: pr(2, "b") };
    expect(prOnScreen(thread, kept, { panel: "pr", pr: "mb" })).toBe(2);
    expect(prOnScreen(thread, kept, { panel: "pr" })).toBeUndefined();
    expect(prOnScreen(thread, kept, { panel: "changes", pr: "mb" })).toBeUndefined();
    expect(prOnScreen(thread, { mb: pr(2, "b") }, { panel: "pr" })).toBe(2);
  });
});

describe("T3's primary control and menu", () => {
  const github = capabilitiesOf("github.com");
  const writer = gitHubViewerPermissions({
    canWrite: true,
    canTriage: true,
    canUpdate: true,
    didAuthor: false,
    autoMergeAllowed: true,
  });
  const base = {
    state: "open" as const,
    mergeability: "mergeable" as const,
    autoMerge: { _tag: "off" } as const,
    capabilities: github,
    viewer: { permissions: writer, mergeMethods: { merge: true, squash: true, rebase: false } },
  };
  it("resolves as T3's resolvePullRequestPrimaryControl", () => {
    expect(primaryControlOf({ ...base, state: "merged" }, null)).toBe("merged");
    expect(primaryControlOf({ ...base, state: "closed" }, null)).toBe("closed");
    expect(primaryControlOf({ ...base, mergeability: "conflicting" }, "passing")).toBe("resolve");
    expect(primaryControlOf({ ...base, state: "draft" }, "passing")).toBe("ready");
    expect(primaryControlOf({ ...base, autoMerge: { _tag: "on", method: null } }, "pending")).toBe(
      "auto-merge-armed",
    );
    // Checks yet to pass offer auto-merge; passing, or none reported, a merge.
    expect(primaryControlOf(base, "pending")).toBe("enable-auto-merge");
    expect(primaryControlOf(base, "passing")).toBe("merge");
    expect(primaryControlOf(base, null)).toBe("merge");
    // A host with no auto-merge (Bitbucket) merges whatever its checks say.
    expect(primaryControlOf({ ...base, autoMerge: null }, "failing")).toBe("merge");
    // No method the repository allows: nothing to merge by.
    expect(
      primaryControlOf(
        {
          ...base,
          viewer: { ...base.viewer, mergeMethods: { merge: false, squash: false, rebase: false } },
        },
        "passing",
      ),
    ).toBeNull();
  });
  it("picks the method as T3: this one's pick, then the last, then the first allowed", () => {
    expect(mergeMethodOf(["merge", "squash"], "squash", "merge")).toBe("squash");
    expect(mergeMethodOf(["merge", "squash"], null, "squash")).toBe("squash");
    expect(mergeMethodOf(["squash"], "rebase", "merge")).toBe("squash");
  });
  it("shows the menu's merge items by T3's rules", () => {
    const pending = menuShows(base, "enable-auto-merge");
    expect(pending).toMatchObject({ mergeNow: true, enableAutoMerge: false, mergeMethods: true });
    const merging = menuShows(base, "merge");
    expect(merging).toMatchObject({ mergeNow: false, enableAutoMerge: true, draftToggle: true });
    const armed = menuShows(
      { ...base, autoMerge: { _tag: "on", method: "squash" } },
      "auto-merge-armed",
    );
    expect(armed).toMatchObject({ disableAutoMerge: true, mergeNow: true });
    const draft = menuShows({ ...base, state: "draft" }, "ready");
    expect(draft).toMatchObject({ draftToggle: false, mergeMethods: false, mergeNow: false });
  });
});
