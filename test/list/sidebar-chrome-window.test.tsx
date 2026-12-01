// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import { Frame } from "../../ui/Frame.tsx";
import { backend, button, drawn } from "../thread/window-testing.tsx";

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});
async function frame(place: "start" | "repositories" | "worktrees") {
  const code = backend(() => ({ ok: true, value: [] }));
  for (const [key, value] of Object.entries({
    threads: [],
    agents: {},
    turns: {},
    pullRequests: {},
    prStatuses: {},
  }))
    await code.set(key, value);
  const visits: unknown[] = [];
  const window = await drawn(code.port, () => (
    <Frame at={{ place }} navigate={(...where) => visits.push(where)}>
      <p>The page</p>
    </Frame>
  ));
  gone = window.gone;
  return { ...window, visits };
}

test("an empty sidebar keeps its quiet Search and named icon actions", async () => {
  const { element, visits } = await frame("start");
  const head = element.querySelector(".code-sidebar-head");
  const search = head?.querySelector<HTMLInputElement>(
    'input[type="search"][aria-label="Search threads"]',
  );
  expect(search?.placeholder).toBe("Search");
  expect(element.textContent).toContain("No threads yet");
  for (const label of ["New thread", "Repositories", "Worktrees", "Pull requests"]) {
    const control = button(element, label);
    expect(control?.getAttribute("data-icon-only")).toBe("");
    expect(control?.textContent).toBe("");
    expect(control?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  }
  expect(element.querySelectorAll(".code-sidebar-foot button")).toHaveLength(3);
  expect(head?.querySelectorAll("button")).toHaveLength(1);
  expect(element.querySelector('[aria-label="Filter by repository"]')).toBeNull();
  await act(async () => button(element, "New thread")?.click());
  expect(visits).toEqual([["start", {}]]);
});

test.each(["repositories", "worktrees"] as const)(
  "the %s icon marks its page and keeps navigation",
  async (place) => {
    const { element, visits } = await frame(place);
    const name = place === "repositories" ? "Repositories" : "Worktrees";
    const other = place === "repositories" ? "Worktrees" : "Repositories";
    expect(button(element, name)?.getAttribute("data-icon-only")).toBe("");
    expect(button(element, name)?.getAttribute("aria-current")).toBe("page");
    expect(button(element, other)?.hasAttribute("aria-current")).toBe(false);
    await act(async () => button(element, other)?.click());
    expect(visits).toEqual([[place === "repositories" ? "worktrees" : "repositories", {}]]);
  },
);

test("the compose icon's tooltip names its declared default shortcut", async () => {
  const { element } = await frame("start");
  await act(async () => button(element, "New thread")?.focus());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
    "New thread (default Ctrl+N)",
  );
});
