// @vitest-environment jsdom
// The list on a compact page, as it was drawn: one row of Code's places over
// the rows, which scrolls away with them (Threads, Needs you, Pull requests,
// and More holding Worktrees and Repositories); a row its title and one line;
// the strip of icons gone, Undo still there.
import { testClient, testFrame } from "@matter/testing";
import { act } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { Layout } from "../../ui/Layout.tsx";
import { typeInto } from "../mounted.tsx";
import { backend, button, drawn } from "../thread/window-testing.tsx";

const NOW = Date.now();
const member = (n: number, worktree: object) => ({
  id: `mrepo000000${n}`,
  repositoryId: `rrepo000000${n}`,
  folder: `repo${n}`,
  worktree,
  setup: { _tag: "done", command: "none", notes: [] },
});
const there = (branch: string) => ({ _tag: "present", branch, base: "a".repeat(40), port: 4100 });
const thread = (id: string, title: string, over: object = {}) =>
  ({
    id,
    agentKey: `key-${id}`,
    title,
    place: { _tag: "active" },
    order: 1,
    activeAt: NOW - 3 * 60_000,
    repositories: [member(0, there("code/fix")), member(1, there("code/fix"))],
    held: null,
    ...over,
  }) as unknown as Thread;
const A = thread("tthreadaaaaa", "Fix the harbor");
const agent = (over: object = {}) => ({
  _tag: "open",
  engine: "claude",
  running: false,
  standing: null,
  model: null,
  problem: null,
  ...over,
});

afterEach(() => {
  localStorage.clear();
});

async function list(
  threads: readonly Thread[],
  states: Record<string, unknown> = {},
  { compact = true, hand = false }: { compact?: boolean; hand?: boolean } = {},
) {
  const code = backend(() => ({ ok: true, value: [] }));
  for (const [key, value] of Object.entries({
    threads,
    agents: {},
    turns: {},
    repositories: [
      { id: "rrepo0000000", title: "matter" },
      { id: "rrepo0000001", title: "quarks" },
    ],
    pullRequests: {},
    prStatuses: {},
    ...states,
  }))
    await code.set(key, value);
  const frame = testFrame({ compact, hand });
  const layout = (
    <Layout place={{ view: "worktrees", params: {} }} client={testClient()}>
      <p>The page</p>
    </Layout>
  );
  const window = await drawn(code.port, () => frame.wrap(layout));
  const { element, navigationRequests } = window;
  /** Where the list took the window, in order. */
  const went = () => navigationRequests.map(({ view, params }) => [view, params]);
  const row = (title: string) =>
    element.querySelector<HTMLElement>(`[data-row][aria-label^="${title}"]`) as HTMLElement;
  return { ...code, ...window, went, row, actions: () => frame.actions() };
}
/** What a row's lines say, each without what is only for hearing. */
const lines = (row: HTMLElement) =>
  [...row.querySelectorAll(":scope > span")].map((each) => {
    const line = each.cloneNode(true) as HTMLElement;
    // Drawn only for a pointer that hovers.
    line.querySelector(".code-trow-quick")?.remove();
    return line.textContent;
  });

test("one row of places: Threads, Pull requests, and More holding Worktrees and Repositories", async () => {
  const { element, went } = await list([A]);
  expect(element.querySelector(".code-threads h2")).toBeNull();
  const places = element.querySelector<HTMLElement>('nav[aria-label="Code\'s places"]');
  // Nothing waits on the person: no Needs you.
  expect(
    [...(places?.querySelectorAll(":scope > span, :scope > button") ?? [])].map(
      (each) => each.textContent || each.getAttribute("aria-label"),
    ),
  ).toEqual(["Threads", "Pull requests", "More places"]);
  expect(places?.querySelector("[aria-current]")?.textContent).toBe("Threads");
  await act(async () => button(places as HTMLElement, "Pull requests")?.click());
  expect(went()).toEqual([["pulls", {}]]);
  await act(async () => button(places as HTMLElement, "More places")?.click());
  const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  expect(items().map((each) => each.querySelector(".matter-action-label")?.textContent)).toEqual([
    "Worktrees",
    "Repositories",
  ]);
  await act(async () => items()[0]?.click());
  expect(went()).toEqual([
    ["pulls", {}],
    ["worktrees", {}],
  ]);
  // In the scroller, so they scroll away; the strip of icons is gone.
  expect(places?.closest(".code-threads")).not.toBeNull();
  expect(element.querySelector(".code-sidebar-foot")).toBeNull();
});

