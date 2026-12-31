// @vitest-environment jsdom
// The Pull requests page as the window draws it on a desktop: opening a pull
// request keeps the list mounted with its filters, keyboard focus
// moves into the detail and back to the row it came from, closing the last
// pull request clears the strip, unsent comments survive returning to the list,
// and Escape respects fields and window focus.
import { testClient, testFrame, testPeers } from "@matter/testing";
import { act, Suspense } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  capabilitiesOf,
  gitHubViewerPermissions,
  type PrActivity,
  type PrDetail,
} from "../../src/domain/prs/detail.ts";
import type { ListEntry } from "../../src/domain/prs/list.ts";
import { type PrStatus, prKey, prPage, ReadHead } from "../../src/domain/prs/model.ts";
import type { PrList } from "../../src/prs/list-service.ts";
import type { PrShown } from "../../src/prs/service.ts";
import type { Connection } from "../../src/stored/repositories.ts";
import ui from "../../ui/index.tsx";
import { forgetKept, keepScroll, takeScroll } from "../../ui/pulls/kept.ts";
import type { PullsParams } from "../../ui/pulls/place.ts";
import { mounted, typeInto } from "../mounted.tsx";
import { backend, button, PAGE_STATES } from "../thread/window-testing.tsx";

const HEAD = ReadHead.make("a".repeat(40));
const ref = { repo: { host: "github.com", owner: "acme", name: "app" }, number: 7 } as const;
const other = { repo: { host: "github.com", owner: "acme", name: "app" }, number: 12 } as const;
const url = prPage(ref);
const otherUrl = prPage(other);
const at = (minute: number) => new Date(Date.UTC(2026, 10, 13, 0, minute)).toISOString();

const entryOf = (target: typeof ref | typeof other, title: string, minute: number): ListEntry => ({
  ref: target,
  title,
  author: { id: "583231", name: "octocat" },
  headBranch: `code/pr-${target.number}`,
  baseBranch: "main",
  state: "closed",
  draft: false,
  mergeability: "mergeable",
  labels: [],
  createdAt: at(minute),
  updatedAt: at(minute),
});

const listOf = (entries: readonly ListEntry[]): PrList => ({
  hosts: [
    {
      host: "github.com",
      list: {
        authored: entries,
        reviewRequested: [],
        failures: [],
        more: false,
        capped: false,
      },
      readAt: 1,
      failure: null,
    },
  ],
});

