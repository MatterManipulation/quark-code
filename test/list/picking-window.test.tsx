// @vitest-environment jsdom
// Several threads at once, as the list draws them: Cmd or Ctrl and Shift
// with a press pick rows, a plain press or Escape lets them go, and the
// picked rows' menu acts on each with the call one row makes.
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { ThreadList } from "../../ui/list/ThreadList.tsx";
import { backend, drawn } from "../thread/window-testing.tsx";

const thread = (id: string, title: string, place: Thread["place"]): Thread =>
  ({
    id,
    agentKey: `key-${id}`,
    title,
    place,
    order: 0,
    activeAt: 0,
    repositories: [],
    held: null,
  }) as unknown as Thread;

const a = thread("tthreadaaaaa", "Thread A", { _tag: "active" });
const b = thread("tthreadbbbbb", "Thread B", { _tag: "active" });
const c = thread("tthreadccccc", "Thread C", { _tag: "pinned" });
const d = thread("tthreadddddd", "Thread D", { _tag: "active" });

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
  vi.restoreAllMocks();
});

async function list(
  answer: Parameters<typeof backend>[0] = () => ({ ok: true, value: null }),
  agents: Record<string, unknown> = {},
) {
  const code = backend(answer);
  for (const [member, value] of [
    ["threads", [c, a, b, d]],
    ["agents", agents],
    ["turns", {}],
    ["pullRequests", {}],
    ["prStatuses", {}],
  ] as const)
    await code.set(member, value);
  const went: unknown[] = [];
  const drawing = await drawn(code.port, () => (
    <ThreadList current={undefined} navigate={(...to) => void went.push(to)} />
  ));
  gone = drawing.gone;
  return { ...code, element: drawing.element, went };
}

const rows = (element: HTMLElement) => [
  ...element.querySelectorAll<HTMLElement>('[role="button"][data-row]'),
];
const rowOf = (element: HTMLElement, title: string) => {
  const found = rows(element).find((row) => row.getAttribute("aria-label")?.startsWith(title));
  if (found === undefined) throw new Error(`no row ${title}`);
  return found;
};
/** A press on a row, with the keys held as said. */
const pressRow = (element: HTMLElement, title: string, keys: MouseEventInit = {}) =>
  act(
    async () =>
      void rowOf(element, title).dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, ...keys }),
      ),
  );
/** The rows a screen reader hears are picked, by title. */
const picked = (element: HTMLElement) =>
  rows(element)
    .filter(
      (row) =>
        document.getElementById(row.getAttribute("aria-describedby") ?? "")?.textContent ===
        "Picked",
    )
    .map((row) => row.querySelector(".code-trow-title")?.textContent);
const rightClick = (element: HTMLElement, title: string) =>
  act(
    async () =>
      void rowOf(element, title).dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      ),
  );
const menu = () => document.querySelector('[role="menu"]');
const entries = () =>
  [...document.querySelectorAll('[role="menuitem"]')].map(
    (each) => each.querySelector(".matter-action-label")?.textContent,
  );
const choose = (words: string) =>
  act(async () =>
    (
      [...document.querySelectorAll('[role="menuitem"]')].find(
        (each) => each.querySelector(".matter-action-label")?.textContent === words,
      ) as HTMLElement
    ).click(),
  );
const press = (element: Element, key: string) =>
  act(async () => void element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));

test("Cmd or Ctrl with a press picks a row and opens nothing; Shift picks the range from the last picked", async () => {
  const { element, went } = await list();
  await pressRow(element, "Thread A", { metaKey: true });
  await pressRow(element, "Thread D", { ctrlKey: true });
  expect(picked(element)).toEqual(["Thread A", "Thread D"]);
  // Again with the key: it lets that one go.
  await pressRow(element, "Thread D", { ctrlKey: true });
  expect(picked(element)).toEqual(["Thread A"]);
  // From the last picked, B, up to C over Pinned's heading: the rows drawn between.
  await pressRow(element, "Thread B", { ctrlKey: true });
  await pressRow(element, "Thread C", { shiftKey: true });
  expect(picked(element)).toEqual(["Thread C", "Thread A", "Thread B"]);
  // The range still starts at B.
  await pressRow(element, "Thread D", { shiftKey: true });
  expect(picked(element)).toEqual(["Thread C", "Thread A", "Thread B", "Thread D"]);
  expect(went).toEqual([]);
});

