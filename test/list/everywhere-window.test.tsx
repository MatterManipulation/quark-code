// @vitest-environment jsdom
// The thread list across two computers that run Code at one source, as a
// window of the Mac's reads them: each computer's threads, whose IDs and
// agent keys are the same on both, are listed and acted on where they live.
import { type TestWindowPort, testPeers, testWindowPort } from "@matter/testing";
import { act, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { gitService } from "../../src/git/service.ts";
import { threadListService } from "../../src/list/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { ThreadList } from "../../ui/list/ThreadList.tsx";
import { DeletedHere } from "../../ui/thread/deleted-here.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const threadOf = (id: string, title: string, order: number, repository: string) =>
  ({
    id,
    agentKey: `key-${id}`,
    title,
    place: { _tag: "active" },
    order,
    repositories: [
      {
        id: `m${id.slice(1)}`,
        repositoryId: repository,
        folder: "f",
        worktree: { _tag: "planned" },
        setup: null,
      },
    ],
    held: null,
  }) as unknown as Thread;
// The same IDs on both computers, for different threads.
const A = "tthreadaaaaa";
const B = "tthreadbbbbb";
// A third ID, for a computer's second thread beside the two above.
const C = "tthreadccccc";
const working = {
  _tag: "open",
  engine: "codex",
  model: null,
  running: true,
  problem: null,
  standing: "working",
};

/** One computer's Code: its threads, its repositories' names, each agent as given. */
function computer(
  name: string,
  threads: readonly Thread[],
  agents: Record<string, unknown> = {},
  setup?: (run: TestWindowPort) => void,
) {
  const run = testWindowPort();
  run.set(threadsService.threads, threads);
  run.set(threadsService.agents, agents as never);
  run.set(threadsService.settingUp, {});
  run.set(threadListService.turns, {});
  run.set(repositoriesService.repositories, [
    { id: "rrepo0000001", title: `${name} repository` },
  ] as never);
  run.set(gitService.pullRequests, {});
  run.set(gitService.prStatuses, {});
  setup?.(run);
  return run;
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

/** What the open thread's page was asked: its own Delete, or to move on. */
const page = () => {
  const asked: string[] = [];
  return {
    asked,
    value: {
      busy: false,
      run: (also: readonly string[] = []) => void asked.push(`run ${also.join(",")}`),
      gone: () => void asked.push("gone"),
    },
  };
};

/** The Mac's window at thread A, with the Tower reached. */
async function listOn(
  mac: TestWindowPort,
  tower: TestWindowPort,
  deletedHere?: ReturnType<typeof page>["value"],
) {
  const computers = testPeers([
    { name: "mac", port: mac },
    { name: "tower", port: tower },
  ]);
  const went: [string, unknown][] = [];
  const win = computers.window(
    <Suspense>
      <DeletedHere.Provider value={deletedHere ?? null}>
        <ThreadList
          current={A as never}
          navigate={(view, params) => void went.push([view, params])}
        />
      </DeletedHere.Provider>
    </Suspense>,
    { at: { view: "thread", params: { id: A } } },
  );
  await act(async () => root.render(win.element));
  await act(async () => {});
  return { went, peers: computers, win };
}

/** The list's rows, each its title and first repository's name. */
const rows = () =>
  [...host.querySelectorAll("ul.code-thread-list li[data-thread-item]")].map(
    (row) =>
      `${row.querySelector(".code-trow-title")?.textContent} | ${row.querySelector(".code-trow-repository")?.textContent}`,
  );
/** The row titled `title`: what a press or a pick lands on. */
const rowOf = (title: string) =>
  [...host.querySelectorAll<HTMLElement>("[data-row]")].find(
    (row) => row.querySelector(".code-trow-title")?.textContent === title,
  );
/** Picks the row titled `title` with the others picked (⌘ and a click). */
const pick = (title: string) =>
  act(
    async () =>
      void rowOf(title)?.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true })),
  );
/** The foot's Undo. */
const undo = () => host.querySelector<HTMLButtonElement>(".code-undo-button") ?? undefined;
const button = (words: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => each.textContent === words || each.getAttribute("aria-label") === words,
  );
