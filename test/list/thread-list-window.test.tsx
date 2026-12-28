// @vitest-environment jsdom
// The thread list as a window draws it, T3's sidebar: pinned and active rows
// with no heading, the shelves under them, each row's status slot in T3's
// words, Move up and Move down as one call each, rename by double-click or
// F2, and the foot's undo notice.
import { act, type ComponentProps } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { prKey } from "../../src/domain/prs/model.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { ThreadList } from "../../ui/list/ThreadList.tsx";
import { typeInto } from "../mounted.tsx";
import { type Answer, backend, drawn } from "../thread/window-testing.tsx";

const thread = (id: string, title: string, order: number): Thread =>
  ({
    id,
    agentKey: `key-${id}`,
    title,
    place: { _tag: "active" },
    order,
    activeAt: Date.now() - 3 * 60_000,
    repositories: [],
    held: null,
  }) as unknown as Thread;

const a = thread("tthreadaaaaa", "Thread A", 1);
const b = thread("tthreadbbbbb", "Thread B", 2);
const c = thread("tthreadccccc", "Thread C", 3);

afterEach(() => {
  localStorage.clear();
});

async function list(
  answer: Parameters<typeof backend>[0] = () => ({ ok: true, value: null }),
  states: Record<string, unknown> = {},
  { current, opened }: Pick<ComponentProps<typeof ThreadList>, "current" | "opened"> = {
    current: undefined,
  },
) {
  const code = backend(answer);
  for (const [member, value] of Object.entries({
    threads: [a, b, c],
    agents: {},
    turns: {},
    pullRequests: {},
    prStatuses: {},
    ...states,
  }))
    await code.set(member, value);
  const went: unknown[] = [];
  const drawing = await drawn(code.port, () => (
    <ThreadList current={current} opened={opened} navigate={(...to) => void went.push(to)} />
  ));
  return { ...code, element: drawing.element, went };
}

const rowTitle = (row: HTMLElement) => row.getAttribute("aria-label")?.split(",")[0] ?? "";
const threadRows = (element: HTMLElement) =>
  [...element.querySelectorAll<HTMLElement>('[role="button"][aria-label]')].filter((row) =>
    rowTitle(row).startsWith("Thread "),
  );
const rowOf = (element: HTMLElement, title: string) => {
  const found = threadRows(element).find((row) => rowTitle(row) === title);
  if (found === undefined) throw new Error(`no row ${title}`);
  return found;
};
const titles = (element: HTMLElement) => threadRows(element).map(rowTitle);
const shelf = (element: HTMLElement, name: string) =>
  [...element.querySelectorAll("button")].find((each) => each.textContent?.startsWith(name));
const current = (element: HTMLElement) =>
  element.querySelector<HTMLElement>('[role="button"][aria-current="page"]');

const press = (element: Element, key: string) =>
  act(async () => void element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
const click = (element: Element | null | undefined) =>
  act(async () => (element as HTMLElement).click());
/** An entry of the open menu, drawn over the window, by its words. */
const menuItem = (words: string) =>
  [...document.querySelectorAll('[role="menuitem"]')].find((each) =>
    each.textContent?.startsWith(words),
  );
const open = (standing: string | null, running = standing !== null) => ({
  _tag: "open",
  engine: "codex",
  running,
  standing,
  problem: null,
  model: null,
});

test("pinned rows come first and active rows after them, with no heading; the shelves fold under", async () => {
  const { element, set } = await list();
  await set("threads", [
    a,
    { ...b, place: { _tag: "pinned" } },
    { ...c, place: { _tag: "settled", at: Date.now(), reason: "byHand" } },
    {
      ...thread("tthreadddddd", "Thread D", 4),
      place: { _tag: "snoozed", until: Date.now() + 3_600_000 },
    },
  ]);
  expect(titles(element)).toEqual(["Thread B", "Thread A"]);
  expect(element.textContent).not.toContain("Pinned");
  expect(element.textContent).not.toContain("Your list");
  expect(shelf(element, "Snoozed")?.getAttribute("aria-expanded")).toBe("false");
  expect(shelf(element, "Settled")?.textContent).toBe("Settled1");
  // A pinned row says so with its pin, which unpins it.
  expect(rowOf(element, "Thread B").querySelector('[aria-label="Unpin Thread B"]')).not.toBeNull();
  await click(shelf(element, "Snoozed"));
  expect(titles(element)).toEqual(["Thread B", "Thread A", "Thread D"]);
  await click(shelf(element, "Settled"));
  expect(titles(element)).toEqual(["Thread B", "Thread A", "Thread D", "Thread C"]);
});

test("Move up puts a row between the two above it in one call", async () => {
  const { element, calls } = await list();
  await act(
    async () =>
      void rowOf(element, "Thread C").dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      ),
  );
  await click(menuItem("Move up"));
  expect(calls.filter(([member]) => member === "place")).toEqual([
    ["place", { threadId: c.id, to: "active", position: 1.5 }],
  ]);
});