test("Escape on the list or a plain press lets the picked rows go; a plain press opens its thread", async () => {
  const { element, went } = await list();
  await pressRow(element, "Thread A", { ctrlKey: true });
  await pressRow(element, "Thread B", { ctrlKey: true });
  // Escape in the picked rows' menu closes the menu alone.
  await rightClick(element, "Thread A");
  await press(document.activeElement as Element, "Escape");
  expect(menu()).toBeNull();
  expect(picked(element)).toEqual(["Thread A", "Thread B"]);
  await press(rowOf(element, "Thread B"), "Escape");
  expect(picked(element)).toEqual([]);
  await pressRow(element, "Thread A", { ctrlKey: true });
  await pressRow(element, "Thread D");
  expect(picked(element)).toEqual([]);
  expect(went).toEqual([["thread", { id: d.id }]]);
  // The range starts at the thread last opened.
  await pressRow(element, "Thread A", { shiftKey: true });
  expect(picked(element)).toEqual(["Thread A", "Thread B", "Thread D"]);
});

test("Needs you drops hidden picks and settles only the waiting rows in a range", async () => {
  const waiting = { _tag: "open", engine: "claude", standing: "input", running: false };
  const { element, calls } = await list(undefined, {
    [a.agentKey]: waiting,
    [d.agentKey]: waiting,
  });
  const filter = [...element.querySelectorAll("button")].find((each) =>
    each.textContent?.startsWith("Needs you"),
  );
  if (filter === undefined) throw new Error("No Needs you button");
  const toggle = () => act(async () => filter.click());
  try {
    await pressRow(element, "Thread B", { ctrlKey: true });
    await toggle();
    await toggle();
    const quiet = rowOf(element, "Thread B");
    expect(
      document.getElementById(quiet.getAttribute("aria-describedby") ?? "")?.textContent,
    ).not.toBe("Picked");

    await toggle();
    await pressRow(element, "Thread A", { ctrlKey: true });
    await pressRow(element, "Thread D", { shiftKey: true });
    await rightClick(element, "Thread A");
    const settle = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
      item.textContent?.startsWith("Settle (2)"),
    );
    expect(settle).toBeDefined();
    await act(async () => settle?.click());
    expect(calls.filter(([member]) => member === "settle")).toEqual(
      [a, d].map(({ id }) => ["settle", { threadId: id }]),
    );
  } finally {
    if (filter.getAttribute("aria-pressed") === "true") await toggle();
  }
});

test("the menu for several offers Snooze only where each of them can be snoozed, as T3's", async () => {
  const asking = {
    _tag: "open",
    engine: "claude",
    running: false,
    standing: "approval",
    problem: null,
    model: null,
  };
  const { element } = await list(undefined, { [`key-${b.id}`]: asking });
  await pressRow(element, "Thread A", { ctrlKey: true });
  await pressRow(element, "Thread B", { ctrlKey: true });
  await rightClick(element, "Thread B");
  expect(entries().some((entry) => entry?.startsWith("Snooze"))).toBe(false);
  expect(entries()).toContain("Settle (2)");
});

