// @vitest-environment jsdom
// A thread on thirteen repositories opens within Matter's call limit: its
// per-repository reads go as one call per thread for each kind, so no part
// of the page is refused with "Code has too many calls running".
import { type TestPeerRequest, testClient, testWindowPort } from "@matter/testing";
import { act } from "react";
import { expect, test, vi } from "vitest";
import { holdsService } from "../../src/around/holds-service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { ThreadPlace } from "../../ui/thread/ThreadPlace.tsx";
import { drawn, onAllMethods, ref, setLive } from "./window-testing.tsx";

vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  useAgentConversation: () => ({ journal: { entries: [] }, state: {} }),
  AgentConversation: () => null,
  useSidebar: () => ({ endPanelCollapsed: false, showEndPanel: () => {} }),
}));

// jsdom has neither; each part that watches for them sees nothing.
globalThis.IntersectionObserver ??= class {
  observe() {}
  disconnect() {}
} as unknown as typeof IntersectionObserver;
Element.prototype.scrollIntoView ??= () => {};

/** The details card's Git act, drawn once the card has what it reads. */
const GIT_ACT = 'fieldset[aria-label="Git"]';

/** Matter's limit on one quark's calls at once. */
const LIMIT = 64;

const names = Array.from({ length: 13 }, (_, n) => `acme.service-${n + 1}`);
const memberships = names.map((_, n) => ({
  id: `mrepo${String(n).padStart(7, "0")}`,
  repositoryId: `rrepo${String(n).padStart(7, "0")}`,
  folder: `repo${n}`,
  worktree: { _tag: "present", branch: "code/x", base: "a".repeat(40), port: 4100 + n },
  setup: { _tag: "done", command: "none", notes: [] },
}));
const thread = {
  id: "tthread00001",
  agentKey: "key1",
  title: "Dark mode",
  place: { _tag: "active" },
  held: null,
  repositories: memberships,
} as unknown as Thread;

/** Every live value the thread's page follows, as Matter holds them. */
const LIVE: readonly (readonly [string, unknown, unknown?])[] = [
  ...Object.entries({
    threads: [thread],
    deleted: [],
    readCache: { scope: 0, floor: 0, writes: {} },
    repositories: names.map((title, n) => ({
      id: memberships[n]?.repositoryId,
      title,
      source: { _tag: "local" },
      trust: { _tag: "trusted" },
      trustedSettings: [],
    })),
    agents: {
      key1: {
        _tag: "open",
        engine: "opencode",
        model: null,
        running: false,
        standing: null,
        problem: null,
      },
    },
    settingUp: {},
    syncRecords: {},
    chosen: {},
    stillWaiting: [],
    connections: [],
    pullRequests: {},
    prStatuses: {},
    fixedFindings: {},
    drawers: {},
    holds: {},
    turns: { key1: { _tag: "done", at: 1 } },
    checked: {},
    watches: {},
    scriptRuns: {},
    diffLayout: "stacked",
    diffWrap: true,
    diffWhitespace: false,
    diffHideTests: false,
    diffColors: "red-green",
    editor: "none",
  }).map(([key, value]) => [key, value] as const),
  ["localChanges", 0, { threadId: thread.id }],
  ["servers", { looked: true, servers: [] }, { threadId: thread.id }],
  ["browser", "unavailable"],
  ["terminal", "unavailable"],
];

const hang = () => {
  const run = testWindowPort();
  onAllMethods(run, () => new Promise(() => {}));
  return run;
};

/** Draws the thread on `run`, its calls tallied by method as they start. */
async function drawThread(
  run: ReturnType<typeof testWindowPort>,
  made?: (navigationRequests: readonly TestPeerRequest[]) => void,
) {
  const window = await drawn(
    run,
    () => <ThreadPlace params={{ id: thread.id as never }} client={testClient()} />,
    {},
    true,
    { made },
  );
  return {
    window,
    get active() {
      return run.calls.map((each) => each.member);
    },
    by: (member: string) => run.calls.filter((each) => each.member === member).length,
  };
}