const press = (element: Element | undefined) => act(async () => (element as HTMLElement)?.click());
const menuItem = (words: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((each) =>
    each.textContent?.startsWith(words),
  );

test("each computer's threads are listed, each row reading its own computer, the window's own first; a status is its own computer's", async () => {
  const mac = computer("mac", [threadOf(A, "Mac plan", 1, "rrepo0000001")]);
  const tower = computer(
    "tower",
    [threadOf(A, "Tower plan", 1, "rrepo0000001"), threadOf(B, "Tower logs", 2, "rrepo0000001")],
    // The Tower's agent for A works; the Mac's, of the same key, doesn't.
    { [`key-${A}`]: working },
  );
  await listOn(mac, tower);
  // The Tower's A works, so it is in Working; the Mac's A, of the same key, isn't.
  expect(rows()).toEqual([
    "Mac plan | mac repository",
    "Tower logs | tower repository",
    "Tower plan | tower repository",
  ]);
  expect(host.querySelector('[data-shelf="working"]')?.textContent).toBe("Working1");
  expect(host.querySelector('[data-row][aria-current="page"]')?.textContent).toContain("Mac plan");
});

test("a row opens on its own computer: the window's own by its navigate, another's by the kit's", async () => {
  const { went, win } = await listOn(
    computer("mac", [threadOf(A, "Mac plan", 1, "rrepo0000001")]),
    computer("tower", [threadOf(B, "Tower logs", 1, "rrepo0000001")]),
  );
  await press(rowOf("Tower logs"));
  expect(win.navigationRequests).toEqual([
    { on: "tower", how: "navigate", view: "thread", params: { id: B } },
  ]);
  expect(went).toEqual([]);
  await press(rowOf("Mac plan"));
  expect(went).toEqual([["thread", { id: A }]]);
});

/** The icon of the computer `name` in `within`: its name is all it says. */
const markIn = (within: Element | null | undefined, name: string) =>
  within?.querySelector(`[role="img"][aria-label="${name}"]`) ?? null;

test("with several computers every row has its computer's icon, the window's own too, and names it to a screen reader alone", async () => {
  await listOn(
    computer("mac", [threadOf(A, "Mac plan", 1, "rrepo0000001")]),
    computer("tower", [threadOf(B, "Tower logs", 1, "rrepo0000001")]),
  );
  expect(rowOf("Tower logs")?.getAttribute("aria-label")).toBe(
    "Tower logs, tower repository, tower",
  );
  expect(rowOf("Mac plan")?.getAttribute("aria-label")).toBe("Mac plan, mac repository, mac");
  for (const [title, name] of [
    ["Mac plan", "mac"],
    ["Tower logs", "tower"],
  ] as const) {
    expect(markIn(rowOf(title), name)).not.toBeNull();
    // Its repository alone is written on the first line.
    expect(rowOf(title)?.querySelector(".code-trow-where")?.textContent).toBe(`${name} repository`);
  }
  expect(markIn(rowOf("Mac plan"), "tower")).toBeNull();
});

test("the icon is the kind of computer it is, beside the agent's where the row's last line is", async () => {
  const branched = (id: string, title: string, order: number) =>
    ({
      ...threadOf(id, title, order, "rrepo0000001"),
      repositories: [
        {
          id: `m${id.slice(1)}`,
          repositoryId: "rrepo0000001",
          folder: "f",
          worktree: { _tag: "present", branch: "code/logs", base: "main", port: 4100 },
          setup: null,
        },
      ],
    }) as unknown as Thread;
  const tower = computer(
    "tower",
    [branched(B, "Tower logs", 1), threadOf(C, "Tower plan", 2, "rrepo0000001")],
    {
      [`key-${B}`]: { ...working, running: false, standing: null },
      [`key-${C}`]: { ...working, running: false, standing: null },
    },
  );
  const computers = testPeers([
    {
      name: "mac",
      port: computer("mac", [threadOf(A, "Mac plan", 3, "rrepo0000001")]),
      icon: "laptop",
    },
    { name: "tower", port: tower, icon: "server" },
  ]);
  await act(async () =>
    root.render(
      computers.window(
        <Suspense>
          <ThreadList current={A as never} navigate={() => {}} />
        </Suspense>,
        { at: { view: "thread", params: { id: A } } },
      ).element,
    ),
  );
  await act(async () => {});
  const line = (title: string) =>
    markIn(rowOf(title), "tower")?.closest("[class*='code-trow-line']");
  expect(line("Tower logs")?.textContent).toContain("code/logs");
  expect(line("Tower plan")?.textContent).toContain("Tower plan");
  for (const title of ["Tower logs", "Tower plan"])
    expect(
      line(title)?.contains(
        rowOf(title)?.querySelector('[role="img"][aria-label^="Codex"]') ?? null,
      ),
    ).toBe(true);
  // A laptop's and a server's aren't the same glyph.
  expect(markIn(rowOf("Mac plan"), "mac")?.innerHTML).not.toBe(
    markIn(rowOf("Tower logs"), "tower")?.innerHTML,
  );
});

test("a snoozed row has its computer's icon in place of its name", async () => {
  await listOn(
    computer("mac", [threadOf(A, "Mac plan", 1, "rrepo0000001")]),
    computer("tower", [
      {
        ...threadOf(B, "Tower later", 1, "rrepo0000001"),
        place: { _tag: "snoozed", until: Date.now() + 3_600_000, at: 1 },
      } as Thread,
    ]),
  );
  await press(host.querySelector('[data-shelf="snoozed"]') ?? button("Snoozed1"));
  const row = rowOf("Tower later");
  expect(markIn(row, "tower")).not.toBeNull();
  expect(row?.textContent?.replace("Tower later", "")).not.toContain("tower");
});

test("with one computer a row says nothing of where it lives", async () => {
  await act(async () =>
    root.render(
      testPeers([
        { name: "mac", port: computer("mac", [threadOf(A, "Mac plan", 1, "rrepo0000001")]) },
      ]).window(
        <Suspense>
          <ThreadList current={A as never} navigate={() => {}} />
        </Suspense>,
        { at: { view: "thread", params: { id: A } } },
      ).element,
    ),
  );
  await act(async () => {});
  expect(rowOf("Mac plan")?.getAttribute("aria-label")).toBe("Mac plan, mac repository");
  expect(markIn(rowOf("Mac plan"), "mac")).toBeNull();
});

test("a computer still reading never says there are no threads; one that failed says why", async () => {
  const tower = testWindowPort();
  await listOn(computer("mac", []), tower);
  expect(host.textContent).not.toContain("No threads yet");
  await act(async () =>
    tower.lose(threadsService.threads, {
      code: "STORE_FAILED",
      message: "Code couldn't read its records.",
    }),
  );
  expect(host.querySelector(".code-threads-none")?.textContent).toBe(
    "tower's threads couldn't be read: Code couldn't read its records.",
  );
});

test("Pinned and active rows of both computers are one order, by each thread's position", async () => {
  const mac = computer("mac", [
    threadOf(A, "Mac plan", -30, "rrepo0000001"),
    threadOf(C, "Mac notes", 3, "rrepo0000001"),
  ]);
  const tower = computer("tower", [
    threadOf(B, "Tower logs", -20, "rrepo0000001"),
    { ...threadOf(C, "Tower pin", 9, "rrepo0000001"), place: { _tag: "pinned" } } as Thread,
    threadOf(A, "Tower fix", 40, "rrepo0000001"),
  ]);
  await listOn(mac, tower);
  expect(rows().map((row) => row.split(" | ")[0])).toEqual([
    "Tower pin",
    "Mac plan",
    "Tower logs",
    "Mac notes",
    "Tower fix",
  ]);
});

test("a new thread on either computer, its position from the clock, is first", async () => {
  const mac = computer("mac", [
    threadOf(A, "Mac plan", -3, "rrepo0000001"),
    threadOf(C, "Mac notes", -2, "rrepo0000001"),
  ]);
  const tower = computer("tower", [
    threadOf(B, "Tower new", -1_764_000_000_000, "rrepo0000001"),
    threadOf(A, "Tower old", 0, "rrepo0000001"),
  ]);
  await listOn(mac, tower);
  expect(rows()[0]).toBe("Tower new | tower repository");
});

test("Move up between two rows of the other computer sends that place to the thread's own, and it stays there once read again", async () => {
  const mac = computer("mac", [
    threadOf(A, "Mac plan", -30, "rrepo0000001"),
    threadOf(C, "Mac notes", -20, "rrepo0000001"),
  ]);
  const tower = computer("tower", [threadOf(B, "Tower logs", -10, "rrepo0000001")]);
  const { win } = await listOn(mac, tower);
  await press(button("More for Tower logs"));
  await press(menuItem("Move up"));
  expect(tower.calls).toEqual([
    {
      service: "thread-list",
      member: "place",
      input: { threadId: B, to: "active", position: -25 },
    },
  ]);
  expect(mac.callsOf(threadListService.place)).toEqual([]);
  // Its computer read again, as it stored it.
  await act(async () =>
    tower.set(threadsService.threads, [threadOf(B, "Tower logs", -25, "rrepo0000001")]),
  );
  expect(rows().map((row) => row.split(" | ")[0])).toEqual(["Mac plan", "Tower logs", "Mac notes"]);
  expect(win.navigationRequests).toEqual([]);
});

/** Lays the list's rows out 40 px tall, its folded labels taking none, as
 * a page would, for a drag. */
const laidOut = () => {
  let top = 0;
  for (const child of host.querySelector("ul.code-thread-list")?.children ?? []) {
    const height = child instanceof HTMLElement && child.dataset.threadItem ? 40 : 0;
    Object.defineProperty(child, "offsetTop", { configurable: true, value: top });
    Object.defineProperty(child, "offsetHeight", { configurable: true, value: height });
    top += height;
  }
};
/** Presses the row titled `title` at `from` and moves the pointer to `to`. */
const drag = (title: string, from: number, to: number) =>
  act(async () => {
    const pointer = { pointerId: 7, isPrimary: true, button: 0, bubbles: true, cancelable: true };
    rowOf(title)?.dispatchEvent(
      new PointerEvent("pointerdown", { ...pointer, clientY: from, buttons: 1 }),
    );
    document.dispatchEvent(
      new PointerEvent("pointermove", { ...pointer, clientY: to, buttons: 1 }),
    );
  });
/** Lets go there, and the click a page sends after it, which a drag swallows. */
const drop = (to: number) =>
  act(async () => {
    document.dispatchEvent(
      new PointerEvent("pointerup", { pointerId: 7, isPrimary: true, bubbles: true, clientY: to }),
    );
    document.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });

test("a drop between two rows of the other computer sends that place to the thread's own", async () => {
  const mac = computer("mac", [
    threadOf(A, "Mac plan", -30, "rrepo0000001"),
    threadOf(C, "Mac notes", -20, "rrepo0000001"),
  ]);
  const tower = computer("tower", [threadOf(B, "Tower logs", -10, "rrepo0000001")]);
  await listOn(mac, tower);
  laidOut();
  // Up past the middle of the second row, the rows as a drag lays them out.
  await drag("Tower logs", 100, 30);
  expect(host.querySelector("[data-lifted]")?.textContent).toContain("Tower logs");
  await drop(30);
  expect(tower.calls).toEqual([
    {
      service: "thread-list",
      member: "place",
      input: { threadId: B, to: "active", position: -25 },
    },
  ]);
  expect(mac.callsOf(threadListService.place)).toEqual([]);
});

test("with the window's own computer away its rows keep their places, and none of them drags", async () => {
  const mac = computer("mac", [
    threadOf(A, "Mac plan", -30, "rrepo0000001"),
    threadOf(C, "Mac notes", -10, "rrepo0000001"),
  ]);
  const tower = computer("tower", [threadOf(B, "Tower logs", -20, "rrepo0000001")]);
  const { peers } = await listOn(mac, tower);
  await act(async () => void peers.away("mac"));
  expect(rows().map((row) => row.split(" | ")[0])).toEqual(["Mac plan", "Tower logs", "Mac notes"]);
  laidOut();
  await drag("Mac plan", 20, 100);
  expect(host.querySelector("[data-lifted]")).toBeNull();
  await drop(100);
  expect(mac.callsOf(threadListService.place)).toEqual([]);
  // The other computer's rows still drag.
  await drag("Tower logs", 60, 10);
  expect(host.querySelector("[data-lifted]")?.textContent).toContain("Tower logs");
  await drop(10);
});

test("a mixed Delete asks each computer once for its own, and says what each answered", async () => {
  const mac = computer("mac", [
    threadOf(A, "Mac plan", 1, "rrepo0000001"),
    threadOf(B, "Mac notes", 2, "rrepo0000001"),
  ]);
  const tower = computer("tower", [threadOf(A, "Tower plan", 1, "rrepo0000001")], {}, (run) =>
    run.fail(threadListService.delete, { code: "STORE_FAILED", message: "The disk is full." }),
  );
  await listOn(mac, tower);
  // Picks the Mac's notes and the Tower's plan.
  await pick("Mac notes");
  await pick("Tower plan");
  await press(button("More for Tower plan"));
  await press(menuItem("Delete (2)"));
  await act(async () => {});
  expect(mac.callsOf(threadListService.delete)).toEqual([{ threadIds: [B] }]);
  expect(tower.callsOf(threadListService.delete)).toEqual([{ threadIds: [A] }]);
  expect(host.querySelector(".code-threads-problem")?.textContent).toContain(
    "Done on mac. Couldn't delete on tower: The disk is full.",
  );
});

test("a search runs on each computer and opens each hit on its own", async () => {
  const answering = (title: string) => (run: TestWindowPort) =>
    run.on(
      threadListService.search,
      () => [{ threadId: A, title, place: "active", matched: "title", said: null }] as never,
    );
  const mac = computer(
    "mac",
    [threadOf(A, "Mac plan", 1, "rrepo0000001")],
    {},
    answering("Mac plan"),
  );
  const tower = computer(
    "tower",
    [threadOf(A, "Tower plan", 1, "rrepo0000001")],
    {},
    answering("Tower plan"),
  );
  const { win } = await listOn(mac, tower);
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Search threads"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "plan");
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {});
  const hits = [...host.querySelectorAll('ul[aria-label="Found threads"] .code-search-row')];
  expect(
    hits.map((each) => each.querySelector(".code-search-title")?.getAttribute("title")),
  ).toEqual(["Mac plan · mac", "Tower plan · tower"]);
  expect([markIn(hits[0], "mac"), markIn(hits[1], "tower")]).not.toContain(null);
  expect(hits.map((each) => each.querySelector(".code-search-line")?.textContent)).toEqual([
    expect.stringMatching(/^Mac plan(?!.*mac)/),
    expect.stringMatching(/^Tower plan(?!.*tower)/),
  ]);
  await press(hits[1]);
  expect(win.navigationRequests.at(-1)).toEqual({
    on: "tower",
    how: "navigate",
    view: "thread",
    params: { id: A },
  });
});