const detail = (over: Partial<PrDetail> = {}): PrDetail => ({
  ref,
  title: "Fix login",
  body: "Fixes the login.",
  author: { id: "583231", name: "octocat" },
  state: "open",
  head: HEAD,
  headBranch: "code/pr-7",
  base: "main",
  createdAt: at(0),
  updatedAt: at(9),
  mergedAt: null,
  closedAt: null,
  additions: 12,
  deletions: 3,
  changedFiles: 2,
  reviewers: [],
  labels: [],
  mergeability: "mergeable",
  behindBy: 0,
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

const activity: PrActivity = {
  comments: [],
  threads: [],
  commits: [],
  threadsTruncated: false,
};

const shown: PrShown = {
  ref,
  page: url,
  detail: { value: detail(), readAt: 1, failure: null },
  activity: { value: activity, readAt: 1, failure: null },
  breakdown: { value: null, readAt: null, failure: null },
};

const status: PrStatus = {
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
};

const connection: Connection = {
  id: "c00000000001" as Connection["id"],
  authentication: { _tag: "github", credential: "gh" },
  account: { _tag: "verified", id: "583231", title: "octocat" },
};

/** Presses the button named `words` as Enter or Space does (`detail` 0);
 * one that isn't there fails the test at once, by its name. */
const press = (element: HTMLElement, words: string) =>
  act(async () => {
    const found = button(element, words);
    if (found === undefined) throw new Error(`No button “${words}”`);
    found.click();
  });

/** What has the focus, by name: its label, its pull request, or its class.
 * A name, not the node, so a failure says itself in a line. */
const focused = () => {
  const at = document.activeElement;
  return at?.getAttribute("aria-label") ?? at?.getAttribute("data-pr") ?? at?.className ?? null;
};

beforeEach(() => {
  globalThis.localStorage?.removeItem("code:pulls:beside");
  // Each test is a window just opened: nothing of the list kept from another.
  forgetKept();
});
afterEach(() => {
  globalThis.localStorage?.removeItem("code:pulls:beside");
});

async function setup(
  initial: PullsParams = {},
  {
    endPanel = true,
    onComment,
    compact = false,
    list = listOf([entryOf(ref, "Fix login", 9), entryOf(other, "Fix login redirect", 4)]),
    connections = [connection],
  }: {
    endPanel?: boolean;
    onComment?: () => Promise<boolean>;
    compact?: boolean;
    /** Null: Code hasn't said it yet. */
    list?: PrList | null;
    connections?: readonly Connection[];
  } = {},
) {
  const Places = ui.View;
  if (!Places) throw new Error("Code has no window");
  const code = backend(async (member) => {
    if (member === "stats") return { ok: true, value: { stats: [] } };
    if (member === "comment" && onComment !== undefined) {
      const ok = await onComment();
      if (!ok) return { ok: false, error: { code: "FAILED", message: "Host refused" } as never };
    }
    return { ok: true };
  });
  for (const [member, value] of Object.entries({
    ...PAGE_STATES,
    repositories: [
      {
        id: "rweb00000001",
        title: "app",
        source: { _tag: "remote", url: "https://github.com/acme/app" },
        trust: { _tag: "repository" },
      },
    ],
    connections,
    ...(list === null ? {} : { list }),
    shown,
    live: { status, readAt: 1, failure: null },
    // The detail's acts read it; unset, the detail waits for it for good.
    handedOff: [],
  }))
    await code.set(member, value);
  const frame = testFrame({ compact, endPanel });
  const computer = testPeers([{ name: "here", port: code.port, here: true }]);
  const win = computer.window(
    frame.wrap(
      <Suspense fallback={<p>Waiting</p>}>
        <Places client={testClient()} />
      </Suspense>,
    ),
    { at: { view: "pulls", params: initial } },
  );
  const { element } = await mounted(win.element);
  return {
    ...code,
    frame,
    element,
    location: () => win.location,
    navigate: (at: { view: string; params: object }) => act(async () => win.navigate(at as never)),
    /** Moves the window, inside an `act` the test holds. */
    move: (at: { view: string; params: object }) => win.navigate(at as never),
    navigations: () => win.navigationRequests,
    titles: win.titleChanges,
  };
}

test("from a filtered list, open by keyboard, return, and close the last pull request", async () => {
  const view = await setup({ state: "closed", query: "login" });
  const scroller = view.element.querySelector<HTMLDivElement>(".code-pulls-scroll");
  const row = view.element.querySelector<HTMLButtonElement>(
    `.code-pulls-row-button[data-pr="${prKey(ref)}"]`,
  );
  expect(scroller !== null, "the list scrolls").toBe(true);
  expect(row !== null, "#7's row is listed").toBe(true);
  const listKept = () => view.element.querySelector(".code-pulls-scroll") === scroller;
  await act(async () => {
    row?.focus();
    // Native keyboard activation on a button fires click with detail === 0.
    row?.click();
  });

  // The list stays mounted with its filters, and the keyboard moves into the detail.
  expect(listKept(), "the list stayed mounted").toBe(true);
  expect(view.location()?.params).toMatchObject({
    state: "closed",
    query: "login",
    opened: [url],
    active: url,
  });
  // Looked up each time: changing the layout draws a new box around the detail.
  const focusInDetail = () =>
    view.element.querySelector(".code-pulls-stage-detail")?.contains(document.activeElement);
  expect(focusInDetail(), "focus in the detail").toBe(true);

  // Switching to beside the list and back keeps an open title editor mounted
  // and moves keyboard focus to the layout toggle in the new strip.
  await press(view.element, "Edit title");
  const titleInput = view.element.querySelector('input[aria-label="Pull request title"]');
  expect(titleInput !== null, "the title editor is open").toBe(true);
  const titleKept = () =>
    view.element.querySelector('input[aria-label="Pull request title"]') === titleInput;
  await press(view.element, "Show beside the list");
  expect(titleKept(), "the title editor stayed mounted").toBe(true);
  expect(focused()).toBe("Fill the window");
  expect(listKept(), "the list stayed mounted").toBe(true);
  await press(view.element, "Fill the window");
  expect(titleKept(), "the title editor stayed mounted").toBe(true);
  expect(focused()).toBe("Show beside the list");

  // Returning to the list restores focus to the row it came from and hides the layout toggle.
  await press(view.element, "All pull requests");
  expect(listKept(), "the list stayed mounted").toBe(true);
  expect(focused()).toBe(prKey(ref));
  expect(button(view.element, "Show beside the list") === undefined).toBe(true);

  // Open a second PR, then close the active tab by keyboard: focus goes to the next detail.
  const otherRow = view.element.querySelector<HTMLButtonElement>(
    `.code-pulls-row-button[data-pr="${prKey(other)}"]`,
  );
  await act(async () => {
    otherRow?.focus();
    otherRow?.click();
  });
  expect(view.location()?.params).toMatchObject({ opened: [url, otherUrl], active: otherUrl });
  await press(view.element, "Close #12");
  expect(view.location()?.params).toMatchObject({ opened: [url], active: url });
  expect(focusInDetail(), "focus in the detail").toBe(true);

  // Closing the last opened pull request clears opened/active and drops the strip.
  await press(view.element, "Close #7");
  expect(view.location()?.params).toEqual({ state: "closed", query: "login" });
  expect(view.element.querySelector(".code-pulls-strip") === null, "the strip is gone").toBe(true);
  expect(listKept(), "the list stayed mounted").toBe(true);
  expect(focused()).toBe(prKey(ref));

  // Returning to a list that no longer contains the PR's row focuses the list itself.
  await act(async () => {
    row?.focus();
    row?.click();
  });
  await view.set("list", listOf([]));
  await press(view.element, "All pull requests");
  expect(focused()).toBe("code-pulls-stage-list");
});

test("Escape in a field or open menu leaves the pull request open; Escape in the pull request returns to the list", async () => {
  // Cross-window scoping (another Matter window active) is enforced by
  // `@matter/ui`'s `useWindowKeys` via `WindowFrameContext.active`, which
  // `testFrame()` hardcodes to `true` (and `@matter/ui/host` is private).
  const view = await setup({ opened: [url], active: url });
  const escapeOn = (target: EventTarget) =>
    act(async () => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
  const commentBox = () =>
    view.element.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Comment on this pull request"]',
    );

  // Escape in the comment textarea closes the composer without leaving the pull request,
  // and the unsent comment survives returning to the list and coming back.
  await press(view.element, "Comment on pull request");
  await typeInto(commentBox(), "Check the empty state");
  commentBox()?.focus();
  expect(focused()).toBe("Comment on this pull request");
  await escapeOn(commentBox() ?? document);
  expect(view.location()?.params).toMatchObject({ opened: [url], active: url });

  // Escape in another input (title editor) also leaves the pull request open.
  await press(view.element, "Edit title");
  const titleInput = view.element.querySelector<HTMLInputElement>(
    'input[aria-label="Pull request title"]',
  );
  expect(titleInput !== null, "the title editor is open").toBe(true);
  titleInput?.focus();
  await escapeOn(titleInput ?? document);
  expect(view.location()?.params).toMatchObject({ opened: [url], active: url });

  // Escape while an actions menu is open closes the menu without leaving the pull request.
  await press(view.element, "More pull request actions");
  const menu = document.querySelector('[role="menu"]');
  expect(menu !== null, "the actions menu is open").toBe(true);
  await escapeOn(menu ?? document);
  expect(document.querySelector('[role="menu"]') === null, "the menu closed").toBe(true);
  expect(view.location()?.params).toMatchObject({ opened: [url], active: url });

  // Escape while focus is in the pull request returns to the list.
  const detailBox = view.element.querySelector<HTMLElement>(".code-pulls-stage-detail");
  detailBox?.focus();
  expect(focused()).toBe("Pull request");
  await escapeOn(detailBox ?? document);
  expect(view.location()?.params).toEqual({ opened: [url] });
  expect(button(view.element, "All pull requests")?.getAttribute("aria-selected")).toBe("true");

  // Reopening the pull request preserves the unsent comment draft.
  await press(view.element, "#7 Fix login");
  await press(view.element, "Comment on pull request");
  expect(commentBox()?.value).toBe("Check the empty state");
});

test("Show beside the list and opening a row reveal a collapsed right panel", async () => {
  const view = await setup({ opened: [url], active: url }, { endPanel: false });
  await press(view.element, "Show beside the list");
  const panel = () => view.element.querySelector<HTMLElement>(".matter-end-panel");
  expect(panel()?.hidden).toBe(false);
  expect(button(view.element, "Fill the window") !== undefined).toBe(true);

  // Collapsing the right panel again, then opening another row, brings it back.
  await act(async () => view.frame.setEndPanel(false));
  expect(panel()?.hidden).toBe(true);
  const otherRow = view.element.querySelector<HTMLButtonElement>(
    `.code-pulls-row-button[data-pr="${prKey(other)}"]`,
  );
  await act(async () => otherRow?.click());
  expect(panel()?.hidden).toBe(false);
  expect(view.location()?.params).toMatchObject({ opened: [url, otherUrl], active: otherUrl });
});

test("sending clears the kept draft immediately, and a failed post restores it", async () => {
  let failNext = false;
  const view = await setup(
    { opened: [url], active: url },
    {
      onComment: () => (failNext ? Promise.resolve(false) : new Promise<boolean>(() => undefined)),
    },
  );
  const box = () =>
    view.element.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Comment on this pull request"]',
    );
  const posts = () => view.calls.filter(([member]) => member === "comment").length;
  await press(view.element, "Comment on pull request");
  await typeInto(box(), "Already sent");
  await press(view.element, "Comment");
  expect(posts()).toBe(1);
  // Leave the pull request mid-post: the kept draft is already cleared.
  await press(view.element, "All pull requests");
  await press(view.element, "#7 Fix login");
  await press(view.element, "Comment on pull request");
  expect(box()?.value).toBe("");

  // A failed post while staying on the pull request puts the live text back in the map.
  failNext = true;
  await typeInto(box(), "Try again");
  await press(view.element, "Comment");
  expect(posts()).toBe(2);
  expect(view.element.textContent?.includes("Could not post the comment."), "the post failed").toBe(
    true,
  );
  await press(view.element, "All pull requests");
  await press(view.element, "#7 Fix login");
  await press(view.element, "Comment on pull request");
  expect(box()?.value).toBe("Try again");
});

test("on a phone: no title or row of buttons, what waits for you first, one state in words, and one button for the filters", async () => {
  const open = (target: ListEntry["ref"], title: string, over: Partial<ListEntry>) => ({
    ...entryOf(ref, title, 1),
    ref: target,
    state: "open" as const,
    ...over,
  });
  const third = { ...ref, number: 30 };
  const fourth = { ...ref, number: 31 };
  const view = await setup(
    {},
    {
      compact: true,
      list: {
        hosts: [
          {
            host: "github.com",
            list: {
              authored: [
                open(ref, "Ready one", { reviewDecision: "approved", checks: "passing" }),
                open(other, "Failing one", { checks: "failing" }),
              ],
              reviewRequested: [
                open(third, "Asked of me", {}),
                { ...open(fourth, "Asked, merged", {}), state: "merged" },
              ],
              failures: [],
              more: false,
              capped: false,
            },
            readAt: 1,
            failure: null,
          },
        ],
      },
    },
  );
  expect(view.element.querySelector(".code-pulls-title")).toBeNull();
  expect(view.element.querySelector(".code-pulls-controls")).toBeNull();
  const groups = [...view.element.querySelectorAll<HTMLElement>(".code-pulls-group")].map(
    (group) => [
      group.querySelector("h2")?.textContent,
      [...group.querySelectorAll(".code-pulls-phone-line")].map((line) => line.textContent),
    ],
  );
  expect(groups).toEqual([
    ["Waiting for you", ["Failing oneChecks failed", "Asked of meReview"]],
    ["Yours", ["Ready oneReady to merge"]],
    ["Review requested", ["Asked, mergedMerged"]],
  ]);
  expect(view.element.querySelector(".code-pulls-phone-meta")?.textContent).toMatch(/^app #12 · /);
  // The sort and Refresh are in the one Filters button.
  await press(document.body, "Filters");
  const items = [...document.querySelectorAll('[role="menuitem"] .matter-action-label')].map(
    (each) => each.textContent,
  );
  expect(items[0]).toBe("Sort: Merge readiness");
  expect(items.at(-1)).toBe("Refresh");
});

test("on a phone a row opens its pull request as a page of its own, named for it, and the list comes back as it was left", async () => {
  const view = await setup({ state: "closed", query: "login" }, { compact: true });
  const row = view.element.querySelector<HTMLButtonElement>(
    `.code-pulls-phone-button[data-pr="${prKey(ref)}"]`,
  );
  await act(async () => row?.click());
  expect(view.location()).toMatchObject({ view: "pull", params: { page: url } });
  expect(view.element.querySelector(".code-pr-phone-title")?.textContent).toBe("Fix login");
  expect(view.titles.at(-1)).toBe("app · #7");
  // No strip of opened pull requests, no Maximise.
  expect(view.element.querySelector(".code-pulls-strip")).toBeNull();
  expect(button(view.element, "Maximise panel")).toBeUndefined();
  // Back goes to the list with no place of its own: it takes the one left.
  await view.navigate({ view: "pulls", params: {} });
  expect(view.location()).toEqual({ view: "pulls", params: { state: "closed", query: "login" } });
});

test("on a phone a place kept with a pull request open opens its page, its tab with it", async () => {
  const view = await setup({ opened: [url], active: url, tab: "timeline" }, { compact: true });
  expect(view.location()).toEqual({ view: "pull", params: { page: url, tab: "timeline" } });
});

test("a pull request's page made wide goes back to the list with it open", async () => {
  const view = await setup({}, { compact: false });
  await view.navigate({ view: "pull", params: { page: url, tab: "code" } });
  expect(view.location()).toMatchObject({
    view: "pulls",
    params: { opened: [url], active: url, tab: "code" },
  });
});

test("on a phone the pull request's one act is in the dock beside Write a comment, its other acts in the title's menu, and Merge asks first", async () => {
  const view = await setup({}, { compact: true });
  await view.navigate({ view: "pull", params: { page: url } });
  const said = view.frame.actions();
  expect(said.dock?.label).toBe("Merge");
  expect(button(document.body, "Write a comment")).toBeDefined();
  const menu = said.more.flat().map((each) => each.label);
  expect(menu.slice(0, 3)).toEqual(["Open app on GitHub", "Edit title", "Edit description"]);
  expect(menu).toContain("Close pull request");
  expect(menu).toContain("Copy link");
  // Nothing holds it up: a quiet Details, which opens the details sheet.
  const hold = view.element.querySelector<HTMLButtonElement>(".code-pr-hold");
  expect(hold?.textContent).toBe("Details");
  await act(async () => hold?.click());
  expect(
    document.querySelector('[role="dialog"][aria-label="Pull request details"]'),
  ).not.toBeNull();
  // Merge confirms in Matter's dialog before it merges.
  await act(async () => said.dock?.onSelect());
  expect(document.body.textContent).toContain("Merge #7?");
  expect(view.calls.some(([member]) => member === "merge")).toBe(false);
});

/** The open dialog that asks, and its button that confirms. */
const asking = () => document.querySelector<HTMLElement>(".matter-confirm-modal");
const confirmIn = (dialog: HTMLElement | null, words: string) =>
  [...(dialog?.querySelectorAll("button") ?? [])].find((each) => each.textContent === words);

test("on a phone a push while Merge asks closes the dialog, merges nothing and says why", async () => {
  const view = await setup({}, { compact: true });
  await view.navigate({ view: "pull", params: { page: url } });
  await act(async () => view.frame.actions().dock?.onSelect());
  expect(asking()?.textContent).toContain(`Merge at ${HEAD.slice(0, 7)}`);
  // A push lands: the head the person was asked about is gone.
  const pushed = ReadHead.make("c".repeat(40));
  await act(async () =>
    view.set("shown", { ...shown, detail: { ...shown.detail, value: detail({ head: pushed }) } }),
  );
  expect(asking()).toBeNull();
  expect(view.element.textContent).toContain("Nothing was done: the pull request changed");
  expect(view.calls.some(([member]) => member === "merge")).toBe(false);
});

test("on a phone two quick taps on Confirm merge once, at the head asked about", async () => {
  const view = await setup({}, { compact: true });
  await view.navigate({ view: "pull", params: { page: url } });
  await act(async () => view.frame.actions().dock?.onSelect());
  const confirm = confirmIn(asking(), "Merge");
  await act(async () => {
    confirm?.click();
    confirm?.click();
  });
  const merges = view.calls.filter(([member]) => member === "merge");
  expect(merges).toHaveLength(1);
  expect(merges[0]?.[1]).toMatchObject({ head: HEAD, auto: false });
});

test("on a phone the kept list comes back only once the page knows it is a phone, and a list cleared later stays cleared", async () => {
  const view = await setup({ state: "closed", query: "login" }, { compact: true });
  await view.navigate({ view: "pull", params: { page: url } });
  // The list opens before the window says it is compact: nothing taken yet.
  await act(async () => {
    view.frame.setCompact(false);
    view.move({ view: "pulls", params: {} });
  });
  expect(view.location()).toEqual({ view: "pulls", params: {} });
  await act(async () => view.frame.setCompact(true));
  expect(view.location()).toEqual({ view: "pulls", params: { state: "closed", query: "login" } });
  // Cleared to its defaults by the person, it stays so.
  await view.navigate({ view: "pulls", params: {} });
  expect(view.location()).toEqual({ view: "pulls", params: {} });
});

test("a list's scroll comes back only to the list it was taken from, once", () => {
  keepScroll({ state: "closed" }, 240);
  expect(takeScroll({})).toBe(0);
  expect(takeScroll({ state: "closed", opened: [url], active: url })).toBe(0);
  expect(takeScroll({ state: "closed" })).toBe(240);
  expect(takeScroll({ state: "closed" })).toBe(0);
});

test("on a phone an address that is no pull request stays in the list", async () => {
  const nowhere = "https://example.com/not/a/pull/request";
  const view = await setup({ opened: [nowhere], active: nowhere }, { compact: true });
  expect(view.location()?.view).toBe("pulls");
  await view.navigate({ view: "pull", params: { page: nowhere } });
  expect(view.location()?.view).toBe("pulls");
  expect(view.location()?.params).not.toHaveProperty("active");
});

test("narrowed and widened again, an unsent comment and the other opened pull requests stay", async () => {
  const view = await setup({ opened: [otherUrl, url], active: url });
  await press(view.element, "Comment on pull request");
  await typeInto(
    view.element.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Comment on this pull request"]',
    ),
    "Half a thought",
  );
  await act(async () => view.frame.setCompact(true));
  expect(view.location()).toMatchObject({ view: "pull", params: { page: url } });
  await act(async () => view.frame.setCompact(false));
  expect(view.location()).toMatchObject({
    view: "pulls",
    params: { opened: [otherUrl, url], active: url },
  });
  await press(view.element, "Comment on pull request");
  expect(
    view.element.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Comment on this pull request"]',
    )?.value,
  ).toBe("Half a thought");
});