test("two picked rows open one menu for both, counting what each act reaches", async () => {
  // A pin stays in Pinned while its agent works.
  const working = {
    _tag: "open",
    engine: "claude",
    running: true,
    standing: "working",
    problem: null,
    model: null,
  };
  const { element } = await list(undefined, { [`key-${c.id}`]: working });
  await pressRow(element, "Thread C", { ctrlKey: true });
  await pressRow(element, "Thread A", { ctrlKey: true });
  await pressRow(element, "Thread B", { ctrlKey: true });
  await rightClick(element, "Thread B");
  expect(menu()?.getAttribute("aria-label")).toBe("3 threads");
  // A and B to pin, C pinned already; C's agent works, so Settle leaves it.
  expect(entries()).toEqual([
    "Pin (2)",
    "Settle (2)",
    "Snooze (3)",
    "Generate names (3)",
    "Mark unread (2)",
    "Delete (3)…",
  ]);
  // Settle passes C by and says so; Delete, refused while an agent works, is
  // greyed with how many of them do.
  expect(document.body.textContent).toContain("1 working thread stays");
  const remove = [...document.querySelectorAll('[role="menuitem"]')].find((each) =>
    each.textContent?.startsWith("Delete (3)…"),
  );
  expect(remove?.getAttribute("aria-disabled")).toBe("true");
  expect(remove?.textContent).toBe("Delete (3)…1 of them is working: stop it first");
  await press(document.activeElement as Element, "Escape");
  // A row that isn't picked keeps its own menu.
  await rightClick(element, "Thread D");
  expect(menu()?.getAttribute("aria-label")).toBe("More for Thread D");
});

test("each act runs the row's own call once per thread, in the list's order, and lets them go", async () => {
  const { element, calls } = await list();
  await pressRow(element, "Thread C", { ctrlKey: true });
  await pressRow(element, "Thread D", { shiftKey: true });
  await rightClick(element, "Thread A");
  await choose("Settle (4)");
  expect(calls.filter(([member]) => member === "settle")).toEqual(
    [c, a, b, d].map((each) => ["settle", { threadId: each.id }]),
  );
  expect(picked(element)).toEqual([]);
  await pressRow(element, "Thread A", { ctrlKey: true });
  await pressRow(element, "Thread B", { ctrlKey: true });
  await rightClick(element, "Thread A");
  await choose("Pin (2)");
  expect(calls.filter(([member]) => member === "move")).toEqual(
    [a, b].map((each) => ["move", { threadId: each.id, to: { _tag: "pinned" } }]),
  );
});

test("an act that fails for some threads names them, and the rest are done", async () => {
  const { element, calls } = await list((member, input) =>
    member === "settle" && [a.id, d.id].includes((input as { threadId: Thread["id"] }).threadId)
      ? ({
          ok: false,
          error: {
            code: "THREAD_NOT_FOUND",
            message: "That thread isn't in Code any more.",
            guidance: "Choose another thread from Code’s list.",
          },
        } as never)
      : { ok: true, value: null },
  );
  await pressRow(element, "Thread A", { ctrlKey: true });
  await pressRow(element, "Thread B", { ctrlKey: true });
  await pressRow(element, "Thread D", { ctrlKey: true });
  await rightClick(element, "Thread A");
  await choose("Settle (3)");
  expect(calls.filter(([member]) => member === "settle")).toHaveLength(3);
  expect(element.querySelector('[role="alert"]')?.textContent).toBe(
    "Couldn't settle Thread A and Thread D. That thread isn't in Code any more.",
  );
});

test("Delete… deletes the picked threads in one call, so Matter asks once; one it couldn't is named", async () => {
  const { element, calls } = await list((member) =>
    member === "delete"
      ? ({
          ok: false,
          error: {
            code: "THREADS_NOT_DELETED",
            message: "Couldn't delete Thread B: That thread changed while you decided.",
          },
        } as never)
      : { ok: true, value: null },
  );
  await pressRow(element, "Thread A", { ctrlKey: true });
  await pressRow(element, "Thread D", { shiftKey: true });
  await rightClick(element, "Thread A");
  await choose("Delete (3)…");
  expect(calls.filter(([member]) => member === "delete")).toEqual([
    ["delete", { threadIds: [a.id, b.id, d.id] }],
  ]);
  expect(element.querySelector('[role="alert"]')?.textContent).toBe(
    "Couldn't delete Thread B: That thread changed while you decided.",
  );
});

