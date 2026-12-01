// @vitest-environment jsdom
// Needs you: a filter of the list to the threads waiting on the person, in
// the list's order; a thread opened from it takes the person to what it
// waits on.
import { act, useRef } from "react";
import { afterEach, expect, test } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { ThreadList } from "../../ui/list/ThreadList.tsx";
import { useFocusWaiting } from "../../ui/thread/focus-waiting.ts";
import { backend, drawn } from "../thread/window-testing.tsx";

const thread = (id: string, title: string, place: Thread["place"], order: number) =>
  ({
    id,
    agentKey: `key-${id}`,
    title,
    place,
    order,
    activeAt: Date.now() - 60_000,
    repositories: [],
    held: null,
  }) as unknown as Thread;
const asks = thread("tthreadaaaaa", "Asks a question", { _tag: "active" }, 2);
const pinnedApproval = thread("tthreadbbbbb", "Pinned approval", { _tag: "pinned" }, 1);
const resting = thread("tthreadccccc", "Resting", { _tag: "active" }, 3);
const open = (standing: string | null) => ({
  _tag: "open",
  engine: "claude",
  running: false,
  standing,
  model: null,
  problem: null,
});

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

const titles = (element: HTMLElement) =>
  [...element.querySelectorAll(".code-trow-title")].map((each) => each.textContent);
const toggle = (element: HTMLElement) =>
  [...element.querySelectorAll("button")].find((each) => each.textContent?.startsWith("Needs you"));

test("Needs you shows its count and filters the list to the threads waiting on you, pins first", async () => {
  const code = backend(() => ({ ok: true, value: null }));
  for (const [key, value] of Object.entries({
    threads: [asks, pinnedApproval, resting],
    agents: {
      [asks.agentKey]: open("input"),
      [pinnedApproval.agentKey]: open("approval"),
      [resting.agentKey]: open(null),
    },
    turns: {},
    pullRequests: {},
    prStatuses: {},
  }))
    await code.set(key, value);
  const went: unknown[] = [];
  const drawing = await drawn(code.port, () => (
    <ThreadList current={undefined} navigate={(...to) => void went.push(to)} />
  ));
  gone = drawing.gone;
  expect(toggle(drawing.element)?.textContent).toBe("Needs you 2");
  expect(titles(drawing.element)).toEqual(["Pinned approval", "Asks a question", "Resting"]);
  await act(async () => toggle(drawing.element)?.click());
  expect(toggle(drawing.element)?.getAttribute("aria-pressed")).toBe("true");
  expect(titles(drawing.element)).toEqual(["Pinned approval", "Asks a question"]);
  // The next page's list keeps it on: each page draws the list anew.
  await drawing.gone();
  const again = await drawn(code.port, () => (
    <ThreadList current={undefined} navigate={(...to) => void went.push(to)} />
  ));
  gone = again.gone;
  expect(toggle(again.element)?.getAttribute("aria-pressed")).toBe("true");
  expect(titles(again.element)).toEqual(["Pinned approval", "Asks a question"]);
  // Nothing waits any more: it says so, and the toggle stays to turn it off.
  await code.set("agents", {
    [asks.agentKey]: open(null),
    [pinnedApproval.agentKey]: open(null),
    [resting.agentKey]: open(null),
  });
  expect(again.element.textContent).toContain("Nothing waits on you");
  expect(toggle(again.element)?.textContent).toBe("Needs you 0");
  await act(async () => toggle(again.element)?.click());
});

test("a thread opened from Needs you focuses what it waits on, once Matter draws it", async () => {
  function Page({ id }: { id: string }) {
    const root = useRef<HTMLDivElement>(null);
    useFocusWaiting(id, root);
    return (
      <div ref={root}>
        <div className="conversation-dock">
          <section className="conversation-pending">
            <button type="button" className="question-fold">
              Review label
            </button>
            <button type="button" className="question-row">
              Bug
            </button>
          </section>
          <textarea />
        </div>
      </div>
    );
  }
  const code = backend(() => ({ ok: true, value: null }));
  for (const [key, value] of Object.entries({
    threads: [asks, resting],
    agents: { [asks.agentKey]: open("input"), [resting.agentKey]: open(null) },
    turns: {},
    pullRequests: {},
    prStatuses: {},
  }))
    await code.set(key, value);
  const list = await drawn(code.port, () => <ThreadList current={undefined} navigate={() => {}} />);
  await act(async () => toggle(list.element)?.click());
  const row = list.element.querySelector<HTMLElement>('[data-row][aria-label^="Asks a question"]');
  await act(async () => row?.click());
  await list.gone();
  const drawing = await drawn(code.port, () => <Page id="tthreadaaaaa" />);
  gone = drawing.gone;
  await act(async () => new Promise((resolve) => setTimeout(resolve, 120)));
  expect(document.activeElement?.textContent).toBe("Bug");
});
