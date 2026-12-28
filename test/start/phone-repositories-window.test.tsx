// @vitest-environment jsdom
// On a phone, where a new thread starts: the repositories as rows. A press
// picks one alone; the sign at a row's end adds another beside it, or puts a
// picked one away; a repository still cloning says so in its row and is
// picked alone, as the desktop's menu has it (`toggled`).
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { type RepositoryChoice, RepositoryRows } from "../../ui/start/Repositories.tsx";

const choices: readonly RepositoryChoice<string>[] = [
  { id: "harbor", title: "harbor", cloning: null },
  { id: "web", title: "harbor-web", cloning: null },
  { id: "docs", title: "handbook", cloning: "cloning 41%" },
];

let gone: (() => void) | undefined;
afterEach(() => {
  gone?.();
  gone = undefined;
});

async function rows(start: readonly string[]) {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  let picked: readonly string[] = start;
  function Rows() {
    const [now, setNow] = useState<readonly string[]>(start);
    picked = now;
    return (
      <RepositoryRows
        choices={choices}
        picked={now}
        onChange={setNow}
        clone={
          <li>
            <button type="button">Clone repository…</button>
          </li>
        }
      />
    );
  }
  await act(async () => root.render(<Rows />));
  gone = () => {
    act(() => root.unmount());
    element.remove();
  };
  const press = (label: string) =>
    act(async () =>
      [...element.querySelectorAll("button")]
        .find(
          (each) => each.getAttribute("aria-label") === label || each.textContent?.trim() === label,
        )
        ?.click(),
    );
  const shown = () =>
    [...element.querySelectorAll<HTMLElement>(".code-start-row-pick")].map(
      (each) => `${each.textContent}${each.getAttribute("aria-pressed") === "true" ? " ✓" : ""}`,
    );
  return { element, press, shown, picked: () => picked };
}

test("a press picks one repository alone; No repository and Clone repository… come after them", async () => {
  const view = await rows(["harbor", "web"]);
  await view.press("harbor-web");
  expect(view.picked()).toEqual(["web"]);
  expect(view.shown()).toEqual(["harbor", "harbor-web ✓", "handbookcloning 41%", "No repository"]);
  expect(view.element.querySelector("li:last-child")?.textContent).toBe("Clone repository…");
  await view.press("No repository");
  expect(view.picked()).toEqual([]);
});

test("the sign at a row's end adds a second repository, and puts a picked one away while several are", async () => {
  const view = await rows(["harbor"]);
  // One picked: nothing to put away, the others can be added.
  expect(view.element.querySelector('[aria-label="Put harbor away"]')).toBeNull();
  await view.press("Add harbor-web");
  expect(view.picked()).toEqual(["harbor", "web"]);
  await view.press("Put harbor away");
  expect(view.picked()).toEqual(["web"]);
});

test("a repository still cloning says so in its row, has no sign, and is picked alone", async () => {
  const view = await rows(["harbor", "web"]);
  expect(view.element.querySelector('[aria-label="Add handbook"]')).toBeNull();
  expect(
    view.element.querySelector('[aria-label="handbook (cloning 41%)"]')?.textContent,
  ).toContain("cloning 41%");
  await view.press("handbook (cloning 41%)");
  expect(view.picked()).toEqual(["docs"]);
  // Adding a cloned one beside it drops the one still cloning, as the menu does.
  await view.press("Add harbor");
  expect(view.picked()).toEqual(["harbor"]);
});