/** Answers each thread's call when the test says, by member and thread. */
function later() {
  const waiting = new Map<string, (answer: { ok: true; value?: unknown } | never) => void>();
  const answer = (member: string, input: unknown) =>
    new Promise<{ ok: true; value?: unknown }>((resolve) => {
      waiting.set(`${member} ${(input as { threadId: string }).threadId}`, resolve);
    });
  const give = (member: string, id: string, answered: unknown = { ok: true, value: null }) =>
    act(async () => waiting.get(`${member} ${id}`)?.(answered as never));
  return { answer, give };
}
const asked = (calls: readonly [string, unknown][], member: string) =>
  calls.filter(([each]) => each === member).map(([, input]) => input);

test("Generate names asks each row's own naming, and keeps a new name with Rename", async () => {
  const { answer, give } = later();
  const { element, calls } = await list((member, input) =>
    member === "nameAgain" ? answer(member, input) : { ok: true, value: null },
  );
  await pressRow(element, "Thread A", { ctrlKey: true });
  await pressRow(element, "Thread B", { ctrlKey: true });
  await rightClick(element, "Thread A");
  await choose("Generate names (2)");
  expect(asked(calls, "nameAgain")).toEqual([{ threadId: a.id }, { threadId: b.id }]);
  await give("nameAgain", a.id, { ok: true, value: "Login fix" });
  await give("nameAgain", b.id, { ok: true, value: "Thread B" });
  expect(asked(calls, "rename")).toEqual([{ threadId: a.id, title: "Login fix" }]);
});

test("a name generated for several is dropped where the title changed meanwhile", async () => {
  const { answer, give } = later();
  const { element, calls, set } = await list((member, input) =>
    member === "nameAgain" ? answer(member, input) : { ok: true, value: null },
  );
  await pressRow(element, "Thread A", { ctrlKey: true });
  await pressRow(element, "Thread B", { ctrlKey: true });
  await rightClick(element, "Thread A");
  await choose("Generate names (2)");
  // A is renamed in another window while its name is generated.
  await set("threads", [c, { ...a, title: "Typed by hand" }, b, d]);
  await give("nameAgain", a.id, { ok: true, value: "Login fix" });
  await give("nameAgain", b.id, { ok: true, value: "Parser cleanup" });
  expect(asked(calls, "rename")).toEqual([{ threadId: b.id, title: "Parser cleanup" }]);
});

test("Enter with Ctrl, Cmd or Shift on a row picks it, and the row keeps the key from Matter's shortcuts", async () => {
  const { element, went } = await list();
  const enter = async (title: string, keys: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      ...keys,
    });
    await act(async () => void rowOf(element, title).dispatchEvent(event));
    return event.defaultPrevented;
  };
  // Matter's listener leaves a press a control kept (`defaultPrevented`):
  // so Mod+Enter, Send and stay on the start page, sends nothing from a row.
  expect(await enter("Thread A", { ctrlKey: true })).toBe(true);
  expect(await enter("Thread D", { metaKey: true })).toBe(true);
  expect(picked(element)).toEqual(["Thread A", "Thread D"]);
  expect(await enter("Thread B", { shiftKey: true })).toBe(true);
  expect(picked(element)).toEqual(["Thread A", "Thread B", "Thread D"]);
  expect(went).toEqual([]);
  // Enter alone opens the thread, as a press does.
  expect(await enter("Thread B", {})).toBe(true);
  expect(went).toEqual([["thread", { id: b.id }]]);
});