test("from Guide on a picked commit, opening a file goes to Code on every commit in one move", async () => {
  const view = await setup({}, { compact: true });
  await view.set("guide", {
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
  });
  await view.set("diff", {
    value: { files: [], next: null, withheldPart: false, withheldReadable: false },
    readAt: 1,
    failure: null,
  });
  await view.navigate({ view: "pull", params: { page: url, tab: "guide", commit: "abcdef1" } });
  const before = view.navigations().length;
  await press(view.element, "Open in Code");
  // The path's digest comes first, from a thread of its own.
  await act(() =>
    vi.waitFor(() =>
      expect(view.location()).toEqual({ view: "pull", params: { page: url, tab: "code" } }),
    ),
  );
  expect(view.navigations().length - before).toBe(1);
});

/** The other host, connected. */
const bitbucket: Connection = {
  id: "c00000000002" as Connection["id"],
  authentication: { _tag: "bitbucket", email: "ada@example.com" },
  account: { _tag: "verified", id: "{1}", title: "Ada" },
};
const theirs = {
  ...entryOf(ref, "Speed up the build", 6),
  ref: { repo: { host: "bitbucket.org", owner: "acme", name: "api" }, number: 3 },
} as const satisfies ListEntry;
/** GitHub's `entries`, and Bitbucket's once it has answered. */
const bothOf = (entries: readonly ListEntry[], answered?: readonly ListEntry[]): PrList => ({
  hosts: [
    ...listOf(entries).hosts,
    ...listOf(answered ?? []).hosts.map((each) => ({
      ...each,
      host: "bitbucket.org" as const,
      ...(answered === undefined ? { list: null, readAt: null } : {}),
    })),
  ],
});
const rowsDrawn = (element: HTMLElement) =>
  [...element.querySelectorAll<HTMLElement>(".code-pulls-row-button")].map((row) => row.dataset.pr);

