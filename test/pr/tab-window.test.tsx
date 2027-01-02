// @vitest-environment jsdom
// The thread's pull requests tab as the window draws it: one pull request
// whole, several as rows, and what moved in from the old pull request line
// (Merge…, Watch, the merge blockers, the checks and the comments).
import { createHash } from "node:crypto";
import { testFrame } from "@matter/testing";
import { SidebarLayout } from "@matter/ui";
import { act, useState } from "react";
import { expect, test, vi } from "vitest";
import { bitbucketScopes, bitbucketTokenNeeds } from "../../src/domain/hosts/connection-needs.ts";
import {
  capabilitiesOf,
  gitHubViewerPermissions,
  type PrActivity,
  type PrDetail,
} from "../../src/domain/prs/detail.ts";
import { type PrStatus, prKey, ReadHead } from "../../src/domain/prs/model.ts";
import type { PrShown } from "../../src/prs/service.ts";
import { settings } from "../../src/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { PrPanel } from "../../ui/pr/PrPanel.tsx";
import { reviewStore } from "../../ui/pr/review-store.ts";
import { useThreadPrActs } from "../../ui/pr/thread-acts.ts";
import { ThreadLocation } from "../../ui/thread/location.tsx";
import type { ThreadParams } from "../../ui/thread/location-shape.ts";
import { typeInto } from "../mounted.tsx";
import { backend, button, drawn } from "../thread/window-testing.tsx";

const HEAD = ReadHead.make("a".repeat(40));
const NEXT = ReadHead.make("b".repeat(40));
const ref = { repo: { host: "github.com", owner: "acme", name: "app" }, number: 7 } as const;
const bitbucket = { ...ref, repo: { ...ref.repo, host: "bitbucket.org" as const } };
const other = { repo: { host: "github.com", owner: "acme", name: "api" }, number: 12 } as const;
const membership = (id: string, repositoryId: string, branch: string) => ({
  id,
  repositoryId,
  worktree: { _tag: "present", branch, base: "abc", port: 4100 },
  setup: { _tag: "done", command: "ran", notes: [] },
});
const thread = {
  id: "tthread00001",
  agentKey: "key1",
  title: "Fix login",
  place: { _tag: "active" },
  repositories: [membership("mweb00000001", "rweb00000001", "code/x")],
} as unknown as Thread;
const status = (over: Partial<PrStatus> = {}): PrStatus => ({
  ref,
  title: "Fix login",
  state: "open",
  head: HEAD,
  base: "main",
  checks: [],
  review: "none",
  comments: [],
  unresolved: null,
  merge: { can: true },
  ...over,
});
const at = (minute: number) => new Date(Date.UTC(2026, 10, 13, 0, minute)).toISOString();
const detail = (over: Partial<PrDetail> = {}): PrDetail => ({
  ref,
  title: "Fix login",
  body: "Fixes the login.\n\n- [ ] Tested on Safari\n- [x] Tested on Chrome",
  author: { id: "583231", name: "octocat" },
  state: "open",
  head: HEAD,
  headBranch: "code/x",
  base: "main",
  createdAt: at(0),
  updatedAt: at(9),
  mergedAt: null,
  closedAt: null,
  additions: 12,
  deletions: 3,
  changedFiles: 2,
  reviewers: [],
  labels: [{ name: "bug", color: "d73a4a", description: "Something isn't working" }],
  mergeability: "mergeable",
  behindBy: 3,
  autoMerge: { _tag: "off" },
  mergeQueue: false,
  fork: null,
  workflowApprovals: 0,
  capabilities: capabilitiesOf("github.com"),
  viewer: {
    permissions: gitHubViewerPermissions({
      canWrite: true,
      canTriage: true,
      canUpdate: true,
      didAuthor: true,
      autoMergeAllowed: false,
    }),
    mergeMethods: { merge: true, squash: true, rebase: false },
  },
  me: { id: "583231", name: "octocat" },
  ...over,
});
const comment = (id: string, name: string, minute: number, body: string, bot = false) => ({
  id,
  kind: "issue-comment" as const,
  author: { id, name, ...(bot ? { bot: true } : {}) },
  body,
  at: at(minute),
  url: `https://github.com/acme/app/pull/7#${id}`,
  verdict: null,
  commit: null,
  reactions: [],
  canEdit: false,
});
const activity = (): PrActivity => ({
  comments: [
    comment("IC_1", "hubot", 1, "Build artifacts uploaded.", true),
    comment("IC_2", "monalisa", 2, "Could this handle empty passwords?"),
  ],
  threads: [
    {
      id: "PRRT_1",
      path: "src/login.ts",
      line: 4,
      side: "right",
      resolved: true,
      outdated: false,
      comments: [
        {
          id: "PRRC_1",
          author: { id: "9", name: "monalisa" },
          body: "Rename this.",
          at: at(3),
          url: null,
          reactions: [],
          canEdit: false,
        },
      ],
      commentCount: 1,
      moreComments: null,
    },
  ],
  commits: [{ oid: HEAD, headline: "Fix the login", at: at(4), author: "Pat" }],
  threadsTruncated: false,
});
const shown = (over: Partial<PrDetail> = {}, read: PrActivity | null = activity()): PrShown => ({
  ref: over.ref ?? ref,
  page: "https://github.com/acme/app/pull/7",
  detail: { value: detail(over), readAt: 1, failure: null },
  activity: { value: read, readAt: read === null ? null : 1, failure: null },
  breakdown: { value: null, readAt: null, failure: null },
});
const live = (value: PrStatus) => ({ status: value, readAt: 1, failure: null });
/** The thread with two repositories, each with its own pull request. */
const two = {
  ...thread,
  repositories: [
    membership("mweb00000001", "rweb00000001", "code/x"),
    membership("mapi00000001", "rapi00000001", "code/y"),
  ],
} as unknown as Thread;
const twoPrs = {
  mweb00000001: { ref, branch: "code/x", mergedAt: null },
  mapi00000001: { ref: other, branch: "code/y", mergedAt: null },
};

