// @vitest-environment jsdom
// A thread's page body and panel are its thread's: showing another thread
// draws them anew, so nothing in them holds the thread before's state or a
// call still running for it, while the sidebar stays. Opening A doesn't keep B from opening, and the history and
// Since your review never show A's points under B. The page's other parts
// are stand-ins here; each has tests of its own.
import {
  type TestWindowRequest,
  testClient,
  testFailure,
  testPeers,
  testWindowPort,
} from "@matter/testing";
import { ConfirmModal } from "@matter/ui";
import { act, type ReactNode, Suspense, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { threadListService } from "../../src/list/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { onAllMethods, PAGE_STATES, setLive } from "./window-testing.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

vi.mock("../../ui/Frame.tsx", async () => {
  const { ThreadList } = await import("../../ui/list/ThreadList.tsx");
  return {
    Framed: ({ children }: { children: ReactNode }) => children,
    Frame: ({
      children,
      review,
      at,
      navigate,
    }: {
      children: ReactNode;
      review?: ReactNode;
      at?: { thread?: Thread };
      navigate: Parameters<typeof ThreadList>[0]["navigate"];
    }) => (
      <div>
        <ThreadList current={at?.thread?.id} opened={at?.thread} navigate={navigate} />
        <aside>{review}</aside>
        {children}
      </div>
    ),
  };
});
vi.mock("../../ui/details/ThreadDetails.tsx", () => ({ ThreadDetails: () => null }));
vi.mock("../../ui/git/GitButton.tsx", () => ({ GitButton: () => null }));
vi.mock("../../ui/thread/Scripts.tsx", () => ({
  Scripts: () => null,
  useScriptRunsArrived: () => {},
}));
vi.mock("../../ui/around/OpenIn.tsx", () => ({ OpenIn: () => null }));
vi.mock("../../ui/thread/SetupPanel.tsx", () => ({ SetupPanel: () => null }));
vi.mock("../../ui/thread/Chat.tsx", () => ({ Chat: () => null }));
vi.mock("../../ui/thread/TerminalDrawer.tsx", () => ({
  TerminalDrawer: () => null,
}));
vi.mock("../../ui/thread/panel-tabs.ts", () => ({ panelLabel: () => "Changes" }));
vi.mock("../../ui/thread/RightPanel.tsx", async () => {
  const { History } = await import("../../ui/review/History.tsx");
  const { useHoldChanges } = await import("../../ui/thread/hold-changes.tsx");
  const docs = {
    quark: { id: "browser", installation: "i1", title: "Browser" },
    kind: "tab",
    id: "docs",
    title: "Docs",
  };
  const Hold = () => {
    const changes = useHoldChanges();
    return (
      <button type="button" onClick={() => changes.hold(docs)}>
        Hold Docs
      </button>
    );
  };
  const { SinceReview } = await import("../../ui/review/SinceReview.tsx");
  const view = {
    layout: "stacked",
    wrap: true,
    whitespace: "show",
    hideTests: false,
    colors: "red-green",
  } as never;
  return {
    RightPanel: ({
      thread,
      tab,
      pick,
      forward,
    }: {
      thread: Thread;
      tab?: string;
      pick: (tab: string) => void;
      forward: (tab: string) => void;
    }) => (
      <>
        <output aria-label="Panel shown">{tab}</output>
        <button type="button" onClick={() => forward("held:new")}>
          Comes forward
        </button>
        <button type="button" onClick={() => pick("changes")}>
          Pick Changes
        </button>
        <button type="button" onClick={() => pick("held:kept")}>
          Pick held
        </button>
        <Hold />
        <History thread={thread} />
        <SinceReview thread={thread} view={view} />
      </>
    ),
  };
});

const threadOf = (id: string, title: string) =>
  ({
    id,
    agentKey: `key-${id}`,
    title,
    repositories: [],
    place: { _tag: "active" },
    order: 1,
    activeAt: 0,
    held: null,
  }) as unknown as Thread;
const A = threadOf("tthreadaaaaa", "A");
const B = threadOf("tthreadbbbbb", "B");
/** A thread working in two repositories. */
const C = {
  ...threadOf("tthreadddddd", "D"),
  repositories: [
    { id: "mone00000001", repositoryId: "rone00000001", worktree: { _tag: "present" } },
    { id: "mtwo00000001", repositoryId: "rtwo00000001", worktree: { _tag: "present" } },
  ],
} as unknown as Thread;

type Answer =
  | { ok: true; value?: unknown }
  | { ok: false; error: { code: string; message: string } };

/** Code as the page reaches it: the two threads, and each call answered by
 * `answer` for its thread (a promise held until the test releases it). */
function backend(answer: (member: string, threadId: string) => Answer | Promise<Answer>) {
  const calls: [string, unknown][] = [];
  const run = testWindowPort();
  onAllMethods(run, async (member, input) => {
    calls.push([member, input]);
    const reply = await answer(member, (input as { threadId: string }).threadId);
    if (!reply.ok) throw testFailure(reply.error);
    return reply.value;
  });
  for (const [member, value] of Object.entries({
    ...PAGE_STATES,
    threads: [A, B, C],
    checked: {},
    chosen: {},
    drawers: {},
    repositories: [],
    holds: {},
    agents: {},
    settingUp: {},
    turns: {},
    pullRequests: {},
    prStatuses: {},
  }))
    setLive(run, member, value);
  /** Code's live value changes, as every window hears it. */
  const set = (member: string, value: unknown) => act(async () => setLive(run, member, value));
  return { run, calls, set };
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

/** Code's window, drawn by its places as Matter draws it. */
const placesOfCode = async () => {
  const { default: ui } = await import("../../ui/index.tsx");
  if (!ui.View) throw new Error("Code has no window");
  return ui.View;
};

/** Where the page moved its window, in order. */
const went = (page: { navigationRequests: readonly TestWindowRequest[] }) =>
  page.navigationRequests
    .filter((each) => each.how === "navigate")
    .map(({ view, params }) => [view, params]);

/** Draws the window at A's page; `show` moves it to another thread, as Matter does. */
async function drawn(run: ReturnType<typeof testWindowPort>, card?: () => ReactNode) {
  const Places = await placesOfCode();
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const win = run.window(
    <Suspense fallback={<p>Waiting</p>}>
      <Places client={testClient()} />
      {card?.()}
    </Suspense>,
    { at: { view: "thread", params: { id: A.id } } },
  );
  await act(async () => root.render(win.element));
  cleanup = async () => {
    await act(async () => root.unmount());
    element.remove();
  };
  return {
    element,
    navigationRequests: win.navigationRequests,
    show: (id: string) => act(async () => win.navigate({ view: "thread", params: { id } })),
    showParams: (params: { id: typeof A.id; panel: "files" | "changes" }) =>
      act(async () => win.navigate({ view: "thread", params })),
  };
}

const opened = (calls: [string, unknown][]) =>
  calls.filter(([member]) => member === "open").map(([, input]) => input);

test("opening one thread doesn't keep the next from opening", async () => {
  const code = backend((member, threadId) =>
    member === "open" && threadId === A.id
      ? new Promise<Answer>(() => {})
      : { ok: true, value: member === "history" || member === "turns" ? [] : null },
  );
  const page = await drawn(code.run);
  expect(opened(code.calls)).toEqual([{ threadId: A.id }]);
  // A's open is still running (it may be making a worktree again) when B is shown.
  await page.show(B.id);
  expect(opened(code.calls)).toEqual([{ threadId: A.id }, { threadId: B.id }]);
});

// Fails if a call one thread's page asked keeps the next thread's from going.
test("a hold still running for one thread keeps none in the next from starting", async () => {
  const code = backend((member, threadId) =>
    member === "hold" && threadId === A.id
      ? new Promise<Answer>(() => {})
      : { ok: true, value: member === "history" || member === "turns" ? [] : null },
  );
  const page = await drawn(code.run);
  await press(page.element, "Hold Docs");
  await page.show(B.id);
  await press(page.element, "Hold Docs");
  expect(
    code.calls.filter(([member]) => member === "hold").map(([, input]) => input),
  ).toMatchObject([{ threadId: A.id }, { threadId: B.id }]);
});

// Fails if the sidebar is drawn anew for each thread, or the panel isn't.
test("another thread keeps the sidebar as drawn and draws its own panel", async () => {
  const code = backend((member) => ({
    ok: true,
    value: member === "history" || member === "turns" ? [] : null,
  }));
  const page = await drawn(code.run);
  const row = page.element.querySelector('[role="button"][data-row]');
  const panel = page.element.querySelector('output[aria-label="Panel shown"]');
  expect(row).not.toBeNull();
  expect(panel).not.toBeNull();
  await page.show(B.id);
  expect(row?.isConnected).toBe(true);
  expect(panel?.isConnected).toBe(false);
  expect(page.element.querySelector('output[aria-label="Panel shown"]')).not.toBeNull();
});

test("the history and Since your review never show the thread before's points", async () => {
  const point = { point: 7, at: 1, kind: "turn", repositories: [], edit: false };
  const code = backend((member, threadId) => {
    // B's reads are still on their way when it is shown.
    if (threadId === B.id && member !== "open") return new Promise<Answer>(() => {});
    if (member === "history") return { ok: true, value: [point] };
    if (member === "turns") return { ok: true, value: [] };
    if (member === "sinceReview")
      return { ok: true, value: { latest: 7, reviewed: null, sections: [] } };
    return { ok: true, value: null };
  });
  const page = await drawn(code.run);
  const restore = () =>
    [...page.element.querySelectorAll("button")].filter((each) => each.textContent === "Restore…");
  const mark = () =>
    [...page.element.querySelectorAll("button")].filter(
      (each) => each.textContent === "Mark reviewed",
    );
  expect(restore()).toHaveLength(1);
  expect(mark()).toHaveLength(1);
  await page.show(B.id);
  expect(restore()).toHaveLength(0);
  expect(mark()).toHaveLength(0);
  // The kit's waiting line draws the words, then its own dots for the "…".
  expect(page.element.textContent).toContain("Reading the history");
});

test("History offers no Restore on the point the files are at now", async () => {
  const point = (n: number, now: boolean) => ({
    point: n,
    at: n,
    kind: "turn",
    repositories: [],
    edit: false,
    ...(now ? { now: true } : {}),
  });
  const code = backend((member) =>
    member === "history"
      ? { ok: true, value: [point(8, true), point(7, false)] }
      : member === "turns"
        ? { ok: true, value: [] }
        : member === "sinceReview"
          ? { ok: true, value: { latest: 8, reviewed: null, sections: [] } }
          : { ok: true, value: null },
  );
  const page = await drawn(code.run);
  const restore = [...page.element.querySelectorAll("button")].filter(
    (each) => each.textContent === "Restore…",
  );
  expect(restore).toHaveLength(1);
  expect(page.element.textContent).toContain("Now");
});

test("a thread that can't be read says why with Try again, not that it was deleted", async () => {
  const gone = threadOf("tthreadccccc", "C");
  const code = backend((member) =>
    member === "thread"
      ? ({
          ok: false,
          error: { code: "STORE_FAILED", message: "Code couldn't read its records.", detail: {} },
        } as never)
      : { ok: true, value: null },
  );
  const page = await drawn(code.run);
  await page.show(gone.id);
  expect(page.element.textContent).not.toContain("isn't in Code any more");
  expect(page.element.textContent).toContain("Code couldn't read its records.");
  expect(
    [...page.element.querySelectorAll("button")].some((each) => each.textContent === "Try again"),
  ).toBe(true);
});

test("opening the same thread with new params redraws the panel without opening its agent again", async () => {
  const code = backend((member) => ({
    ok: true,
    value: member === "history" || member === "turns" ? [] : null,
  }));
  const page = await drawn(code.run);
  await page.showParams({ id: A.id, panel: "files" });
  expect(page.element.querySelector('[aria-label="Panel shown"]')?.textContent).toBe("files");
  await page.showParams({ id: A.id, panel: "changes" });
  expect(page.element.querySelector('[aria-label="Panel shown"]')?.textContent).toBe("changes");
  expect(opened(code.calls)).toEqual([{ threadId: A.id }]);
});

// Fails if a window writes a default into its params, or reconciles Code's one
// kept choice from its own: two windows on one thread then rewrite each other.
test("two windows on one thread at rest write nothing, whatever each shows", async () => {
  const code = backend((member) => ({
    ok: true,
    value: member === "history" || member === "turns" ? [] : null,
  }));
  const Places = await placesOfCode();
  const windows = [
    { id: C.id, repository: "rone00000001", file: "a.txt" },
    { id: C.id, repository: "rtwo00000001" },
  ].map((params) => {
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);
    const win = code.run.window(
      <Suspense fallback={<p>Waiting</p>}>
        <Places client={testClient()} />
      </Suspense>,
      { at: { view: "thread", params } },
    );
    return { element, root, win };
  });
  for (const { root, win } of windows) await act(async () => root.render(win.element));
  cleanup = async () => {
    for (const { root, element } of windows) {
      await act(async () => root.unmount());
      element.remove();
    }
  };
  // Each shows its own place; the thread's agent is opened, nothing else asked.
  for (const { win } of windows) expect(win.navigationRequests).toEqual([]);
  expect(code.calls.filter(([member]) => member === "choose")).toEqual([]);
  expect(new Set(code.calls.map(([member]) => member))).not.toContain("setDrawer");
  for (const { element } of windows)
    expect(element.querySelector('[aria-label="Panel shown"]')?.textContent).toBe("");
});

// Fails if an item coming forward stays in front over an agent's open that
// picks the tab it covered again: the window's place is the one truth.
test("the tab in front is the window's place: an item shown, an agent's open of the same tab again and a pick each write it", async () => {
  const code = backend((member) => ({
    ok: true,
    value: member === "history" || member === "turns" ? [] : null,
  }));
  const Places = await placesOfCode();
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const win = code.run.window(
    <Suspense fallback={<p>Waiting</p>}>
      <Places client={{} as never} />
    </Suspense>,
    { at: { view: "thread", params: { id: A.id, panel: "changes" } } },
  );
  await act(async () => root.render(win.element));
  const navigated = () => win.navigationRequests.map((each) => each.params);
  // Matter moving the window, as an agent's matter_window_open does.
  const opened = (params: Record<string, unknown>) => win.navigate({ view: "thread", params });
  cleanup = async () => {
    await act(async () => root.unmount());
    element.remove();
  };
  const shownTab = () => element.querySelector('[aria-label="Panel shown"]')?.textContent;
  const press = (words: string) =>
    act(async () =>
      [...element.querySelectorAll("button")].find((each) => each.textContent === words)?.click(),
    );
  await press("Comes forward");
  expect(shownTab()).toBe("held:new");
  expect(navigated()).toEqual([{ id: A.id, panel: "held", held: "new" }]);
  await act(async () => opened({ id: A.id, panel: "changes" }));
  expect(shownTab()).toBe("changes");
  await press("Comes forward");
  await press("Pick Changes");
  expect(shownTab()).toBe("changes");
  expect(navigated().at(-1)).toEqual({ id: A.id, panel: "changes" });
  await press("Pick held");
  expect(navigated().at(-1)).toEqual({ id: A.id, panel: "held", held: "kept" });
  expect(shownTab()).toBe("held:kept");
});

/** Code answering every call, a thread no longer there as Code says it. */
const gone = () =>
  backend((member) =>
    member === "thread"
      ? {
          ok: false,
          error: { code: "THREAD_NOT_FOUND", message: "That thread isn't in Code any more." },
        }
      : { ok: true, value: member === "history" || member === "turns" ? [] : null },
  );
const press = (element: HTMLElement, words: string) =>
  act(async () =>
    [...element.querySelectorAll("button")]
      .find((each) => each.textContent === words || each.getAttribute("aria-label") === words)
      ?.click(),
  );

/** The row starts Delete; Matter's card holds the call until its answer.
 * The backend's publication and its call's answer are separate, as in Matter. */
async function deleting(threads: readonly Thread[], older?: Thread) {
  let answer: (value: Answer) => void = () => {};
  let showCard: (shown: boolean) => void = () => {};
  const code = backend((member, id) => {
    if (member === "delete") {
      showCard(true);
      return new Promise<Answer>((resolve) => {
        answer = resolve;
      });
    }
    if (member === "thread")
      return older?.id === id
        ? { ok: true, value: older }
        : { ok: false, error: { code: "THREAD_NOT_FOUND", message: "Gone" } };
    return { ok: true, value: member === "history" || member === "turns" ? [] : null };
  });
  await code.set("threads", threads);
  const Card = () => {
    const [shown, setShown] = useState(false);
    showCard = setShown;
    return (
      shown && (
        <ConfirmModal
          title="Delete A?"
          body="Its conversation and folder go."
          confirmLabel="Delete"
          destructive
          onCancel={() => {
            setShown(false);
            answer({ ok: false, error: { code: "DECLINED", message: "Declined" } });
          }}
          onConfirm={() => setShown(false)}
        />
      )
    );
  };
  const page = await drawn(code.run, () => <Card />);
  return { ...code, ...page, answer: (value: Answer) => act(async () => answer(value)) };
}

const deleteFromRow = async (element: HTMLElement) => {
  await press(element, "More for A");
  await act(async () => {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (each) => each.textContent === "Delete…",
    );
    expect(item).toBeDefined();
    item?.click();
  });
};

