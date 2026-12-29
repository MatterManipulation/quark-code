// @vitest-environment jsdom
// The thread's details card as a window draws it: docked at the
// conversation's top right with room for the conversation beside it, else
// folded behind the title row's Thread details button as a popover that
// stays inside the window, scrolls, and closes on Escape or a press outside
// with the focus back on the button; with several repositories the chosen
// one open, the next two short and Show N more; the title row's Terminal
// toggling the drawer; and on a compact page a sheet from the bottom.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { testClient, testFrame } from "@matter/testing";
import type { MenuAction } from "@matter/ui";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { gitService } from "../../src/git/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { ThreadDetails } from "../../ui/details/ThreadDetails.tsx";
import { ActLink, makeActLink } from "../../ui/git/act-link.ts";
import { backend, button, drawn, gitAct } from "../thread/window-testing.tsx";

/** What the main area measures, and the resizes the card watches for. */
let room = { width: 1012, height: 900 };
const resized = new Set<() => void>();
beforeEach(() => {
  localStorage.clear();
  room = { width: 1012, height: 900 };
  resized.clear();
  globalThis.ResizeObserver = class {
    constructor(private readonly hear: () => void) {}
    observe() {
      resized.add(this.hear);
    }
    disconnect() {
      resized.delete(this.hear);
    }
  } as unknown as typeof ResizeObserver;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains("code-chat") ? room.width : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains("code-chat") ? room.height : 0;
  });
});
let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
  vi.restoreAllMocks();
});

const membership = (n: number, title = `quark-${n}`) => ({
  id: `mrepo${String(n).padStart(7, "0")}`,
  repositoryId: `rrepo${String(n).padStart(7, "0")}`,
  title,
  worktree: { _tag: "present", branch: `code/b${n}`, base: "a".repeat(40), port: 4100 + n },
  setup: { _tag: "done", command: "none", notes: [] },
});
const threadOf = (count: number) =>
  ({
    id: "tthread00001",
    agentKey: "key1",
    title: "Restore the workspace",
    place: { _tag: "active" },
    held: null,
    repositories: Array.from({ length: count }, (_, n) =>
      membership(n, n === 0 ? "matter" : undefined),
    ).map(({ title: _, ...each }) => each),
  }) as unknown as Thread;

/** Draws the card for a thread on `count` repositories, in a main area of
 * `room`'s size; `frame` makes the page's frame (compact or not), else the
 * title row's actions are drawn where they stand, as outside Matter. */
async function page({
  count = 1,
  frame,
  standing = () => ({ _tag: "changes", files: 1, unpushed: null }) as unknown,
  drawers = {} as object,
  acts = makeActLink(),
}: {
  count?: number;
  frame?: ReturnType<typeof testFrame>;
  standing?: (input: { membershipId?: string }) => unknown;
  drawers?: object;
  acts?: ReturnType<typeof makeActLink>;
} = {}) {
  const thread = threadOf(count);
  const code = backend((member, input) =>
    member === "standing"
      ? { ok: true, value: standing(input as { membershipId?: string }) }
      : member === "standings"
        ? {
            ok: true,
            value: Object.fromEntries(
              thread.repositories.map((each) => [
                each.id,
                { _tag: "read", standing: standing({ membershipId: each.id }) },
              ]),
            ),
          }
        : member === "worktreeSize"
          ? { ok: true, value: { bytes: 3.1 * 1024 ** 3, complete: true } }
          : member === "scripts"
            ? { ok: true, value: { trusted: true, names: ["tests"] } }
            : { ok: true },
  );
  for (const [member, value] of Object.entries({
    repositories: thread.repositories.map((each, n) => ({
      id: each.repositoryId,
      title: n === 0 ? "matter" : `quark-${n}`,
      source: { _tag: "created" },
      trust: { _tag: "repository" },
      trustedSettings: [],
    })),
    settingUp: {},
    syncRecords: {},
    chosen: {},
    stillWaiting: [],
    connections: [],
    pullRequests: {},
    prStatuses: {},
    agents: {},
    checked: {},
    watches: {},
    scriptRuns: {},
    drawers,
    terminal: "connected",
    editor: "none",
    diffWhitespace: false,
    diffHideTests: false,
  }))
    await code.set(member, value);
  const view = (
    <ActLink.Provider value={acts}>
      <main className="code-stage">
        <div className="code-chat">
          <ThreadDetails thread={thread} client={testClient()} />
          <p>Conversation</p>
        </div>
      </main>
    </ActLink.Provider>
  );
  const window = await drawn(code.port, () =>
    // Matter's window holds the page and its dialogs both, as Escape asks.
    frame === undefined ? view : <div data-window-id="code">{frame.wrap(view)}</div>,
  );
  gone = window.gone;
  for (let i = 0; i < 3; i++) await act(async () => {});
  const card = () => window.element.querySelector<HTMLElement>(".code-details") as HTMLElement;
  return {
    ...code,
    ...window,
    thread,
    card,
    /** The card's own box, when it shows. */
    shown: () =>
      card().hidden ? null : card().querySelector<HTMLElement>('[aria-label="Thread details"]'),
    /** The title row's Thread details button, drawn where it stands outside Matter. */
    details: () => button(window.element, "Thread details") as HTMLButtonElement,
    resize: (next: { width: number; height: number }) =>
      act(async () => {
        room = next;
        for (const hear of [...resized]) hear();
      }),
  };
}