async function setup(
  states: Record<string, unknown> = {},
  shownThread: Thread = thread,
  answer: (member: string, input: unknown) => unknown = () => null,
  start: Partial<ThreadParams> = {},
  compact: boolean | "hand" = false,
) {
  const code = backend(async (member, input) => ({
    ok: true,
    value: await answer(member, input),
  }));
  for (const [member, value] of Object.entries({
    repositories: [
      { id: "rweb00000001", title: "web", trust: { _tag: "repository" } },
      { id: "rapi00000001", title: "api", trust: { _tag: "repository" } },
    ],
    [settings.dropAgentCoAuthors.key]: false,
    agents: {},
    pullRequests: { mweb00000001: { ref, branch: "code/x", mergedAt: null } },
    prStatuses: { [prKey(ref)]: live(status()) },
    live: live(status()),
    shown: shown(),
    watches: {},
    handedOff: [],
    ...states,
  }))
    await code.set(member, value);
  const opened: string[] = [];
  const places: Partial<ThreadParams>[] = [];
  // The thread's place as the window keeps it: a change draws it again.
  function Located() {
    const [params, setParams] = useState<Partial<ThreadParams>>({ id: shownThread.id, ...start });
    return (
      <ThreadLocation.Provider
        value={{
          params,
          change: (patch) => {
            places.push(patch);
            setParams((before) => ({ ...before, ...patch }));
          },
        }}
      >
        <PrPanel thread={shownThread} />
        <ThreadMenu />
      </ThreadLocation.Provider>
    );
  }
  const frame = testFrame({ compact: compact !== false, hand: compact === "hand", endPanel: true });
  // On a phone the pull request is in the thread's end panel, which the frame shows or puts away.
  const window = await drawn(
    code.port,
    () =>
      frame.wrap(
        compact ? (
          <SidebarLayout sidebar={null} endPanel={<Located />} endPanelLabel="Panel">
            <p>The thread</p>
          </SidebarLayout>
        ) : (
          <Located />
        ),
      ),
    {
      openExternal: async (url: string) => {
        opened.push(url);
      },
      openSettings: async (section) => {
        opened.push(`settings:${section ?? ""}`);
      },
    },
  );
  return { ...code, ...window, opened, places, frame };
}

/** What the thread's title menu would add after its own, as words. */
let threadMenu: readonly string[] = [];
function ThreadMenu() {
  threadMenu = useThreadPrActs()
    .flat()
    .map((each) => each.label);
  return null;
}

// The composer's popover stays in the page, hidden while closed.
const dialog = () =>
  document.querySelector<HTMLElement>('[role="dialog"]:not([hidden])') as HTMLElement;

test("a pull request whole: its crumbs, title, who and when, branches and lines", async () => {
  const code = await setup();
  const text = code.element.textContent ?? "";
  expect(button(code.element, "Open pull request #7 on GitHub")).toBeDefined();
  expect(text).toContain("web");
  expect(code.element.querySelector("h2")?.textContent).toBe("Fix login");
  expect(text).toContain("octocat");
  expect(text).not.toContain("gh pr checkout 7");
  expect(button(code.element, "Copy pull request branch")?.textContent).toContain("code/x");
  expect(text).toContain("2 files");
  expect(text).toContain("+12");
  // The base moved on: said where the base is, on hover and focus.
  expect(
    code.element.querySelector('[aria-label="This branch is out-of-date with main by 3 commits."]'),
  ).not.toBeNull();
  await act(async () => button(code.element, "Open pull request #7 on GitHub")?.click());
  expect(code.opened).toEqual(["https://github.com/acme/app/pull/7"]);
});

test("the checkout command copies from the pull request actions menu", async () => {
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const written: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void written.push(text) },
  });
  try {
    const code = await setup();
    await act(async () => button(code.element, "More pull request actions")?.click());
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (each) => each.textContent?.trim() === "Copy checkout command",
    );
    await act(async () => item?.click());
    expect(written).toEqual(["gh pr checkout 7"]);
  } finally {
    if (previous === undefined) Reflect.deleteProperty(navigator, "clipboard");
    else Object.defineProperty(navigator, "clipboard", previous);
  }
});

test("the base's freshness card opens on focus, saying it merges cleanly as the host does", async () => {
  const code = await setup();
  const warning = code.element.querySelector<HTMLElement>(
    '[aria-label="This branch is out-of-date with main by 3 commits."]',
  );
  // None drawn until asked.
  expect(code.element.querySelector(".code-pr-fresh-card")).toBeNull();
  await act(async () => warning?.focus());
  const card = code.element.querySelector<HTMLElement>(".code-pr-fresh-card");
  expect(card?.textContent).toContain("This branch is out-of-date with main by 3 commits.");
  expect(card?.textContent).toContain("Changes can be cleanly merged.");
  await act(async () => warning?.blur());
  expect(code.element.querySelector(".code-pr-fresh-card")).toBeNull();
});

