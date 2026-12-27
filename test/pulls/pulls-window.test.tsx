// @vitest-environment jsdom
// The Pull requests page as the window draws it on a desktop: opening a pull
// request keeps the list mounted with its scroll and filters, keyboard focus
// moves into the detail and back to the row it came from, closing the last
// pull request clears the strip, unsent comments survive returning to the list,
// and Escape respects fields and window focus.
import { testClient, testFrame, testPeers } from "@matter/testing";
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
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
import type { PullsParams } from "../../ui/pulls/place.ts";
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

const typeIn = (field: HTMLTextAreaElement | null | undefined, text: string) =>
  act(async () => {
    if (field == null) return;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

let gone: (() => Promise<void>) | undefined;
beforeEach(() => {
  globalThis.localStorage?.removeItem("code:pulls:beside");
});
afterEach(async () => {
  await gone?.();
  gone = undefined;
  globalThis.localStorage?.removeItem("code:pulls:beside");
});

async function setup(
  initial: PullsParams = {},
  { endPanel = true, onComment }: { endPanel?: boolean; onComment?: () => Promise<boolean> } = {},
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
    connections: [connection],
    list: listOf([entryOf(ref, "Fix login", 9), entryOf(other, "Fix login redirect", 4)]),
    shown,
    live: { status, readAt: 1, failure: null },
  }))
    await code.set(member, value);
  const frame = testFrame({ compact: false, endPanel });
  const computer = testPeers([{ name: "here", port: code.port, here: true }]);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const win = computer.window(
    frame.wrap(
      <Suspense fallback={<p>Waiting</p>}>
        <Places client={testClient()} />
      </Suspense>,
    ),
    { at: { view: "pulls", params: initial } },
  );
  await act(async () => root.render(win.element));
  gone = async () => {
    await act(async () => root.unmount());
    element.remove();
  };
  return {
    ...code,
    frame,
    element,
    location: () => win.location,
  };
}

