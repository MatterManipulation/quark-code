// @vitest-environment jsdom
// A thread's row as a window draws it: its quick buttons under the pointer,
// and its whole menu on a right click, in its order, with what it can take
// from the thread and where it can go next.
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { ThreadList } from "../../ui/list/ThreadList.tsx";
import { backend, drawn } from "../thread/window-testing.tsx";

const ref = { repo: { host: "github.com", owner: "acme", name: "harbor" }, number: 7 } as const;
const thread = (place: Thread["place"]): Thread =>
  ({
    id: "tthreadaaaaa",
    agentKey: "key-a",
    title: "Login fix",
    place,
    order: 1,
    activeAt: 0,
    repositories: [
      {
        id: "mharbor00001",
        repositoryId: "rharbor00001",
        folder: "harbor",
        start: null,
        worktree: { _tag: "present", branch: "code/login-fix", base: "0".repeat(40), port: 4100 },
        setup: { _tag: "done" },
      },
    ],
    held: null,
  }) as unknown as Thread;

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
  vi.restoreAllMocks();
});

async function row(
  place: Thread["place"],
  options: {
    working?: boolean;
    /** Its agent open and at rest. */
    resting?: boolean;
    /** A turn ended that the person hasn't looked at. */
    done?: boolean;
    /** The thread open in the window. */
    current?: boolean;
    noPullRequest?: boolean;
    /** How its agent stands, as Matter says it. */
    standing?: string;
  } = {},
) {
  const code = backend(() => ({ ok: true, value: null }));
  for (const [member, value] of Object.entries({
    threads: [thread(place)],
    agents:
      options.working || options.resting || options.standing
        ? {
            "key-a": {
              _tag: "open",
              engine: "claude",
              running: options.working === true,
              standing: options.standing ?? (options.working === true ? "working" : null),
              model: null,
              problem: null,
            },
          }
        : {},
    turns: options.done ? { "key-a": { _tag: "done", at: 1 } } : {},
    repositories: [{ id: "rharbor00001", title: "harbor" }],
    pullRequests: options.noPullRequest
      ? {}
      : { mharbor00001: { ref, branch: "code/login-fix", mergedAt: null } },
    prStatuses: {},
  }))
    await code.set(member, value);
  const went: unknown[] = [];
  const drawing = await drawn(code.port, () => (
    <ThreadList
      current={options.current ? "tthreadaaaaa" : undefined}
      navigate={(view: string, params: unknown) => void went.push([view, params])}
    />
  ));
  gone = drawing.gone;
  // Settled, Snoozed and Working rows show once their shelf is open.
  for (const shelf of ["Settled", "Snoozed", "Working"])
    await act(async () =>
      [...drawing.element.querySelectorAll("button")]
        .find(
          (each) =>
            each.textContent?.startsWith(shelf) && each.getAttribute("aria-expanded") === "false",
        )
        ?.click(),
    );
  return { ...code, element: drawing.element, went };
}

const named = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => each.getAttribute("aria-label") === name,
  );
/** An entry's accessible name: its words, without its second line. */
const nameOf = (entry: Element) =>
  document.getElementById(entry.getAttribute("aria-labelledby") ?? "")?.textContent;
const items = (menu: Element | null | undefined) =>
  [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].map(nameOf);
const menus = () => [...document.querySelectorAll('[role="menu"]')];
const click = (element: Element | null | undefined) =>
  act(async () => (element as HTMLElement).click());
const choose = (name: string) =>
  click(
    [...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].find(
      (each) => nameOf(each) === name,
    ),
  );
const rightClick = (element: Element) =>
  act(async () => {
    element.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
    );
  });

test("a row's quick Snooze opens its choices there, and its Settle settles", async () => {
  const { calls, went } = await row({ _tag: "active" });
  await click(named("Snooze Login fix"));
  expect(items(menus()[0])).toEqual([
    "For an hour",
    "For three hours",
    "Until tomorrow",
    "Until next week",
    "Custom…",
  ]);
  await choose("Until tomorrow");
  expect(calls.filter(([member]) => member === "move")).toEqual([
    ["move", { threadId: "tthreadaaaaa", to: { _tag: "snoozed", until: expect.any(Number) } }],
  ]);
  // The menu's choice stays in the menu: the row it is drawn inside doesn't open.
  expect(went).toEqual([]);
  await click(named("Settle Login fix"));
  expect(calls.filter(([member]) => member === "settle")).toEqual([
    ["settle", { threadId: "tthreadaaaaa" }],
  ]);
});