test("Edit title saves on Enter and shows the new title at once", async () => {
  const code = await setup();
  await act(async () => button(code.element, "Edit title")?.click());
  const field = code.element.querySelector<HTMLInputElement>(
    'input[aria-label="Pull request title"]',
  );
  expect(field?.value).toBe("Fix login");
  await typeInto(field, "Fix the login form");
  await act(async () =>
    field?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(code.calls.filter(([member]) => member === "edit")).toEqual([
    ["edit", { threadId: thread.id, membershipId: "mweb00000001", title: "Fix the login form" }],
  ]);
  expect(code.element.querySelector("h2")?.textContent).toBe("Fix the login form");
});

test("a description's task box ticks in place, saving the whole body", async () => {
  const code = await setup();
  const boxes = [...code.element.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  expect(boxes.map((box) => box.checked)).toEqual([false, true]);
  await act(async () => boxes[0]?.click());
  expect(code.calls.filter(([member]) => member === "edit").at(-1)?.[1]).toMatchObject({
    body: "Fixes the login.\n\n- [x] Tested on Safari\n- [x] Tested on Chrome",
  });
});

test("the conversation hides bot comments and folds a resolved one until the filter shows them", async () => {
  const code = await setup();
  const text = () => code.element.textContent ?? "";
  expect(text()).toContain("Comments (3)");
  expect(text()).toContain("Could this handle empty passwords?");
  expect(text()).not.toContain("Build artifacts uploaded.");
  expect(text()).not.toContain("Rename this.");
  expect(button(code.element, "Filter comments")?.textContent).toBe("2 hidden");
  const openFilter = () => act(async () => button(code.element, "Filter comments")?.click());
  const choice = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (item) => item.textContent === name,
    );
  await openFilter();
  expect(choice("Bot comments")?.getAttribute("aria-checked")).toBe("false");
  await act(async () => choice("Bot comments")?.click());
  expect(text()).toContain("Build artifacts uploaded.");
  await openFilter();
  expect(choice("Bot comments")?.getAttribute("aria-checked")).toBe("true");
  expect(choice("Resolved or dismissed")?.getAttribute("aria-checked")).toBe("false");
  await act(async () => choice("Resolved or dismissed")?.click());
  // A resolved conversation shows folded: its state and a line of its words.
  expect(button(code.element, "Resolved")).toBeDefined();
  expect(text()).toContain("Rename this.");
});

test("the checks list failing ones first, each opening its report where it has one", async () => {
  const checks = [
    { name: "lint", state: "passed", url: "https://ci.example/lint" },
    { name: "unit", state: "failed", url: "https://ci.example/unit" },
    { name: "offline gate", state: "failed", url: null },
  ] as const;
  const code = await setup({ live: live(status({ checks: [...checks] })) });
  expect(code.element.textContent).toContain("2 of 3 failing");
  await act(async () => button(code.element, "Checks")?.click());
  const rows = [...code.element.querySelectorAll<HTMLButtonElement>(".code-pr-check-row")];
  expect(rows.map((row) => row.textContent)).toEqual([
    "unitFailed",
    "offline gateFailed",
    "lintPassed",
  ]);
  expect(rows[1]?.disabled).toBe(true);
  await act(async () => rows[0]?.click());
  expect(code.opened).toEqual(["https://ci.example/unit"]);
});

test("Merge asks once more in place, then merges the head the tab shows by its method", async () => {
  const code = await setup({
    live: live(status({ merge: { can: false, why: "A required check or review is missing" } })),
  });
  const asking = `Confirm merge at ${HEAD.slice(0, 7)}?`;
  const merge = () => button(code.element, "Merge") ?? button(code.element, asking);
  // Why the host may refuse is said on the control, which stays the host's to refuse.
  expect(merge()?.getAttribute("aria-description")).toBe("A required check or review is missing");
  await act(async () => merge()?.click());
  // Armed, it names the commit it merges.
  expect(merge()?.getAttribute("aria-label")).toBe(asking);
  expect(code.calls.some(([member]) => member === "merge")).toBe(false);
  // Escape lets it go.
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });
  expect(merge()?.getAttribute("aria-label")).toBe("Merge");
  await act(async () => merge()?.click());
  await act(async () => merge()?.click());
  expect(code.calls.filter(([member]) => member === "merge").map(([, input]) => input)).toEqual([
    expect.objectContaining({ head: HEAD, method: "merge", auto: false }),
  ]);
});

test("the auto-merge confirmation shows the blocker and warns that later pushes can merge", async () => {
  const blocker = "A required check or review is missing";
  const { viewer } = detail();
  const code = await setup({
    live: live(
      status({
        checks: [{ name: "unit", state: "failed", url: null }],
        merge: { can: false, why: blocker },
      }),
    ),
    shown: shown({
      viewer: {
        ...viewer,
        permissions: {
          ...viewer.permissions,
          actions: [...viewer.permissions.actions, "enable-auto-merge"],
        },
      },
    }),
  });
  await act(async () => button(code.element, "Auto-merge (merge)")?.click());
  await act(async () => button(code.element, "Confirm auto-merge?")?.focus());
  const hint = document.body.querySelector('[role="tooltip"]')?.textContent;
  expect(hint).toContain(blocker);
  expect(hint).toContain("GitHub merges once checks and reviews pass, including later pushes.");
});

test("a merge confirmed here shows Merged at once, before the read catches up", async () => {
  const code = await setup({}, thread, (member) =>
    member === "merge" ? { outcome: "merged" } : null,
  );
  await act(async () => button(code.element, "Merge")?.click());
  await act(async () => button(code.element, `Confirm merge at ${HEAD.slice(0, 7)}?`)?.click());
  // The read still says open; the host's confirmed merge is what shows.
  expect(button(code.element, "Merge")).toBeUndefined();
  expect(code.element.textContent).toContain("Merged");
});

test("an armed Merge lets go when a read shows another head, and merges only what was confirmed", async () => {
  const code = await setup();
  await act(async () => button(code.element, "Merge")?.click());
  expect(button(code.element, `Confirm merge at ${HEAD.slice(0, 7)}?`)).toBeDefined();
  await code.set("shown", shown({ head: NEXT }));
  expect(button(code.element, "Merge")).toBeDefined();
  // The click after the swap arms again, at the new head; nothing merged.
  await act(async () => button(code.element, "Merge")?.click());
  expect(button(code.element, `Confirm merge at ${NEXT.slice(0, 7)}?`)).toBeDefined();
  expect(code.calls.some(([member]) => member === "merge")).toBe(false);
});

test("the actions menu requires a new merge confirmation when the head moves", async () => {
  const code = await setup({ shown: shown({ autoMerge: { _tag: "on", method: "merge" } }) });
  const item = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (each) => each.textContent?.trim() === name,
    );
  await act(async () => button(code.element, "More pull request actions")?.click());
  expect(item("Merge now")).toBeDefined();
  await act(async () => {
    item("Merge now")?.click();
    await new Promise(requestAnimationFrame);
  });
  expect(item("Confirm merge?")).toBeDefined();
  await code.set("shown", shown({ head: NEXT, autoMerge: { _tag: "on", method: "merge" } }));
  expect(item("Merge now")).toBeDefined();
  expect(item("Confirm merge?")).toBeUndefined();
  expect(code.calls.some(([member]) => member === "merge")).toBe(false);
});

