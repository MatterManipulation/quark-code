// @vitest-environment jsdom
// On a phone, where a new thread starts: the repositories as rows. A press
// picks one alone; the sign at a row's end adds another beside it, or puts a
// picked one away; a repository still cloning says so in its row and is
// picked alone, as the desktop's menu has it (`toggled`).
import { testClient, testFrame } from "@matter/testing";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { type RepositoryChoice, RepositoryRows } from "../../ui/start/Repositories.tsx";
import { StartPlace } from "../../ui/start/StartPlace.tsx";
import { backend, button, drawn, PAGE_STATES } from "../thread/window-testing.tsx";

// Matter's box needs a quark's window around it; what is picked doesn't.
vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  NewConversation: () => null,
}));

const choices: readonly RepositoryChoice<string>[] = [
  { id: "harbor", title: "harbor", cloning: null },
  { id: "web", title: "harbor-web", cloning: null },
  { id: "docs", title: "handbook", cloning: "cloning 41%" },
];

let gone: (() => void | Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

/** Types `words` into `field` as a person does. */
const typeInto = (field: HTMLInputElement, words: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, words);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

async function rows(
  start: readonly string[],
  offered: readonly RepositoryChoice<string>[] = choices,
) {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  let picked: readonly string[] = start;
  function Rows() {
    const [now, setNow] = useState<readonly string[]>(start);
    picked = now;
    return (
      <RepositoryRows
        choices={offered}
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

const service = (n: number): RepositoryChoice<string> => ({
  id: `service${n}`,
  title: `service-${String(n).padStart(2, "0")}`,
  cloning: null,
});

test("past eight repositories, a search heads the rows as in the menu; one it hides stays picked", async () => {
  const view = await rows(
    ["service1"],
    Array.from({ length: 12 }, (_, i) => service(i + 1)),
  );
  const field = view.element.querySelector<HTMLInputElement>(
    'input[aria-label="Search repositories"]',
  ) as HTMLInputElement;
  // It takes no focus: that would raise a phone's keyboard.
  expect(document.activeElement).not.toBe(field);
  await typeInto(field, "SERVICE-1");
  expect(view.shown()).toEqual(["service-10", "service-11", "service-12", "No repository"]);
  // service-01 is hidden, and still picked.
  expect(view.picked()).toEqual(["service1"]);
  await view.press("Add service-11");
  expect(view.picked()).toEqual(["service1", "service11"]);
  await typeInto(field, "harbour");
  expect(view.element.textContent).toContain("No repository matches.");
  expect(view.shown()).toEqual(["No repository"]);
  expect(view.element.querySelector("li:last-child")?.textContent).toBe("Clone repository…");
});

test("with eight repositories or fewer, the rows have no search", async () => {
  const view = await rows(["harbor"]);
  expect(view.element.querySelector('input[aria-label="Search repositories"]')).toBeNull();
});

const repository = (id: string, title: string) => ({
  id,
  title,
  source: { _tag: "remote", url: `https://github.com/tidewater/${title}.git` },
  trust: { _tag: "repository" },
  trustedSettings: [],
});
const fetched = { fetchedAt: 1, failure: null };

test("a repository cloned from the phone's New thread is picked alone, the others put away", async () => {
  const harbor = repository("rharbor00000", "harbor");
  const web = repository("rweb00000000", "harbor-web");
  const tide = repository("rtide0000000", "tide-tables");
  const code = backend((member) =>
    member === "clone" ? { ok: true, value: tide } : { ok: true, value: [] },
  );
  for (const [member, value] of Object.entries({
    ...PAGE_STATES,
    repositories: [harbor, web],
    syncRecords: { [harbor.id]: fetched, [web.id]: fetched },
    progress: [],
    waitingForClone: {},
    lastTarget: null,
  }))
    await code.set(member, value);
  const frame = testFrame({ compact: true });
  const window = await drawn(code.port, () =>
    frame.wrap(<StartPlace params={{}} client={testClient()} />),
  );
  gone = window.gone;
  const { element } = window;
  const ticked = () =>
    [...element.querySelectorAll('[aria-pressed="true"] > .code-start-row-name')].map(
      (each) => each.textContent,
    );
  await act(async () => button(element, "harbor")?.click());
  await act(async () =>
    element.querySelector<HTMLElement>('[aria-label="Add harbor-web"]')?.click(),
  );
  expect(ticked()).toEqual(["harbor", "harbor-web"]);
  await act(async () => button(element, "Clone repository…")?.click());
  await typeInto(
    element.querySelector<HTMLInputElement>(
      'input[aria-label="Clone a repository by its address"]',
    ) as HTMLInputElement,
    "https://github.com/tidewater/tide-tables.git",
  );
  await act(async () => button(element, "Clone")?.click());
  await code.set("repositories", [harbor, web, tide]);
  expect(code.calls).toContainEqual([
    "clone",
    { source: "https://github.com/tidewater/tide-tables.git" },
  ]);
  // The clone goes alone: harbor-web isn't started beside it.
  expect(ticked()).toEqual(["tide-tables"]);
});