test("a snoozed row offers Wake, a settled one Un-settle, and Settle waits for a working agent", async () => {
  const snoozed = await row({ _tag: "snoozed", until: Date.now() + 3_600_000 } as never);
  expect(named("Snooze Login fix")).toBeUndefined();
  await click(named("Wake Login fix"));
  expect(snoozed.calls.filter(([member]) => member === "move")).toEqual([
    ["move", { threadId: "tthreadaaaaa", to: { _tag: "active" } }],
  ]);
  await gone?.();
  const settled = await row({ _tag: "settled", reason: "byHand", at: 1 } as never);
  expect(named("Settle Login fix")).toBeUndefined();
  await click(named("Un-settle Login fix"));
  expect(settled.calls.filter(([member]) => member === "unsettle")).toHaveLength(1);
  await gone?.();
  const working = await row({ _tag: "active" }, { working: true });
  const settle = named("Settle Login fix");
  expect(settle?.getAttribute("aria-disabled")).toBe("true");
  await click(settle);
  expect(working.calls.filter(([member]) => member === "settle")).toEqual([]);
});

test.each(["approval", "setup"])(
  "while its agent waits on %s, a row offers no Snooze and its menu greys it, as T3's",
  async (standing) => {
    await row({ _tag: "active" }, { standing });
    expect(named("Snooze Login fix")).toBeUndefined();
    expect(named("Settle Login fix")).toBeDefined();
    await click(named("More for Login fix"));
    const snooze = [...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].find(
      (each) => nameOf(each) === "Snooze",
    );
    expect(snooze?.getAttribute("aria-disabled")).toBe("true");
    expect(snooze?.textContent).toContain("Its agent waits on you: answer it first");
  },
);

test("a question can be snoozed, to answer later, as T3's", async () => {
  await row({ _tag: "active" }, { standing: "input" });
  expect(named("Snooze Login fix")).toBeDefined();
});

test("line 3 is T3's: the worktree's mark and its tooltip, then the branch; no worktree, no mark", async () => {
  const { element, set } = await row({ _tag: "active" });
  const line = () => element.querySelector(".code-trow-line3");
  expect(
    line()?.querySelector('[role="img"][aria-label="Worktree: harbor (code/login-fix)"]'),
  ).not.toBeNull();
  expect(line()?.textContent).toContain("code/login-fix");
  // Its worktree removed (settled), the branch shows alone.
  const removed = thread({ _tag: "active" });
  await set("threads", [
    {
      ...removed,
      repositories: removed.repositories.map((member) => ({
        ...member,
        worktree: { _tag: "removed", branch: "code/login-fix", base: "0".repeat(40) },
      })),
    },
  ]);
  expect(line()?.querySelector('[aria-label^="Worktree"]')).toBeNull();
  expect(line()?.textContent).toContain("code/login-fix");
});

test("a right click on a row opens its whole menu, in its order", async () => {
  const { element } = await row({ _tag: "active" });
  const link = element.querySelector('[role="button"][aria-label^="Login fix"]');
  await rightClick(link as Element);
  const groups = [...(menus()[0]?.querySelectorAll('[role="group"]') ?? [])].map(items);
  expect(groups).toEqual([
    ["New thread in harbor"],
    ["Pin thread", "Settle thread", "Snooze"],
    ["Rename thread", "Generate name", "Mark unread"],
    ["Copy", "Show repository"],
    ["Delete…"],
  ]);
});

