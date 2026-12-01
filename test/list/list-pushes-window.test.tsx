// @vitest-environment jsdom
// The thread list is always on screen: a push about one thread draws that
// thread's row alone, a push about none draws no row, and neither measures
// the list again unless its rows moved; alone, and beside a thread open in
// its page, whose providers change with each of its updates.
import { act, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { ThreadList } from "../../ui/list/ThreadList.tsx";
import { ThreadPlace } from "../../ui/thread/ThreadPlace.tsx";
import { backend, drawn, PAGE_STATES } from "../thread/window-testing.tsx";

// The thread page as it draws, its frame the list beside it; what it holds
// besides is left out, as the page's own tests do.
vi.mock("../../ui/Frame.tsx", async () => {
  const { ThreadList } = await import("../../ui/list/ThreadList.tsx");
  return {
    Framed: ({ children }: { children: ReactNode }) => children,
    Frame: ({
      children,
      at,
      navigate,
    }: {
      children: ReactNode;
      at?: { thread: Thread };
      navigate: Parameters<typeof ThreadList>[0]["navigate"];
    }) => (
      <div>
        <ThreadList current={at?.thread.id} opened={at?.thread} navigate={navigate} />
        {children}
      </div>
    ),
  };
});
vi.mock("../../ui/thread/Header.tsx", () => ({ Header: () => null }));
vi.mock("../../ui/git/GitButton.tsx", () => ({ GitButton: () => null }));
vi.mock("../../ui/around/OpenIn.tsx", () => ({ OpenIn: () => null }));
vi.mock("../../ui/thread/AddRepository.tsx", () => ({ AddRepository: () => null }));
vi.mock("../../ui/thread/SetupPanel.tsx", () => ({ SetupPanel: () => null }));
vi.mock("../../ui/thread/Chat.tsx", () => ({ Chat: () => null }));
vi.mock("../../ui/thread/TerminalDrawer.tsx", () => ({
  TerminalDrawer: () => null,
  TerminalToggle: () => null,
}));
vi.mock("../../ui/thread/panel-tabs.ts", () => ({ panelLabel: () => "Changes" }));
vi.mock("../../ui/thread/RightPanel.tsx", () => ({ RightPanel: () => null }));

// Every row works out its pull request badge once as it is drawn: counting
// those counts the rows drawn.
const drawnRows = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../ui/list/sidebar-logic.ts", async (actual) => {
  const real = await actual<typeof import("../../ui/list/sidebar-logic.ts")>();
  return {
    ...real,
    prBadgeOf: (...args: Parameters<typeof real.prBadgeOf>) => {
      drawnRows.count++;
      return real.prBadgeOf(...args);
    },
  };
});

const ROWS = 50;
const key = (n: number) => `key-${n}`;
const thread = (n: number): Thread =>
  ({
    id: `tthread${String(n).padStart(5, "0")}`,
    agentKey: key(n),
    title: `Thread ${n}`,
    place: { _tag: "active" },
    order: n,
    activeAt: 1_000 - n,
    repositories: [
      {
        id: `mmember${String(n).padStart(5, "0")}`,
        repositoryId: "rharbor00001",
        folder: `harbor-${n}`,
        worktree: { _tag: "present", branch: `code/thread-${n}`, base: "0".repeat(40), port: 4100 },
        setup: { _tag: "done" },
      },
    ],
    held: null,
  }) as unknown as Thread;
const agent = (model: string) => ({
  _tag: "open",
  engine: "claude",
  running: false,
  standing: null,
  model,
  problem: null,
});
const agents = (changed?: number) =>
  Object.fromEntries(
    Array.from({ length: ROWS }, (_, n) => [key(n), agent(n === changed ? "opus" : "sonnet")]),
  );
const pullRequest = (n: number) => ({
  ref: { repo: { host: "github.com", owner: "acme", name: "harbor" }, number: n + 1 },
  branch: `code/thread-${n}`,
  mergedAt: null,
});