test("one act on several runs at a time: the menu says so, and each batch keeps its report", async () => {
  const { answer, give } = later();
  const { element, calls } = await list((member, input) =>
    member === "settle" ? answer(member, input) : { ok: true, value: null },
  );
  await pressRow(element, "Thread A", { ctrlKey: true });
  await pressRow(element, "Thread B", { ctrlKey: true });
  await rightClick(element, "Thread A");
  await choose("Settle (2)");
  // The foot says it is under way, as the menu does.
  expect(element.querySelector('nav [role="status"]')?.textContent).toBe("Settling 2 threads…");
  // While A's settle waits, C and D's menu offers none of the list's acts.
  await pressRow(element, "Thread C", { ctrlKey: true });
  await pressRow(element, "Thread D", { ctrlKey: true });
  await rightClick(element, "Thread D");
  const waiting = [...document.querySelectorAll('[role="menuitem"][aria-disabled="true"]')].map(
    (each) => each.textContent,
  );
  expect(waiting).toEqual([
    "Pin (1)Settling 2 threads…",
    "Settle (2)Settling 2 threads…",
    "Snooze (2)Settling 2 threads…",
    "Delete (2)…Settling 2 threads…",
  ]);
  await choose("Settle (2)");
  await press(document.activeElement as Element, "Escape");
  await give("settle", a.id);
  await give("settle", b.id, {
    ok: false,
    error: { code: "THREAD_NOT_FOUND", message: "That thread isn't in Code any more." },
  });
  expect(asked(calls, "settle")).toEqual([{ threadId: a.id }, { threadId: b.id }]);
  expect(element.querySelector('nav [role="status"]')).toBeNull();
  expect(element.querySelector('[role="alert"]')?.textContent).toBe(
    "Couldn't settle Thread B. That thread isn't in Code any more.",
  );
  // Once it ends, the next runs; its report is its own and stays.
  await rightClick(element, "Thread D");
  await choose("Settle (2)");
  expect(asked(calls, "settle").slice(2)).toEqual([{ threadId: c.id }]);
  expect(element.querySelector('[role="alert"]')).toBeNull();
  await give("settle", c.id, {
    ok: false,
    error: { code: "THREAD_NOT_FOUND", message: "That thread isn't in Code any more." },
  });
  await give("settle", d.id);
  expect(element.querySelector('[role="alert"]')?.textContent).toBe(
    "Couldn't settle Thread C. That thread isn't in Code any more.",
  );
});

test("Generate names for more threads while some are naming asks each, losing none", async () => {
  const { answer } = later();
  const { element, calls } = await list((member, input) =>
    member === "nameAgain" ? answer(member, input) : { ok: true, value: null },
  );
  await pressRow(element, "Thread A", { ctrlKey: true });
  await pressRow(element, "Thread B", { ctrlKey: true });
  await rightClick(element, "Thread A");
  await choose("Generate names (2)");
  await pressRow(element, "Thread B", { ctrlKey: true });
  await pressRow(element, "Thread D", { ctrlKey: true });
  await rightClick(element, "Thread D");
  // B names already: only D is asked again.
  await choose("Generate names (1)");
  expect(asked(calls, "nameAgain")).toEqual([
    { threadId: a.id },
    { threadId: b.id },
    { threadId: d.id },
  ]);
});

test("Mark unread (n) marks the picked threads it changes, in one call", async () => {
  const at = (running: boolean) => ({
    _tag: "open",
    engine: "claude",
    running,
    standing: running ? "working" : null,
    problem: null,
    model: null,
  });
  // A and B rest; C works; D's agent isn't open this run, so it rests too.
  const { element, calls } = await list(undefined, {
    [`key-${a.id}`]: at(false),
    [`key-${b.id}`]: at(false),
    [`key-${c.id}`]: at(true),
  });
  await pressRow(element, "Thread C", { ctrlKey: true });
  await pressRow(element, "Thread D", { shiftKey: true });
  await rightClick(element, "Thread A");
  expect(entries()).toEqual([
    "Pin (3)",
    "Settle (3)",
    "Snooze (4)",
    "Generate names (4)",
    "Mark unread (3)",
    "Delete (4)…",
  ]);
  await choose("Mark unread (3)");
  expect(calls.filter(([member]) => member === "markUnread")).toEqual([
    ["markUnread", { threadIds: [a.id, b.id, d.id] }],
  ]);
  expect(picked(element)).toEqual([]);
  await gone?.();
  gone = undefined;
  // Where none would change, it isn't offered: C works, D waits for the person.
  const none = await list(undefined, {
    [`key-${c.id}`]: at(true),
    [`key-${d.id}`]: { ...at(false), standing: "approval" },
  });
  await pressRow(none.element, "Thread C", { ctrlKey: true });
  await pressRow(none.element, "Thread D", { ctrlKey: true });
  await rightClick(none.element, "Thread C");
  expect(entries().some((entry) => entry?.startsWith("Mark unread"))).toBe(false);
});
