// @vitest-environment jsdom
// How many trips to its computer a place takes before it is drawn: it asks
// for every state it reads at once, so a window far away waits one trip. A
// new `useLive` or `useSetting` in the start or the thread's page that isn't
// among what the place asks for (`Asks`) adds a trip, and fails here.
import { testClient, testFrame, testPeers, testWindowPort } from "@matter/testing";
import { Suspense } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { prService } from "../src/prs/service.ts";
import { repositoriesService } from "../src/repositories/service.ts";
import { settings } from "../src/service.ts";
import ui from "../ui/index.tsx";
import { onAllMethods, PAGE_STATES, setLive } from "./thread/window-testing.tsx";

// Matter's own box needs its whole page.
vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  NewConversation: () => <i>The message box</i>,
}));

const REPOSITORY = "r00000000001";
const THREAD = "t00000000001";
const STATES: Readonly<Record<string, unknown>> = {
  ...PAGE_STATES,
  threads: [
    {
      id: THREAD,
      agentKey: THREAD,
      title: "Fix login",
      place: { _tag: "active" },
      order: 0,
      activeAt: 0,
      repositories: [
        {
          id: "m00000000001",
          repositoryId: REPOSITORY,
          folder: "app",
          start: null,
          worktree: { _tag: "present", branch: "code/x", base: "abc1234", port: 4100 },
          setup: { _tag: "done", command: "none", notes: [] },
        },
      ],
      held: null,
    },
  ],
  repositories: [
    {
      id: REPOSITORY,
      title: "acme/app",
      source: { _tag: "remote", url: "https://github.com/acme/app.git" },
      trust: { _tag: "repository" },
      trustedSettings: [],
    },
  ],
  syncRecords: { [REPOSITORY]: { fetchedAt: 1, failure: null, files: null } },
  progress: [],
  waitingForClone: {},
  lastTarget: null,
  scriptRuns: {},
  handedOff: [],
  editor: "none",
  localChanges: 0,
  list: { hosts: [] },
};

let gone: (() => void) | undefined;
afterEach(() => {
  gone?.();
  gone = undefined;
});

/** Draws `view` with nothing answered yet, then answers a trip at a time all
 * that was asked, `never` apart, until the calls `until` names are made: the
 * states each trip asked for first. */
