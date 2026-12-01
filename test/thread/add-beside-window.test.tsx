// @vitest-environment jsdom
// The panel's + place: an address typed opens as Browser's tab held by the
// thread, or without Browser in the system's browser, said so; each
// worktree's dev server with Open and Copy, nothing found saying to start
// one on $PORT; a thread with no repository has no dev servers to list; and
// Matter's Gluons list, for any quark's item. The calls are the panel's: a
// hold that arrives, bringing its tab forward and taking this place away,
// leaves the next on its way to its end.
import { useLive } from "@matter/sdk/window";
import { act, useContext, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { holdsService } from "../../src/around/holds-service.ts";
import type { ThreadServers } from "../../src/around/servers-service.ts";
import { type Held, NOTHING_HELD } from "../../src/stored/holds.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { ClientContext } from "../../ui/client.ts";
import { AddBeside } from "../../ui/thread/AddBeside.tsx";
import { HoldChangesContext, useHoldChangesOf } from "../../ui/thread/hold-changes.tsx";
import type { PanelTab } from "../../ui/thread/panel-tabs.ts";
import { RightPanel } from "../../ui/thread/RightPanel.tsx";
import { type Answer, backend, button, drawn, ref } from "./window-testing.tsx";

vi.mock("../../ui/review/ReviewPanel.tsx", () => ({ ReviewPanel: () => null }));
vi.mock("../../ui/files/FilesPanel.tsx", () => ({ FilesPanel: () => null }));

/** The + place with its panel's changes, as the panel gives them. */
function Place({ thread, held }: { thread: Thread; held: Held }) {
  const changes = useHoldChangesOf(thread.id, useContext(ClientContext));
  return (
    <HoldChangesContext.Provider value={changes}>
      <AddBeside thread={thread} held={held} />
    </HoldChangesContext.Provider>
  );
}

const thread = {
  id: "tthread00001",
  agentKey: "key1",
  title: "Search tags",
  repositories: [
    {
      id: "mapp00000001",
      repositoryId: "rapp00000001",
      worktree: { _tag: "present", branch: "code/x", base: "abc", port: 4100 },
    },
  ],
} as unknown as Thread;
const scratch = { ...thread, id: "tthread00002", repositories: [] } as unknown as Thread;

const found = (ports: number[]): ThreadServers => ({
  looked: true,
  servers: ports.map((port) => ({
    membershipId: "mapp00000001" as never,
    port,
    address: `http://localhost:${port}`,
  })),
});

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

/** Types `text` in the address field and presses Enter. */
const typed = async (element: HTMLElement, text: string) => {
  const field = element.querySelector<HTMLInputElement>(".code-add-page input");
  await act(async () => {
    if (field === null) return;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => field?.form?.requestSubmit());
  return field;
};

test("a thread with no repository opens a page by its address, on any port, and lists no dev servers", async () => {
  const code = backend((member) =>
    member === "openPage"
      ? { ok: true, value: { address: "http://localhost:4173", gluon: ref("tab", "b1") } }
      : { ok: true },
  );
  await code.set("browser", "connected");
  const window = await drawn(code.port, () => <Place thread={scratch} held={NOTHING_HELD} />);
  gone = window.gone;
  expect([...window.element.querySelectorAll("h3")].map((heading) => heading.textContent)).toEqual([
    "Open a page",
    "Gluons",
  ]);
  const field = await typed(window.element, " localhost:4173 ");
  expect(code.calls).toEqual([["openPage", { threadId: scratch.id, address: "localhost:4173" }]]);
  // Held, it comes forward in the panel; the field is ready for the next.
  expect(field?.value).toBe("");
  expect(window.element.textContent).not.toContain("in your browser");
});

test("without Browser, a page opens in the system's browser, and the place says so", async () => {
  const external: string[] = [];
  const code = backend((member) =>
    member === "openPage"
      ? { ok: true, value: { address: "https://example.com", gluon: null } }
      : { ok: true },
  );
  await code.set("browser", "unavailable");
  const window = await drawn(code.port, () => <Place thread={scratch} held={NOTHING_HELD} />, {
    openExternal: async (url) => {
      external.push(url);
    },
  });
  gone = window.gone;
  expect(window.element.textContent).toContain(
    "Browser isn't installed or is off: a page opens in your browser.",
  );
  await typed(window.element, "example.com");
  expect(external).toEqual(["https://example.com"]);
  expect(window.element.textContent).toContain("Opened https://example.com in your browser.");
});

test("away from the thread's computer and without Browser, a dev server's page isn't opened on this device: it says why", async () => {
  const external: string[] = [];
  const code = backend((member) =>
    member === "openServer"
      ? { ok: true, value: { address: "http://localhost:4100", gluon: null } }
      : { ok: true },
  );
  await code.set("browser", "unavailable");
  await code.set("servers", {
    looked: true,
    servers: [{ membershipId: "mapp00000001", port: 4100, address: "http://localhost:4100" }],
  });
  const window = await drawn(
    code.port,
    () => <PagePanel thread={twoServers} />,
    { openExternal: async (url) => void external.push(url) },
    false,
  );
  gone = window.gone;
  await act(async () => button(window.element, "Open http://localhost:4100")?.click());
  await act(async () => {});
  expect(external).toEqual([]);
  expect(window.element.textContent).toContain("localhost:4100 runs on the thread's computer.");
});

test("each worktree's dev server has Open, which holds its page, and Copy; nothing here ends one", async () => {
  const code = backend((member) =>
    member === "openServer"
      ? { ok: true, value: { address: "http://localhost:4100/app/", gluon: ref("tab", "b1") } }
      : { ok: true },
  );
  await code.set("servers", found([4100]));
  await code.set("browser", "connected");
  const window = await drawn(code.port, () => <Place thread={thread} held={NOTHING_HELD} />);
  gone = window.gone;
  const rows = [...window.element.querySelectorAll(".code-servers-row")];
  expect(rows.map((row) => row.querySelector(".code-servers-address")?.textContent)).toEqual([
    "localhost:4100",
  ]);
  await act(async () => button(window.element, "Open http://localhost:4100")?.click());
  expect(code.calls).toEqual([
    ["openServer", { threadId: thread.id, membershipId: "mapp00000001" }],
  ]);
  // Copy puts the address on the clipboard and says so.
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  await act(async () => button(window.element, "Copy http://localhost:4100")?.click());
  expect(copied).toEqual(["http://localhost:4100"]);
  expect(button(window.element, "Copy http://localhost:4100")?.textContent).toBe("Copied");
  expect(
    [...window.element.querySelectorAll("button")].map((each) => each.textContent),
  ).not.toContain("Stop");
});

test("before a look it says it is looking; with none found, where Code looks", async () => {
  const code = backend(() => ({ ok: true }));
  await code.set("servers", { looked: false, servers: [] });
  await code.set("browser", "connected");
  const window = await drawn(code.port, () => <Place thread={thread} held={NOTHING_HELD} />);
  gone = window.gone;
  expect(window.element.textContent).toContain("Looking for dev servers…");
  await code.set("servers", found([]));
  expect(window.element.textContent).toContain(
    "No dev server is running. Start one on port 4100, or ask the agent to.",
  );
});

test("Matter's Gluons list shows what the thread holds; removing one there lets it go", async () => {
  const code = backend(() => ({ ok: true }));
  await code.set("browser", "connected");
  const page = ref("tab", "b1");
  const key = JSON.stringify([page.quark.installation, page.quark.id, page.kind, page.id]);
  const window = await drawn(code.port, () => (
    <Place thread={scratch} held={{ items: [page], shown: null }} />
  ));
  gone = window.gone;
  expect(button(window.element, "Add from a quark")).toBeDefined();
  await act(async () => button(window.element, `Remove ${page.title}`)?.click());
  // Of what the person saw, the one left out goes.
  expect(code.calls).toEqual([["arrange", { threadId: scratch.id, seen: [key], next: [] }]]);
});

test("a hold that arrives takes the + place away and the next Open still goes to its end", async () => {
  const two = {
    ...thread,
    repositories: [
      ...thread.repositories,
      {
        id: "mapi00000001",
        repositoryId: "rapi00000001",
        worktree: { _tag: "present", branch: "code/x", base: "abc", port: 4101 },
      },
    ],
  } as unknown as Thread;
  // Each Open waits for the test to answer it, in the order asked.
  const answers: ((answer: Answer) => void)[] = [];
  const code = backend((member) =>
    member === "openServer" ? new Promise<Answer>((done) => answers.push(done)) : { ok: true },
  );
  await code.set("browser", "connected");
  await code.set("servers", {
    looked: true,
    servers: [
      { membershipId: "mapp00000001", port: 4100, address: "http://localhost:4100" },
      { membershipId: "mapi00000001", port: 4101, address: "http://localhost:4101" },
    ],
  });
  const external: string[] = [];
  const window = await drawn(code.port, () => <PagePanel thread={two} />, {
    openExternal: async (url) => void external.push(url),
  });
  gone = window.gone;
  await act(async () => button(window.element, "Open http://localhost:4100")?.click());
  await act(async () => button(window.element, "Open http://localhost:4101")?.click());
  // In turn: the second asks once the first has ended.
  expect(code.calls.map(([member]) => member)).toEqual(["openServer"]);
  const page = ref("tab", "b1");
  const key = JSON.stringify([page.quark.installation, page.quark.id, page.kind, page.id]);
  await act(async () => {
    answers[0]?.({ ok: true, value: { address: "http://localhost:4100", gluon: page } });
  });
  expect(code.calls.map(([member]) => member)).toEqual(["openServer", "openServer"]);
  // Code holds the first: its tab comes forward and the + place goes,
  // while the second is on its way.
  await code.set("holds", {
    [two.id]: { items: [page], shown: { key, count: 1, run: "r1" } },
  });
  expect(window.element.querySelector(".code-add")).toBeNull();
  // The panel says the second is on its way, where it stays.
  expect(window.element.querySelector(".code-changes")?.textContent).toBe(
    "Opening localhost:4101…",
  );
  // Browser went meanwhile: the second page opens in the system's browser,
  // its Open carried to its end.
  await act(async () => {
    answers[1]?.({ ok: true, value: { address: "http://localhost:4101", gluon: null } });
  });
  expect(external).toEqual(["http://localhost:4101"]);
  expect(window.element.querySelector(".code-changes")).toBeNull();
});

test("a change that fails after the + place went says so under the strip, until put away", async () => {
  const answers: ((answer: Answer) => void)[] = [];
  const code = backend((member) =>
    member === "openServer" ? new Promise<Answer>((done) => answers.push(done)) : { ok: true },
  );
  await code.set("browser", "connected");
  await code.set("servers", {
    looked: true,
    servers: [
      { membershipId: "mapp00000001", port: 4100, address: "http://localhost:4100" },
      { membershipId: "mapi00000001", port: 4101, address: "http://localhost:4101" },
    ],
  });
  const window = await drawn(code.port, () => <PagePanel thread={twoServers} />);
  gone = window.gone;
  await act(async () => button(window.element, "Open http://localhost:4100")?.click());
  await act(async () => button(window.element, "Open http://localhost:4101")?.click());
  const page = ref("tab", "b1");
  const key = JSON.stringify([page.quark.installation, page.quark.id, page.kind, page.id]);
  await act(async () => {
    answers[0]?.({ ok: true, value: { address: "http://localhost:4100", gluon: page } });
  });
  await code.set("holds", {
    [twoServers.id]: { items: [page], shown: { key, count: 1, run: "r1" } },
  });
  expect(window.element.querySelector(".code-add")).toBeNull();
  // Browser refuses the second, with its next step.
  await act(async () => {
    answers[1]?.({
      ok: false,
      error: {
        code: "PAGE_NOT_OPENED",
        message: "That address has no web site.",
        guidance: "Check the address.",
      },
    } as never);
  });
  const line = window.element.querySelector(".code-changes");
  // Failed, it is headed by what it was about, its own words under it: no
  // longer by the act, as if still under way.
  expect(line?.querySelector(".code-changes-what")?.textContent).toBe("localhost:4101");
  expect(line?.textContent).not.toContain("Opening");
  expect(line?.textContent).toContain("That address has no web site.");
  // The held page is still in front: a failure brings nothing forward.
  expect(window.element.querySelector(".code-held output")?.textContent).toBe("tab:b1");
  await act(async () => button(window.element, "Dismiss localhost:4101")?.click());
  expect(window.element.querySelector(".code-changes")).toBeNull();
});

test("a failure stays through another change, and goes when the same thing is asked again", async () => {
  const answers: ((answer: Answer) => void)[] = [];
  const code = backend((member) =>
    member === "openPage" ? new Promise<Answer>((done) => answers.push(done)) : { ok: true },
  );
  await code.set("browser", "connected");
  const window = await drawn(code.port, () => <PagePanel thread={scratch} />);
  gone = window.gone;
  const refused = {
    ok: false,
    error: { code: "PAGE_NOT_OPENED", message: "That address has no web site." },
  } as never;
  await typed(window.element, "localhost:4173");
  await act(async () => answers[0]?.(refused));
  // Another page asked for: the first's failure is still said.
  await typed(window.element, "localhost:4174");
  const line = () => window.element.querySelector(".code-changes");
  expect(line()?.querySelector(".code-changes-going")?.textContent).toBe("Opening localhost:4174…");
  expect(line()?.querySelector(".code-changes-failed .code-changes-what")?.textContent).toBe(
    "localhost:4173",
  );
  await act(async () => answers[1]?.(refused));
  expect(line()?.querySelectorAll(".code-changes-failed")).toHaveLength(2);
  // The first asked again: its old failure gives way to the new ask.
  await typed(window.element, "localhost:4173");
  const failed = [...(line()?.querySelectorAll(".code-changes-failed") ?? [])];
  expect(failed.map((each) => each.querySelector(".code-changes-what")?.textContent)).toEqual([
    "localhost:4174",
  ]);
  expect(line()?.querySelector(".code-changes-going")?.textContent).toBe("Opening localhost:4173…");
});

test("the page's changes end with it: what waited is never asked once the page is gone", async () => {
  const answers: ((answer: Answer) => void)[] = [];
  const code = backend((member) =>
    member === "openPage" ? new Promise<Answer>((done) => answers.push(done)) : { ok: true },
  );
  await code.set("browser", "connected");
  const window = await drawn(code.port, () => <Place thread={scratch} held={NOTHING_HELD} />);
  await typed(window.element, "localhost:4173");
  await typed(window.element, "localhost:4174");
  expect(code.calls).toEqual([["openPage", { threadId: scratch.id, address: "localhost:4173" }]]);
  // The person leaves the thread while the first runs and the second waits.
  await window.gone();
  await act(async () => {
    answers[0]?.({
      ok: true,
      value: { address: "http://localhost:4173", gluon: ref("tab", "b1") },
    });
  });
  for (let turn = 0; turn < 5; turn++) await act(async () => undefined);
  expect(code.calls).toEqual([["openPage", { threadId: scratch.id, address: "localhost:4173" }]]);
});

const twoServers = {
  ...thread,
  repositories: [
    ...thread.repositories,
    {
      id: "mapi00000001",
      repositoryId: "rapi00000001",
      worktree: { _tag: "present", branch: "code/x", base: "abc", port: 4101 },
    },
  ],
} as unknown as Thread;

/** The panel as the thread's page draws it, opened on its + place: what the
 * thread holds as Code says it, the page's changes, its tab the window's own. */
function PagePanel({ thread }: { thread: Thread }) {
  const held = useLive(holdsService.holds, (all) => all[thread.id] ?? NOTHING_HELD);
  const changes = useHoldChangesOf(thread.id, useContext(ClientContext));
  const [tab, pick] = useState<PanelTab | null>("add");
  return (
    <HoldChangesContext.Provider value={changes}>
      <RightPanel thread={thread} held={held} tab={tab} pick={pick} forward={pick} shown={null} />
    </HoldChangesContext.Provider>
  );
}