test("Rename turns the title into a field: Enter keeps what was typed, trimmed; Escape keeps the old", async () => {
  const { element, calls } = await list();
  await click(element.querySelector('[aria-label="More for Thread B"]'));
  await click(menuItem("Rename thread"));
  const field = element.querySelector<HTMLInputElement>('input[aria-label="Title of Thread B"]');
  expect(field?.value).toBe("Thread B");
  expect(document.activeElement).toBe(field);
  if (!field) throw new Error("no field");
  await typeInto(field, "  Login fix  ");
  await press(field, "Enter");
  expect(calls.filter(([member]) => member === "rename")).toEqual([
    ["rename", { threadId: b.id, title: "Login fix" }],
  ]);
  expect(element.querySelector('input[aria-label="Title of Thread B"]')).toBeNull();
  // A double-click on a row renames it too, and so does F2 on it.
  await act(
    async () =>
      void rowOf(element, "Thread A").dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true, cancelable: true }),
      ),
  );
  const other = element.querySelector<HTMLInputElement>('input[aria-label="Title of Thread A"]');
  if (!other) throw new Error("no field");
  await typeInto(other, "Something else");
  await press(other, "Escape");
  expect(element.querySelector('input[aria-label="Title of Thread A"]')).toBeNull();
  await press(rowOf(element, "Thread C"), "F2");
  expect(element.querySelector('input[aria-label="Title of Thread C"]')).not.toBeNull();
  expect(calls.filter(([member]) => member === "rename")).toHaveLength(1);
});

test("Generate name reads Naming… while Code names it, then keeps its name with Rename", async () => {
  let named: (answer: Answer) => void = () => {};
  const { element, calls } = await list((member) =>
    member === "nameAgain"
      ? new Promise<Answer>((resolve) => {
          named = resolve;
        })
      : { ok: true, value: null },
  );
  await click(element.querySelector('[aria-label="More for Thread B"]'));
  const entries = [...document.querySelectorAll('[role="menuitem"]')].map(
    (each) => each.textContent,
  );
  const renaming = entries.indexOf("Rename thread");
  expect(entries.slice(renaming, renaming + 2)).toEqual(["Rename thread", "Generate name"]);
  await click(menuItem("Generate name"));
  expect(calls.filter(([member]) => member === "nameAgain")).toEqual([
    ["nameAgain", { threadId: b.id }],
  ]);
  // The title stays, quieter, and the entry says it is at work.
  expect(rowOf(element, "Thread B").querySelector('[aria-busy="true"]')?.textContent).toBe(
    "Thread B",
  );
  await click(element.querySelector('[aria-label="More for Thread B"]'));
  const naming = menuItem("Naming…") as HTMLButtonElement;
  expect(naming.getAttribute("aria-disabled")).toBe("true");
  await act(async () => named({ ok: true, value: "Login redirect fix" }));
  expect(calls.filter(([member]) => member === "rename")).toEqual([
    ["rename", { threadId: b.id, title: "Login redirect fix" }],
  ]);
});