async function arrive(
  view: string,
  params: object,
  until: readonly string[],
  never: readonly string[] = [],
  values = STATES,
) {
  // React's own scheduler, as in Matter: `act` would hide what waits.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  const port = testWindowPort();
  onAllMethods(port, (member) => (member === "branches" ? ["main"] : []));
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  gone = () => {
    root.unmount();
    element.remove();
    vi.unstubAllGlobals();
  };
  const window = testPeers([{ name: "here", port, here: true }]).window(
    testFrame().wrap(<Suspense>{ui.View && <ui.View client={testClient()} />}</Suspense>),
    { at: { view, params } },
  );
  const trips: string[][] = [];
  const known = new Set<string>();
  const asked = () => port.follows.filter((each) => !known.has(each.member));
  const made = () => until.every((member) => port.calls.some((each) => each.member === member));
  root.render(window.element);
  do {
    await vi.waitFor(() => expect(asked().length > 0 || made()).toBe(true), 10_000);
    // All of one trip: React has drawn what it can without an answer.
    for (let before = -1; before !== asked().length; ) {
      before = asked().length;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const now = asked();
    const states = now.filter((each) => each.input === undefined).map((each) => each.member);
    if (states.length > 0) trips.push([...new Set(states)]);
    for (const { member } of now) {
      known.add(member);
      if (!never.includes(member)) setLive(port, member, values[member]);
    }
  } while (!made());
  return { port, trips, element, window };
}

test("the start asks for every state it reads in one trip, and for its branches once", async () => {
  const { port, trips, element } = await arrive("start", {}, ["engines", "branches"]);
  expect(trips.slice(1)).toEqual([]);
  await vi.waitFor(() => expect(element.textContent).toContain("The message box"));
  const reads = () => port.calls.filter((each) => each.member === "branches").length;
  expect(reads()).toBe(1);
  // A fetch since reads them again.
  setLive(port, "syncRecords", { [REPOSITORY]: { fetchedAt: 2, failure: null, files: null } });
  await vi.waitFor(() => expect(reads()).toBe(2));
});

test("a thread, with its Changes, asks for every state it reads in one trip", async () => {
  // Changes' own read, begun last, once its settings are there.
  const { trips } = await arrive("thread", { id: THREAD }, ["open", "lineThreads"]);
  expect(trips.slice(1)).toEqual([]);
});

test("a setting that never comes holds back only the part that reads it", async () => {
  const { element } = await arrive("thread", { id: THREAD }, ["open"], ["diffColors"]);
  await vi.waitFor(() => expect(element.textContent).toContain("Opening Changes"));
  expect(element.textContent).toContain("Thread details");
});

test.each(["connections", "repositories"])(
  "the pull requests page begins its list's read once, after its %s have come",
  async (last) => {
    const { port } = await arrive("pulls", {}, [], [last]);
    // Time enough for a draw to begin it, wait, let it go and begin it again.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(port.follows.filter((each) => each.member === "list")).toEqual([]);
  },
);

const SCRATCH: typeof STATES = {
  ...STATES,
  threads: [{ ...(STATES.threads as readonly object[])[0], repositories: [] }],
};
const NONE: typeof STATES = { ...SCRATCH, repositories: [], syncRecords: {} };

// Each is asked for by the place's frame and read by nothing the place draws;
// it is lost while the place still waits for another of its states.
test.each([
  [
    "a thread with no repository",
    "thread",
    { id: THREAD },
    settings.diffColors,
    "drawers",
    SCRATCH,
  ],
  ["a thread's PR", "thread", { id: THREAD, panel: "pr" }, prService.handedOff, "drawers", STATES],
  ["Repositories with none", "repositories", {}, repositoriesService.progress, "deleted", NONE],
] as const)("%s keeps its window when a state only asked for is lost", async (...each) => {
  const [, view, params, ref, last, values] = each;
  const lost = ref.kind === "setting" ? ref.key : ref.member;
  const { port, element } = await arrive(view, params, [], [lost, last], values);
  await vi.waitFor(() => expect(element.textContent).toContain("Loading"));
  port.lose(ref, { code: "FAILED", message: "It stopped" });
  // Past the 300 ms React may hold back what it draws of it.
  await new Promise((resolve) => setTimeout(resolve, 500));
  setLive(port, last, values[last]);
  await vi.waitFor(() => expect(element.textContent).not.toContain("Loading"));
  // The sidebar's row, and the page beside it.
  expect(element.querySelector(".code-side")?.textContent).toContain("Fix login");
  expect(element.querySelector(".code-stage, .code-paged")?.textContent).not.toBe("");
  // Let go, so whoever reads it next asks for it anew.
  expect(port.following(ref)).toEqual([]);
});

test("another repository picked, or none and back, reads the start's branches once", async () => {
  const other = "r00000000002";
  const [first] = STATES.repositories as readonly object[];
  const states = {
    ...STATES,
    repositories: [first, { ...first, id: other, title: "acme/api" }],
    syncRecords: {
      [REPOSITORY]: { fetchedAt: 1, failure: null, files: null },
      [other]: { fetchedAt: 2, failure: null, files: null },
    },
  };
  const { port, window } = await arrive("start", {}, ["branches"], [], states);
  const read = () => port.calls.filter((each) => each.member === "branches").map((e) => e.input);
  const pick = async (params: object) => {
    window.navigate({ view: "start", params });
    // Time enough for a second read to be begun.
    await new Promise((resolve) => setTimeout(resolve, 200));
  };
  await pick({ repository: other });
  expect(read()).toEqual([{ id: REPOSITORY }, { id: other }]);
  await pick({ scratch: true });
  await pick({ repository: other });
  expect(read()).toEqual([{ id: REPOSITORY }, { id: other }, { id: other }]);
});