const press = (element: HTMLElement | undefined) => act(async () => element?.click());
const key = (name: string) =>
  act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true }),
    );
  });

test("with 640 px and T3's clearance beside it the card is docked and open; one px less folds it", async () => {
  const code = await page();
  expect(code.card().dataset.mode).toBe("docked");
  expect(code.shown()?.getAttribute("role")).toBe("complementary");
  expect(code.details().getAttribute("aria-pressed")).toBe("true");
  await code.resize({ width: 1011, height: 900 });
  expect(code.card().dataset.mode).toBe("popover");
  // Folded, it waits for the button.
  expect(code.shown()).toBeNull();
  expect(code.details().getAttribute("aria-pressed")).toBe("false");
  await code.resize({ width: 1013, height: 900 });
  expect(code.card().dataset.mode).toBe("docked");
  expect(code.shown()).not.toBeNull();
});

test("Thread details closes and opens the docked card, and the window remembers it", async () => {
  const code = await page();
  await press(code.details());
  expect(code.shown()).toBeNull();
  expect(code.details().getAttribute("aria-pressed")).toBe("false");
  await code.gone();
  // Drawn again, for this thread or another: closed, as the person left it.
  const again = await page();
  expect(again.shown()).toBeNull();
  await press(again.details());
  expect(again.shown()).not.toBeNull();
});

test("folded, the button opens a popover inside the window, under it, scrolling past its room", async () => {
  room = { width: 820, height: 600 };
  const code = await page();
  const stage = code.element.querySelector<HTMLElement>(".code-chat") as HTMLElement;
  stage.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 820, bottom: 600, width: 820, height: 600 }) as DOMRect;
  code.details().getBoundingClientRect = () =>
    ({ left: 790, top: 8, right: 816, bottom: 34, width: 26, height: 26 }) as DOMRect;
  await press(code.details());
  const box = code.shown();
  expect(box?.getAttribute("role")).toBe("dialog");
  const left = Number.parseFloat(code.card().style.left);
  const width = Number.parseFloat(code.card().style.width);
  // Shifted left from under the button to stay inside the window.
  expect(left + width).toBeLessThanOrEqual(820 - 12);
  expect(left).toBeGreaterThanOrEqual(12);
  expect(code.card().style.top).toBe("40px");
  // As tall as the room under it; past that the card scrolls.
  expect(box?.style.maxHeight).toBe(`${600 - 40 - 12}px`);
  // Where it takes the focus is the top layer's, which jsdom has none of:
  // the dev run shows it.
});