test("the primary control follows where the pull request stands", async () => {
  const conflicting = await setup({ shown: shown({ mergeability: "conflicting" }) });
  expect(button(conflicting.element, "Resolve conflicts")).toBeDefined();
  await act(async () => button(conflicting.element, "Resolve conflicts")?.click());
  expect(conflicting.calls.some(([member]) => member === "resolveConflicts")).toBe(true);
  await conflicting.gone();
  const draft = await setup({ shown: shown({ state: "draft" }) });
  await act(async () => button(draft.element, "Ready for review")?.click());
  expect(draft.calls.filter(([member]) => member === "act").at(-1)?.[1]).toMatchObject({
    action: "ready",
  });
  await draft.gone();
  const armed = await setup({
    shown: shown({ autoMerge: { _tag: "on", method: "squash" } }),
  });
  expect(
    armed.element.querySelector('[aria-label="Auto-merge (squash and merge)"]'),
  ).not.toBeNull();
  expect(button(armed.element, "Merge")).toBeUndefined();
  await armed.gone();
  const merged = await setup({ shown: shown({ state: "merged" }) });
  expect(merged.element.textContent).toContain("Merged");
  expect(button(merged.element, "Merge")).toBeUndefined();
});

test("Bitbucket's merge says the gap it leaves as its hint", async () => {
  const code = await setup({
    pullRequests: { mweb00000001: { ref: bitbucket, branch: "code/x", mergedAt: null } },
    prStatuses: { [prKey(bitbucket)]: live(status({ ref: bitbucket })) },
    live: live(status({ ref: bitbucket })),
    shown: shown({
      ref: bitbucket,
      capabilities: capabilitiesOf("bitbucket.org"),
      autoMerge: null,
      behindBy: null,
    }),
  });
  expect(button(code.element, "Merge")?.getAttribute("aria-description")).toBe(
    "Bitbucket can't tie a merge to a commit. Code checked the head just before merging; a push in that moment would still go in.",
  );
});

test("a failing check and a review remark each hand their one finding to the agent", async () => {
  const code = await setup({
    live: live(status({ checks: [{ name: "unit", state: "failed", url: null }] })),
  });
  await act(async () => button(code.element, "Checks")?.click());
  await act(async () => button(code.element, "Fix in this thread")?.click());
  expect(code.calls.filter(([member]) => member === "fixFinding").at(-1)?.[1]).toMatchObject({
    finding: { _tag: "check", name: "unit", url: null },
  });
});

test("Watch PR shows its state in the tab and keeps its paused reason", async () => {
  const code = await setup({ watches: { [thread.id]: "paused" } });
  expect(
    code.element.querySelector('button[aria-label="Watch PR"]')?.getAttribute("aria-pressed"),
  ).toBe("true");
  expect(button(code.element, "Resume")).toBeDefined();
});

test("a read refused for a scope the token lacks says which, and fixes the connection, never retries", async () => {
  const code = await setup({
    shown: {
      ...shown(),
      detail: {
        value: null,
        readAt: null,
        failure: {
          code: "HOST_REFUSED",
          reason: "GitHub says Code's sign-in lacks a permission this needs.",
          needs: "Pull requests: Read-only",
          at: 1,
        },
      },
    },
  });
  expect(code.element.textContent).toContain(
    "Code's GitHub token lacks Pull requests: Read-only, so it can't read this pull request.",
  );
  expect(button(code.element, "Try again")).toBeUndefined();
  await act(async () => button(code.element, "Fix GitHub connection")?.click());
  await act(async () => button(code.element, "Open on GitHub")?.click());
  expect(code.opened).toEqual(["settings:connections", "https://github.com/acme/app/pull/7"]);
});

const bitbucketScopeFailure = {
  code: "HOST_REFUSED",
  reason: bitbucketTokenNeeds,
  needs: bitbucketScopes,
  at: 1,
};
const bitbucketState = {
  pullRequests: { mweb00000001: { ref: bitbucket, branch: "code/x", mergedAt: null } },
};

test("the Bitbucket PR tab names the token scopes and opens Connections or the PR", async () => {
  const code = await setup({
    ...bitbucketState,
    shown: {
      ...shown({ ref: bitbucket }),
      detail: { value: null, readAt: null, failure: bitbucketScopeFailure },
    },
  });
  expect(code.element.textContent).toContain(bitbucketTokenNeeds);
  expect(button(code.element, "Try again")).toBeUndefined();
  await act(async () => button(code.element, "Open Connections")?.click());
  await act(async () => button(code.element, "Open on Bitbucket")?.click());
  expect(code.opened).toEqual([
    "settings:connections",
    "https://bitbucket.org/acme/app/pull-requests/7",
  ]);
});

test("a Bitbucket diff scope refusal opens Connections or the PR", async () => {
  const code = await setup(
    {
      ...codeStates,
      ...bitbucketState,
      shown: shown({ ref: bitbucket }),
      diff: { value: null, readAt: 1, failure: bitbucketScopeFailure },
    },
    thread,
    undefined,
    { prTab: "code" },
  );
  expect(code.element.textContent).toContain(bitbucketTokenNeeds);
  expect(button(code.element, "Try again")).toBeUndefined();
  await act(async () => button(code.element, "Open Connections")?.click());
  await act(async () => button(code.element, "Open on Bitbucket")?.click());
  expect(code.opened).toEqual([
    "settings:connections",
    "https://bitbucket.org/acme/app/pull-requests/7",
  ]);
});

test.each(["summary", "timeline"] as const)(
  "the Bitbucket %s offers recovery if refreshing activity is refused",
  async (prTab) => {
    const read = shown({ ref: bitbucket });
    const code = await setup({ ...bitbucketState, shown: read }, thread, undefined, { prTab });
    const activityText =
      prTab === "summary" ? "Could this handle empty passwords?" : "Pull request opened";
    expect(code.element.textContent).toContain(activityText);
    await code.set("shown", {
      ...read,
      activity: { ...read.activity, failure: bitbucketScopeFailure },
    });
    expect(code.element.textContent).toContain(activityText);
    expect(code.element.textContent).toContain(bitbucketTokenNeeds);
    expect(button(code.element, "Try again")).toBeUndefined();
    await act(async () => button(code.element, "Open Connections")?.click());
    expect(code.opened).toEqual(["settings:connections"]);

    await code.set("shown", {
      ...read,
      detail: { ...read.detail, failure: bitbucketScopeFailure },
      activity: { ...read.activity, failure: bitbucketScopeFailure },
    });
    expect(code.element.textContent?.split(bitbucketTokenNeeds)).toHaveLength(2);
  },
);