// Fails if absence from the last 50 settled threads is mistaken for deletion.
test("an older settled thread's row Delete waits for its card: decline stays, approval goes on only after the answer", async () => {
  const older = { ...A, place: { _tag: "settled", at: 1, reason: "byHand" } } as Thread;
  const page = await deleting([B, C], older);
  await deleteFromRow(page.element);
  expect(document.body.textContent).toContain("Delete A?");
  expect(went(page)).toEqual([]);
  await press(document.body, "Cancel");
  expect(went(page)).toEqual([]);
  expect(page.element.querySelector('[aria-label="More for A"]')).not.toBeNull();
  await deleteFromRow(page.element);
  await press(document.body, "Delete");
  await page.answer({
    ok: false,
    error: { code: "STORE_FAILED", message: "Code couldn't delete its record." },
  });
  expect(went(page)).toEqual([]);
  expect(page.element.textContent).toContain("Code couldn't delete its record.");
  await deleteFromRow(page.element);
  expect(went(page)).toEqual([]);
  await press(document.body, "Delete");
  expect(went(page)).toEqual([]);
  await page.answer({ ok: true, value: null });
  expect(went(page)).toEqual([["thread", { id: B.id }]]);
});

// Fails if the fallback treats Working as Active, or if the row's own
// disappearance interrupts Delete before its successful answer arrives.
test("the row's successful Delete opens the first Active row ahead of an earlier Working thread, then New thread", async () => {
  const page = await deleting([A, B, C]);
  await page.set("agents", {
    [B.agentKey]: {
      _tag: "open",
      engine: "codex",
      model: null,
      running: true,
      problem: null,
      standing: "working",
    },
  });
  // B is visible in Working, while C is active.
  const drawnTitles = () =>
    [...page.element.querySelectorAll('[role="button"][data-row]')].map((row) =>
      row.getAttribute("aria-label"),
    );
  expect(drawnTitles().some((label) => label?.startsWith(C.title))).toBe(true);
  expect(drawnTitles().some((label) => label?.startsWith(B.title))).toBe(true);
  await deleteFromRow(page.element);
  await press(document.body, "Delete");
  await page.set("threads", [B, C]);
  await page.answer({ ok: true, value: null });
  expect(went(page)).toEqual([["thread", { id: C.id }]]);
  await page.show(A.id);
  await page.set("threads", [A]);
  await deleteFromRow(page.element);
  await press(document.body, "Delete");
  await page.set("threads", []);
  expect(went(page)).toHaveLength(1);
  await page.answer({ ok: true, value: null });
  expect(went(page).at(-1)).toEqual(["start", {}]);
});

