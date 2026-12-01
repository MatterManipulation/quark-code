// @vitest-environment jsdom
// A path in the agent's answer opens through Code's openFile, at the line the
// answer wrote: in the editor chosen in Code's settings, and with none chosen
// in the thread's own Files, beside the chat, at that line. A path Code
// doesn't open says why in the conversation. The conversation is a stand-in
// whose answer names the paths: Matter draws the real one, and its click
// reaches `onOpenFile` (Matter's own tests); the page's other parts have
// tests of their own.
import {
  type TestWindowPort,
  testClient,
  testFailure,
  testFrame,
  testPeers,
  testWindowPort,
} from "@matter/testing";
import type { FilePlace } from "@matter/ui";
import { act, type ReactNode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openInService } from "../../src/around/service.ts";
import { filesService } from "../../src/files/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import type { ThreadParams } from "../../ui/thread/location-shape.ts";
import { PAGE_STATES, setLive } from "./window-testing.tsx";

// jsdom has no layout: the panel's strip keeps its shown tab in view as it resizes.
globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  // The answer: two paths the agent wrote, each a button that opens it.
  AgentConversation: ({
    onOpenFile,
    notices,
  }: {
    onOpenFile(file: FilePlace): void;
    notices: ReactNode;
  }) => (
    <section aria-label="Conversation">
      <button type="button" onClick={() => onOpenFile({ path: "web/src/a.ts", line: 3 })}>
        web/src/a.ts:3
      </button>
      <button type="button" onClick={() => onOpenFile({ path: "/etc/hosts" })}>
        /etc/hosts
      </button>
      <div className="dock">{notices}</div>
    </section>
  ),
}));
vi.mock("../../ui/list/ThreadList.tsx", () => ({ ThreadList: () => null }));
vi.mock("../../ui/ThreadShortcuts.tsx", () => ({ ThreadShortcuts: () => null }));
vi.mock("../../ui/thread/Header.tsx", () => ({ Header: () => null }));
vi.mock("../../ui/thread/SetupPanel.tsx", () => ({ SetupPanel: () => null }));
vi.mock("../../ui/thread/TerminalDrawer.tsx", () => ({
  TerminalDrawer: () => null,
  TerminalToggle: () => null,
}));
vi.mock("../../ui/review/ReviewPanel.tsx", () => ({ ReviewPanel: () => <p>The changes</p> }));
vi.mock("../../ui/thread/AddBeside.tsx", () => ({ AddBeside: () => null }));

const thread = {
  id: "tthread00001",
  agentKey: "key1",
  title: "Web",
  repositories: [
    { id: "m1", repositoryId: "rweb00000001", folder: "web", worktree: { _tag: "present" } },
  ],
  place: { _tag: "active" },
} as unknown as Thread;

const FILE = ["one", "two", "three", "four"].join("\n");

/** Code answering the page: `openFile` as the test says; the thread's
 * folder and the file as Files reads them. */
function code(
  openFile: (input: { path: string }) => { opened: boolean; path: string; place: string },
) {
  const run = testWindowPort();
  run.on(openInService.openFile, (input) => openFile(input) as never);
  run.on(filesService.folder, () => ({
    entries: [{ name: "web", kind: "folder" as const, size: 0 }],
    more: 0,
  }));
  run.on(filesService.file, () => ({
    _tag: "text" as const,
    text: FILE,
    size: FILE.length,
    cut: false,
  }));
  for (const [member, value] of Object.entries(PAGE_STATES)) setLive(run, member, value);
  setLive(run, "threads", [thread]);
  setLive(run, "agents", { [thread.agentKey]: { _tag: "open" } });
  setLive(run, "turns", {});
  setLive(run, "settingUp", {});
  setLive(run, "repositories", []);
  setLive(run, "chosen", {});
  setLive(run, "drawers", {});
  setLive(run, "holds", {});
  return run;
}