test("a pull request the host doesn't have says so, with Try again and Open on GitHub", async () => {
  const code = await setup({
    shown: {
      ...shown(),
      detail: {
        value: null,
        readAt: null,
        failure: { code: "NOT_ON_HOST", reason: "GitHub has no such pull request.", at: 1 },
      },
    },
  });
  expect(code.element.textContent).toContain("Pull request #7 not found");
  await act(async () => button(code.element, "Try again")?.click());
  expect(code.calls.some(([member]) => member === "refresh")).toBe(true);
  await act(async () => button(code.element, "Open on GitHub")?.click());
  expect(code.opened).toEqual(["https://github.com/acme/app/pull/7"]);
});

test("several pull requests are rows; one opens with Back to the thread's list", async () => {
  const code = await setup(
    {
      pullRequests: twoPrs,
      prStatuses: {
        [prKey(ref)]: live(status({ additions: 12, deletions: 3 })),
        [prKey(other)]: {
          status: null,
          readAt: null,
          failure: { code: "HOST_UNREACHABLE", reason: "GitHub couldn't be reached.", at: 1 },
        },
      },
      watches: { [thread.id]: "on" },
    },
    two,
  );
  const text = code.element.textContent ?? "";
  expect(text).toContain("#7");
  expect(text).toContain("Fix login");
  expect(text).toContain("code/x");
  expect(text).toContain("Couldn't read it: GitHub couldn't be reached.");
  // Unread is open until its host says otherwise, as T3 counts it.
  expect(text).toContain("2 open · 2 of 2 repositories");
  expect(code.element.querySelector('[aria-label="Watching"]')).not.toBeNull();
  const row = [...code.element.querySelectorAll<HTMLButtonElement>(".code-pr-row")][0];
  await act(async () => row?.click());
  expect(code.places.at(-1)).toEqual({ pr: "mweb00000001" });
});

test("an open picker reads the labels once, however often the tab draws again", async () => {
  const code = await setup({}, thread, (member) =>
    member === "labelCandidates"
      ? {
          candidates: [{ name: "bug", color: "d73a4a", description: null, applied: true }],
          truncated: false,
        }
      : null,
  );
  await act(async () => button(code.element, "Change labels")?.click());
  // The detail and the activity arrive again while it is open.
  await code.set("shown", shown({ title: "Fix login again" }));
  await code.set("shown", shown({ title: "Fix login once more" }));
  expect(code.calls.filter(([member]) => member === "labelCandidates")).toHaveLength(1);
});

test("rows on screen hold their pull requests, and synced says the stalest read", async () => {
  const now = Date.now();
  const code = await setup(
    {
      pullRequests: twoPrs,
      prStatuses: {
        [prKey(ref)]: { ...live(status()), readAt: now - 10_000 },
        [prKey(other)]: { ...live(status()), readAt: now - 5 * 60_000 },
      },
    },
    two,
  );
  expect(code.follows.filter(([member]) => member === "live").map(([, at]) => at)).toEqual([
    { threadId: thread.id, membershipId: "mweb00000001" },
    { threadId: thread.id, membershipId: "mapi00000001" },
  ]);
  expect(code.element.querySelector(".code-pr-list-foot")?.textContent).toContain(
    "synced 5 min ago",
  );
});

test("a merged pull request the lane no longer reads is merged, not waiting", async () => {
  const code = await setup(
    {
      pullRequests: {
        mweb00000001: { ref, branch: "code/x", mergedAt: null },
        mapi00000001: { ref: other, branch: "code/y", mergedAt: "2026-11-13T00:00:00.000Z" },
      },
      prStatuses: { [prKey(ref)]: live(status()) },
    },
    two,
  );
  const states = [...code.element.querySelectorAll(".code-pr-row .code-pr-state")];
  expect(states.map((each) => each.getAttribute("aria-label"))).toEqual(["Open", "Merged"]);
  expect(code.element.textContent).toContain("1 open · 2 of 2 repositories");
});

// The Code tab: a page of the diff with two files, the second's hunk lower
// in the file, so unchanged lines above it fold.
const codeFile = (path: string, start: number, lines: readonly [string, string][]) => ({
  path,
  from: null,
  status: "modified",
  kind: "text",
  additions: lines.filter(([kind]) => kind === "add").length,
  deletions: lines.filter(([kind]) => kind === "del").length,
  pair: `${path}:${path}`,
  test: false,
  withheld: false,
  revision: `blob-${path}`,
  lines: {
    kind: "text",
    hunks: [
      {
        id: `${path}-h1`,
        folded: start - 1,
        lines: lines.reduce<{ old: number; now: number; out: unknown[] }>(
          (acc, [kind, text]) => {
            const old = kind === "add" ? null : acc.old;
            const now = kind === "del" ? null : acc.now;
            acc.out.push({ kind, text, old, new: now });
            if (kind !== "add") acc.old += 1;
            if (kind !== "del") acc.now += 1;
            return acc;
          },
          { old: start, now: start, out: [] },
        ).out,
      },
    ],
  },
});
const codePage = {
  value: {
    files: [
      codeFile("src/login.ts", 1, [
        ["context", "import x"],
        ["del", "old"],
        ["add", "new"],
      ]),
      codeFile("src/words.ts", 4, [
        ["context", "four"],
        ["add", "five"],
      ]),
    ],
    next: null,
    withheldPart: false,
    withheldReadable: true,
  },
  readAt: 1,
  failure: null,
};
const noMarks = { value: { files: [], truncated: false }, readAt: 1, failure: null };
const codeStates = {
  diff: codePage,
  viewed: noMarks,
  diffLayout: "stacked",
  diffWrap: true,
  diffWhitespace: false,
  diffHideTests: false,
  diffColors: "red-green",
};
const wait = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));

test("Code reads its diff and marks only while its tab shows, and keeps them meanwhile", async () => {
  const code = await setup(codeStates, thread, () => null, { prTab: "code" });
  expect(code.listening("diff")).toBeGreaterThan(0);
  expect(code.listening("viewed")).toBeGreaterThan(0);
  const tab = (value: string) =>
    act(async () =>
      code.element
        .querySelector<HTMLInputElement>(`.code-pr-tabs input[value="${value}"]`)
        ?.click(),
    );
  await tab("summary");
  expect(code.listening("diff")).toBe(0);
  expect(code.listening("viewed")).toBe(0);
  // Hidden, what it read stays drawn; back, it reads again.
  expect(code.element.textContent).toContain("src/words.ts");
  await tab("code");
  expect(code.listening("diff")).toBeGreaterThan(0);
});