test("Copy takes the branch's name or the pull request's link; New thread and Show repository go there", async () => {
  const written: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void written.push(text) },
  });
  const { element, went } = await row({ _tag: "active" });
  const more = () => named("More for Login fix");
  await click(more());
  await choose("Copy");
  expect(items(menus()[1])).toEqual(["Branch name", "Pull request link"]);
  await choose("Branch name");
  await click(more());
  await choose("Copy");
  await choose("Pull request link");
  expect(written).toEqual(["code/login-fix", "https://github.com/acme/harbor/pull/7"]);
  await click(more());
  await choose("New thread in harbor");
  await click(more());
  await choose("Show repository");
  expect(went).toEqual([
    ["start", { repository: "rharbor00001" }],
    ["repositories", { repository: "rharbor00001" }],
  ]);
  expect(element.isConnected).toBe(true);
});

test("with only its branch to copy, Copy is one row that names it", async () => {
  const written: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void written.push(text) },
  });
  await row({ _tag: "active" }, { noPullRequest: true });
  await click(named("More for Login fix"));
  const groups = [...(menus()[0]?.querySelectorAll('[role="group"]') ?? [])].map(items);
  expect(groups[3]).toEqual(["Copy branch name", "Show repository"]);
  await choose("Copy branch name");
  expect(written).toEqual(["code/login-fix"]);
});

test("Delete… on a working thread is greyed with why, as Settle is, and deletes nothing", async () => {
  const { calls } = await row({ _tag: "active" }, { working: true });
  await click(named("More for Login fix"));
  const remove = [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find(
    (each) => nameOf(each) === "Delete…",
  );
  expect(remove?.getAttribute("aria-disabled")).toBe("true");
  expect(remove?.textContent).toBe("Delete…Its agent is working: stop it first");
  await click(remove);
  expect(calls.filter(([member]) => member === "delete")).toEqual([]);
});

test("Mark unread on a resting thread sits beside its name and marks it", async () => {
  const { calls } = await row({ _tag: "active" }, { resting: true });
  await click(named("More for Login fix"));
  const groups = [...(menus()[0]?.querySelectorAll('[role="group"]') ?? [])].map(items);
  expect(groups[2]).toEqual(["Rename thread", "Generate name", "Mark unread"]);
  await choose("Mark unread");
  expect(calls.filter(([member]) => member === "markUnread")).toEqual([
    ["markUnread", { threadIds: ["tthreadaaaaa"] }],
  ]);
});

test("Mark unread is offered on a read thread whose agent this run hasn't opened", async () => {
  const { calls } = await row({ _tag: "active" });
  await click(named("More for Login fix"));
  await choose("Mark unread");
  expect(calls.filter(([member]) => member === "markUnread")).toEqual([
    ["markUnread", { threadIds: ["tthreadaaaaa"] }],
  ]);
});

test("Mark unread isn't offered where it would change nothing", async () => {
  const cases = [
    { working: true },
    { resting: true, done: true },
    { resting: true, current: true },
  ];
  for (const options of cases) {
    await row({ _tag: "active" }, options);
    await click(named("More for Login fix"));
    expect(items(menus()[0]), JSON.stringify(options)).not.toContain("Mark unread");
    await gone?.();
    gone = undefined;
  }
});

test("Snooze's Custom… asks for a day and time, refuses one that passed, and snoozes until it", async () => {
  const { calls, went } = await row({ _tag: "active" });
  await click(named("Snooze Login fix"));
  expect(items(menus()[0])).toContain("Custom…");
  await choose("Custom…");
  expect(went).toEqual([]);
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Snooze until"]');
  expect(field?.type).toBe("datetime-local");
  const enter = (value: string) =>
    act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      set?.call(field, value);
      field?.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const submit = () =>
    act(
      async () =>
        void field
          ?.closest("form")
          ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
  await enter("2001-01-01T09:00");
  await submit();
  expect(document.body.textContent).toContain("That snooze time has passed.");
  expect(calls.filter(([member]) => member === "move")).toEqual([]);
  await enter("2099-06-01T09:30");
  await submit();
  expect(calls.filter(([member]) => member === "move")).toEqual([
    [
      "move",
      {
        threadId: "tthreadaaaaa",
        to: { _tag: "snoozed", until: new Date(2099, 5, 1, 9, 30).getTime() },
      },
    ],
  ]);
  expect(document.querySelector('input[aria-label="Snooze until"]')).toBeNull();
});
