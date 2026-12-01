// @vitest-environment jsdom
// The panel beside a thread is one strip: Changes (with a repository),
// Files, each item the thread holds by its title, then +. A held item is
// drawn by its owner at the panel's size; Remove lets it go and shows the
// tab before it, and two Removes in a row are both carried out, in order;
// an item Code shows after the panel first read what the thread holds comes
// forward, a show being Code's event: a removal is none, and no clock is read.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { type QuarkClient, useLive } from "@matter/sdk/window";
import { testFrame } from "@matter/testing";
import { act, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { holdsService } from "../../src/around/holds-service.ts";
import { type Held, NOTHING_HELD } from "../../src/stored/holds.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { HoldChangesContext, useHoldChangesOf } from "../../ui/thread/hold-changes.tsx";
import type { PanelTab } from "../../ui/thread/panel-tabs.ts";
import { RightPanel } from "../../ui/thread/RightPanel.tsx";
import { type Answer, backend, button, drawn, ref } from "./window-testing.tsx";

vi.mock("../../ui/review/ReviewPanel.tsx", () => ({ ReviewPanel: () => <p>The changes</p> }));
vi.mock("../../ui/files/FilesPanel.tsx", () => ({ FilesPanel: () => <p>The files</p> }));
vi.mock("../../ui/thread/AddBeside.tsx", () => ({ AddBeside: () => <p>Add here</p> }));

const scratch = {
  id: "tthread00001",
  agentKey: "key1",
  title: "Notes",
  repositories: [],
} as unknown as Thread;

const page = { ...ref("tab", "b1"), title: "Tags · localhost:4173" };
const device = {
  quark: { id: "devices", installation: "i2", title: "Devices" },
  kind: "device",
  id: "emulator-5554",
  title: "Pixel 9",
};
const key = (gluon: typeof page) =>
  JSON.stringify([gluon.quark.installation, gluon.quark.id, gluon.kind, gluon.id]);

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
  vi.unstubAllGlobals();
});

/** The panel as the thread's page draws it: what the thread holds as Code
 * says it, the page's changes, its tab the window's own. */
const Panel = ({ picked = null }: { picked?: PanelTab | null }) => {
  const held = useLive(holdsService.holds, (all) => all[scratch.id] ?? NOTHING_HELD);
  const changes = useHoldChangesOf(scratch.id, null);
  const [tab, pick] = useState<PanelTab | null>(picked);
  return (
    <HoldChangesContext.Provider value={changes}>
      <RightPanel thread={scratch} held={held} tab={tab} pick={pick} forward={pick} shown={null} />
    </HoldChangesContext.Provider>
  );
};

/** Code's show: the item and the count only a show advances, in run `run`. */
const showOf = (gluon: typeof page, count: number, run = "r1") => ({
  key: key(gluon),
  count,
  run,
});

/** The panel drawn with the thread holding `held`, Code answering as `answer` says. */
const shown = async (
  held: Held,
  answer: (member: string, input: unknown) => Answer | Promise<Answer> = () => ({ ok: true }),
  picked: PanelTab | null = null,
  client: Partial<QuarkClient> = {},
) => {
  const code = backend(answer);
  await code.set("holds", { [scratch.id]: held });
  const window = await drawn(code.port, () => <Panel picked={picked} />, client);
  gone = window.gone;
  return { code, element: window.element };
};

const strip = (element: HTMLElement) =>
  [...element.querySelectorAll('[role="tab"]')].map(
    (tab) => tab.textContent || tab.getAttribute("aria-label"),
  );
const selected = (element: HTMLElement) =>
  element.querySelector('[role="tab"][aria-selected="true"]')?.textContent;

