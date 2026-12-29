// @vitest-environment jsdom
// The From menu in a repository with thousands of branches: a page of them
// is drawn, and every branch is still found by typing its name.
import "../thread/window-testing.tsx";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { FromBranch } from "../../ui/start/FromBranch.tsx";

let gone: (() => void) | undefined;
afterEach(() => {
  gone?.();
  gone = undefined;
});

/** The menu opened on `branches`, the first the default. */
async function opened(branches: readonly string[], start = branches[0] ?? "") {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  let picked = start;
  function Picker() {
    const [value, setValue] = useState(start);
    picked = value;
    return (
      <FromBranch
        branches={branches}
        main={branches[0] ?? null}
        value={value}
        waiting={false}
        onChange={setValue}
      />
    );
  }
  await act(async () => root.render(<Picker />));
  gone = () => {
    act(() => root.unmount());
    element.remove();
  };
  await act(async () => element.querySelector("button")?.click());
  const search = element.querySelector("input");
  const options = () => [...element.querySelectorAll<HTMLElement>('[role="option"]')];
  return {
    options,
    names: () => options().map((each) => each.title),
    text: () => element.querySelector(".code-from-menu")?.textContent,
    picked: () => picked,
    type: (words: string) =>
      act(async () => {
        const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value") ?? {};
        set?.call(search, words);
        search?.dispatchEvent(new Event("input", { bubbles: true }));
      }),
    press: (key: string) =>
      act(async () => {
        document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      }),
  };
}

const many = [
  "trunk",
  ...Array.from({ length: 4_999 }, (_, at) => `fix/${String(at).padStart(4, "0")}-trunk`),
];

test("a page of 5,000 branches is drawn, with how many more there are", async () => {
  const menu = await opened(many);
  expect(menu.names()).toEqual(many.slice(0, 100));
  expect(menu.text()).toContain(`${(4_900).toLocaleString()} more`);
  // A screen reader hears a branch's place among them all.
  expect(menu.options()[1]?.getAttribute("aria-posinset")).toBe("2");
  expect(menu.options()[1]?.getAttribute("aria-setsize")).toBe("5000");
  await menu.type("fix/49");
  expect(menu.names()).toEqual(many.filter((name) => name.startsWith("fix/49")).slice(0, 100));
  expect(menu.text()).not.toContain("more");
});

test("the chosen branch is drawn wherever it is in the list", async () => {
  const chosen = "fix/3000-trunk";
  const menu = await opened(many, chosen);
  expect(menu.options()).toHaveLength(100);
  const last = menu.options().at(-1);
  expect(last?.title).toBe(chosen);
  expect(last?.getAttribute("aria-selected")).toBe("true");
  expect(last?.getAttribute("aria-posinset")).toBe("3002");
  expect(menu.names()[0]).toBe("trunk");
});

test("the branch typed comes first, then those starting so, and Enter picks it", async () => {
  const menu = await opened(["not-main", "main-next", ...many.slice(1), "main", "main-old"]);
  await menu.type("Main");
  expect(menu.names()).toEqual(["main", "main-next", "main-old", "not-main"]);
  await menu.type("trunk");
  expect(menu.text()).toContain(`${(4_899).toLocaleString()} more`);
  await menu.type("main");
  await menu.press("Enter");
  expect(menu.picked()).toBe("main");
});

test("the arrows go round the branches drawn", async () => {
  const menu = await opened(many);
  await menu.press("ArrowDown");
  expect(document.activeElement).toBe(menu.options()[0]);
  await menu.press("End");
  expect(document.activeElement).toBe(menu.options()[99]);
  await menu.press("ArrowDown");
  expect(document.activeElement).toBe(menu.options()[0]);
});

test("typing shows the best match, however far down the chosen branch was", async () => {
  const menu = await opened(many, "fix/3000-trunk");
  const list = menu.options()[0]?.parentElement as HTMLElement;
  list.scrollTop = 2_000;
  await menu.type("fix");
  expect(list.scrollTop).toBe(0);
});

test("from the first branch the arrow goes back to the search, where not all are drawn", async () => {
  const menu = await opened(many);
  await menu.press("ArrowDown");
  await menu.press("ArrowUp");
  expect((document.activeElement as HTMLElement).tagName).toBe("INPUT");
  // Told to a screen reader too.
  const said = document.querySelector('.code-from-menu [role="status"]');
  expect(said?.textContent).toContain("Type to narrow them");
});

test("a few branches are drawn as before: all of them, with no search", async () => {
  const menu = await opened(["main", "develop", "release"]);
  expect(menu.names()).toEqual(["main", "develop", "release"]);
  expect(menu.text()).toBe("maindefaultdeveloprelease");
});