test("a live full patch replaces the patch loaded for a withheld file", async () => {
  const path = "src/login.ts";
  const page = (file: ReturnType<typeof codeFile>) => ({
    ...codePage,
    value: { ...codePage.value, files: [file] },
  });
  const withheld = { ...codeFile(path, 1, []), withheld: true };
  const expanded = codeFile(path, 1, [["add", "expanded copy"]]);
  const code = await setup(
    { ...codeStates, diff: page(withheld) },
    thread,
    (member) => (member === "diffFile" ? expanded : null),
    { prTab: "code" },
  );
  await act(async () => button(code.element, "Load diff")?.click());
  expect(code.element.textContent).toContain("expanded copy");
  await code.set("diff", page(codeFile(path, 1, [["add", "fresh copy"]])));
  expect(code.element.textContent).toContain("fresh copy");
  expect(code.element.textContent).not.toContain("expanded copy");
});

test("while its diff is read, Code says the file count the header knows, never 0 files", async () => {
  const { diff: _unread, ...reading } = codeStates;
  const code = await setup(reading, thread, () => null, { prTab: "code" });
  expect(code.element.textContent).toContain("Loading pull request diff");
  expect(code.element.querySelector(".code-pr-code-count")?.textContent).toBe("2 files");
});

test("Add to review is offered on the diff's lines, never on unchanged lines unfolded", async () => {
  const code = await setup(
    codeStates,
    thread,
    (member) => (member === "unfold" ? ["one", "two", "three"] : null),
    { prTab: "code" },
  );
  const pluses = () => code.element.querySelectorAll("button.code-comment").length;
  // Three lines and two: each line of a hunk takes a comment.
  expect(pluses()).toBe(5);
  await act(async () => button(code.element, "Show unchanged lines")?.click());
  await wait(0);
  expect(code.element.textContent).toContain("three");
  expect(pluses()).toBe(5);
});

test("reopening Code after a viewed write waits to show the affected checkboxes", async () => {
  const box = (element: HTMLElement) =>
    element.querySelector<HTMLInputElement>('input[aria-label="Viewed src/login.ts"]');
  const first = await setup(codeStates, thread, () => null, { prTab: "code" });
  expect(box(first.element)?.checked).toBe(false);
  await first.gone();
  const returned = await setup(
    {
      ...codeStates,
      viewed: null,
      readCache: { scope: 0, floor: 0, writes: { [`viewed:${prKey(ref)}`]: 1 } },
    },
    thread,
    () => null,
    { prTab: "code" },
  );
  expect(box(returned.element)).toBeNull();
  await returned.set("viewed", {
    value: { truncated: false, files: [{ path: "src/login.ts", state: "viewed" }] },
    readAt: 2,
    failure: null,
  });
  expect(box(returned.element)?.checked).toBe(true);
});

test("Viewed ticks pressed while a write goes wait for it, then go", async () => {
  let release: () => void = () => {};
  const writes: unknown[] = [];
  const code = await setup(
    codeStates,
    thread,
    (member, input) => {
      if (member !== "markViewed") return null;
      writes.push(input);
      return writes.length === 1
        ? new Promise<null>((resolve) => {
            release = () => resolve(null);
          })
        : null;
    },
    { prTab: "code" },
  );
  const box = (path: string) =>
    code.element.querySelector<HTMLInputElement>(`input[aria-label="Viewed ${path}"]`);
  await act(async () => box("src/login.ts")?.click());
  await wait(450);
  expect(writes).toHaveLength(1);
  await act(async () => box("src/words.ts")?.click());
  await wait(450);
  // Still one going: the second waits, shown ticked.
  expect(writes).toHaveLength(1);
  expect(box("src/words.ts")?.checked).toBe(true);
  await act(async () => release());
  await wait(450);
  expect(writes).toHaveLength(2);
  expect(JSON.stringify(writes[1])).toContain("src/words.ts");
  expect(box("src/words.ts")?.checked).toBe(true);
});

test("a deleted file's tick sends its revision as none, never leaving it to be read again", async () => {
  const writes: unknown[] = [];
  const gone = {
    ...codeFile("src/gone.ts", 1, [["del", "old"]]),
    status: "deleted",
    revision: null,
  };
  const code = await setup(
    { ...codeStates, diff: { ...codePage, value: { ...codePage.value, files: [gone] } } },
    thread,
    (member, input) => {
      if (member === "markViewed") writes.push(input);
      return null;
    },
    { prTab: "code" },
  );
  await act(async () =>
    code.element.querySelector<HTMLInputElement>('input[aria-label="Viewed src/gone.ts"]')?.click(),
  );
  await wait(450);
  expect(writes).toHaveLength(1);
  expect((writes[0] as { files: unknown[] }).files).toEqual([
    { path: "src/gone.ts", viewed: true, revision: null },
  ]);
});

test("one commit's scope ticks on GitHub, as T3, and only shows Bitbucket's marks", async () => {
  const github = await setup(codeStates, thread, () => null, { prTab: "code", prCommit: HEAD });
  const box = (code: typeof github) =>
    code.element.querySelector<HTMLInputElement>('input[aria-label="Viewed src/login.ts"]');
  expect(box(github)?.disabled).toBe(false);
  await github.gone();
  // Code keeps Bitbucket's marks with the head's revision: read-only in a commit.
  const bitbucket = await setup(
    {
      ...codeStates,
      shown: shown({
        capabilities: { ...capabilitiesOf("github.com"), viewedFiles: "environment" },
      }),
    },
    thread,
    () => null,
    { prTab: "code", prCommit: HEAD },
  );
  expect(box(bitbucket)?.disabled).toBe(true);
});