test("when no model can name it, the row keeps its title and says why", async () => {
  const { element, calls } = await list((member) =>
    member === "nameAgain"
      ? ({
          ok: false,
          error: {
            // No failure of Matter's own, whose words are Matter's to change.
            code: "NO_NAME",
            message: "No name came.",
            guidance: "Name it yourself.",
          },
        } as never)
      : { ok: true, value: null },
  );
  await click(element.querySelector('[aria-label="More for Thread B"]'));
  await click(menuItem("Generate name"));
  expect(
    rowOf(element, "Thread B").closest("li")?.querySelector('[role="alert"]')?.textContent,
  ).toBe("No name came. Name it yourself.");
  expect(calls.filter(([member]) => member === "rename")).toEqual([]);
});

test("a row's menu takes the arrow keys, and Escape gives the focus back to its button", async () => {
  const { element } = await list();
  const more = element.querySelector<HTMLButtonElement>('[aria-label="More for Thread B"]');
  await click(more);
  const items = [
    ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([aria-disabled])'),
  ];
  expect(document.activeElement).toBe(items[0]);
  await press(document.activeElement as Element, "ArrowDown");
  expect(document.activeElement).toBe(items[1]);
  await press(document.activeElement as Element, "End");
  expect(document.activeElement).toBe(items.at(-1));
  await press(document.activeElement as Element, "ArrowDown");
  expect(document.activeElement).toBe(items[0]);
  await press(document.activeElement as Element, "Escape");
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(more);
});

test("the arrow keys walk the rows and shelf headings; Right and Left fold a shelf", async () => {
  const { element, set } = await list();
  await set("threads", [
    a,
    b,
    { ...c, place: { _tag: "settled", at: Date.now(), reason: "byHand" } },
  ]);
  const first = rowOf(element, "Thread A");
  first.focus();
  await press(first, "ArrowDown");
  expect(document.activeElement).toBe(rowOf(element, "Thread B"));
  await press(document.activeElement as Element, "ArrowDown");
  expect(document.activeElement).toBe(shelf(element, "Settled"));
  await press(document.activeElement as Element, "ArrowRight");
  expect(shelf(element, "Settled")?.getAttribute("aria-expanded")).toBe("true");
  await press(document.activeElement as Element, "ArrowLeft");
  expect(shelf(element, "Settled")?.getAttribute("aria-expanded")).toBe("false");
  await press(document.activeElement as Element, "Home");
  expect(document.activeElement).toBe(first);
});

test("two rows of one title name their models in their marks' names; a row whose title is its own doesn't", async () => {
  const twin = (id: string, order: number) => ({ ...a, id, agentKey: `key-${id}`, order });
  const named = (model: string | null) => ({ ...open(null), engine: "claude", model });
  const { element } = await list(undefined, {
    threads: [twin("tthreadtwin1", 1), twin("tthreadtwin2", 2), b],
    agents: {
      "key-tthreadtwin1": named("Haiku 5.5"),
      "key-tthreadtwin2": named("Sonnet 5.5"),
      [b.agentKey]: named("Opus 5.5"),
    },
  });
  // The rows show the agent's mark alone; its name says the model where titles repeat.
  const marks = [...element.querySelectorAll('.code-thread-list [role="img"]')].map((mark) =>
    mark.getAttribute("aria-label"),
  );
  expect(marks).toEqual(["Claude · Haiku 5.5", "Claude · Sonnet 5.5", "Claude"]);
  expect(element.querySelector(".code-thread-list")?.textContent).not.toContain("Haiku");
});

test("Working starts open at the bottom; what waits on the person comes back to the active rows", async () => {
  const { element, set } = await list(undefined, { threads: [a, b] }, { current: a.id });
  expect(current(element)?.getAttribute("aria-label")).toContain(a.title);
  const agents = { [a.agentKey]: open("working"), [b.agentKey]: open("working") };
  await set("agents", agents);
  const working = shelf(element, "Working2");
  expect(working?.getAttribute("aria-expanded")).toBe("true");
  expect(titles(element)).toEqual([a.title, b.title]);
  await click(working);
  // Folded, the shelf still draws the open thread's row.
  expect(titles(element)).toEqual([a.title]);
  expect(working?.getAttribute("aria-expanded")).toBe("false");
  await set("agents", { ...agents, [a.agentKey]: open("approval") });
  expect(shelf(element, "Working")?.textContent).toBe("Working1");
  expect(rowOf(element, a.title).getAttribute("aria-label")).toBe("Thread A, Approval");
  await set("agents", {});
  expect(rowOf(element, a.title).getAttribute("aria-label")).toBe("Thread A");
  expect(shelf(element, "Working")).toBeUndefined();
});