test("a host's rows show while the other is read, which the page says until it answers", async () => {
  const mine = entryOf(ref, "Fix login", 9);
  const view = await setup({}, { list: bothOf([mine]), connections: [connection, bitbucket] });
  expect(rowsDrawn(view.element)).toEqual([prKey(ref)]);
  expect(view.element.textContent).toContain("Still reading Bitbucket");

  // Refreshed over or opened again, the host read before keeps its rows.
  await view.set("list", bothOf([mine], [theirs]));
  expect(rowsDrawn(view.element)).toEqual([prKey(ref), prKey(theirs.ref)]);
  expect(view.element.textContent).not.toContain("Still reading");
  await view.set("list", bothOf([mine]));
  expect(rowsDrawn(view.element)).toEqual([prKey(ref), prKey(theirs.ref)]);
});

test("none on one host isn't none at all while the other is read", async () => {
  const view = await setup({}, { list: bothOf([]), connections: [connection, bitbucket] });
  expect(view.element.querySelector(".code-pulls-ghost") !== null, "still loading").toBe(true);
  expect(view.element.textContent).not.toContain("No pull requests");
  await view.set("list", bothOf([], []));
  expect(view.element.textContent).toContain("No pull requests");
});

/** Both hosts' list, Bitbucket's part changed. */
const withTheirs = (
  entries: readonly ListEntry[],
  over: Partial<PrList["hosts"][number]>,
): PrList => ({
  hosts: bothOf(entries).hosts.map((each, at) => (at === 1 ? { ...each, ...over } : each)),
});
const BOTH = [connection, bitbucket];
const LOAD_MORE = "Load more pull requests";