test("from a scrolled, filtered list, open by keyboard, return, and close the last pull request", async () => {
  const view = await setup({ state: "closed", query: "login" });
  const scroller = view.element.querySelector<HTMLDivElement>(".code-pulls-scroll");
  expect(scroller).not.toBeNull();
  if (scroller === null) return;
  scroller.scrollTop = 180;

  const row = view.element.querySelector<HTMLButtonElement>(
    `.code-pulls-row-button[data-pr="${prKey(ref)}"]`,
  );
  expect(row).not.toBeNull();
  await act(async () => {
    row?.focus();
    // Native keyboard activation on a button fires click with detail === 0.
    row?.click();
  });

  // The list stays mounted under the same parent with its scroll and filters intact.
  expect(view.element.querySelector(".code-pulls-scroll")).toBe(scroller);
  expect(scroller.scrollTop).toBe(180);
  expect(view.location()?.params).toMatchObject({
    state: "closed",
    query: "login",
    opened: [url],
    active: url,
  });
  // Opening by keyboard moves focus into the detail.
  const detailBox = view.element.querySelector<HTMLElement>(".code-pulls-stage-detail");
  expect(detailBox?.contains(document.activeElement)).toBe(true);
  expect(button(view.element, "Show beside the list")).toBeDefined();

  // Switching to beside the list and back keeps an open title editor mounted
  // and moves keyboard focus to the layout toggle in the new strip.
  await act(async () => button(view.element, "Edit title")?.click());
  const titleInput = view.element.querySelector<HTMLInputElement>(
    'input[aria-label="Pull request title"]',
  );
  expect(titleInput).not.toBeNull();
  await act(async () => button(view.element, "Show beside the list")?.click());
  expect(view.element.querySelector('input[aria-label="Pull request title"]')).toBe(titleInput);
  expect(document.activeElement).toBe(button(view.element, "Fill the window"));
  expect(view.element.querySelector(".code-pulls-scroll")).toBe(scroller);
  expect(scroller.scrollTop).toBe(180);
  await act(async () => button(view.element, "Fill the window")?.click());
  expect(view.element.querySelector('input[aria-label="Pull request title"]')).toBe(titleInput);
  expect(document.activeElement).toBe(button(view.element, "Show beside the list"));

  // Returning to the list restores focus to the row it came from and hides the layout toggle.
  await act(async () => button(view.element, "All pull requests")?.click());
  expect(view.element.querySelector(".code-pulls-scroll")).toBe(scroller);
  expect(scroller.scrollTop).toBe(180);
  expect(document.activeElement).toBe(row);
  expect(button(view.element, "Show beside the list")).toBeUndefined();

  // Open a second PR, then close the active tab by keyboard: focus goes to the next detail.
  const otherRow = view.element.querySelector<HTMLButtonElement>(
    `.code-pulls-row-button[data-pr="${prKey(other)}"]`,
  );
  await act(async () => {
    otherRow?.focus();
    otherRow?.click();
  });
  expect(view.location()?.params).toMatchObject({ opened: [url, otherUrl], active: otherUrl });
  await act(async () => button(view.element, "Close #12")?.click());
  expect(view.location()?.params).toMatchObject({ opened: [url], active: url });
  expect(
    view.element
      .querySelector<HTMLElement>(".code-pulls-stage-detail")
      ?.contains(document.activeElement),
  ).toBe(true);

  // Closing the last opened pull request clears opened/active and drops the strip.
  await act(async () => button(view.element, "Close #7")?.click());
  expect(view.location()?.params).toEqual({ state: "closed", query: "login" });
  expect(view.element.querySelector(".code-pulls-strip")).toBeNull();
  expect(view.element.querySelector(".code-pulls-scroll")).toBe(scroller);
  expect(scroller.scrollTop).toBe(180);
  expect(document.activeElement).toBe(row);

  // Returning to a list that no longer contains the PR's row focuses the list itself.
  await act(async () => {
    row?.focus();
    row?.click();
  });
  await view.set("list", listOf([]));
  await act(async () => button(view.element, "All pull requests")?.click());
  expect(document.activeElement).toBe(view.element.querySelector(".code-pulls-stage-list"));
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

  // Escape in the comment textarea closes the composer without leaving the pull request,
  // and the unsent comment survives returning to the list and coming back.
  await act(async () => button(view.element, "Comment on pull request")?.click());
  const commentBox = view.element.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Comment on this pull request"]',
  );
  expect(commentBox).not.toBeNull();
  await typeIn(commentBox, "Check the empty state");
  commentBox?.focus();
  if (commentBox !== null) await escapeOn(commentBox);
  expect(view.location()?.params).toMatchObject({ opened: [url], active: url });

  // Escape in another input (title editor) also leaves the pull request open.
  await act(async () => button(view.element, "Edit title")?.click());
  const titleInput = view.element.querySelector<HTMLInputElement>(
    'input[aria-label="Pull request title"]',
  );
  expect(titleInput).not.toBeNull();
  titleInput?.focus();
  if (titleInput !== null) await escapeOn(titleInput);
  expect(view.location()?.params).toMatchObject({ opened: [url], active: url });

  // Escape while an actions menu is open closes the menu without leaving the pull request.
  await act(async () => button(view.element, "More pull request actions")?.click());
  const menu = document.querySelector('[role="menu"]');
  expect(menu).not.toBeNull();
  if (menu !== null) await escapeOn(menu);
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(view.location()?.params).toMatchObject({ opened: [url], active: url });

  // Escape while focus is in the pull request returns to the list.
  const detailBox = view.element.querySelector<HTMLElement>(".code-pulls-stage-detail");
  detailBox?.focus();
  if (detailBox !== null) await escapeOn(detailBox);
  expect(view.location()?.params).toEqual({ opened: [url] });
  expect(button(view.element, "All pull requests")?.getAttribute("aria-selected")).toBe("true");

  // Reopening the pull request preserves the unsent comment draft.
  await act(async () => button(view.element, "#7 Fix login")?.click());
  await act(async () => button(view.element, "Comment on pull request")?.click());
  expect(
    view.element.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Comment on this pull request"]',
    )?.value,
  ).toBe("Check the empty state");
});

test("Show beside the list and opening a row reveal a collapsed right panel", async () => {
  const view = await setup({ opened: [url], active: url }, { endPanel: false });
  await act(async () => button(view.element, "Show beside the list")?.click());
  const panel = () => view.element.querySelector<HTMLElement>(".matter-end-panel");
  expect(panel()?.hidden).toBe(false);
  expect(button(view.element, "Fill the window")).toBeDefined();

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
  await act(async () => button(view.element, "Comment on pull request")?.click());
  await typeIn(box(), "Already sent");
  await act(async () => button(view.element, "Comment")?.click());
  // Leave the pull request mid-post: the kept draft is already cleared.
  await act(async () => button(view.element, "All pull requests")?.click());
  await act(async () => button(view.element, "#7 Fix login")?.click());
  await act(async () => button(view.element, "Comment on pull request")?.click());
  expect(box()?.value).toBe("");

  // A failed post while staying on the pull request puts the live text back in the map.
  failNext = true;
  await typeIn(box(), "Try again");
  await act(async () => button(view.element, "Comment")?.click());
  await act(async () => button(view.element, "All pull requests")?.click());
  await act(async () => button(view.element, "#7 Fix login")?.click());
  await act(async () => button(view.element, "Comment on pull request")?.click());
  expect(box()?.value).toBe("Try again");
});