/** Reads of the page's layout, as the browser would lay it out for each. */
const LAYOUT: readonly [object, string][] = [
  [Element.prototype, "getBoundingClientRect"],
  [HTMLElement.prototype, "offsetTop"],
  [HTMLElement.prototype, "offsetHeight"],
  [HTMLElement.prototype, "offsetWidth"],
  [Element.prototype, "clientWidth"],
  [Element.prototype, "clientHeight"],
  [Element.prototype, "scrollHeight"],
];
let reads = 0;
const counted: (() => void)[] = [];
const countReads = () => {
  for (const [proto, name] of LAYOUT) {
    const was = Object.getOwnPropertyDescriptor(proto, name);
    if (was === undefined) continue;
    const next =
      typeof was.value === "function"
        ? {
            ...was,
            value(this: Element, ...args: unknown[]) {
              reads++;
              return was.value.apply(this, args);
            },
          }
        : {
            ...was,
            get(this: Element) {
              reads++;
              return was.get?.call(this);
            },
          };
    Object.defineProperty(proto, name, next);
    counted.push(() => Object.defineProperty(proto, name, was));
  }
  const style = window.getComputedStyle;
  window.getComputedStyle = (...args) => {
    reads++;
    return style(...args);
  };
  counted.push(() => {
    window.getComputedStyle = style;
  });
};

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  for (const undo of counted.splice(0)) undo();
  await gone?.();
  gone = undefined;
});

async function list(where: "alone" | "page" = "alone") {
  const code = backend((member) => ({
    ok: true,
    value: member === "history" || member === "turns" ? [] : null,
  }));
  // What the thread page reads besides the list, as its own tests give it.
  for (const [member, value] of Object.entries(PAGE_STATES)) await code.set(member, value);
  await code.set(
    "threads",
    Array.from({ length: ROWS }, (_, n) => thread(n)),
  );
  await code.set("repositories", [{ id: "rharbor00001", title: "harbor" }]);
  await code.set("agents", agents());
  await code.set("turns", {});
  await code.set(
    "pullRequests",
    Object.fromEntries([[`mmember${String(3).padStart(5, "0")}`, pullRequest(3)]]),
  );
  await code.set("prStatuses", {});
  const drawing = await drawn(code.port, () =>
    where === "alone" ? (
      <ThreadList current="tthread00000" navigate={() => {}} />
    ) : (
      <ThreadPlace params={{ id: "tthread00000" as never }} client={{} as never} />
    ),
  );
  if (drawing.element.querySelector("[data-row]") === null) throw new Error("no rows drawn");
  gone = drawing.gone;
  countReads();
  /** What one push costs: rows drawn and layout read. */
  const push = async (member: string, value: unknown) => {
    drawnRows.count = 0;
    reads = 0;
    await code.set(member, value);
    await act(async () => {});
    return { rows: drawnRows.count, reads };
  };
  return { ...code, element: drawing.element, push };
}

test("one agent's turn ending draws its row alone and measures nothing", async () => {
  const { push } = await list();
  const cost = await push("turns", { [key(7)]: { _tag: "done", at: 1 } });
  expect(cost.rows).toBe(1);
  expect(cost.reads).toBe(0);
});

test("one agent changing its model draws its row alone", async () => {
  const { push } = await list();
  const cost = await push("agents", agents(9));
  expect(cost.rows).toBe(1);
  expect(cost.reads).toBe(0);
});

test("a pull request for no listed thread draws no row", async () => {
  const { push } = await list();
  const cost = await push(
    "pullRequests",
    Object.fromEntries([
      [`mmember${String(3).padStart(5, "0")}`, pullRequest(3)],
      ["mnotlisted01", pullRequest(99)],
    ]),
  );
  expect(cost.rows).toBe(0);
  expect(cost.reads).toBe(0);
});

test("beside a thread open in its page, one agent's turn ending draws its row alone", async () => {
  const { push } = await list("page");
  const cost = await push("turns", { [key(7)]: { _tag: "done", at: 1 } });
  expect(cost.rows).toBe(1);
  expect(cost.reads).toBe(0);
});

test("beside a thread open in its page, one agent changing its model draws its row alone", async () => {
  const { push } = await list("page");
  const cost = await push("agents", agents(9));
  expect(cost.rows).toBe(1);
  expect(cost.reads).toBe(0);
});