/** No editor chosen: Code opens nothing and answers where the file is. */
const noEditor = ({ path }: { path: string }) => {
  if (path === "/etc/hosts") {
    throw testFailure({
      code: "FILE_OUTSIDE",
      message: "/etc/hosts is outside where this thread works, so Code doesn't open it.",
    });
  }
  return { opened: false, path: `/home/t/${path}`, place: path };
};

/** Where each line was scrolled to. */
let scrolled: string[] = [];
beforeEach(() => {
  scrolled = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    // The panel's strip keeps its shown tab in view: not a line of a file.
    if (this.closest('[role="tablist"]') === null) scrolled.push(this.textContent ?? "");
  };
});

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

/** The thread's page in a window whose side panel is `endPanel`: shown, or
 * put away. */
async function page(
  port: TestWindowPort,
  endPanel: "shown" | "put away" = "shown",
  /** The person is at the thread's computer. */
  here = true,
  /** Where the window is in the thread. */
  place: Partial<ThreadParams> = {},
) {
  // Code's window, drawn by its places as Matter draws it, at the thread.
  const { default: ui } = await import("../../ui/index.tsx");
  const Places = ui.View;
  if (!Places) throw new Error("Code has no window");
  const opened: string[] = [];
  const client = testClient({ openPath: async (path: string) => void opened.push(path) });
  const frame = testFrame({ endPanel: endPanel === "shown" });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const win = testPeers([{ name: "studio", port, here }]).window(
    <Suspense fallback={<p>Waiting</p>}>
      <Places client={client} />
    </Suspense>,
    { at: { view: "thread", params: { id: thread.id, ...place } } },
  );
  await act(async () => root.render(frame.wrap(win.element)));
  /** Where the window is in the thread now. */
  const at = () => (win.location?.params ?? {}) as Partial<ThreadParams>;
  cleanup = async () => {
    await act(async () => root.unmount());
    element.remove();
  };
  const click = (words: string) =>
    act(async () =>
      [...element.querySelectorAll("button")].find((each) => each.textContent === words)?.click(),
    );
  const tab = () =>
    element
      .querySelector('.code-right-tabs [role="tab"][aria-selected="true"]')
      ?.textContent?.toLowerCase();
  const marked = () =>
    [...element.querySelectorAll(".code-files-line[data-marked]")].map((each) => each.textContent);
  const dock = () => element.querySelector(".dock")?.textContent ?? "";
  const filesPanel = () => element.querySelector<HTMLElement>('section[aria-label="Files"]');
  const hidePanel = () => act(async () => frame.setEndPanel(false));
  return { element, opened, click, tab, marked, dock, filesPanel, hidePanel, place: at };
}

const openFiles = (run: TestWindowPort) => run.callsOf(openInService.openFile);

test("with no editor chosen, a path in the answer shows in the thread's Files at its line", async () => {
  const run = code(noEditor);
  const shown = await page(run);
  expect(shown.tab()).toBe("changes");
  await shown.click("web/src/a.ts:3");
  expect(openFiles(run)).toEqual([
    { threadId: thread.id, membershipId: null, path: "web/src/a.ts", line: 3 },
  ]);
  // Files, beside the chat, shows the file, its line marked and scrolled to.
  expect(shown.tab()).toBe("files");
  expect(
    [...shown.element.querySelectorAll("button")].some(
      (each) => each.getAttribute("aria-label") === "Back to files",
    ),
  ).toBe(true);
  expect(shown.element.querySelector(".code-files-file")?.getAttribute("aria-label")).toBe(
    "web/src/a.ts",
  );
  expect(shown.marked()).toEqual(["3three\n"]);
  expect(scrolled).toEqual(["3three\n"]);
  // Nothing opens in the system's app.
  expect(shown.opened).toEqual([]);
});