test("hits by title are in the list's one order across computers", async () => {
  const answering = (title: string) => (run: TestWindowPort) =>
    run.on(
      threadListService.search,
      () => [{ threadId: A, title, place: "active", matched: "title", said: null }] as never,
    );
  await listOn(
    computer("mac", [threadOf(A, "Mac plan", 5, "rrepo0000001")], {}, answering("Mac plan")),
    computer("tower", [threadOf(A, "Tower plan", -5, "rrepo0000001")], {}, answering("Tower plan")),
  );
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Search threads"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "plan");
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {});
  expect(
    [...host.querySelectorAll('ul[aria-label="Found threads"] .code-search-title')].map((each) =>
      each.getAttribute("title"),
    ),
  ).toEqual(["Tower plan · tower", "Mac plan · mac"]);
});

test("settling the open thread passes over an away computer's rows, to a new thread where only those are left", async () => {
  const rowsOf = (mac: readonly Thread[]) =>
    listOn(
      computer("mac", mac),
      computer("tower", [threadOf(B, "Tower logs", -20, "rrepo0000001")]),
    );
  const open = threadOf(A, "Mac plan", -30, "rrepo0000001");
  const between = await rowsOf([open, threadOf(C, "Mac notes", -10, "rrepo0000001")]);
  await act(async () => void between.peers.away("tower"));
  await press(button("Settle Mac plan"));
  await act(async () => {});
  expect(between.went).toEqual([["thread", { id: C }]]);
  const alone = await rowsOf([open]);
  await act(async () => void alone.peers.away("tower"));
  await press(button("Settle Mac plan"));
  await act(async () => {});
  expect(alone.went).toEqual([["start", { repository: "rrepo0000001" }]]);
  expect([...between.win.navigationRequests, ...alone.win.navigationRequests]).toEqual([]);
});