// Fails if the page's Delete outlives a press on another thread: the delete
// is held to the thread it was for.
test("a Delete whose card waits while another thread is pressed goes on alone: the page shown stays", async () => {
  const page = await deleting([A, B, C]);
  await deleteFromRow(page.element);
  await page.show(B.id);
  expect(page.element.querySelector('[aria-label="More for B"]')?.hasAttribute("disabled")).toBe(
    false,
  );
  await press(document.body, "Delete");
  await page.set("threads", [B, C]);
  await page.answer({ ok: true, value: null });
  expect(went(page)).toEqual([]);
});

// Fails if a thread deleted elsewhere (an agent, another window) moves this
// window on its own, or leaves its page with no way on.
test("a thread deleted elsewhere: the page says so, with the next thread and New thread", async () => {
  const code = gone();
  const page = await drawn(code.run);
  await code.set("threads", [B, C]);
  expect(page.element.textContent).toContain("This thread isn't in Code any more.");
  expect(went(page)).toEqual([]);
  await press(page.element, "Open the next thread");
  expect(went(page)).toEqual([["thread", { id: B.id }]]);
});

test("deleting a thread takes its snapshot with it", async () => {
  const code = backend((member) => ({
    ok: true,
    value: member === "history" || member === "turns" ? [] : null,
  }));
  const page = await drawn(code.run);
  await page.show(B.id);
  await code.set("threads", [B, C]);
  await code.set("deleted", [A.id]);
  await page.show(A.id);
  expect(page.element.textContent).toContain("This thread isn't in Code any more.");
  expect(opened(code.calls).filter((input) => JSON.stringify(input).includes(A.id))).toHaveLength(
    1,
  );
});