test("opened again, the page says who is still read, and offers Load more once it works", async () => {
  const mine = entryOf(ref, "Fix login", 9);
  const whole = bothOf([mine], [theirs]);
  const more = {
    hosts: whole.hosts.map((each) => ({
      ...each,
      list: each.list === null ? null : { ...each.list, more: each.host === "bitbucket.org" },
    })),
  };
  const view = await setup({}, { list: more, connections: BOTH });
  expect(button(view.element, LOAD_MORE) !== undefined, "Load more is offered").toBe(true);
  // Code reads the list from its start: Bitbucket hasn't answered it yet.
  await view.set("list", bothOf([mine]));
  expect(rowsDrawn(view.element)).toEqual([prKey(ref), prKey(theirs.ref)]);
  expect(view.element.textContent).toContain("Still reading Bitbucket");
  expect(button(view.element, LOAD_MORE) === undefined, "no Load more meanwhile").toBe(true);
  await view.set("list", more);
  expect(view.element.textContent).not.toContain("Still reading");
  expect(button(view.element, LOAD_MORE) !== undefined, "Load more is back").toBe(true);
});

test("opened again before Code says its list, a host not yet read isn't taken for none", async () => {
  await setup({}, { list: bothOf([]), connections: BOTH });
  const again = await setup({}, { list: null, connections: BOTH });
  expect(again.element.querySelector(".code-pulls-ghost") !== null, "still loading").toBe(true);
  expect(again.element.textContent).not.toContain("No pull requests");
});