test("settling the open thread goes on to the next row drawn, on the other computer when it is there", async () => {
  const { went, win } = await listOn(
    computer("mac", [
      threadOf(A, "Mac plan", -30, "rrepo0000001"),
      threadOf(C, "Mac notes", -10, "rrepo0000001"),
    ]),
    computer("tower", [threadOf(B, "Tower logs", -20, "rrepo0000001")]),
  );
  await press(button("Settle Mac plan"));
  await act(async () => {});
  expect(went).toEqual([]);
  expect(win.navigationRequests.at(-1)).toEqual({
    on: "tower",
    how: "navigate",
    view: "thread",
    params: { id: B },
  });
});

test("a Delete over two computers with the open thread among them moves the page on only once every computer has answered", async () => {
  const mac = computer("mac", [threadOf(A, "Mac plan", 1, "rrepo0000001")]);
  const tower = computer("tower", [threadOf(B, "Tower logs", 1, "rrepo0000001")]);
  const release = tower.hold(threadListService.delete);
  const asked = page();
  await listOn(mac, tower, asked.value);
  for (const title of ["Mac plan", "Tower logs"]) await pick(title);
  await press(button("More for Tower logs"));
  await press(menuItem("Delete (2)"));
  await act(async () => {});
  // The Tower's card still waits; the Mac, whose open thread takes the page
  // away as it goes, is asked last: nothing yet, and the page stays.
  expect(mac.callsOf(threadListService.delete)).toEqual([]);
  expect(asked.asked).toEqual([]);
  await act(async () => release());
  await act(async () => {});
  expect(mac.callsOf(threadListService.delete)).toEqual([{ threadIds: [A] }]);
  expect(asked.asked).toEqual(["gone"]);
});