test("a thread with no repository: Files, each held item, then +; a held item is drawn at the panel's size", async () => {
  const window = await shown({ items: [page, device], shown: showOf(device, 2) });
  expect(strip(window.element)).toEqual([
    "Files",
    "Tags · localhost:4173",
    "Pixel 9",
    "Add beside the thread",
  ]);
  // Held before the panel was drawn: the thread's first tab shows.
  expect(selected(window.element)).toBe("Files");
  await act(async () => button(window.element, "Pixel 9")?.click());
  const box = window.element.querySelector(".code-held output");
  expect(box?.textContent).toBe("device:emulator-5554");
  // One held item is drawn at a time: the one shown.
  expect(window.element.querySelectorAll(".code-held")).toHaveLength(1);
  // Code's own styles lay it out: the place a column, its box growing into
  // all the room the panel leaves, which may be less than the box wants.
  const styles = document.createElement("style");
  styles.textContent = readFileSync(resolve(import.meta.dirname, "../../ui/styles.css"), "utf8");
  document.head.append(styles);
  const place = getComputedStyle(window.element.querySelector(".code-held") as Element);
  expect([place.display, place.flexDirection, place.flexGrow, place.minHeight]).toEqual([
    "flex",
    "column",
    "1",
    "0px",
  ]);
  const drawnBox = getComputedStyle(box as Element);
  expect([drawnBox.flexGrow, drawnBox.minHeight]).toEqual(["1", "0px"]);
  styles.remove();
});

test("Remove lets the item go from the thread and shows the tab before it", async () => {
  const { code, ...window } = await shown({ items: [page, device], shown: null });
  await act(async () => button(window.element, "Pixel 9")?.click());
  await act(async () => button(window.element, "Remove Pixel 9")?.click());
  expect(code.calls).toEqual([["letGo", { threadId: scratch.id, key: key(device) }]]);
  expect(selected(window.element)).toBe("Tags · localhost:4173");
});

test("two Removes in a row are both carried out, in order, each tab waiting until it goes", async () => {
  const answers: ((answer: Answer) => void)[] = [];
  const { code, ...window } = await shown({ items: [page, device], shown: null }, (member) =>
    member === "letGo" ? new Promise<Answer>((done) => answers.push(done)) : { ok: true },
  );
  await act(async () => button(window.element, "Remove Pixel 9")?.click());
  await act(async () => button(window.element, "Remove Tags · localhost:4173")?.click());
  // The second waits for the first: one asked of Code, both shown waiting.
  expect(code.calls).toEqual([["letGo", { threadId: scratch.id, key: key(device) }]]);
  expect(
    [...window.element.querySelectorAll(".code-panel-held[aria-busy]")].map(
      (tab) => tab.textContent,
    ),
  ).toEqual(["Tags · localhost:4173", "Pixel 9"]);
  await act(async () => answers[0]?.({ ok: true }));
  expect(code.calls).toEqual([
    ["letGo", { threadId: scratch.id, key: key(device) }],
    ["letGo", { threadId: scratch.id, key: key(page) }],
  ]);
  await act(async () => answers[1]?.({ ok: true }));
  expect(window.element.querySelectorAll(".code-panel-held[aria-busy]")).toHaveLength(0);
});

test("a show from before the panel read it stays put; one of a run of Code started since comes forward", async () => {
  const { code, ...window } = await shown({ items: [page, device], shown: showOf(device, 9) });
  expect(selected(window.element)).toBe("Files");
  // Code started again and showed the page: a run starts with no show, so
  // its first is new, though its count is lower.
  await code.set("holds", {
    [scratch.id]: { items: [page, device], shown: showOf(page, 1, "r2") },
  });
  expect(selected(window.element)).toBe("Tags · localhost:4173");
});

test("letting go of the item last shown shows nothing: the tab in front stays", async () => {
  const { code, ...window } = await shown({ items: [page, device], shown: showOf(device, 2) });
  expect(selected(window.element)).toBe("Files");
  await act(async () => button(window.element, "Remove Pixel 9")?.click());
  // Code let it go: it holds the page, and its latest show is as it was.
  await code.set("holds", { [scratch.id]: { items: [page], shown: showOf(device, 2) } });
  expect(code.calls).toEqual([["letGo", { threadId: scratch.id, key: key(device) }]]);
  expect(selected(window.element)).toBe("Files");
});