// Changes names a file in its repository, Files in the thread's folder: the
// one place they share is said anew as Files comes in front.
test("a file shown in Changes is the same file in Files", async () => {
  const run = code(noEditor);
  const shown = await page(run, "shown", true, {
    repository: "rweb00000001" as never,
    file: "src/a.ts",
    line: 3,
  });
  expect(shown.tab()).toBe("changes");
  await shown.click("Files");
  expect(shown.element.querySelector(".code-files-file")?.getAttribute("aria-label")).toBe(
    "web/src/a.ts",
  );
  expect(shown.marked()).toEqual(["3three\n"]);
  expect(shown.place()).toMatchObject({ panel: "files", file: "web/src/a.ts", line: 3 });
  // Changes stays where it was; Files still shows what it showed.
  await shown.click("Changes");
  expect(shown.place()).toMatchObject({ panel: "changes", repository: "rweb00000001" });
  expect(shown.place().file).toBeUndefined();
  await shown.click("Files");
  expect(shown.element.querySelector(".code-files-file")?.getAttribute("aria-label")).toBe(
    "web/src/a.ts",
  );
});

test("with the side panel put away, the answer's file link shows Files at its line", async () => {
  const run = code(noEditor);
  const shown = await page(run, "put away");
  expect(shown.element.querySelector<HTMLElement>('section[aria-label="Changes"]')?.hidden).toBe(
    true,
  );
  await shown.click("web/src/a.ts:3");
  expect(shown.filesPanel()?.hidden).toBe(false);
  expect(shown.filesPanel()?.textContent).toContain("three");
  expect(shown.dock()).not.toContain("put away");
  expect(shown.opened).toEqual([]);
  expect(shown.marked()).toEqual(["3three\n"]);
  expect(scrolled).toEqual(["3three\n"]);
  // The person can put it away again; another press shows the requested line again.
  await shown.hidePanel();
  expect(shown.filesPanel()?.hidden).toBe(true);
  await shown.click("web/src/a.ts:3");
  expect(shown.filesPanel()?.hidden).toBe(false);
  expect(shown.marked()).toEqual(["3three\n"]);
  expect(scrolled).toEqual(["3three\n", "3three\n"]);
});

test("a path outside the thread, or a file gone, says so where the person clicked", async () => {
  let gone = false;
  const run = code((input) => {
    if (gone) {
      throw testFailure({
        code: "FILE_GONE",
        message: "web/src/a.ts isn't in the thread's folder any more.",
      });
    }
    return noEditor(input);
  });
  const shown = await page(run, "put away");
  await shown.click("/etc/hosts");
  expect(shown.dock()).toContain(
    "/etc/hosts is outside where this thread works, so Code doesn't open it.",
  );
  expect(shown.tab()).toBe("changes");
  gone = true;
  await shown.click("web/src/a.ts:3");
  expect(shown.dock()).toContain("web/src/a.ts isn't in the thread's folder any more.");
  expect(shown.tab()).toBe("changes");
  expect(shown.opened).toEqual([]);
  expect(shown.element.querySelector<HTMLElement>('section[aria-label="Changes"]')?.hidden).toBe(
    true,
  );
});

test("with an editor chosen, the editor opens it and the page stays as it was", async () => {
  const run = code(({ path }) => ({
    opened: true,
    path: `/home/t/${path}`,
    place: path,
  }));
  const shown = await page(run, "put away");
  await shown.click("web/src/a.ts:3");
  expect(openFiles(run)).toEqual([
    { threadId: thread.id, membershipId: null, path: "web/src/a.ts", line: 3 },
  ]);
  expect(shown.tab()).toBe("changes");
  expect(shown.marked()).toEqual([]);
  expect(shown.opened).toEqual([]);
  expect(shown.element.querySelector<HTMLElement>('section[aria-label="Changes"]')?.hidden).toBe(
    true,
  );
});

test("away from the thread's computer, a path in the answer shows in Files and opens no editor there", async () => {
  const run = code(noEditor);
  const shown = await page(run, "shown", false);
  await shown.click("web/src/a.ts:3");
  expect(openFiles(run)).toEqual([
    { threadId: thread.id, membershipId: null, path: "web/src/a.ts", line: 3, inFiles: true },
  ]);
  expect(shown.tab()).toBe("files");
  expect(shown.marked()).toEqual(["3three\n"]);
});