test("when one computer fails such a Delete, the page stays and the list says what each answered", async () => {
  const mac = computer("mac", [threadOf(A, "Mac plan", 1, "rrepo0000001")]);
  const tower = computer("tower", [threadOf(B, "Tower logs", 1, "rrepo0000001")], {}, (run) =>
    run.fail(threadListService.delete, { code: "STORE_FAILED", message: "The disk is full." }),
  );
  const asked = page();
  await listOn(mac, tower, asked.value);
  for (const title of ["Mac plan", "Tower logs"]) await pick(title);
  await press(button("More for Tower logs"));
  await press(menuItem("Delete (2)"));
  await act(async () => {});
  expect(asked.asked).toEqual([]);
  expect(host.querySelector(".code-threads-problem")?.textContent).toContain(
    "Couldn't delete on tower: The disk is full. Done on mac.",
  );
});

test("the window's own computer failing to read its threads is said in the list; nothing of the list throws it", async () => {
  const mac = testWindowPort();
  mac.set(threadsService.agents, {});
  mac.set(threadsService.settingUp, {});
  mac.set(threadListService.turns, {});
  mac.lose(threadsService.threads, {
    code: "STORE_FAILED",
    message: "Code couldn't read its records.",
  });
  await listOn(mac, computer("tower", [threadOf(B, "Tower logs", 1, "rrepo0000001")]));
  expect(host.querySelector(".code-threads-none")?.textContent).toBe(
    "mac's threads couldn't be read: Code couldn't read its records.",
  );
  expect(rows()).toEqual(["Tower logs | tower repository"]);
});

test("a Settle over two computers has one Undo, which brings each back on its own computer", async () => {
  const settled = (thread: Thread) => ({
    ...thread,
    place: { _tag: "settled", at: Date.now(), reason: "byHand" },
  });
  const notes = threadOf(B, "Mac notes", 2, "rrepo0000001");
  const plan = threadOf(A, "Tower plan", 1, "rrepo0000001");
  const settling = (thread: Thread, rest: Thread[]) => (run: TestWindowPort) =>
    run.on(threadListService.settle, () => {
      // Its Code settles it, and every window hears its list again.
      run.set(threadsService.threads, [...rest, settled(thread)] as never);
    });
  const mac = computer(
    "mac",
    [threadOf(A, "Mac plan", 1, "rrepo0000001"), notes],
    {},
    settling(notes, [threadOf(A, "Mac plan", 1, "rrepo0000001")]),
  );
  const tower = computer("tower", [plan], {}, settling(plan, []));
  await listOn(mac, tower);
  for (const title of ["Mac notes", "Tower plan"]) await pick(title);
  await press(button("More for Tower plan"));
  await press(menuItem("Settle (2)"));
  await act(async () => {});
  expect(host.querySelector(".code-undo")?.textContent).toBe("UndoSettled 2,");
  await press(undo());
  await act(async () => {});
  expect(mac.callsOf(threadListService.unsettle)).toEqual([{ threadId: B }]);
  expect(tower.callsOf(threadListService.unsettle)).toEqual([{ threadId: A }]);
});