test("an item Code shows after the panel first read it comes forward", async () => {
  const { code, ...window } = await shown({ items: [page], shown: showOf(page, 1) });
  expect(selected(window.element)).toBe("Files");
  // An agent shows a device beside the thread: Code counts a show.
  await code.set("holds", {
    [scratch.id]: { items: [page, device], shown: showOf(device, 2) },
  });
  expect(selected(window.element)).toBe("Pixel 9");
  expect(window.element.querySelector(".code-held output")?.textContent).toBe(
    "device:emulator-5554",
  );
});

test("arrow keys move along the strip", async () => {
  const window = await shown({ items: [page], shown: null });
  const files = button(window.element, "Files");
  files?.focus();
  await act(async () =>
    files?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
  );
  expect(selected(window.element)).toBe("Tags · localhost:4173");
  await act(async () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    ),
  );
  expect(window.element.textContent).toContain("Add here");
});

// Fails if a held item picked and since let go silently shows the thread's
// first tab, as if the person had chosen it.
test("an item picked that the thread no longer holds says so, with the way back", async () => {
  const window = await shown(
    { items: [page], shown: null },
    () => ({ ok: true }),
    `held:${key(device)}`,
  );
  expect(window.element.textContent).toContain("That item isn't beside this thread any more.");
  expect(selected(window.element)).toBeUndefined();
  expect(window.element.querySelector(".code-held")).toBeNull();
  expect(
    [...window.element.querySelectorAll<HTMLElement>(".code-right-body")].filter(
      (body) => !body.hidden && body.textContent === "The files",
    ),
  ).toEqual([]);
  // The strip is still reached by the keyboard, at its first tab.
  expect(
    [...window.element.querySelectorAll<HTMLElement>('[role="tab"]')]
      .filter((tab) => tab.tabIndex === 0)
      .map((tab) => tab.textContent),
  ).toEqual(["Files"]);
  await act(async () => button(window.element, "Show Files")?.click());
  expect(selected(window.element)).toBe("Files");
  expect(window.element.textContent).not.toContain("any more");
});

const video = { video: "/home/a/.matter/recordings/Sign in.webm" };
/** Where Matter serves a file from the disk to the window. */
const served = (path: string) => `app://files/${encodeURIComponent(path)}`;

/** The panel with the video held and in front, Matter's files answering
 * each ask with the next of `statuses` (the last repeats), `null` for none. */
const playing = async (...statuses: (number | null)[]) => {
  const asked: { url: string; range: string | null }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    asked.push({ url, range: new Headers(init?.headers).get("range") });
    const status = statuses[Math.min(asked.length, statuses.length) - 1];
    if (status === null) throw new TypeError("Failed to fetch");
    return { status } as Response;
  });
  const window = await shown({ items: [page, video], shown: null }, undefined, null, {
    fileUrl: served,
  });
  await act(async () => button(window.element, "Sign in.webm")?.click());
  return { ...window, asked };
};

test("a held video plays in the card from the file Matter serves, under its name", async () => {
  const window = await playing(206);
  expect(strip(window.element)).toEqual([
    "Files",
    "Tags · localhost:4173",
    "Sign in.webm",
    "Add beside the thread",
  ]);
  const card = window.element.querySelector(".code-held");
  const player = card?.querySelector("video");
  expect(player?.getAttribute("src")).toBe(served(video.video));
  expect(player?.controls).toBe(true);
  expect(card?.querySelector("figcaption")?.textContent).toBe("Sign in.webm");
  // Whether the file is there is asked of the same address, for its first byte.
  expect(window.asked).toEqual([{ url: served(video.video), range: "bytes=0-0" }]);
});

test("a held video whose file is gone says so in the card, with no player", async () => {
  const window = await playing(404);
  const card = window.element.querySelector(".code-held");
  expect(card?.querySelector("video")).toBeNull();
  expect(card?.textContent).toContain("Sign in.webm isn't there any more.");
});

test("a held video Matter can't answer for says its computer isn't reachable, and tries again", async () => {
  const window = await playing(503, 206);
  const card = window.element.querySelector(".code-held");
  expect(card?.querySelector("video")).toBeNull();
  expect(card?.textContent).toContain("The computer with Sign in.webm isn't reachable.");
  const again = button(card as HTMLElement, "Try again");
  expect(again?.tabIndex).toBe(0);
  await act(async () => again?.click());
  expect(card?.querySelector("video")).not.toBeNull();
  expect(window.asked).toHaveLength(2);
});

