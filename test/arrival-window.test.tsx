// @vitest-environment jsdom
// How many trips to its computer a place takes before it is drawn: it asks
// for every state it reads at once, so a window far away waits one trip. A
// new `useLive` or `useSetting` in the start or the thread's page that isn't
// among what the place asks for (`Asks`) adds a trip, and fails here.
import { testClient, testFrame, testPeers, testWindowPort } from "@matter/testing";
import { Suspense } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { capabilitiesOf, gitHubViewerPermissions } from "../src/domain/prs/detail.ts";
import { prPage, ReadHead } from "../src/domain/prs/model.ts";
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

/** Draws `view` with what `port` has, until the test ends. */
function draw(
  port: ReturnType<typeof testWindowPort>,
  view: string,
  params: object,
  compact = false,
) {
  // React's own scheduler, as in Matter: `act` would hide what waits.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  onAllMethods(port, (member) => (member === "branches" ? ["main"] : []));
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  gone = () => {
    root.unmount();
    element.remove();
    vi.unstubAllGlobals();
  };
  const frame = compact ? testFrame({ compact, endPanel: true }) : testFrame();
  const window = testPeers([{ name: "here", port, here: true }]).window(
    frame.wrap(<Suspense>{ui.View && <ui.View client={testClient()} />}</Suspense>),
    { at: { view, params } },
  );
  root.render(window.element);
  return { element, window };
}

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
  const port = testWindowPort();
  const { element, window } = draw(port, view, params);
  const trips: string[][] = [];
  const known = new Set<string>();
  const asked = () => port.follows.filter((each) => !known.has(each.member));
  const made = () => until.every((member) => port.calls.some((each) => each.member === member));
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

const PR = { repo: { host: "github.com", owner: "acme", name: "app" }, number: 7 } as const;
const PAGE = prPage(PR);
const HEAD = ReadHead.make("a".repeat(40));
const AT = "2026-01-01T00:00:00Z";
const LIVE = {
  status: {
    ref: PR,
    title: "Fix login",
    state: "open",
    head: HEAD,
    base: "main",
    checks: [],
    review: "none",
    comments: [],
    unresolved: null,
    merge: { can: true },
  },
  readAt: 1,
  failure: null,
};
const DETAIL = {
  ref: PR,
  title: "Fix login",
  body: "",
  author: { id: "1", name: "octocat" },
  state: "open",
  head: HEAD,
  headBranch: "code/x",
  base: "main",
  createdAt: AT,
  updatedAt: AT,
  mergedAt: null,
  closedAt: null,
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  reviewers: [],
  labels: [],
  mergeability: "mergeable",
  behindBy: 0,
  autoMerge: { _tag: "off" },
  mergeQueue: false,
  fork: null,
  workflowApprovals: 0,
  capabilities: capabilitiesOf("github.com"),
  viewer: {
    permissions: gitHubViewerPermissions({
      canWrite: true,
      canTriage: true,
      canUpdate: true,
      didAuthor: true,
      autoMergeAllowed: false,
    }),
    mergeMethods: { merge: true, squash: true, rebase: false },
  },
  me: { id: "1", name: "octocat" },
};
const read = (value: unknown) => ({ value, readAt: 1, failure: null });
const WITH_PR: typeof STATES = {
  ...STATES,
  pullRequests: { m00000000001: { ref: PR, branch: "code/x", mergedAt: null, summary: null } },
  live: LIVE,
  shown: {
    ref: PR,
    page: PAGE,
    detail: read(DETAIL),
    activity: read({ comments: [], threads: [], commits: [], threadsTruncated: false }),
    breakdown: read(null),
  },
};
const OPENED = { opened: [PAGE], active: PAGE };
const DIFF = ["diffWhitespace", "diffHideTests", "diffLayout", "diffWrap", "diffColors"];
const CODE_BESIDE = { id: THREAD, panel: "pr", prTab: "code" };
const MENU = ["watches", "prStatuses", "pullRequests"];

// A draw that begins a read and then waits, before React has shown it once,
// lets the read go and begins it again without end. All but the late state is
// there at once, so the pull request's detail comes that early.
test.each([
  ["the list", "pulls", false, OPENED, "acts", ["handedOff"]],
  ["a phone's page", "pull", true, { page: PAGE }, "acts", ["handedOff"]],
  ["a phone's page widened", "pull", false, { page: PAGE }, "acts", ["handedOff"]],
  ["a thread", "thread", false, { id: THREAD, panel: "pr" }, "acts", ["handedOff"]],
  ["the list, on Code", "pulls", false, { ...OPENED, tab: "code" }, "diff settings", DIFF],
  ["a phone's page, on Code", "pull", true, { page: PAGE, tab: "code" }, "diff settings", DIFF],
  ["a thread, on Code", "thread", false, CODE_BESIDE, "diff settings", DIFF],
  ["a phone's page", "pull", true, { page: PAGE }, "menu", MENU],
] as const)(
  "a pull request in %s is read once while a state comes late (%s, phone %s, %j, %s)",
  async (...each) => {
    const [, view, compact, params, , late] = each;
    const lates: readonly string[] = late;
    const port = testWindowPort();
    const { element } = draw(port, view, params, compact);
    for (const [member, value] of Object.entries(WITH_PR))
      if (!lates.includes(member)) setLive(port, member, value);
    const begun = (member: string) => port.follows.filter((one) => one.member === member).length;
    // Past the 300 ms React may hold back what it draws.
    const settled = () => new Promise((resolve) => setTimeout(resolve, 500));
    await settled();
    expect(begun("shown")).toBeLessThanOrEqual(2);
    expect(begun("live")).toBeLessThanOrEqual(2);
    for (const state of lates) setLive(port, state, WITH_PR[state]);
    await vi.waitFor(() => expect(element.textContent).toContain("Fix login"));
    await settled();
    expect(begun("shown")).toBeGreaterThan(0);
    expect(begun("shown")).toBeLessThanOrEqual(2);
    expect(begun("live")).toBeLessThanOrEqual(2);
  },
);

test.each([
  ["the list", "pulls", { ...OPENED, tab: "code" }, ["handedOff", ...DIFF]],
  ["a page of its own", "pull", { page: PAGE, tab: "code" }, ["handedOff", ...MENU, ...DIFF]],
])(
  "a pull request in %s, on Code, asks for what it waits for in its first trip",
  async (...each) => {
    const [, view, params, waited] = each;
    const { trips } = await arrive(view, params, [], [], WITH_PR);
    expect(trips[0]).toEqual(expect.arrayContaining(waited));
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