test("each shelf remembers how the person left it when the list reopens", async () => {
  const code = backend(() => ({ ok: true, value: null }));
  for (const [member, value] of Object.entries({
    threads: [
      a,
      { ...b, place: { _tag: "snoozed", until: Date.now() + 3_600_000 } },
      { ...c, place: { _tag: "settled", at: Date.now(), reason: "byHand" } },
    ],
    agents: { [a.agentKey]: open("working") },
    turns: {},
    pullRequests: {},
    prStatuses: {},
  }))
    await code.set(member, value);
  const show = () => drawn(code.port, () => <ThreadList current={undefined} navigate={() => {}} />);
  const first = await show();
  expect(titles(first.element)).toEqual([a.title]);
  await click(shelf(first.element, "Working"));
  await click(shelf(first.element, "Snoozed"));
  await click(shelf(first.element, "Settled"));
  await first.gone();
  const reopened = await show();
  expect(titles(reopened.element)).toEqual([b.title, c.title]);
});

test("opening Settled shows ten, then Show 25 more, and keeps a selected thread past them", async () => {
  const threads = Array.from({ length: 40 }, (_, i) => ({
    ...a,
    id: `t${String(i).padStart(11, "0")}`,
    agentKey: `key-${i}`,
    title: `Thread ${i}`,
    order: i,
    place: { _tag: "settled", at: 40 - i, reason: "byHand" } as const,
  }));
  const selected = threads[39];
  const { element } = await list(undefined, { threads }, { current: selected?.id as never });
  expect(current(element)?.getAttribute("aria-label")).toContain("Thread 39");
  await click(shelf(element, "Settled40"));
  expect(titles(element)).toHaveLength(11);
  expect(current(element)?.getAttribute("aria-label")).toContain("Thread 39");
  await click(shelf(element, "Show 25 more"));
  expect(titles(element)).toHaveLength(36);
  expect(shelf(element, "Show 4 more")).toBeDefined();
});

test("an opened thread older than the live list stays drawn in folded Settled", async () => {
  const older = { ...c, place: { _tag: "settled", at: 1, reason: "byHand" } } as const;
  const { element } = await list(
    undefined,
    { threads: [a, b] },
    { current: older.id, opened: older },
  );
  expect(current(element)?.getAttribute("aria-label")).toContain(c.title);
  expect(shelf(element, "Settled")?.textContent).toBe("Settled1");
  expect(shelf(element, "Settled")?.getAttribute("aria-expanded")).toBe("false");
});

test("the third line names the branch and the pull request by number; several read merged out of all", async () => {
  const ref = (number: number) =>
    ({ repo: { host: "github.com", owner: "acme", name: "harbor" }, number }) as const;
  const member = (n: number, branch: string) => ({
    id: `mharbor0000${n}`,
    repositoryId: `rharbor0000${n}`,
    folder: `harbor${n}`,
    worktree: { _tag: "present", branch, base: "main", port: 4000 + n },
    setup: { _tag: "done" },
  });
  const one = { ...a, repositories: [member(1, "code/login-fix")] } as unknown as Thread;
  const { element, set } = await list(undefined, {
    threads: [one],
    repositories: [
      { id: "rharbor00001", title: "harbor" },
      { id: "rharbor00002", title: "harbor-api" },
      { id: "rharbor00003", title: "harbor-web" },
    ],
    pullRequests: { mharbor00001: { ref: ref(7), branch: "code/login-fix", mergedAt: null } },
    prStatuses: {
      [prKey(ref(7))]: {
        status: {
          title: "Login fix",
          state: "draft",
          checks: [],
          review: "none",
          comments: [],
          merge: { can: false },
        },
      },
    },
  });
  const row = () => rowOf(element, a.title);
  expect(row().textContent).toContain("harbor");
  expect(row().querySelector('[title="code/login-fix"]')).not.toBeNull();
  expect(row().querySelector('[aria-label="PR #7 - Draft: Login fix"]')?.textContent).toBe("7");
  const several = {
    ...a,
    repositories: [
      member(1, "code/login-fix"),
      member(2, "code/login-fix"),
      member(3, "code/other"),
    ],
  } as unknown as Thread;
  await set("threads", [several]);
  await set("pullRequests", {
    mharbor00001: { ref: ref(7), branch: "code/login-fix", mergedAt: null },
    mharbor00002: { ref: ref(8), branch: "code/login-fix", mergedAt: 1 },
  });
  expect(row().textContent).toContain("harbor+2");
  expect(row().textContent).toContain("2 branches");
  expect(
    row().querySelector('[aria-label="1 of 2 pull requests merged; overall draft"]')?.textContent,
  ).toBe("1/2");
});