test("THREAD_NOT_FOUND removes a previously shown thread", async () => {
  let missing: (answer: Answer) => void = () => {};
  const code = backend((member) =>
    member === "thread"
      ? new Promise<Answer>((resolve) => {
          missing = resolve;
        })
      : { ok: true, value: member === "history" || member === "turns" ? [] : null },
  );
  const page = await drawn(code.run);
  await code.set("threads", [B, C]);
  expect(page.element.textContent).not.toContain("Opening the thread");
  await act(async () =>
    missing({ ok: false, error: { code: "THREAD_NOT_FOUND", message: "Gone" } }),
  );
  expect(page.element.textContent).toContain("This thread isn't in Code any more.");
  await page.show(B.id);
  await page.show(A.id);
  expect(page.element.querySelector('[aria-label="Panel shown"]')).toBeNull();
});

// Fails if the open thread's own computer, which takes the page away as it
// publishes its removal, is asked before another computer of the same
// Delete: the other's card or answer would be lost with the list.
test("a Delete over two computers with the open thread among them asks the open thread's computer last", async () => {
  const Places = await placesOfCode();
  const deleted: string[] = [];
  const computerWith = (threads: readonly Thread[], publish: () => void) => {
    const run = testWindowPort();
    run.on(threadListService.delete, () => {
      deleted.push(threads[0]?.title ?? "");
      // Code publishes its rows before it answers, as every window hears.
      publish();
      return undefined as never;
    });
    for (const [member, value] of Object.entries({ ...PAGE_STATES, threads }))
      setLive(run, member, value);
    return run;
  };
  const mac = computerWith([A], () => {
    mac.set(threadsService.threads, []);
    mac.set(threadsService.deleted, [A.id]);
  });
  const tower = computerWith([B], () => tower.set(threadsService.threads, []));
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  cleanup = async () => {
    await act(async () => root.unmount());
    element.remove();
  };
  await act(async () =>
    root.render(
      testPeers([
        { name: "mac", port: mac },
        { name: "tower", port: tower },
      ]).window(
        <Suspense>
          <Places client={testClient()} />
        </Suspense>,
        { at: { view: "thread", params: { id: A.id } } },
      ).element,
    ),
  );
  await act(async () => {});
  const rowOf = (title: string) =>
    [...element.querySelectorAll<HTMLElement>("[data-row]")].find(
      (row) => row.querySelector(".code-trow-title")?.textContent === title,
    );
  for (const title of ["A", "B"])
    await act(
      async () =>
        void rowOf(title)?.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true })),
    );
  await press(element, "More for B");
  await act(async () => {
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((each) => each.textContent?.startsWith("Delete (2)"))
      ?.click();
  });
  await act(async () => {});
  await act(async () => {});
  expect(deleted).toEqual(["B", "A"]);
});