test.each([
  ["at the top when its lines ran past it", -500, 0],
  ["where it was when that was in view", 9, 9],
])("Collapse all keeps the header of the file in view %s", async (_where, was, stays) => {
  const code = await setup(codeStates, thread, () => null, { prTab: "code" });
  const view = code.element.querySelector<HTMLElement>(".code-pr-code-scroll");
  const [before, seen] = code.element.querySelectorAll<HTMLElement>(".code-file");
  if (!view || !before || !seen) throw new Error("Code isn't drawn");
  // jsdom lays nothing out: the scroller starts 100 px down the window, and
  // folding the file before, 12 px above, takes 2,000 px from above the one in view.
  const place = (element: HTMLElement, top: () => number, height: number) => {
    element.getBoundingClientRect = () =>
      ({ top: 100 + top(), bottom: 100 + top() + height }) as DOMRect;
  };
  view.scrollTop = 3_000;
  const seenTop = () => was + (seen.dataset.folded ? -2_000 : 0) - (view.scrollTop - 3_000);
  place(view, () => 0, 800);
  place(before, () => seenTop() - 2_000, 1_988);
  place(seen, seenTop, 900);
  await act(async () => button(code.element, "Collapse all files")?.click());
  expect(seen.dataset.folded).toBe("true");
  expect(seenTop()).toBe(stays);
  // Expand all leaves the place to the browser.
  const left = view.scrollTop;
  await act(async () => button(code.element, "Expand all files")?.click());
  expect(view.scrollTop).toBe(left);
});

test("a line comment written before a push waits to be placed again, and no review sends it", async () => {
  const key = prKey(ref);
  reviewStore.add(key, {
    id: "older-1",
    path: "src/login.ts",
    position: { _tag: "added", newLine: 3 },
    body: "Written on the old head",
    head: NEXT,
  });
  try {
    const code = await setup(codeStates, thread, () => null, { prTab: "code" });
    expect(code.element.textContent).toContain(
      "Written on src/login.ts:3 before the last push. Not sent: place it again",
    );
    await act(async () => button(code.element, "Review pull request, 1 comment pending")?.click());
    expect(dialog().textContent).toContain("A line comment was written before the last push.");
    expect(button(dialog(), "Submit review")?.disabled).toBe(true);
  } finally {
    reviewStore.clear(key);
  }
});

test("a link into the pull request's own lines opens them in Code, not on GitHub", async () => {
  const digest = createHash("sha256").update("src/login.ts").digest("hex");
  const read = activity();
  const linked = {
    ...read,
    comments: [
      comment(
        "IC_9",
        "monalisa",
        5,
        `See https://github.com/acme/app/pull/7/files#diff-${digest}R2`,
      ),
    ],
  };
  Element.prototype.scrollIntoView ??= () => {};
  const code = await setup({ ...codeStates, shown: shown({}, linked) });
  const link = [...code.element.querySelectorAll("a")].find((each) =>
    each.getAttribute("href")?.includes(`diff-${digest}`),
  );
  await act(async () => link?.click());
  expect(code.opened).toEqual([]);
  expect(code.places).toContainEqual({ prTab: "code" });
  await wait(300);
  const row = code.element.querySelector(
    `[data-anchor="code-pr-file-${encodeURIComponent("src/login.ts")}"] [data-new-line="2"]`,
  );
  expect(row?.getAttribute("data-revealed")).toBe("true");
});

test("a link to lines of a long file draws it to them at once", async () => {
  const digest = createHash("sha256").update("src/long.ts").digest("hex");
  const body = `See https://github.com/acme/app/pull/7/files#diff-${digest}R1990-R2010`;
  const lines = Array.from(
    { length: 3_000 },
    (_, at) => ["add", `line ${at + 1}`] as [string, string],
  );
  const file = codeFile("src/long.ts", 1, lines);
  const diff = { ...codePage, value: { ...codePage.value, files: [file] } };
  Element.prototype.scrollIntoView ??= () => {};
  const read = { ...activity(), comments: [comment("IC_9", "monalisa", 5, body)] };
  const code = await setup({ ...codeStates, diff, shown: shown({}, read) });
  const link = [...code.element.querySelectorAll("a")].find((each) =>
    each.getAttribute("href")?.includes(`diff-${digest}`),
  );
  // Lines drawn at once: a step's, unless the link asks for more.
  let most = 0;
  const count = () => code.element.querySelectorAll("[data-new-line]").length;
  let before = count();
  const watch = new MutationObserver(() => {
    most = Math.max(most, count() - before);
    before = count();
  });
  watch.observe(code.element, { childList: true, subtree: true });
  await act(async () => link?.click());
  await vi.waitFor(
    () => expect(code.element.querySelectorAll("[data-revealed]")).toHaveLength(21),
    { timeout: 20_000 },
  );
  watch.disconnect();
  expect(most).toBeGreaterThan(1_000);
}, 30_000);

test("a line comment still being written when a push lands waits to be placed again", async () => {
  const key = prKey(ref);
  const code = await setup(codeStates, thread, () => null, { prTab: "code" });
  const file = code.element.querySelector<HTMLElement>('section[aria-label="src/login.ts"]');
  await act(async () => button(file as HTMLElement, "Comment on line 2")?.click());
  await typeInto(
    file?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment on src/login.ts:2"]'),
    "Half a thought",
  );
  await code.set("shown", shown({ head: NEXT }));
  expect(code.element.textContent).toContain(
    "Written on src/login.ts:2 before the last push. Not sent: place it again",
  );
  expect(code.element.textContent).toContain("Half a thought");
  reviewStore.clear(key);
});

test("a review begun before a push waits for the person before it goes", async () => {
  const key = prKey(ref);
  const code = await setup({}, thread, () => null);
  await act(async () => button(code.element, "Comment on pull request")?.click());
  await act(async () =>
    code.element.querySelector<HTMLInputElement>('input[value="review"]')?.click(),
  );
  await typeInto(
    dialog().querySelector<HTMLTextAreaElement>('textarea[aria-label="Review summary"]'),
    "Reviewed at the first head",
  );
  expect(button(dialog(), "Submit review")?.disabled).toBe(false);
  await code.set("shown", shown({ head: NEXT }));
  expect(dialog().textContent).toContain("This review was begun before the last push.");
  expect(button(dialog(), "Submit review")?.disabled).toBe(true);
  await act(async () => button(dialog(), "Review the new changes")?.click());
  expect(button(dialog(), "Submit review")?.disabled).toBe(false);
  reviewStore.landed(key, [], "Reviewed at the first head");
});