test("hits of one computer don't hide that another is still searching", async () => {
  const mac = computer("mac", [threadOf(A, "Mac plan", 1, "rrepo0000001")], {}, (run) =>
    run.on(
      threadListService.search,
      () =>
        [
          { threadId: A, title: "Mac plan", place: "active", matched: "title", said: null },
        ] as never,
    ),
  );
  const tower = computer("tower", [threadOf(B, "Tower logs", 1, "rrepo0000001")]);
  tower.hold(threadListService.search);
  await listOn(mac, tower);
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Search threads"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "plan");
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {});
  expect(host.querySelector('ul[aria-label="Found threads"]')?.textContent).toContain("Mac plan");
  expect(host.querySelector(".code-threads-none")?.textContent).toBe("Searching tower…");
});

test("with the window's own computer away, the one computer left is another's: its rows and search hits say where they live", async () => {
  const computers = testPeers([
    { name: "mac", port: computer("mac", []), reached: false },
    {
      name: "tower",
      port: computer("tower", [threadOf(B, "Tower plan", 1, "rrepo0000001")], {}, (run) =>
        run.on(
          threadListService.search,
          () =>
            [
              { threadId: B, title: "Tower plan", place: "active", matched: "title", said: null },
            ] as never,
        ),
      ),
    },
  ]);
  await act(async () =>
    root.render(
      computers.window(
        <Suspense>
          <ThreadList current={A as never} navigate={() => {}} />
        </Suspense>,
        { at: { view: "thread", params: { id: A } } },
      ).element,
    ),
  );
  await act(async () => {});
  expect(
    [...host.querySelectorAll("ul.code-thread-list [data-row]")].map(
      (row) => markIn(row, "tower") !== null,
    ),
  ).toEqual([true]);
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Search threads"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "plan");
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {});
  expect(
    [...host.querySelectorAll('ul[aria-label="Found threads"] .code-search-title')].map((each) =>
      each.getAttribute("title"),
    ),
  ).toEqual(["Tower plan · tower"]);
});

test("with the window's own computer away, its rows stay and an act on one says it wasn't sent", async () => {
  const away = { code: "COMPUTER_AWAY", message: "mac is away, so nothing was sent." };
  const mac = computer("mac", [threadOf(A, "Mac plan", 1, "rrepo0000001")], {}, (run) =>
    run.fail(threadListService.settle, away),
  );
  await listOn(mac, computer("tower", [threadOf(B, "Tower logs", 1, "rrepo0000001")]));
  expect(rows()).toEqual(["Mac plan | mac repository", "Tower logs | tower repository"]);
  expect(host.textContent).not.toContain("No threads yet");
  await press(button("Settle Mac plan"));
  expect(mac.calls.map(({ member }) => member)).toContain("settle");
  expect(host.textContent).toContain("mac is away, so nothing was sent.");
  expect(rows()).toContain("Mac plan | mac repository");
});

test("another computer away keeps its rows where they were, quiet, and they come back as they are then", async () => {
  const tower = computer("tower", [threadOf(B, "Tower logs", -20, "rrepo0000001")]);
  const { peers } = await listOn(
    computer("mac", [
      threadOf(A, "Mac plan", -30, "rrepo0000001"),
      threadOf(C, "Mac notes", -10, "rrepo0000001"),
    ]),
    tower,
  );
  const order = () => rows().map((row) => row.split(" | ")[0]);
  expect(rowOf("Tower logs")?.hasAttribute("data-away")).toBe(false);
  const back = await act(async () => peers.away("tower"));
  expect(order()).toEqual(["Mac plan", "Tower logs", "Mac notes"]);
  expect(rowOf("Tower logs")?.hasAttribute("data-away")).toBe(true);
  expect(rowOf("Mac plan")?.hasAttribute("data-away")).toBe(false);
  expect(host.textContent).not.toContain("No threads yet");
  await act(async () => {
    tower.set(threadsService.threads, [threadOf(B, "Tower logs", 5, "rrepo0000001")]);
    back();
  });
  expect(order()).toEqual(["Mac plan", "Mac notes", "Tower logs"]);
  expect(rowOf("Tower logs")?.hasAttribute("data-away")).toBe(false);
});

/** Every act a row offers where it is drawn: its buttons, by what they say. */
const offered = (title: string) =>
  [...(rowOf(title)?.closest("li")?.querySelectorAll("button") ?? [])].map(
    (each) => each.getAttribute("aria-label") ?? each.textContent,
  );

