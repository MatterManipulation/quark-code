// @vitest-environment jsdom
// The panel beside a thread reads its Files only once they are first shown,
// then keeps them drawn behind the other tabs, and Beside on an item in the
// conversation opens it there. Changes and the reads under it are stand-ins
// here; each has tests of its own. On a phone, Changes' tab names what it
// shows and, pressed while in front, opens the choice of it; Files has no bar
// of its own, its hidden files an eye at the tabs' end.
import { gluonKey } from "@matter/sdk";
import { useLive } from "@matter/sdk/window";
import { testFrame } from "@matter/testing";
import type { Beside } from "@matter/ui";
import { act, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { holdsService } from "../../src/around/holds-service.ts";
import { NOTHING_HELD } from "../../src/stored/holds.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { useBesideThread } from "../../ui/thread/Chat.tsx";
import {
  type HoldChanges,
  HoldChangesContext,
  useHoldChangesOf,
} from "../../ui/thread/hold-changes.tsx";
import { ThreadLocation } from "../../ui/thread/location.tsx";
import type { ThreadParams } from "../../ui/thread/location-shape.ts";
import type { PanelTab } from "../../ui/thread/panel-tabs.ts";
import { RightPanel } from "../../ui/thread/RightPanel.tsx";
import { backend, drawn, PAGE_STATES, ref, setLive } from "./window-testing.tsx";

vi.mock("../../ui/review/ReviewPanel.tsx", async (original) => ({
  ...(await original<typeof import("../../ui/review/ReviewPanel.tsx")>()),
  ReviewPanel: () => <p>Changes here</p>,
}));

const thread = {
  id: "tthreadaaaaa",
  agentKey: "key-a",
  title: "A",
  repositories: [
    { id: "mone00000001", repositoryId: "rone00000001", worktree: { _tag: "present" } },
  ],
  place: { _tag: "active" },
  order: 1,
  activeAt: 0,
  held: null,
} as unknown as Thread;

const changes: HoldChanges = {
  openPage: () => {},
  openServer: () => {},
  hold: () => {},
  letGo: () => {},
  arrange: () => {},
  waiting: () => false,
  asked: [],
  dismiss: () => {},
  outside: undefined,
};

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

// Fails if Files reads its folder while Changes is in front, or is drawn
// anew, its folders closed, each time it is shown again.
test("Files reads the folder once first shown, then stays drawn behind Changes", async () => {
  const code = backend(() => new Promise(() => {}));
  for (const [member, value] of Object.entries(PAGE_STATES)) setLive(code.port, member, value);
  let pick: (tab: PanelTab) => void = () => {};
  const Panel = () => {
    const [tab, setTab] = useState<PanelTab | null>(null);
    pick = setTab;
    return (
      <HoldChangesContext.Provider value={changes}>
        <RightPanel
          thread={thread}
          held={NOTHING_HELD}
          tab={tab}
          pick={setTab}
          forward={setTab}
          shown={null}
        />
      </HoldChangesContext.Provider>
    );
  };
  const page = await drawn(code.port, Panel);
  gone = page.gone;
  const folderReads = () => code.calls.filter(([member]) => member === "folder");
  const files = () => page.element.querySelector('section[aria-label="Files"]');
  expect(page.element.textContent).toContain("Changes here");
  expect(files()).toBeNull();
  expect(folderReads()).toEqual([]);
  await act(async () => pick("files"));
  const drawnFiles = files();
  expect(drawnFiles).not.toBeNull();
  expect(folderReads()).toHaveLength(1);
  await act(async () => pick("changes"));
  expect(drawnFiles?.isConnected).toBe(true);
  expect(drawnFiles?.closest("[hidden]")).not.toBeNull();
});

// Fails if Beside holds an item the thread holds already, or leaves its tab
// behind another.
test("Beside on an item in the conversation holds it and brings its tab to the front; one held already only comes to the front", async () => {
  const code = backend(() => ({ ok: true, value: null }));
  for (const [member, value] of Object.entries(PAGE_STATES)) setLive(code.port, member, value);
  const page = ref("tab", "Docs");
  let beside: Beside | undefined;
  const given: (Beside | undefined)[] = [];
  let pick: (tab: PanelTab) => void = () => {};
  const Conversation = ({ tab, changes }: { tab: PanelTab | null; changes: HoldChanges }) => {
    const held = useLive(holdsService.holds, (all) => all[thread.id] ?? NOTHING_HELD);
    beside = useBesideThread({ held, tab, pick, hold: changes.hold });
    given.push(beside);
    return null;
  };
  const Page = () => {
    const [tab, setTab] = useState<PanelTab | null>(null);
    pick = setTab;
    const held = useLive(holdsService.holds, (all) => all[thread.id] ?? NOTHING_HELD);
    const pageChanges = useHoldChangesOf(thread.id, null);
    return (
      <HoldChangesContext.Provider value={pageChanges}>
        <Conversation tab={tab} changes={pageChanges} />
        <RightPanel
          thread={thread}
          held={held}
          tab={tab}
          pick={setTab}
          forward={setTab}
          shown={null}
        />
      </HoldChangesContext.Provider>
    );
  };
  const drawnPage = await drawn(code.port, Page);
  gone = drawnPage.gone;
  const holds = () => code.calls.filter(([member]) => member === "hold");
  const front = () =>
    drawnPage.element.querySelector("section.code-held")?.getAttribute("aria-label");
  await act(async () => beside?.open(page));
  expect(holds()).toEqual([["hold", { threadId: thread.id, gluon: page }]]);
  // Code holds it and shows it: its tab comes to the front.
  await code.set("holds", {
    [thread.id]: { items: [page], shown: { key: gluonKey(page), count: 1, run: "r" } },
  });
  expect(front()).toBe("Docs");
  await act(async () => pick("changes"));
  expect(front()).toBeUndefined();
  await act(async () => beside?.open(page));
  expect(front()).toBe("Docs");
  expect(holds()).toHaveLength(1);
  // Drawn again with the same tab in front, it is the same Beside.
  const before = given.length;
  await code.set("holds", {
    [thread.id]: { items: [page], shown: { key: gluonKey(page), count: 1, run: "r" } },
  });
  expect(given.length).toBeGreaterThan(before);
  expect(given.at(-1)).toBe(given[before - 1]);
});

// Fails if a phone's Changes keeps its row of what it shows, or its tab
// opens nothing while in front.
test("on a phone, Changes' tab says what it shows and, pressed in front, opens the choice of it", async () => {
  const code = backend(() => new Promise(() => {}));
  for (const [member, value] of Object.entries(PAGE_STATES)) setLive(code.port, member, value);
  const frame = testFrame({ compact: true });
  const Panel = () => {
    const [tab, setTab] = useState<PanelTab | null>("files");
    const [params, setParams] = useState<Partial<ThreadParams>>({});
    return frame.wrap(
      <ThreadLocation.Provider
        value={{ params, change: (next) => setParams((was) => ({ ...was, ...next })) }}
      >
        <HoldChangesContext.Provider value={changes}>
          <RightPanel
            thread={thread}
            held={NOTHING_HELD}
            tab={tab}
            pick={setTab}
            forward={setTab}
            shown={null}
          />
        </HoldChangesContext.Provider>
      </ThreadLocation.Provider>,
    );
  };
  const page = await drawn(code.port, Panel);
  gone = page.gone;
  const tab = () =>
    [...page.element.querySelectorAll<HTMLElement>('[role="tab"]')].find((each) =>
      ["Changes", "History"].includes(each.textContent ?? ""),
    );
  const choices = () => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  // Behind Files, a press shows it and opens nothing; its options' place is hidden.
  expect(page.element.querySelector(".code-panel-end")?.hasAttribute("hidden")).toBe(true);
  await act(async () => tab()?.click());
  expect(tab()?.getAttribute("aria-selected")).toBe("true");
  expect(choices()).toEqual([]);
  expect(page.element.querySelector(".code-panel-end")?.hasAttribute("hidden")).toBe(false);
  // In front, a press opens what it shows.
  await act(async () => tab()?.click());
  expect(choices().map((each) => each.textContent)).toEqual([
    "Whole thread",
    "One turn",
    "One commit",
    "Since your review",
    "History",
  ]);
  await act(async () => choices().at(-1)?.click());
  expect(tab()?.textContent).toBe("History");
});

// Fails if a phone's Files keeps its bar, shows its eye over an open file or
// behind another tab, or loses Back.
test("on a phone, Files' hidden files are an eye at the tabs' end, and an open file's row starts with Back", async () => {
  const code = backend((member) =>
    member === "folder"
      ? { ok: true, value: { entries: [{ name: "notes.md", kind: "file", size: 10 }], more: 0 } }
      : member === "file"
        ? { ok: true, value: { _tag: "text", text: "Tide tables", size: 11, cut: false } }
        : new Promise(() => {}),
  );
  for (const [member, value] of Object.entries(PAGE_STATES)) setLive(code.port, member, value);
  const frame = testFrame({ compact: true });
  let pick: (tab: PanelTab) => void = () => {};
  const Panel = () => {
    const [tab, setTab] = useState<PanelTab | null>("files");
    const [params, setParams] = useState<Partial<ThreadParams>>({});
    pick = setTab;
    return frame.wrap(
      <ThreadLocation.Provider
        value={{ params, change: (next) => setParams((was) => ({ ...was, ...next })) }}
      >
        <HoldChangesContext.Provider value={changes}>
          <RightPanel
            thread={thread}
            held={NOTHING_HELD}
            tab={tab}
            pick={setTab}
            forward={setTab}
            shown={null}
          />
        </HoldChangesContext.Provider>
      </ThreadLocation.Provider>,
    );
  };
  const page = await drawn(code.port, Panel);
  gone = page.gone;
  const eye = () =>
    page.element.querySelector<HTMLButtonElement>(
      ".code-panel-end:not([hidden]) .code-files-eye",
    ) ?? undefined;
  const files = () => page.element.querySelector('section[aria-label="Files"]') as HTMLElement;
  expect(files().querySelector(".code-review-bar")).toBeNull();
  expect(eye()?.getAttribute("aria-label")).toBe("Show hidden files");
  await act(async () => eye()?.click());
  expect(eye()?.getAttribute("aria-label")).toBe("Hide hidden files");
  expect(code.calls).toContainEqual(["folder", { threadId: thread.id, path: "", hidden: true }]);
  // Behind Changes, no eye.
  await act(async () => pick("changes"));
  expect(eye()).toBeUndefined();
  await act(async () => pick("files"));
  // An open file: Back, its name and Open in editor in one row; no eye.
  await act(async () => files().querySelector<HTMLButtonElement>('[role="treeitem"]')?.click());
  const head = files().querySelector<HTMLElement>(".code-files-head");
  const back = head?.querySelector<HTMLButtonElement>('[aria-label="Back to files"]');
  const name = head?.querySelector(".code-files-file-name");
  expect(name?.textContent).toBe("notes.md");
  // Back comes first in the row, before the name.
  expect(
    back && name && back.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(eye()).toBeUndefined();
  await act(async () => back?.click());
  expect(files().querySelector('[role="treeitem"]')).not.toBeNull();
  expect(eye()).toBeDefined();
});