test("a thread waiting on its subagents stays in Working, saying Waiting and since when", async () => {
  const { element } = await list(undefined, {
    threads: [a, b],
    agents: { [a.agentKey]: open("waiting"), [b.agentKey]: open("working") },
    turns: {
      [a.agentKey]: { _tag: "at", standing: "waiting", since: Date.now() - 125_000 },
      [b.agentKey]: { _tag: "at", standing: "working", since: Date.now() - 5_000 },
    },
  });
  expect(rowOf(element, a.title).textContent).toMatch(/Waiting 2m 5s/);
  expect(rowOf(element, b.title).textContent).toMatch(/Working 5s/);
  await click(shelf(element, "Working2"));
  expect(titles(element)).toEqual([]);
});

test("a row's slot says what its thread is doing in T3's words, then its time at rest", async () => {
  const member = {
    id: "mharbor00001",
    repositoryId: "rharbor00001",
    folder: "harbor",
    start: null,
    worktree: { _tag: "planned" },
    setup: null,
  };
  const setting = { ...a, repositories: [member] } as unknown as Thread;
  const { element, set } = await list(undefined, {
    threads: [setting],
    settingUp: { [member.id]: { step: "fetch", stepSince: 0, notes: [], output: [] } },
  });
  const slot = () => rowOf(element, a.title).querySelector(".code-trow-rest")?.textContent;
  expect(slot()).toBe("Setting up");
  await set("settingUp", {});
  await set("turns", { [a.agentKey]: { _tag: "done", at: Date.now() } });
  expect(slot()).toBe("Done");
  for (const [standing, words] of [
    ["approval", "Approval"],
    ["input", "Input"],
    ["setup", "Needs setup"],
    ["plan", "Plan ready"],
  ] as const) {
    await set("agents", { [a.agentKey]: open(standing, false) });
    expect(slot()).toBe(words);
  }
  await set("agents", { [a.agentKey]: { ...open(null), problem: "Signed out" } });
  expect(slot()).toBe("Failed");
  await set("agents", {});
  await set("turns", {});
  expect(slot()).toBe("3m");
});

test("a snoozed thread whose time came reads Woke, which wakes it; a snoozed row says when", async () => {
  const { element, set, calls } = await list();
  await set("threads", [
    { ...a, place: { _tag: "snoozed", until: Date.now() - 1_000 } },
    { ...b, place: { _tag: "snoozed", until: Date.now() + 3_600_000 } },
  ]);
  expect(titles(element)).toContain(a.title);
  const woke = element.querySelector<HTMLElement>(
    '[aria-label="Dismiss Woke notification on Thread A"]',
  );
  expect(woke?.textContent).toBe("Woke");
  await click(woke);
  expect(calls.filter(([member]) => member === "move")).toEqual([
    ["move", { threadId: a.id, to: { _tag: "active" } }],
  ]);
  await click(shelf(element, "Snoozed1"));
  expect(rowOf(element, b.title).querySelector(".code-trow-wake")).not.toBeNull();
});

