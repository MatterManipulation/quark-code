// @vitest-environment jsdom
// Repositories on a phone: the list alone, the search and Add a repository's
// sign in the dock, and adding a sheet that says a refusal and keeps the
// words, also when closed, and closes once an add starts. With none yet,
// adding is the page.
import { testClient, testFrame } from "@matter/testing";
import { act } from "react";
import { expect, test } from "vitest";
import { RepositoriesPlace } from "../../ui/repositories/RepositoriesPlace.tsx";
import { typeInto } from "../mounted.tsx";
import { type Answer, backend, button, drawn, PAGE_STATES } from "../thread/window-testing.tsx";

const repository = (id: string, title: string) => ({
  id,
  title,
  source: { _tag: "remote", url: `https://github.com/tidewater/${title}.git` },
  trust: { _tag: "repository" },
  trustedSettings: [],
});
const harbor = repository("rharbor00000", "harbor");
const web = repository("rweb00000000", "harbor-web");
const fetched = { fetchedAt: 1, failure: null };

async function phone(
  rows: readonly ReturnType<typeof repository>[],
  answer: (member: string) => Answer | Promise<Answer> = () => ({ ok: true, value: [] }),
  hand = false,
) {
  const code = backend(answer);
  for (const [member, value] of Object.entries({
    ...PAGE_STATES,
    repositories: rows,
    syncRecords: Object.fromEntries(rows.map((row) => [row.id, fetched])),
    progress: [],
  }))
    await code.set(member, value);
  const frame = testFrame({ compact: true, hand });
  const window = await drawn(code.port, () =>
    frame.wrap(<RepositoriesPlace params={{}} client={testClient()} />),
  );
  const sheet = () =>
    document.querySelector<HTMLElement>('[role="dialog"][aria-labelledby]') ?? undefined;
  const field = () =>
    sheet()?.querySelector<HTMLInputElement>(
      'input[aria-label="Repository address, folder or new name"]',
    ) ?? undefined;
  const names = () =>
    [...window.element.querySelectorAll(".code-row-title")].map((each) => each.textContent);
  return { ...window, code, frame, sheet, field, names };
}

test("on a phone the list stands alone, and the dock's sign opens Add a repository as a sheet", async () => {
  const view = await phone([harbor, web]);
  expect(view.element.querySelector(".code-page-head")).toBeNull();
  expect(view.element.textContent).not.toContain("Code works in its own copy");
  expect(view.field()).toBeUndefined();
  expect(view.names()).toEqual(["harbor", "harbor-web"]);
  const lead = view.frame.actions().dock;
  expect(lead?.label).toBe("Add a repository");
  await act(async () => lead?.onSelect());
  expect(view.sheet()?.textContent).toContain("Add a repository");
  expect(view.sheet()?.textContent).toContain("Code works in its own copy");
  expect(view.field()).toBeDefined();
  // Its close button puts it away.
  await act(async () => button(view.sheet() ?? document.body, "Close Add a repository")?.click());
  expect(view.sheet()).toBeUndefined();
});

test("a refused add is said in the sheet with the words kept; one that starts closes it", async () => {
  let refuse = true;
  const view = await phone([harbor], (member) =>
    member === "clone" && refuse
      ? {
          ok: false,
          error: { code: "SOURCE_INVALID", message: "That isn’t a Git address." } as never,
        }
      : member === "clone"
        ? { ok: true, value: web }
        : { ok: true, value: [] },
  );
  await act(async () => view.frame.actions().dock?.onSelect());
  const address = "https://github.com/tidewater/harbor-web.git";
  const field = view.field();
  if (field === undefined) throw new Error("no field");
  await typeInto(field, address);
  await act(async () => button(view.sheet() ?? document.body, "Add")?.click());
  expect(view.sheet()?.textContent).toContain("That isn’t a Git address.");
  expect(view.field()?.value).toBe(address);
  refuse = false;
  await act(async () => button(view.sheet() ?? document.body, "Add")?.click());
  expect(view.code.calls.filter(([member]) => member === "clone")).toHaveLength(2);
  expect(view.sheet()).toBeUndefined();
  // Started, the words are gone: the sheet opens empty.
  await act(async () => view.frame.actions().dock?.onSelect());
  expect(view.field()?.value).toBe("");
});

test("closed and opened again, the sheet keeps the address typed", async () => {
  const view = await phone([harbor]);
  await act(async () => view.frame.actions().dock?.onSelect());
  const address = "https://github.com/tidewater/lighthouse.git";
  const field = view.field();
  if (field === undefined) throw new Error("no field");
  await typeInto(field, address);
  await act(async () => button(view.sheet() ?? document.body, "Close Add a repository")?.click());
  expect(view.sheet()).toBeUndefined();
  await act(async () => view.frame.actions().dock?.onSelect());
  expect(view.field()?.value).toBe(address);
});

test("with no repository yet, adding is the page's one button; the dock's search finds rows or says none match", async () => {
  const empty = await phone([]);
  expect(empty.element.textContent).toContain("No repositories yet");
  await act(async () => button(empty.element, "Add a repository")?.click());
  expect(empty.field()).toBeDefined();
  await empty.gone();

  const view = await phone([harbor, web]);
  const search = document.querySelector<HTMLInputElement>(
    'input[aria-label="Search repositories"]',
  );
  if (search === null) throw new Error("no search");
  await typeInto(search, "web");
  expect(view.names()).toEqual(["harbor-web"]);
  await typeInto(search, "zebra");
  expect(view.element.textContent).toContain("No repository matches “zebra”.");
});

test("while an add is under way the sheet holds open: its × is off, and Escape or a press outside leave it", async () => {
  const view = await phone([harbor], (member) =>
    member === "clone" ? new Promise<Answer>(() => {}) : { ok: true, value: [] },
  );
  await act(async () => view.frame.actions().dock?.onSelect());
  const field = view.field();
  if (field === undefined) throw new Error("no field");
  await typeInto(field, "https://github.com/tidewater/lighthouse.git");
  await act(async () => button(view.sheet() ?? document.body, "Add")?.click());
  expect(button(view.sheet() ?? document.body, "Close Add a repository")?.disabled).toBe(true);
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  await act(async () => {
    document
      .querySelector(".code-add-sheet-frame")
      ?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
  expect(view.sheet()).toBeDefined();
});

test("a row's own menu, away from its …, is the hand's alone", async () => {
  for (const hand of [false, true]) {
    const view = await phone([harbor], undefined, hand);
    const title = view.element.querySelector(".code-row-title");
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    await act(async () => title?.dispatchEvent(event));
    expect(document.body.textContent?.includes("Remove"), `hand: ${hand}`).toBe(hand);
    await view.gone();
  }
});
