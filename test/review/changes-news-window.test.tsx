// @vitest-environment jsdom
// What reads the whole thread's Changes again while a turn runs: its local
// changes moving (its agent's tool calls), spaced, and Code's checks; never
// the agent's conversation growing in the window.
import { act, useSyncExternalStore } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { CHANGES_SPACING, ReviewPanel } from "../../ui/review/ReviewPanel.tsx";
import { backend, drawn } from "../thread/window-testing.tsx";

/** The agent's journal as Matter's conversation hook gives it, grown by the test. */
const journal = { entries: [] as { id: string }[] };
const hearers = new Set<() => void>();
const grow = (count: number) => {
  for (let n = 0; n < count; n++) journal.entries = [...journal.entries, { id: `e${n}` }];
  for (const each of hearers) each();
};
vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  useAgentConversation: () => {
    const entries = useSyncExternalStore(
      (heard) => {
        hearers.add(heard);
        return () => hearers.delete(heard);
      },
      () => journal.entries,
    );
    return { journal: { entries }, state: {} };
  },
  useSidebar: () => ({ endPanelCollapsed: false }),
}));
globalThis.IntersectionObserver = class {
  observe() {}
  disconnect() {}
} as unknown as typeof IntersectionObserver;

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
  vi.useRealTimers();
});

const agent = (running: boolean) => ({
  key1: { _tag: "open", engine: "codex", model: null, running, standing: null, problem: null },
});

test("a running turn reads Changes again as its local changes move, spaced, not at each journal entry", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const code = backend(() => ({ ok: true, value: [] }));
  for (const [member, value] of Object.entries({
    diffLayout: "stacked",
    diffWrap: true,
    diffWhitespace: true,
    diffHideTests: false,
    diffColors: "red-green",
    agents: agent(false),
    checked: {},
    localChanges: 1,
  }))
    await code.set(member, value);
  const window = await drawn(code.port, () => (
    <ReviewPanel
      thread={
        {
          id: "tthread00001",
          agentKey: "key1",
          repositories: [
            { id: "mapp00000001", repositoryId: "rharbor00001", worktree: { _tag: "present" } },
          ],
        } as never
      }
    />
  ));
  gone = window.gone;
  const reads = () => code.calls.filter(([member]) => member === "thread").length;
  const atRest = reads();
  expect(atRest).toBeGreaterThan(0);
  // At rest, a move reads nothing: the person's edits wait for a check.
  await code.set("localChanges", 2);
  expect(reads()).toBe(atRest);
  await code.set("agents", agent(true));
  expect(reads()).toBe(atRest);
  // The agent's conversation grows entry by entry: no read.
  for (let n = 0; n < 5; n++) await act(async () => grow(1));
  expect(reads()).toBe(atRest);
  // Its first move reads at once; those right after wait, as one.
  await code.set("localChanges", 3);
  expect(reads()).toBe(atRest + 1);
  await code.set("localChanges", 4);
  await code.set("localChanges", 5);
  expect(reads()).toBe(atRest + 1);
  await act(async () => vi.advanceTimersByTime(CHANGES_SPACING));
  expect(reads()).toBe(atRest + 2);
  // The turn's end is a check, which reads at once.
  await code.set("agents", agent(false));
  expect(reads()).toBe(atRest + 2);
  await code.set("checked", { tthread00001: 1 });
  expect(reads()).toBe(atRest + 3);
});
