// @vitest-environment jsdom
// The list on a compact page, as it was drawn: one row of Code's places over
// the rows, which scrolls away with them (Threads, Needs you, Pull requests,
// and More holding Worktrees and Repositories); a row its title and one line,
// every state it can say still said; the strip of icons gone, Undo still there.
import { testFrame } from "@matter/testing";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { Frame } from "../../ui/Frame.tsx";
import { ThreadList } from "../../ui/list/ThreadList.tsx";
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

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
  localStorage.clear();
});

async function list(
  threads: readonly Thread[],
  states: Record<string, unknown> = {},
  compact = true,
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
  const went: unknown[] = [];
  const frame = testFrame({ compact });
  const window = await drawn(code.port, () =>
    frame.wrap(
      <Frame at={{ place: "worktrees" }} navigate={(...to) => void went.push(to)}>
        <p>The page</p>
      </Frame>,
    ),
  );
  gone = window.gone;
  const { element } = window;
  const row = (title: string) =>
    element.querySelector<HTMLElement>(`[data-row][aria-label^="${title}"]`) as HTMLElement;
  return { ...code, ...window, went, row };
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
  expect(went).toEqual([["pulls", {}]]);
  await act(async () => button(places as HTMLElement, "More places")?.click());
  const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  expect(items().map((each) => each.querySelector(".matter-action-label")?.textContent)).toEqual([
    "Worktrees",
    "Repositories",
  ]);
  await act(async () => items()[0]?.click());
  expect(went).toEqual([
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

test.each([
  ["approval", { standing: "approval" }, "Approval"],
  ["input", { standing: "input" }, "Input"],
  ["setup", { standing: "setup" }, "Needs setup"],
  ["plan", { standing: "plan" }, "Plan ready"],
  ["failed", { standing: "failed", problem: "It stopped." }, "Failed"],
] as const)("a row says %s in its word, where the time was", async (kind, over, word) => {
  const { row } = await list([A], { agents: { [A.agentKey]: agent(over) } });
  const status = row("Fix the harbor").querySelector(".code-trow-line1 .code-trow-status");
  expect(status?.getAttribute("data-status")).toBe(kind);
  expect(status?.textContent).toBe(word);
  expect(status?.querySelector("svg")).not.toBeNull();
});

test("at work it has its dot and how long, named Working", async () => {
  const { row } = await list([A], {
    agents: { [A.agentKey]: agent({ running: true, standing: "working" }) },
    turns: { [A.agentKey]: { _tag: "at", since: Date.now() - 65_000 } },
  });
  const drawnRow = row("Fix the harbor, Working");
  expect(drawnRow).not.toBeNull();
  expect(drawnRow.querySelector(".code-trow-line1 > .code-trow-live")).not.toBeNull();
  expect(drawnRow.querySelector(".code-trow-status")?.textContent?.trim()).toMatch(/^1m \d+s$/);
});

test("what waits on an answer is said where the branch was", async () => {
  const { row } = await list([A], { agents: { [A.agentKey]: agent({ standing: "approval" }) } });
  expect(lines(row("Fix the harbor"))[1]).toBe("matter+1");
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

test("the shelves are as today, their rows plain: a title, then when", async () => {
  const snoozed = thread("tthreadbbbbb", "Later", {
    place: { _tag: "snoozed", at: NOW, until: NOW + 3 * 3_600_000 },
  });
  const settled = thread("tthreadccccc", "Done before", {
    place: { _tag: "settled", at: NOW - 2 * 86_400_000, reason: "byHand" },
  });
  localStorage.setItem("code:sidebar:snoozed-expanded", "true");
  localStorage.setItem("code:sidebar:settled-expanded", "true");
  const { element, row } = await list([A, snoozed, settled]);
  expect(
    [...element.querySelectorAll(".code-shelf-button")].map((each) => [
      each.textContent,
      each.getAttribute("aria-expanded"),
    ]),
  ).toEqual([
    ["Snoozed1", "true"],
    ["Settled1", "true"],
  ]);
  expect(row("Later").closest("li")?.dataset.variant).toBe("slim");
  expect(row("Later").querySelector(".code-trow-wake")).not.toBeNull();
  expect(row("Done before").querySelector(".code-trow-mark")).toBeNull();
  expect(row("Done before").querySelector(".code-trow-time")).not.toBeNull();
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
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "har");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(element.querySelector('nav[aria-label="Code\'s places"]')).toBeNull();
});

test("Undo has its line over the dock while there is something to take back", async () => {
  const B = thread("tthreadbbbbb", "Second", { order: 2 });
  const code = backend(() => ({ ok: true, value: null }));
  for (const [key, value] of Object.entries({
    threads: [A, B],
    agents: {},
    turns: {},
    pullRequests: {},
    prStatuses: {},
  }))
    await code.set(key, value);
  const frame = testFrame({ compact: true });
  const window = await drawn(code.port, () =>
    frame.wrap(<ThreadList current={undefined} navigate={() => {}} />),
  );
  gone = window.gone;
  expect(window.element.querySelector(".code-sidebar-foot")).toBeNull();
  await act(async () => button(window.element, "More for Fix the harbor")?.click());
  const down = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((each) =>
    each.textContent?.startsWith("Move down"),
  );
  await act(async () => down?.click());
  await act(async () => {});
  expect(window.element.querySelector(".code-sidebar-foot .code-undo-button")).not.toBeNull();
});

/** A finger on a row, in order: what a phone's browser sends for it. */
const finger = (row: HTMLElement) => {
  const send = (type: string, x = 40, y = 60) =>
    act(async () => {
      row.dispatchEvent(
        Object.assign(
          new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: y,
            button: 0,
            buttons: 1,
          }),
          { pointerType: "touch", pointerId: 7, isPrimary: true },
        ),
      );
    });
  return { send, hold: (ms: number) => act(async () => void vi.advanceTimersByTime(ms)) };
};
const rowsOf = () =>
  [...document.querySelectorAll('[role="menuitem"] .matter-action-label')].map(
    (each) => each.textContent,
  );
const menuOf = () => document.querySelector('[role="menu"]')?.getAttribute("aria-label");

describe("on a compact page a row has no …", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => void vi.useRealTimers());

  test("its button is there for a screen reader and the keys alone, and opens the same menu", async () => {
    const { element } = await list([A]);
    const more = button(element, "More for Fix the harbor");
    expect(more?.hasAttribute("data-unseen")).toBe(true);
    await act(async () => more?.click());
    expect(menuOf()).toBe("More for Fix the harbor");
  });

  test("held, it opens its menu where the finger is, and opens no thread as the finger lifts", async () => {
    const { element, row, went } = await list([A]);
    const { send, hold } = finger(row("Fix the harbor"));
    await send("pointerdown", 40, 60);
    await hold(400);
    expect(menuOf()).toBeUndefined();
    await hold(300);
    expect(menuOf()).toBe("More for Fix the harbor");
    await send("pointerup");
    await send("click");
    expect(went).toEqual([]);
    expect(menuOf()).toBe("More for Fix the harbor");
    // The same menu as the …'s.
    const held = rowsOf();
    await send("pointerdown", 40, 200);
    await act(async () => button(element, "More for Fix the harbor")?.click());
    expect(rowsOf()).toEqual(held);
    expect(held).toContain("Settle thread");
  });

  test("where the browser says a hold itself, as Android's does, it opens once", async () => {
    const { row } = await list([A]);
    const { send, hold } = finger(row("Fix the harbor"));
    await send("pointerdown");
    await send("contextmenu");
    expect(menuOf()).toBe("More for Fix the harbor");
    // The finger, moved on, drags no row under its menu.
    await act(async () => {
      document.dispatchEvent(
        Object.assign(
          new MouseEvent("pointermove", { bubbles: true, clientX: 40, clientY: 160, buttons: 1 }),
          {
            pointerType: "touch",
            pointerId: 7,
          },
        ),
      );
    });
    expect(document.querySelector("[data-lifted]")).toBeNull();
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    await hold(2000);
    expect(menuOf()).toBeUndefined();
  });

  test.each([
    ["a tap", ["pointerup", "click"], [["thread", { id: A.id }]]],
    ["a scroll the browser takes", ["pointercancel"], []],
  ] as const)("%s opens no menu", async (_name, then, opens) => {
    const { row, went } = await list([A]);
    const { send, hold } = finger(row("Fix the harbor"));
    await send("pointerdown");
    for (const each of then) await send(each);
    await hold(2000);
    expect(menuOf()).toBeUndefined();
    expect(went).toEqual(opens);
  });

  test("a finger that moves opens no menu", async () => {
    const { row } = await list([A]);
    const { send, hold } = finger(row("Fix the harbor"));
    await send("pointerdown", 40, 60);
    await send("pointermove", 40, 75);
    await hold(2000);
    expect(menuOf()).toBeUndefined();
  });

  test("under a finger on a wide page too, as a tablet's", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("pointer: coarse"),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { element, row } = await list([A], {}, false);
    expect(button(element, "More for Fix the harbor")?.hasAttribute("data-unseen")).toBe(true);
    const { send, hold } = finger(row("Fix the harbor"));
    await send("pointerdown");
    await hold(700);
    expect(menuOf()).toBe("More for Fix the harbor");
    vi.unstubAllGlobals();
  });

  test("on a computer its … stays, and a mouse held opens nothing", async () => {
    const { element, row } = await list([A], {}, false);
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
  });
});

test("on a computer the head, the foot and the rows are as they were", async () => {
  const { element, row } = await list([A], {}, false);
  expect(element.querySelector(".code-threads h2")).toBeNull();
  expect(element.querySelectorAll(".code-sidebar-foot button")).toHaveLength(3);
  expect(lines(row("Fix the harbor"))).toHaveLength(3);
  expect(
    element.querySelector<HTMLInputElement>('input[aria-label="Search threads"]')?.placeholder,
  ).toBe("Search");
});