test("Escape closes the popover and gives the focus back to the button; so does a press outside", async () => {
  room = { width: 900, height: 800 };
  const code = await page();
  await press(code.details());
  expect(code.shown()).not.toBeNull();
  await key("Escape");
  expect(code.shown()).toBeNull();
  expect(document.activeElement).toBe(code.details());
  await press(code.details());
  expect(code.shown()).not.toBeNull();
  const outside = code.element.querySelector<HTMLElement>(".code-chat > p") as HTMLElement;
  await act(async () => {
    outside.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
  expect(code.shown()).toBeNull();
  expect(document.activeElement).toBe(code.details());
  // A press inside keeps it open.
  await press(code.details());
  await act(async () => {
    code.shown()?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
  expect(code.shown()).not.toBeNull();
});

test("a popover left open closes when the window widens and the card docks", async () => {
  room = { width: 900, height: 800 };
  const code = await page();
  await press(code.details());
  await code.resize({ width: 1200, height: 800 });
  expect(code.card().dataset.mode).toBe("docked");
  // Docked, it shows as the person chose: open.
  expect(code.shown()?.getAttribute("role")).toBe("complementary");
  await code.resize({ width: 900, height: 800 });
  expect(code.shown()).toBeNull();
});

test("one repository: the computer, Open in, the scripts, its name and branch, one Git act, Changes, the worktrees", async () => {
  const code = await page({
    standing: () => ({
      _tag: "pushed",
      head: "c".repeat(40),
      branch: "code/b0",
      host: "github.com",
    }),
  });
  const card = code.shown() as HTMLElement;
  const words = card.textContent ?? "";
  expect(words).toContain("Thread details");
  expect(words).toContain("Run tests");
  expect(words).toContain("matter");
  expect(words).toContain("code/b0");
  expect(words).not.toContain("Repositories");
  expect(gitAct(card)).toMatchObject({ label: "Create PR", disabled: false });
  // No louder than the card: Matter's quiet fill, never the window's filled lead.
  expect(
    card.querySelector('fieldset[aria-label="Git"] button')?.getAttribute("data-variant"),
  ).toBeNull();
  expect(button(card, "Changes")).toBeDefined();
  expect(words).toContain("Worktrees");
  expect(words).toContain("3.1 GB");
  expect(button(card, "Clean up")).toBeDefined();
  expect(words).not.toMatch(/Agents|Automations|Usage/);
});

test("the Git act is the standing's: Commit, Push, View PR with its checks", async () => {
  let now: unknown = { _tag: "changes", files: 2, unpushed: null };
  const code = await page({ standing: () => now });
  expect(gitAct(code.element)?.label).toBe("Commit");
  now = { _tag: "unpushed", head: "c".repeat(40), branch: "code/b0", commits: 1 };
  await act(async () => globalThis.dispatchEvent(new Event("focus")));
  expect(gitAct(code.element)?.label).toBe("Push");
  const ref = { repo: { host: "github.com", owner: "acme", name: "matter" }, number: 7 };
  now = { _tag: "pr", number: 7, page: "https://github.com/acme/matter/pull/7" };
  await code.set("pullRequests", { mrepo0000000: { ref, branch: "code/b0", mergedAt: null } });
  await new Promise((done) => setTimeout(done, 1100));
  await act(async () => globalThis.dispatchEvent(new Event("focus")));
  expect(gitAct(code.element)).toMatchObject({ label: "View PR #7", disabled: false });
  // Its checks are said with it: here, still being read.
  expect(gitAct(code.element)?.detail).toBe("Reading its status…");
});

test("fifteen repositories: the chosen one open, the next two short, and Show 12 more", async () => {
  room = { width: 1440, height: 600 };
  const code = await page({ count: 15 });
  const card = code.shown() as HTMLElement;
  expect(card.textContent).toContain("Repositories15");
  // The chosen one, the first present, has its branch and the one Git act.
  expect(card.textContent).toContain("code/b0");
  expect(card.querySelectorAll('fieldset[aria-label="Git"]')).toHaveLength(1);
  const short = () =>
    [...card.querySelectorAll<HTMLButtonElement>("button[title]")].map((each) => each.title);
  expect(short()).toEqual(["quark-1 · code/b1", "quark-2 · code/b2"]);
  const more = button(card, "Show 12 more");
  expect(more?.getAttribute("aria-expanded")).toBe("false");
  const standingsBefore = code.calls.filter(([member]) => member === "standings").length;
  await press(more);
  expect(short()).toHaveLength(14);
  // Show more reads them all again, in one call.
  expect(code.calls.filter(([member]) => member === "standings").length).toBe(standingsBefore + 1);
  expect(button(card, "Show fewer")).toBeDefined();
  // A short row's press chooses it: Code keeps the choice for the thread,
  // though the row has left the card before Code answers.
  const release = code.port.hold(gitService.choose);
  await press([...card.querySelectorAll<HTMLButtonElement>("button[title]")][2]);
  await act(async () => release());
  expect(code.calls).toContainEqual([
    "choose",
    { threadId: code.thread.id, membershipId: "mrepo0000003" },
  ]);
  expect(card.textContent).toContain("code/b3");
});

test("the compact sheet keeps Tab inside it, and Escape gives the focus back to the title's trigger", async () => {
  const frame = testFrame({ compact: true });
  const code = await page({ frame });
  // Matter's title trigger, which has the focus back as its own sheet closes
  // on Thread details.
  const pill = document.createElement("button");
  pill.textContent = "More for Restore the workspace";
  document.body.append(pill);
  pill.focus();
  const details = frame.actions().actions.find((each) => each.label === "Thread details") as
    | MenuAction
    | undefined;
  await act(async () => details?.onSelect());
  const sheet = code.shown() as HTMLElement;
  expect(document.activeElement).toBe(sheet);
  const stops = [...sheet.querySelectorAll<HTMLElement>("button:not([disabled])")];
  const first = stops[0] as HTMLElement;
  const last = stops.at(-1) as HTMLElement;
  const tab = (shiftKey: boolean) =>
    act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true }),
      );
    });
  // From the last stop Tab goes round to the first, and back with Shift+Tab.
  last.focus();
  await tab(false);
  expect(document.activeElement).toBe(first);
  await tab(true);
  expect(document.activeElement).toBe(last);
  // From the card itself, Shift+Tab stays in it too.
  sheet.focus();
  await tab(true);
  expect(document.activeElement).toBe(last);
  await key("Escape");
  expect(code.shown()).toBeNull();
  expect(document.activeElement).toBe(pill);
  pill.remove();
});