test("an away row offers no menu, no quick control, no unpin and no rename, and still opens", async () => {
  const { peers, win } = await listOn(
    computer("mac", [threadOf(A, "Mac plan", 1, "rrepo0000001")]),
    computer("tower", [
      threadOf(B, "Tower logs", 2, "rrepo0000001"),
      { ...threadOf(C, "Tower pin", 3, "rrepo0000001"), place: { _tag: "pinned" } } as Thread,
      {
        ...threadOf(A, "Tower woke", 4, "rrepo0000001"),
        place: { _tag: "snoozed", until: 1, at: 0 },
      } as Thread,
    ]),
  );
  expect(offered("Tower logs")).toEqual([
    "Snooze Tower logs",
    "Settle Tower logs",
    "More for Tower logs",
  ]);
  expect(offered("Tower pin")).toContain("Unpin Tower pin");
  expect(offered("Tower woke")).toContain("Dismiss Woke notification on Tower woke");
  // Its menu open as its computer goes away closes.
  await press(button("More for Tower logs"));
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  await act(async () => void peers.away("tower"));
  expect(document.querySelector('[role="menu"]')).toBeNull();
  for (const title of ["Tower logs", "Tower pin", "Tower woke"]) expect(offered(title)).toEqual([]);
  // What it said it still says.
  expect(rowOf("Tower woke")?.textContent).toContain("Woke");
  const on = (event: Event) => act(async () => void rowOf("Tower logs")?.dispatchEvent(event));
  await on(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await on(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }));
  expect(document.querySelector('[role="menu"]')).toBeNull();
  await on(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
  await on(new MouseEvent("dblclick", { bubbles: true }));
  expect(host.querySelector('input[aria-label^="Title of"]')).toBeNull();
  // The other computer's rows keep theirs.
  expect(offered("Mac plan")).toContain("Settle Mac plan");
  await press(rowOf("Tower logs"));
  expect(win.navigationRequests.at(-1)).toEqual({
    on: "tower",
    how: "navigate",
    view: "thread",
    params: { id: B },
  });
});

/** Presses the row titled `title` with `keys` held. */
const pressWith = (title: string, keys: MouseEventInit) =>
  act(
    async () =>
      void rowOf(title)?.dispatchEvent(new MouseEvent("click", { bubbles: true, ...keys })),
  );

test("an away row is never picked with others: not by itself, not in a range, not one picked before", async () => {
  const { peers } = await listOn(
    computer("mac", [
      threadOf(A, "Mac plan", -30, "rrepo0000001"),
      threadOf(C, "Mac notes", -10, "rrepo0000001"),
    ]),
    computer("tower", [threadOf(B, "Tower logs", -20, "rrepo0000001")]),
  );
  const pickedNow = () =>
    [...host.querySelectorAll("[data-row][data-picked]")].map(
      (row) => row.querySelector(".code-trow-title")?.textContent,
    );
  await pick("Tower logs");
  await pick("Mac notes");
  expect(pickedNow()).toEqual(["Tower logs", "Mac notes"]);
  const back = await act(async () => peers.away("tower"));
  expect(pickedNow()).toEqual(["Mac notes"]);
  await pick("Tower logs");
  await pressWith("Tower logs", { shiftKey: true });
  expect(pickedNow()).toEqual(["Mac notes"]);
  await act(async () => back());
  await pressWith("Mac plan", {});
  await act(async () => void peers.away("tower"));
  await pressWith("Mac notes", { shiftKey: true });
  expect(pickedNow()).toEqual(["Mac plan", "Mac notes"]);
});

test("a sweep over an away row leaves it out", async () => {
  const mac = computer("mac", [
    threadOf(A, "Mac plan", -30, "rrepo0000001"),
    threadOf(C, "Mac notes", -10, "rrepo0000001"),
  ]);
  const tower = computer("tower", [threadOf(B, "Tower logs", -20, "rrepo0000001")]);
  const { peers } = await listOn(mac, tower);
  await act(async () => void peers.away("tower"));
  const pointer = { pointerId: 7, isPrimary: true, button: 0, bubbles: true, cancelable: true };
  await act(async () => {
    button("Settle Mac plan")?.dispatchEvent(
      new PointerEvent("pointerdown", { ...pointer, clientY: 10, buttons: 1 }),
    );
    // With no layout every row lies at the pointer: it reaches the last.
    document.dispatchEvent(
      new PointerEvent("pointermove", { ...pointer, clientY: 60, buttons: 1 }),
    );
  });
  await drop(60);
  expect(mac.calls.filter(({ member }) => member === "settle").map(({ input }) => input)).toEqual([
    { threadId: A },
    { threadId: C },
  ]);
  expect(tower.calls.filter(({ member }) => member === "settle")).toEqual([]);
});

test("a computer away isn't searched: no hit, no call and no word of it searching", async () => {
  const answering = (title: string) => (run: TestWindowPort) =>
    run.on(
      threadListService.search,
      () => [{ threadId: A, title, place: "active", matched: "title", said: null }] as never,
    );
  const mac = computer(
    "mac",
    [threadOf(A, "Mac plan", 1, "rrepo0000001")],
    {},
    answering("Mac plan"),
  );
  const tower = computer(
    "tower",
    [threadOf(A, "Tower plan", 2, "rrepo0000001")],
    {},
    answering("Tower plan"),
  );
  const { peers } = await listOn(mac, tower);
  await act(async () => void peers.away("tower"));
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Search threads"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "plan");
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {});
  expect(
    [...host.querySelectorAll('ul[aria-label="Found threads"] .code-search-title')].map((each) =>
      each.getAttribute("title"),
    ),
  ).toEqual(["Mac plan · mac"]);
  expect(tower.callsOf(threadListService.search)).toEqual([]);
  expect(host.textContent).not.toContain("Searching");
});

test("while another computer that may hold threads is away, a search that found nothing says nothing of it", async () => {
  const mac = computer("mac", [threadOf(A, "Mac plan", 1, "rrepo0000001")], {}, (run) =>
    run.on(threadListService.search, () => []),
  );
  const { peers } = await listOn(
    mac,
    computer("tower", [threadOf(B, "Tower logs", 1, "rrepo0000001")]),
  );
  await act(async () => void peers.away("tower"));
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Search threads"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "logs");
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {});
  expect(mac.calls.map(({ member }) => member)).toContain("search");
  expect(host.textContent).not.toContain("No threads found");
});