test("a held video whose ask goes unanswered says its computer isn't reachable", async () => {
  const window = await playing(null);
  const card = window.element.querySelector(".code-held");
  expect(card?.querySelector("video")).toBeNull();
  expect(card?.textContent).toContain("The computer with Sign in.webm isn't reachable.");
  expect(button(card as HTMLElement, "Try again")).toBeDefined();
});

/** The player failing with the media error `code`, `at` seconds in. */
const fails = async (card: Element | null, code: number, at = 0) => {
  const player = card?.querySelector("video");
  if (!player) throw new Error("No player to fail");
  player.currentTime = at;
  Object.defineProperty(player, "error", { value: { code } });
  await act(async () => player.dispatchEvent(new Event("error")));
};
// The media element's codes: MEDIA_ERR_NETWORK, _DECODE, _SRC_NOT_SUPPORTED.
const NETWORK = 2;
const DECODE = 3;
const NOT_SUPPORTED = 4;

test("a held video the player can't decode says so, with no player", async () => {
  const window = await playing(206);
  const card = window.element.querySelector(".code-held");
  await fails(card, DECODE);
  expect(card?.querySelector("video")).toBeNull();
  expect(card?.textContent).toContain("Sign in.webm can't be played.");
  expect(button(card as HTMLElement, "Try again")).toBeUndefined();
  expect(window.asked).toHaveLength(1);
});

test("a held video whose connection drops as it plays says its computer isn't reachable, and Try again resumes it", async () => {
  const window = await playing(206);
  const card = window.element.querySelector(".code-held");
  await fails(card, NETWORK, 42);
  expect(card?.querySelector("video")).toBeNull();
  expect(card?.textContent).toContain("The computer with Sign in.webm isn't reachable.");
  await act(async () => button(card as HTMLElement, "Try again")?.click());
  const player = card?.querySelector("video");
  expect(player?.getAttribute("src")).toBe(served(video.video));
  await act(async () => player?.dispatchEvent(new Event("loadedmetadata")));
  expect(player?.currentTime).toBe(42);
  expect(window.asked).toHaveLength(2);
});

test("a held video the player refuses is asked for again: unanswered, its computer isn't reachable", async () => {
  const window = await playing(206, null);
  const card = window.element.querySelector(".code-held");
  await fails(card, NOT_SUPPORTED);
  expect(card?.querySelector("video")).toBeNull();
  expect(card?.textContent).toContain("The computer with Sign in.webm isn't reachable.");
  expect(window.asked).toHaveLength(2);
});

test("a held video the player refuses is asked for again: answered, it can't be played", async () => {
  const window = await playing(206);
  const card = window.element.querySelector(".code-held");
  await fails(card, NOT_SUPPORTED);
  expect(card?.querySelector("video")).toBeNull();
  expect(card?.textContent).toContain("Sign in.webm can't be played.");
  expect(button(card as HTMLElement, "Try again")).toBeUndefined();
  expect(window.asked).toHaveLength(2);
});

test("a held video Matter refuses to serve can't be played", async () => {
  const window = await playing(403);
  const card = window.element.querySelector(".code-held");
  expect(card?.querySelector("video")).toBeNull();
  expect(card?.textContent).toContain("Sign in.webm can't be played.");
});

test.each([true, false])(
  "its tabs are drawn as words on a compact page alone (%s)",
  async (compact) => {
    const code = backend(() => ({ ok: true }));
    await code.set("holds", { [scratch.id]: { items: [device], shown: null } });
    const frame = testFrame({ compact });
    const window = await drawn(code.port, () => frame.wrap(<Panel />));
    gone = window.gone;
    expect(window.element.querySelector(".code-right")?.hasAttribute("data-compact")).toBe(compact);
    // The same tabs, each with what it had.
    expect(strip(window.element)).toEqual(["Files", "Pixel 9", "Add beside the thread"]);
    expect(button(window.element, "Remove Pixel 9")).toBeDefined();
  },
);