test("a row is its title and one line: where, its branch, its pull request, its agent and the time", async () => {
  const { row } = await list([A], {
    agents: { [A.agentKey]: agent() },
    pullRequests: {
      mrepo0000000: {
        ref: { repo: { host: "github.com", owner: "acme", name: "matter" }, number: 12 },
        branch: "code/fix",
        mergedAt: null,
      },
    },
  });
  const drawnRow = row("Fix the harbor");
  expect(lines(drawnRow)).toEqual(["Fix the harbor3m", "matter+1code/fix12"]);
  expect(drawnRow.querySelector('.code-trow-pr[role="img"]')?.getAttribute("aria-label")).toContain(
    "PR #12",
  );
  expect(drawnRow.querySelector('.code-trow-engine[role="img"]')).not.toBeNull();
  // Nothing twice: no letter for a repository named beside it.
  expect(drawnRow.querySelector(".code-repo-mark")).toBeNull();
  // That its worktree is there is said with its branch, to whoever hears it.
  expect(drawnRow.querySelector(".code-trow-on")?.getAttribute("aria-label")).toBe(
    "2 worktrees (code/fix)",
  );
});

test("with no repository it says so, and before a worktree is made it has no branch", async () => {
  const none = thread("tthreadbbbbb", "Scratch", { repositories: [] });
  const planned = thread("tthreadccccc", "Planned", {
    repositories: [member(0, { _tag: "planned" })],
  });
  const { row } = await list([none, planned]);
  expect(lines(row("Scratch"))).toEqual(["Scratch3m", "No repository"]);
  expect(lines(row("Planned"))).toEqual(["Planned3m", "matter"]);
});

test("a woken one keeps its Woke, a pinned one its pin, each still pressed", async () => {
  const woke = thread("tthreadbbbbb", "Woken", {
    place: { _tag: "snoozed", at: NOW - 60_000, until: NOW - 1_000 },
  });
  const pinned = thread("tthreadccccc", "Held", { place: { _tag: "pinned" } });
  const { row, calls } = await list([woke, pinned]);
  expect(
    row("Woken").querySelector('button[aria-label="Dismiss Woke notification on Woken"]')
      ?.textContent,
  ).toBe("Woke");
  await act(async () => button(row("Held"), "Unpin Held")?.click());
  expect(calls.some(([name]) => name === "move")).toBe(true);
});

test("away, its row stays, quiet, with no menu", async () => {
  const { away, row, element } = await list([A]);
  await act(async () => void away());
  expect(row("Fix the harbor").hasAttribute("data-away")).toBe(true);
  expect(button(element, "More for Fix the harbor")).toBeUndefined();
});

test("Needs you is a word among the places, filters as on a desktop, and a search takes its room", async () => {
  const B = thread("tthreadbbbbb", "Second", { order: 2 });
  const { element } = await list([A, B], {
    agents: { [A.agentKey]: agent({ standing: "input" }), [B.agentKey]: agent() },
  });
  const places = element.querySelector<HTMLElement>('nav[aria-label="Code\'s places"]');
  const needs = places?.querySelector<HTMLButtonElement>(".code-places-needs");
  expect(needs?.textContent).toBe("Needs you 1");
  expect(needs?.previousElementSibling?.textContent).toBe("Threads");
  await act(async () => needs?.click());
  expect(needs?.getAttribute("aria-pressed")).toBe("true");
  expect(element.querySelector('[data-row][aria-label^="Second"]')).toBeNull();
  await act(async () => needs?.click());
  expect(element.querySelector('[data-row][aria-label^="Second"]')).not.toBeNull();
  const field = element.querySelector<HTMLInputElement>(
    'input[aria-label="Search threads"]',
  ) as HTMLInputElement;
  expect(field.placeholder).toBe("Search threads");
  await typeInto(field, "har");
  expect(element.querySelector('nav[aria-label="Code\'s places"]')).toBeNull();
});

