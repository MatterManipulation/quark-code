// @vitest-environment jsdom
// The panel beside a thread reads its Files only once they are first shown,
// then keeps them drawn behind the other tabs. Changes and the reads under it
// are stand-ins here; each has tests of its own.
import { act, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { NOTHING_HELD } from "../../src/stored/holds.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { type HoldChanges, HoldChangesContext } from "../../ui/thread/hold-changes.tsx";
import type { PanelTab } from "../../ui/thread/panel-tabs.ts";
import { RightPanel } from "../../ui/thread/RightPanel.tsx";
import { backend, drawn, PAGE_STATES, setLive } from "./window-testing.tsx";

vi.mock("../../ui/review/ReviewPanel.tsx", () => ({ ReviewPanel: () => <p>Changes here</p> }));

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