test("a thread on thirteen repositories opens with a handful of calls at once", async () => {
  // Every call waits: what is asked while the page opens is all in flight together.
  const run = hang();
  for (const [member, value, input] of LIVE) setLive(run, member, value, input);
  const { window, active, by } = await drawThread(run);
  try {
    await act(async () => {});
    // One read of where every repository's branch stands; the Git act
    // reads its chosen one, and looks once for its pull request on arrival.
    expect(by("standings")).toBe(1);
    expect(by("standing")).toBeLessThanOrEqual(2);
    // Changes reads its repositories each in a call, a few at a time.
    expect(by("thread")).toBe(4);
    // A repository whose setup ended well reads nothing of its commands.
    expect(by("commandsTrust")).toBe(0);
    expect(active.length).toBeLessThan(LIMIT / 4);
  } finally {
    await window.gone();
  }
});

test("the page asks the same as its live values arrive one by one, as Matter starts", async () => {
  // Matter draws a window it restores before Code answers: the live values
  // come one at a time, and each redraws the page. A part waiting on one
  // mustn't have started its reads meanwhile, or each redraw starts them
  // again and they all reach Code together.
  const run = hang();
  const arrived = (async () => {
    for (const [member, value, input] of LIVE) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      setLive(run, member, value, input);
    }
  })();
  const { window, active, by } = await drawThread(run);
  try {
    await act(async () => {
      await arrived;
    });
    expect(by("standings")).toBe(1);
    expect(by("standing")).toBeLessThanOrEqual(2);
    expect(by("commandsTrust")).toBe(0);
    expect(active.length).toBeLessThan(LIMIT / 4);
  } finally {
    await window.gone();
  }
});

test("a value that stays away holds back only the part that draws it", async () => {
  // Browser's and Terminal's availability and a panel's setting stay away:
  // the details card, its Git act and the conversation draw and read once, and
  // the thread's agent is opened all the same.
  const run = hang();
  const away = new Set(["browser", "terminal", "diffColors"]);
  for (const [member, value, input] of LIVE)
    if (!away.has(member)) setLive(run, member, value, input);
  // React's act waits for every part to draw, so the page is looked at
  // while it still waits, and the values come only at the end.
  const drawing = drawThread(run);
  for (let n = 0; n < 50 && document.querySelector(GIT_ACT) === null; n++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  const counted = (member: string) => run.calls.filter((each) => each.member === member).length;
  try {
    expect(document.querySelector(GIT_ACT)).not.toBeNull();
    expect(counted("open")).toBe(1);
    expect(counted("standings")).toBe(1);
    expect(counted("standing")).toBeLessThanOrEqual(2);
  } finally {
    for (const [member, value, input] of LIVE)
      if (away.has(member)) setLive(run, member, value, input);
    const { window } = await drawing;
    await window.gone();
  }
});

test("Changes' own settings hold back Changes alone: the strip draws, and an item the agent shows comes forward", async () => {
  // Matter's settings for Changes come last, or not at all: the details card
  // with its Git act, the panel's strip and its watch for items shown draw
  // without them.
  const run = hang();
  const away = new Set(["diffLayout", "diffWrap", "diffColors", "diffWhitespace", "diffHideTests"]);
  for (const [member, value, input] of LIVE)
    if (!away.has(member)) setLive(run, member, value, input);
  let went: readonly TestPeerRequest[] = [];
  const drawing = drawThread(run, (requests) => {
    went = requests;
  });
  for (let n = 0; n < 50 && document.querySelector('[role="tablist"]') === null; n++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  try {
    expect(document.querySelector(GIT_ACT)).not.toBeNull();
    expect(document.querySelector('[role="tablist"]')).not.toBeNull();
    // The agent opens a page beside the thread while Changes still waits.
    const page = ref("tab", "b1");
    const key = JSON.stringify([page.quark.installation, page.quark.id, page.kind, page.id]);
    await act(async () => {
      run.set(holdsService.holds, {
        [thread.id]: { items: [page], shown: { key, count: 1, run: "r1" } },
      } as never);
    });
    expect(went.at(-1)).toMatchObject({
      how: "navigate",
      view: "thread",
      params: { panel: "held", held: key },
    });
  } finally {
    for (const [member, value, input] of LIVE)
      if (away.has(member)) setLive(run, member, value, input);
    const { window } = await drawing;
    await window.gone();
  }
});
