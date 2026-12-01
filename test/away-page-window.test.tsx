// @vitest-environment jsdom
// A page of a computer that is away, nothing of which was read there but what
// the list joins: the list stays, with every way out of the page, and the
// page says when it opens.
import { testClient, testPeers, testWindowPort } from "@matter/testing";
import { act, type ReactNode, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Thread } from "../src/stored/threads.ts";
import { threadsService } from "../src/threads/service.ts";
import { PullsPlace } from "../ui/pulls/PullsPlace.tsx";
import { RepositoriesPlace } from "../ui/repositories/RepositoriesPlace.tsx";
import { StartPlace } from "../ui/start/StartPlace.tsx";
import { ThreadPlace } from "../ui/thread/ThreadPlace.tsx";
import { WorktreesPlace } from "../ui/worktrees/WorktreesPlace.tsx";
import { PAGE_STATES, setLive } from "./thread/window-testing.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

// Matter owns the conversation and the box; here only where they stand matters.
vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  AgentConversation: () => <p>The conversation</p>,
  NewConversation: () => <p>The box</p>,
}));

const threadOf = (id: string, title: string) =>
  ({
    id,
    agentKey: `key-${id}`,
    title,
    place: { _tag: "active" },
    order: 1,
    activeAt: 0,
    repositories: [],
    held: null,
  }) as unknown as Thread;
const TOWER = "tthreadtower";
const MAC = "tthreadmac00";

/** What the list reads of each computer: the page's own states aren't among them. */
const LISTED = [
  "threads",
  "agents",
  "settingUp",
  "turns",
  "repositories",
  "pullRequests",
  "prStatuses",
];
function computer(thread: Thread) {
  const run = testWindowPort();
  for (const member of LISTED) setLive(run, member, PAGE_STATES[member]);
  run.set(threadsService.threads, [thread]);
  return run;
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

/** The Tower's window at a page, the Tower away before the page was read. */
async function awayAt(page: ReactNode, at: { view: string; params: object }) {
  const tower = computer(threadOf(TOWER, "Tower plan"));
  const peers = testPeers([
    { name: "tower", port: tower },
    { name: "mac", port: computer(threadOf(MAC, "Mac notes")) },
  ]);
  const back = peers.away("tower");
  const win = peers.window(<Suspense fallback={<p>The whole view waits</p>}>{page}</Suspense>, {
    at: at as never,
  });
  await act(async () => root.render(win.element));
  await act(async () => {});
  return { tower, peers, win, back };
}
const props = { client: testClient() };
const rows = () =>
  [...host.querySelectorAll("[data-row] .code-trow-title")].map((each) => each.textContent);
const row = (title: string) =>
  [...host.querySelectorAll<HTMLElement>("[data-row]")].find((each) =>
    each.textContent?.includes(title),
  );
const said = () => host.querySelector("main")?.textContent;

test("a thread of a computer that is away keeps the list beside it, and draws once its page is read", async () => {
  const { tower, win, back } = await awayAt(
    <ThreadPlace params={{ id: TOWER as never }} {...props} />,
    { view: "thread", params: { id: TOWER } },
  );
  expect(host.textContent).not.toContain("The whole view waits");
  expect(rows()).toEqual(["Tower plan", "Mac notes"]);
  expect(row("Tower plan")?.getAttribute("aria-current")).toBe("page");
  expect(said()).toBe("Opens when tower is back.");
  await act(async () => row("Mac notes")?.click());
  expect(win.navigationRequests.at(-1)).toEqual({
    on: "mac",
    how: "navigate",
    view: "thread",
    params: { id: MAC },
  });
  await act(async () => {
    for (const [member, value] of Object.entries(PAGE_STATES))
      if (!LISTED.includes(member)) setLive(tower, member, value);
    back();
  });
  await act(async () => {});
  expect(said()).toContain("No repository. Add one to track changes.");
  expect(rows()).toEqual(["Tower plan", "Mac notes"]);
});

test.each([
  ["start", <StartPlace key="start" params={{}} {...props} />],
  ["repositories", <RepositoriesPlace key="repositories" params={{}} {...props} />],
  ["worktrees", <WorktreesPlace key="worktrees" />],
  ["pulls", <PullsPlace key="pulls" params={{}} {...props} />],
] as const)("%s of a computer that is away keeps the list beside it", async (view, page) => {
  await awayAt(page, { view, params: {} });
  expect(host.textContent).not.toContain("The whole view waits");
  expect(rows()).toEqual(["Tower plan", "Mac notes"]);
  expect(said()).toBe("Opens when tower is back.");
});