test("a host that isn't connected isn't said to be read", async () => {
  const view = await setup(
    {},
    { list: bothOf([entryOf(ref, "Fix login", 9)]), connections: [connection] },
  );
  expect(view.element.textContent).toContain("Bitbucket isn't connected");
  expect(view.element.textContent).not.toContain("Still reading");
});

test("a host's failed first read is said beside a host still read, with no rows it never had", async () => {
  const failure = {
    code: "HOST_UNREACHABLE",
    reason: "GitHub couldn't be reached.",
    at: 1,
  };
  const reading = bothOf([]);
  const list = {
    hosts: reading.hosts.map((each, at) =>
      at === 0 ? { ...each, list: null, readAt: null, failure } : each,
    ),
  } as unknown as PrList;
  const view = await setup({}, { list, connections: BOTH });
  const alert = () => view.element.querySelector('.code-pulls-banner[role="alert"]')?.textContent;
  expect(alert()).toContain("GitHub couldn't be reached.");
  expect(alert()).not.toContain("last read");
  expect(view.element.querySelector(".code-pulls-ghost") !== null, "still loading").toBe(true);

  // One that had rows says they are the last read.
  await view.set("list", withTheirs([], { ...bothOf([], [theirs]).hosts[1], failure } as never));
  expect(alert()).toContain("Showing the pull requests last read.");
});

test("a search with nothing yet says it searches while a host is read", async () => {
  const view = await setup({ query: "login" }, { list: bothOf([]), connections: BOTH });
  expect(view.element.textContent).toContain("Searching every host for “login”");
  await view.set("list", bothOf([], []));
  expect(view.element.textContent).toContain("Nothing matches “login”");
});
