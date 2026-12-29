// @vitest-environment jsdom
// A pull request's Markdown as the tab draws it: its HTML never drawn as
// HTML, only http and https links opening, task boxes counted as the body has them.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { setTaskChecked } from "../../ui/pr/logic.ts";
import { Markdown } from "../../ui/pr/Markdown.tsx";

let gone: (() => void) | undefined;
afterEach(() => {
  gone?.();
  gone = undefined;
});

const drawn = async (text: string, onTask?: (index: number, checked: boolean) => void) => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const opened: string[] = [];
  await act(async () =>
    root.render(<Markdown text={text} open={(url) => opened.push(url)} breaks onTask={onTask} />),
  );
  gone = () => {
    act(() => root.unmount());
    element.remove();
  };
  return { element, opened };
};

test("HTML in a body is its words, never markup, and its comments go", async () => {
  const { element } = await drawn(
    '<!-- bot state: 42 -->\n<details><summary>Log</summary>it <img src="x" onerror="alert(1)"> failed</details>',
  );
  expect(element.querySelector("img, details, script")).toBeNull();
  expect(element.textContent).toContain("Log");
  expect(element.textContent).toContain("failed");
  expect(element.textContent).not.toContain("bot state");
});

test("inline code keeps the tags and comments it names", async () => {
  const { element } = await drawn(
    "Return `Map<string>` in ``a ` <div>``, not `<!-- x -->` <b>here</b>",
  );
  expect(element.textContent).toBe("Return Map<string> in a ` <div>, not <!-- x --> here");
});

test("only an http or https link opens, in the person's browser", async () => {
  const { element, opened } = await drawn(
    "[docs](https://example.com/a) and [run](javascript:alert(1)) and <https://example.com/b>",
  );
  const links = [...element.querySelectorAll("a")];
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "https://example.com/a",
    "https://example.com/b",
  ]);
  await act(async () => links[0]?.click());
  expect(opened).toEqual(["https://example.com/a"]);
  expect(element.textContent).toContain("run");
});

test("task boxes tick by the line they are written on, those in a quote still", async () => {
  const ticked: [number, boolean][] = [];
  const { element } = await drawn(
    "- [ ] one\n> - [ ] quoted\n- [x] two\n  - [ ] nested",
    (line, checked) => ticked.push([line, checked]),
  );
  const boxes = [...element.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  expect(boxes.map((box) => [box.checked, box.disabled])).toEqual([
    [false, false],
    [false, true],
    [true, false],
    [false, false],
  ]);
  await act(async () => boxes[3]?.click());
  await act(async () => boxes[2]?.click());
  expect(ticked).toEqual([
    [3, true],
    [2, false],
  ]);
});

test("a template's hidden checklist is no box: the visible one ticks on its own line", async () => {
  const ticked: [number, boolean][] = [];
  const body = "<!--\nExample:\n- [ ] hidden\n-->\n- [ ] visible";
  const { element } = await drawn(body, (line, checked) => ticked.push([line, checked]));
  const boxes = [...element.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  expect(boxes).toHaveLength(1);
  await act(async () => boxes[0]?.click());
  expect(ticked).toEqual([[4, true]]);
  expect(setTaskChecked(body, 4, true)).toBe("<!--\nExample:\n- [ ] hidden\n-->\n- [x] visible");
});

test("headings, code, tables and line breaks as GitHub draws them", async () => {
  const { element } = await drawn(
    "## Why\nfirst line\nsecond line\n\n```ts\nconst a = <b>;\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |",
  );
  expect(element.querySelector("h4")?.textContent).toBe("Why");
  expect(element.querySelector("p br")).not.toBeNull();
  expect(element.querySelector("pre code")?.textContent).toBe("const a = <b>;");
  expect([...element.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual(["1", "2"]);
});