test("a fork's workflows waiting show Approve workflows to run, which asks once more", async () => {
  const code = await setup({
    shown: shown({
      fork: { repository: "octocat/app", maintainerEdits: false },
      workflowApprovals: 2,
    }),
  });
  const approve = () =>
    button(code.element, "Approve workflows to run") ?? button(code.element, "Confirm approve?");
  await act(async () => approve()?.click());
  expect(approve()?.getAttribute("aria-label")).toBe("Confirm approve?");
  expect(code.calls.some(([member]) => member === "approveWorkflows")).toBe(false);
  await act(async () => approve()?.click());
  expect(code.calls.filter(([member]) => member === "approveWorkflows").at(-1)?.[1]).toMatchObject({
    head: HEAD,
  });
});

test("the drafts waiting for a review show in Code's toolbar, and open the review form", async () => {
  const key = prKey(ref);
  reviewStore.add(key, {
    id: "draft-1",
    path: "src/login.ts",
    position: { _tag: "added", newLine: 2 },
    body: "Why the new name?",
    head: HEAD,
  });
  try {
    const code = await setup(codeStates, thread, () => null, { prTab: "code" });
    const review = button(code.element, "Review · 1 draft");
    expect(review).toBeDefined();
    await act(async () => review?.click());
    expect(dialog().querySelector('textarea[aria-label="Review summary"]')).not.toBeNull();
  } finally {
    reviewStore.clear(key);
  }
});

test("on a phone the thread's pull request has no title of its own, says what holds it up, and its acts join the thread's title menu", async () => {
  const code = await setup({}, thread, () => null, {}, true);
  expect(code.element.querySelector(".code-pr-phone-title")).toBeNull();
  expect(code.element.querySelector(".code-pr-crumbs")).toBeNull();
  expect(code.element.querySelector(".code-pr-hold")).not.toBeNull();
  expect(threadMenu).toContain("Edit title");
  expect(threadMenu).toContain("Copy link");
  // Its one act is in the dock, beside Write a comment.
  expect(code.frame.actions().dock).toBeDefined();
  expect(button(document.body, "Write a comment")).toBeDefined();
});

test("on a phone, with the thread's panel put away, its pull request's acts leave the title's menu and the dock", async () => {
  const code = await setup({}, thread, () => null, {}, true);
  expect(threadMenu).toContain("Copy link");
  await act(async () => code.frame.setEndPanel(false));
  expect(threadMenu).toEqual([]);
  expect(button(document.body, "Write a comment")).toBeUndefined();
  // Shown again, they come back.
  await act(async () => code.frame.setEndPanel(true));
  expect(threadMenu).toContain("Copy link");
  expect(button(document.body, "Write a comment")).toBeDefined();
});

test("in the hand a pull request out of sight isn't followed, and is again as it comes back", async () => {
  const code = await setup({}, thread, () => null, {}, "hand");
  expect([code.listening("live"), code.listening("shown")]).toEqual([1, 1]);
  await act(async () => code.frame.setEndPanel(false));
  expect([code.listening("live"), code.listening("shown")]).toEqual([0, 0]);
  await act(async () => code.frame.setEndPanel(true));
  expect([code.listening("live"), code.listening("shown")]).toEqual([1, 1]);
  expect(code.element.querySelector(".code-pr-hold")).not.toBeNull();
  await code.gone();
  const list = await setup({ pullRequests: twoPrs }, two, () => null, {}, "hand");
  expect(list.listening("live")).toBe(2);
  await act(async () => list.frame.setEndPanel(false));
  expect(list.listening("live")).toBe(0);
});

const written = {
  guide: {
    headSha: HEAD,
    generatedAt: at(1),
    writer: { engine: "claude", model: "Opus" },
    stops: [
      {
        title: "The login",
        summary: "It checks the password first.",
        attention: null,
        excerpts: [{ path: "src/login.ts", side: "new", start: 3, end: 6, caption: "" }],
        files: [],
        notes: [],
        questions: [],
      },
    ],
  },
  run: null,
  currentHeadSha: HEAD,
};

test("in the hand a pull request's Code and Guide out of sight follow nothing, and keep what they had", async () => {
  for (const [prTab, reads, words, diff] of [
    ["code", ["diff", "viewed"], "src/words.ts", codePage],
    // Its tour follows the diff until it has the stop's files: here, not yet.
    ["guide", ["guide", "diff"], "It checks the password first.", null],
  ] as const) {
    const states = { ...codeStates, guide: written, diff };
    const code = await setup(states, thread, () => null, { prTab }, "hand");
    const follows = () => reads.map((read) => code.listening(read) > 0);
    expect(follows()).toEqual([true, true]);
    await act(async () => code.frame.setEndPanel(false));
    expect(follows()).toEqual([false, false]);
    expect(code.element.textContent).toContain(words);
    await act(async () => code.frame.setEndPanel(true));
    expect(follows()).toEqual([true, true]);
    await code.gone();
  }
});

test("a comment not sent is there again once the thread's pull request is left and opened", async () => {
  const code = await setup({ pullRequests: twoPrs }, two);
  const opens = () =>
    act(async () => code.element.querySelector<HTMLElement>(".code-pr-row")?.click());
  const field = () =>
    code.element.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Comment on this pull request"]',
    );
  await opens();
  await typeInto(field(), "Not yet sent");
  await act(async () => button(code.element, "Back to this thread's pull requests")?.click());
  expect(field()).toBeNull();
  await opens();
  expect(field()?.value).toBe("Not yet sent");
});

test("from Guide on a picked commit, opening a file goes to Code on every commit in one move of the thread's place", async () => {
  const code = await setup(
    {
      ...codeStates,
      guide: written,
      diff: {
        value: { files: [], next: null, withheldPart: false, withheldReadable: false },
        readAt: 1,
        failure: null,
      },
    },
    thread,
    () => null,
    { prTab: "guide", prCommit: "abcdef1" },
  );
  const before = code.places.length;
  const turn = () => act(async () => await new Promise((done) => setTimeout(done, 0)));
  await act(async () => button(code.element, "Open in Code")?.click());
  // It moves once the file's path is digested, on another thread; then a turn for any second move.
  while (code.places.length === before) await turn();
  await turn();
  // One change of the place, both at once: a second would start from the first's.
  expect(code.places.slice(before)).toEqual([{ prTab: "code", prCommit: undefined }]);
});