test("on the compact sheet Changes, another repository and Clean up are pressed anywhere on their 44 px row", async () => {
  const frame = testFrame({ compact: true });
  const code = await page({ count: 15, frame });
  const styles = document.createElement("style");
  styles.textContent = readFileSync(
    resolve(import.meta.dirname, "../../ui/details/details.css"),
    "utf8",
  );
  document.head.append(styles);
  const details = frame.actions().actions.find((each) => each.label === "Thread details") as
    | MenuAction
    | undefined;
  await act(async () => details?.onSelect());
  const sheet = code.shown() as HTMLElement;
  const presses = [
    button(sheet, "Changes"),
    sheet.querySelector<HTMLElement>("button[title]"),
    button(sheet, "Clean up"),
  ];
  for (const press of presses) {
    const row = press?.closest<HTMLElement>(".code-details-row, .code-details-short");
    expect(getComputedStyle(row as HTMLElement).minHeight).toBe("44px");
    expect(getComputedStyle(row as HTMLElement).position).toBe("relative");
    // The press's box reaches over its whole row.
    const over = getComputedStyle(press as HTMLElement, "::after");
    expect([over.position, over.top, over.right, over.bottom, over.left]).toEqual([
      "absolute",
      "0px",
      "0px",
      "0px",
      "0px",
    ]);
  }
  styles.remove();
});

// On a phone the card is away while the person is in Changes: a script that
// fails there opens it, so what failed is seen.
test("on a compact page a script that ends failed opens the sheet, which says so", async () => {
  const frame = testFrame({ compact: true });
  const code = await page({ frame });
  expect(code.shown()).toBeNull();
  const membershipId = code.thread.repositories[0]?.id ?? "";
  const run = { name: "tests", output: "", failure: null };
  await code.set("scriptRuns", { [membershipId]: { ...run, running: true, code: null } });
  expect(code.shown()).toBeNull();
  await code.set("scriptRuns", {
    [membershipId]: { ...run, running: false, code: 3, output: "port in use" },
  });
  const sheet = code.shown() as HTMLElement;
  expect(code.card().dataset.mode).toBe("sheet");
  expect(sheet.textContent).toContain("tests failed (exit 3)");
  // One that ends well leaves the card where it was.
  await key("Escape");
  await code.set("scriptRuns", { [membershipId]: { ...run, running: true, code: null } });
  await code.set("scriptRuns", { [membershipId]: { ...run, running: false, code: 0 } });
  expect(code.shown()).toBeNull();
});

test("the title row's Terminal toggles the thread's drawer, pressed while it is open", async () => {
  const frame = testFrame();
  const code = await page({ frame });
  const terminal = () =>
    frame.actions().actions.find((each) => each.label === "Terminal") as MenuAction;
  expect(frame.actions().actions.map((each) => each.label)).toEqual(["Thread details", "Terminal"]);
  expect(terminal().pressed).toBe(false);
  await act(async () => terminal().onSelect());
  expect(code.calls).toContainEqual(["setDrawer", { threadId: code.thread.id, open: true }]);
  await code.set("drawers", { [code.thread.id]: { open: true, height: 280, hasTerminal: true } });
  expect(terminal().pressed).toBe(true);
  await act(async () => terminal().onSelect());
  expect(code.calls.at(-1)).toEqual(["setDrawer", { threadId: code.thread.id, open: false }]);
});