test("with no computer's run bound the list says nothing of having no threads", async () => {
  const computers = testPeers([{ name: "mac", port: computer("mac", []), reached: false }]);
  await act(async () =>
    root.render(
      computers.window(
        <Suspense>
          <ThreadList current={undefined} navigate={() => {}} />
        </Suspense>,
      ).element,
    ),
  );
  await act(async () => {});
  expect(host.textContent).not.toContain("No threads yet");
});

test("with one computer, Mark unread over several picked threads is the one quiet call it was", async () => {
  const mac = computer("mac", [
    threadOf(A, "Mac plan", 1, "rrepo0000001"),
    threadOf(B, "Mac notes", 2, "rrepo0000001"),
    threadOf("tthreadccccc", "Mac tests", 3, "rrepo0000001"),
  ]);
  mac.hold(threadListService.markUnread);
  await act(async () =>
    root.render(
      testPeers([{ name: "mac", port: mac }]).window(
        <Suspense>
          <ThreadList current={A as never} navigate={() => {}} />
        </Suspense>,
        { at: { view: "thread", params: { id: A } } },
      ).element,
    ),
  );
  await act(async () => {});
  for (const title of ["Mac notes", "Mac tests"]) await pick(title);
  await press(button("More for Mac notes"));
  await press(menuItem("Mark unread (2)"));
  expect(mac.callsOf(threadListService.markUnread)).toEqual([{ threadIds: [B, "tthreadccccc"] }]);
  // Nothing to wait for: the foot says no act under way.
  expect(host.querySelector(".code-undo")).toBeNull();
});

test("a Move's Undo asks the computer as it is then: one no longer reached is said, and nothing goes", async () => {
  const mac = computer("mac", [threadOf(A, "Mac plan", 1, "rrepo0000001")]);
  const tower = computer("tower", [
    threadOf(A, "Tower plan", 1, "rrepo0000001"),
    threadOf(B, "Tower logs", 2, "rrepo0000001"),
  ]);
  const draw = (reached: boolean) =>
    act(async () =>
      root.render(
        testPeers([
          { name: "mac", port: mac },
          { name: "tower", port: tower, reached },
        ]).window(
          <Suspense>
            <ThreadList current={A as never} navigate={() => {}} />
          </Suspense>,
          { at: { view: "thread", params: { id: A } } },
        ).element,
      ),
    );
  await draw(true);
  await act(async () => {});
  await press(button("More for Tower plan"));
  await press(menuItem("Move down"));
  await act(async () => {});
  const placed = () => tower.callsOf(threadListService.place);
  expect(placed()).toHaveLength(1);
  // The Tower goes away, its Move's Undo still offered.
  await draw(false);
  await act(async () => {});
  await press(undo());
  await act(async () => {});
  expect(placed()).toHaveLength(1);
  expect(host.querySelector(".code-threads-problem")?.textContent).toContain(
    "tower isn't reached now.",
  );
});

/** The hover card of the row titled `title`, once its 150 ms have passed. */
async function cardOf(title: string) {
  vi.useFakeTimers();
  try {
    await act(
      async () =>
        void rowOf(title)?.dispatchEvent(
          new PointerEvent("pointerover", { pointerType: "mouse", bubbles: true }),
        ),
    );
    await act(async () => void vi.advanceTimersByTime(150));
    const lines = [...host.querySelectorAll(".code-hover-card .code-hover-line")].map(
      (line) =>
        `${line.querySelector('.code-hover-icon [role="img"]') ? "icon " : ""}${line.querySelector(".code-hover-text")?.textContent}`,
    );
    await act(
      async () =>
        void rowOf(title)?.dispatchEvent(
          new PointerEvent("pointerout", { pointerType: "mouse", bubbles: true }),
        ),
    );
    return lines;
  } finally {
    vi.useRealTimers();
  }
}

test("with several computers the hover card names each row's computer after its repository, the window's own too, and one away as the kit says it", async () => {
  const { peers } = await listOn(
    computer("mac", [threadOf(A, "Mac plan", 1, "rrepo0000001")]),
    computer("tower", [threadOf(B, "Tower logs", 1, "rrepo0000001")]),
  );
  expect(await cardOf("Tower logs")).toEqual(["tower repository", "icon tower"]);
  expect(await cardOf("Mac plan")).toEqual(["mac repository", "icon mac"]);
  await act(async () => void peers.away("mac"));
  expect(await cardOf("Mac plan")).toEqual(["mac repository", "icon Can't reach mac now."]);
});

test("with one computer the hover card names no computer", async () => {
  await act(async () =>
    root.render(
      testPeers([
        { name: "mac", port: computer("mac", [threadOf(A, "Mac plan", 1, "rrepo0000001")]) },
      ]).window(
        <Suspense>
          <ThreadList current={A as never} navigate={() => {}} />
        </Suspense>,
        { at: { view: "thread", params: { id: A } } },
      ).element,
    ),
  );
  await act(async () => {});
  expect(await cardOf("Mac plan")).toEqual(["mac repository"]);
});
