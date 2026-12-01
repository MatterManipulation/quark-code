// @vitest-environment jsdom
// The list's search and New thread: at its head on a computer, as they were,
// and on a compact page in the dock at the sidebar's foot and nowhere else.
import { testFrame } from "@matter/testing";
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { Frame } from "../../ui/Frame.tsx";
import { ThreadList } from "../../ui/list/ThreadList.tsx";
import { backend, button, drawn } from "../thread/window-testing.tsx";

const asks = {
  id: "tthreadaaaaa",
  agentKey: "key-asks",
  title: "Asks a question",
  place: { _tag: "active" },
  order: 1,
  activeAt: 0,
  repositories: [],
  held: null,
} as unknown as Thread;

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

async function list(compact: boolean, threads: readonly Thread[] = [asks]) {
  const code = backend((member) => ({
    ok: true,
    value:
      member === "search"
        ? [
            {
              threadId: asks.id,
              title: asks.title,
              place: "active",
              matched: "title",
              said: null,
            },
          ]
        : [],
  }));
  for (const [key, value] of Object.entries({
    threads,
    agents: {
      "key-asks": {
        _tag: "open",
        engine: "claude",
        running: false,
        standing: "input",
        model: null,
        problem: null,
      },
    },
    turns: {},
    pullRequests: {},
    prStatuses: {},
  }))
    await code.set(key, value);
  const went: unknown[] = [];
  const frame = testFrame({ compact });
  const window = await drawn(code.port, () =>
    frame.wrap(
      <div className="side">
        <ThreadList current={undefined} starting navigate={(...to) => void went.push(to)} />
      </div>,
    ),
  );
  gone = window.gone;
  const { element } = window;
  return {
    element,
    went,
    head: () => element.querySelector<HTMLElement>(".code-sidebar-head, .code-list-heading"),
    dock: () => element.querySelector<HTMLElement>(".matter-dock-foot"),
    names: (within: Element | null) =>
      [...(within?.querySelectorAll("input, button") ?? [])].map(
        (each) => each.getAttribute("aria-label") ?? each.textContent,
      ),
  };
}

test("on a compact page the search and New thread are the dock's, and Needs you stays at the head", async () => {
  const { element, went, head, dock, names } = await list(true);
  expect(names(dock())).toEqual(["Search threads", "New thread"]);
  expect(names(head())).toEqual(["Show only the threads waiting on you"]);
  expect(element.querySelectorAll('input[aria-label="Search threads"]')).toHaveLength(1);
  // Last in the side, after the list and Code's places.
  expect(element.querySelector(".side")?.parentElement?.lastElementChild).toBe(dock());
  await act(async () => button(element, "New thread")?.click());
  expect(went).toEqual([["start", {}]]);
});

test("with nothing waiting on the person, nothing is over its places", async () => {
  const { head } = await list(true, []);
  expect(head()).toBeNull();
});

test("the dock's search finds threads in the list over it", async () => {
  const { element, dock } = await list(true);
  const field = dock()?.querySelector("input") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "asks");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => new Promise((done) => setTimeout(done, 400)));
  expect(dock()?.querySelector("input")).toBe(field);
  expect(element.querySelector(".code-threads mark")?.textContent?.toLowerCase()).toBe("asks");
  await act(async () => button(element, "Clear Search threads")?.click());
  expect(field.value).toBe("");
});

test("on a computer they stand at the head as they did, in their order, New thread the page's mark", async () => {
  const { element, head, dock, names } = await list(false);
  expect(dock()).toBeNull();
  expect(names(head())).toEqual([
    "Search threads",
    "Show only the threads waiting on you",
    "New thread",
  ]);
  const compose = button(element, "New thread");
  expect(compose?.getAttribute("aria-current")).toBe("page");
  expect(compose?.className).toContain("code-sidebar-icon");
  // The head as it was: no dock around its parts.
  expect(element.querySelector(".code-sidebar-head section")).toBeNull();
});

test("the places that aren't a thread have the same list", async () => {
  const code = backend(() => ({ ok: true, value: [] }));
  for (const key of ["agents", "turns", "pullRequests", "prStatuses"]) await code.set(key, {});
  await code.set("threads", []);
  const window = await drawn(code.port, () => (
    <Frame at={{ place: "start" }} navigate={() => {}}>
      <p>The page</p>
    </Frame>
  ));
  gone = window.gone;
  expect(window.element.querySelectorAll('input[aria-label="Search threads"]')).toHaveLength(1);
  expect(window.element.querySelectorAll('button[aria-label="New thread"]')).toHaveLength(1);
});