test("on a compact page the two acts are the sheet's rows and Thread details opens a sheet from the bottom", async () => {
  const frame = testFrame({ compact: true });
  const code = await page({ frame });
  const acts = frame.actions();
  expect(acts.actions.map((each) => each.label)).toEqual(["Thread details", "Terminal"]);
  // The window has no lead and no more rows: the card holds the rest.
  expect(acts.lead).toBeUndefined();
  expect(acts.more).toEqual([]);
  expect(code.shown()).toBeNull();
  const details = () =>
    frame.actions().actions.find((each) => each.label === "Thread details") as MenuAction;
  await act(async () => details().onSelect());
  expect(code.card().dataset.mode).toBe("sheet");
  const sheet = code.shown() as HTMLElement;
  expect(sheet.getAttribute("role")).toBe("dialog");
  expect(details().pressed).toBe(true);
  expect(gitAct(sheet)?.label).toBe("Commit");
  // No title row, but still named; the repository and its Git act come
  // before the computer, the editor and the scripts.
  expect(sheet.getAttribute("aria-label")).toBe("Thread details");
  expect(sheet.querySelector(".code-details-head")).toBeNull();
  expect(button(sheet, "Close thread details")).toBeUndefined();
  const [first, second] = sheet.querySelectorAll(".code-details-section");
  expect(first?.querySelector('fieldset[aria-label="Git"]')).not.toBeNull();
  expect(second?.querySelector('fieldset[aria-label="Git"]')).toBeNull();
  // Closed by Escape, or by a press on the shade around it.
  await key("Escape");
  expect(code.shown()).toBeNull();
  await act(async () => details().onSelect());
  await act(async () => {
    code.card().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
  expect(code.shown()).toBeNull();
});

// With Changes open on a phone, Matter makes the conversation under it inert:
// a sheet drawn there would open behind Changes, out of reach.
test("the compact sheet opens over the window's body, not in the conversation, and goes back closed", async () => {
  const frame = testFrame({ compact: true });
  const code = await page({ frame });
  const conversation = code.element.querySelector(".code-chat") as HTMLElement;
  const section = code.card().querySelector(".code-details-section");
  expect(conversation.contains(code.card())).toBe(true);
  const details = frame.actions().actions.find((each) => each.label === "Thread details") as
    | MenuAction
    | undefined;
  await act(async () => details?.onSelect());
  const sheet = code.shown() as HTMLElement;
  expect(conversation.contains(sheet)).toBe(false);
  expect(sheet.closest("[inert]")).toBeNull();
  expect(conversation.closest("[inert]")).not.toBeNull();
  await act(async () => {
    expect(frame.back()).toBe("closed");
  });
  expect(code.shown()).toBeNull();
  expect(conversation.contains(code.card())).toBe(true);
  expect(conversation.closest("[inert]")).toBeNull();
  // The same card all along: what was half done in it stays.
  expect(code.card().querySelector(".code-details-section")).toBe(section);
});

test("with the page turned wide the open sheet closes, and the card is as the wide page has it", async () => {
  const frame = testFrame({ compact: true });
  const code = await page({ frame });
  const details = frame.actions().actions.find((each) => each.label === "Thread details") as
    | MenuAction
    | undefined;
  await act(async () => details?.onSelect());
  expect(code.card().dataset.mode).toBe("sheet");
  room = { width: 700, height: 900 };
  await act(async () => {
    frame.setCompact(false);
    for (const hear of [...resized]) hear();
  });
  expect(code.shown()).toBeNull();
  await act(async () => frame.setCompact(true));
  expect(code.shown()).toBeNull();
});

// Changes' foot says what the acts did, but not from under the sheet.
test("over Changes the sheet says what failed itself; closed, Changes' foot says it", async () => {
  const frame = testFrame({ compact: true });
  const acts = makeActLink();
  const foot = document.createElement("div");
  acts.say({ slot: foot });
  const code = await page({ frame, acts });
  const membershipId = code.thread.repositories[0]?.id ?? "";
  await code.set("scriptRuns", {
    [membershipId]: { name: "tests", running: false, code: 3, output: "", failure: null },
  });
  expect(foot.textContent).toContain("tests failed (exit 3)");
  const details = frame.actions().actions.find((each) => each.label === "Thread details") as
    | MenuAction
    | undefined;
  await act(async () => details?.onSelect());
  expect(code.shown()?.textContent).toContain("tests failed (exit 3)");
  expect(foot.textContent).toBe("");
  await key("Escape");
  expect(foot.textContent).toContain("tests failed (exit 3)");
});

// Fails if going between a sheet and a wide card draws its sections anew,
// losing a commit or pull request half written in one.
test("going between a sheet and a wide card moves its sections, drawing neither anew", async () => {
  const frame = testFrame({ compact: true });
  const code = await page({ frame });
  const sections = () => [...code.card().querySelectorAll(".code-details-section")];
  const [repository, where] = sections();
  expect(repository?.querySelector('fieldset[aria-label="Git"]')).not.toBeNull();
  await act(async () => frame.setCompact(false));
  expect(sections()[0]).toBe(where);
  expect(sections()[1]).toBe(repository);
});