test("a stopped turn never settles a thread: it says Done until looked at", async () => {
  const { element, set, calls } = await list();
  expect(titles(element)).toContain(a.title);
  await set("turns", { [a.agentKey]: { _tag: "done", at: Date.now() } });
  expect(rowOf(element, a.title).getAttribute("aria-label")).toBe("Thread A, Done");
  expect(calls.some(([member]) => member === "settle")).toBe(false);
  await set("turns", {});
  expect(rowOf(element, a.title).getAttribute("aria-label")).toBe("Thread A");
});

test("a settle offers Undo in the foot, and Undo takes it back", async () => {
  const { element, set, calls } = await list();
  await set("threads", [
    a,
    b,
    { ...c, place: { _tag: "settled", at: Date.now(), reason: "byHand" } },
  ]);
  const foot = element.querySelector('nav[aria-label="Code\'s places"]');
  expect(foot?.querySelector('[role="status"]')?.textContent).toBe("Settled,");
  await click(
    [...(foot?.querySelectorAll("button") ?? [])].find((each) => each.textContent === "Undo"),
  );
  expect(calls.filter(([member]) => member === "unsettle")).toEqual([
    ["unsettle", { threadId: c.id }],
  ]);
});

test("keyboard focus on a row opens the same hover card", async () => {
  const { element } = await list();
  vi.useFakeTimers();
  try {
    await act(async () => rowOf(element, "Thread B").focus());
    await act(async () => void vi.advanceTimersByTime(150));
    expect(element.querySelector(".code-hover-card")?.textContent).toContain("Thread B");
  } finally {
    vi.useRealTimers();
  }
});

test("settling or snoozing the open thread goes on to the next one, wrapping, else a new thread", async () => {
  const { element, calls, went } = await list(undefined, {}, { current: c.id });
  const named = (name: string) =>
    element.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`);
  // C is last: the next is the first, A.
  await click(named("Settle Thread C"));
  expect(calls.filter(([member]) => member === "settle")).toEqual([["settle", { threadId: c.id }]]);
  expect(went).toEqual([["thread", { id: a.id }]]);
  // Another thread's settle leaves the window where it is.
  await click(named("Settle Thread B"));
  expect(went).toHaveLength(1);
  // A snooze of the open thread goes on too.
  await click(named("Snooze Thread C"));
  await click(menuItem("For an hour"));
  expect(went).toEqual([
    ["thread", { id: a.id }],
    ["thread", { id: a.id }],
  ]);
});

test("a snoozed question stays snoozed; a question asked after the snooze wakes it, as T3's", async () => {
  const snoozedAt = Date.now() - 60_000;
  const { element, set } = await list(undefined, {
    threads: [
      a,
      b,
      { ...c, place: { _tag: "snoozed", until: Date.now() + 3_600_000, at: snoozedAt } },
    ],
    agents: { [c.agentKey]: open("input", false) },
    turns: { [c.agentKey]: { _tag: "at", standing: "input", since: snoozedAt - 60_000 } },
  });
  // Asked before the snooze: it stays on the Snoozed shelf.
  expect(shelf(element, "Snoozed")?.textContent).toBe("Snoozed1");
  // Asked again after it: back among the rows, saying Input.
  await set("turns", { [c.agentKey]: { _tag: "at", standing: "input", since: Date.now() } });
  expect(shelf(element, "Snoozed")).toBeUndefined();
  expect(rowOf(element, "Thread C").getAttribute("aria-label")).toContain("Input");
  // Woken, it is a row of the list like any other: Snooze again, not Wake.
  expect(element.querySelector('[aria-label="Snooze Thread C"]')).not.toBeNull();
  await act(
    async () =>
      void rowOf(element, "Thread C").dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
      ),
  );
  expect(menuItem("Wake thread")).toBeUndefined();
  expect(menuItem("Snooze")).toBeDefined();
});

test("a settle the agent refused leaves the window on its thread", async () => {
  const { element, went } = await list(
    (member) =>
      member === "settle"
        ? ({
            ok: false,
            error: { code: "AGENT_WORKING", message: "Its agent is working." },
          } as never)
        : { ok: true, value: null },
    { threads: [a, b] },
    { current: a.id },
  );
  await click(element.querySelector('[aria-label="Settle Thread A"]'));
  expect(went).toEqual([]);
});