test("Undo has its line over the dock while there is something to take back", async () => {
  const B = thread("tthreadbbbbb", "Second", { order: 2 });
  const { element } = await list([A, B]);
  expect(element.querySelector(".code-sidebar-foot")).toBeNull();
  await act(async () => button(element, "More for Fix the harbor")?.click());
  const down = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((each) =>
    each.textContent?.startsWith("Move down"),
  );
  await act(async () => down?.click());
  await act(async () => {});
  expect(element.querySelector(".code-sidebar-foot .code-undo-button")).not.toBeNull();
});

const menuOf = () => document.querySelector('[role="menu"]')?.getAttribute("aria-label");
const itemsOf = () =>
  [...document.querySelectorAll('[role^="menuitem"] .matter-action-label')].map(
    (each) => each.textContent,
  );

describe("in the hand", () => {
  const hand = { hand: true };
  /** The list as it reads, top to bottom: shelves, and each row's lines. */
  const reads = (element: HTMLElement) =>
    [...element.querySelectorAll<HTMLElement>(".code-shelf, [data-row]")].map((each) =>
      each.hasAttribute("data-row")
        ? [...each.children].map((line) => line.textContent)
        : each.textContent,
    );

  test("its threads are in the desktop's order, each row the desktop's, a failed one saying why", async () => {
    const asks = thread("tthreadbbbbb", "Move sign-in", { order: 3 });
    const failed = thread("tthreadccccc", "Upgrade the library", { order: 4 });
    const works = thread("tthreadddddd", "Slow queries", { order: 0 });
    const pinned = thread("tthreadeeeee", "Kept", { place: { _tag: "pinned" }, order: 5 });
    const threads = [works, A, asks, failed, pinned];
    const states = {
      agents: {
        [asks.agentKey]: agent({ standing: "approval" }),
        [failed.agentKey]: agent({ problem: "3 tests failed" }),
        [works.agentKey]: agent({ standing: "working", running: true }),
      },
      turns: { [works.agentKey]: { _tag: "at", standing: "working", since: NOW - 64 * 60_000 } },
    };
    const phone = await list(threads, states, hand);
    expect(reads(phone.element)).toEqual([
      ["Mmatter+13m", "Kept", "code/fix"],
      ["Mmatter+13m", "Fix the harbor", "code/fix"],
      ["Mmatter+1Approval", "Move sign-in", ""],
      ["Mmatter+1Failed", "Upgrade the library", "3 tests failed"],
      "Working1",
      ["Mmatter+1Working 1h 4m", "Slow queries", "code/fix"],
    ]);
    const titles = (element: HTMLElement) =>
      [...element.querySelectorAll("[data-row] .code-trow-title")].map((each) => each.textContent);
    const desk = await list(threads, states, { compact: false });
    expect(titles(phone.element)).toEqual(titles(desk.element));
  });

  test("a row has its pull request and its agent's logo, and nothing a finger can miss", async () => {
    const pinned = { ...A, place: { _tag: "pinned" } } as Thread;
    const { row } = await list(
      [pinned],
      {
        agents: { [A.agentKey]: agent() },
        turns: { [A.agentKey]: { _tag: "done", at: NOW } },
        pullRequests: {
          mrepo0000000: {
            ref: { repo: { host: "github.com", owner: "acme", name: "matter" }, number: 12 },
            branch: "code/fix",
            mergedAt: null,
          },
        },
      },
      hand,
    );
    const done = row("Fix the harbor");
    expect([...done.children].map((line) => line.textContent)).toEqual([
      "Mmatter+1Done",
      "Fix the harbor",
      "code/fix12",
    ]);
    expect(done.querySelector('.code-trow-line3 .code-trow-engine[role="img"]')).not.toBeNull();
    // Its pin is said, not pressed: its acts are in its menu.
    expect(done.querySelector(".code-trow-pin svg")).not.toBeNull();
    expect(done.querySelector("button")).toBeNull();
  });

  test("Needs you is over the rows while something waits, and leaves only those", async () => {
    const calm = await list([A], {}, hand);
    expect(calm.element.querySelector(".code-hand-needs")).toBeNull();
    const asks = thread("tthreadbbbbb", "Move sign-in", { order: 3 });
    const { element, row } = await list(
      [A, asks],
      { agents: { [asks.agentKey]: agent({ standing: "input" }) } },
      hand,
    );
    const needs = element.querySelector<HTMLButtonElement>(".code-hand-needs button");
    expect(needs?.textContent).toBe("Needs you 1");
    await act(async () => needs?.click());
    expect(row("Fix the harbor")).toBeNull();
    expect(row("Move sign-in")).not.toBeNull();
    // No step past a thread that isn't shown.
    expect(itemsOf()).toEqual([]);
    await act(async () => {
      row("Move sign-in").dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
    });
    expect(itemsOf()).toContain("Rename");
    expect(itemsOf().filter((each) => each?.startsWith("Move"))).toEqual([]);
    await act(async () => needs?.click());
    expect(row("Fix the harbor")).not.toBeNull();
  });

  test("the other places are in the list's …, and New thread is the bar's act", async () => {
    const { element, actions, went } = await list([A], {}, hand);
    expect(element.querySelector(".code-places, .code-sidebar-foot")).toBeNull();
    const [places] = actions().more;
    expect(places?.map(({ label }) => label)).toEqual([
      "Pull requests",
      "Worktrees",
      "Repositories",
    ]);
    const [pulls] = places ?? [];
    const { dock } = actions();
    await act(async () => {
      if (pulls !== undefined && "onSelect" in pulls) pulls.onSelect();
      dock?.onSelect();
    });
    expect(went()).toEqual([
      ["pulls", {}],
      ["start", {}],
    ]);
  });

  test("a tap opens the thread; held, the row opens its menu, headed by the thread", async () => {
    const { element, row, went } = await list(
      [A, thread("tthreadbbbbb", "Second", { order: 2 })],
      {},
      hand,
    );
    await act(async () => row("Fix the harbor").click());
    expect(went()).toEqual([["thread", { id: A.id }]]);
    expect(button(element, "More for Fix the harbor")?.hasAttribute("data-unseen")).toBe(true);
    await act(async () => {
      row("Fix the harbor").dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
    });
    expect(menuOf()).toBe("More for Fix the harbor");
    // The order is the desktop's: a thread moves in it from here too.
    expect(itemsOf()).toContain("Settle");
    expect(itemsOf()).toContain("Move down");
  });

  test("with no threads one line says what goes there, and nothing settled shows no heading", async () => {
    const none = await list([], {}, hand);
    expect(none.element.querySelector(".code-threads")?.textContent).toContain(
      "The threads you start show here.",
    );
    const { element } = await list([A], {}, hand);
    expect(element.querySelector(".code-shelf")).toBeNull();
  });
});

test("on a computer a row's … stays, and a mouse held opens nothing", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { element, row } = await list([A], {}, { compact: false });
  expect(button(element, "More for Fix the harbor")?.hasAttribute("data-unseen")).toBe(false);
  await act(async () => {
    row("Fix the harbor").dispatchEvent(
      Object.assign(new MouseEvent("pointerdown", { bubbles: true, button: 0, buttons: 1 }), {
        pointerType: "mouse",
        pointerId: 1,
        isPrimary: true,
      }),
    );
    vi.advanceTimersByTime(2000);
  });
  expect(menuOf()).toBeUndefined();
  vi.useRealTimers();
});
