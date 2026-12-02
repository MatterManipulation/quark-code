// @vitest-environment jsdom
// The pull request tab's Guide as the window draws it: no guide yet, one
// being written, one that failed, stale after a push, and T3's tour.
import { testFrame } from "@matter/testing";
import { act, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import {
  capabilitiesOf,
  gitHubViewerPermissions,
  type PrActivity,
  type PrDetail,
} from "../../src/domain/prs/detail.ts";
import { type PrStatus, prKey, ReadHead } from "../../src/domain/prs/model.ts";
import type { Guide } from "../../src/guides/shapes.ts";
import type { PrShown } from "../../src/prs/service.ts";
import { settings } from "../../src/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { PrPanel } from "../../ui/pr/PrPanel.tsx";
import { ThreadLocation } from "../../ui/thread/location.tsx";
import type { ThreadParams } from "../../ui/thread/location-shape.ts";
import { backend, button, drawn } from "../thread/window-testing.tsx";

// An excerpt opened in the Code tab scrolls to its lines, which jsdom has no way to.
Element.prototype.scrollIntoView ??= () => {};

const HEAD = ReadHead.make("a".repeat(40));
const NEXT = ReadHead.make("b".repeat(40));
const OTHER = ReadHead.make("c".repeat(40));
const ref = { repo: { host: "github.com", owner: "acme", name: "app" }, number: 7 } as const;
const membership = (id: string, repositoryId: string, branch: string) => ({
  id,
  repositoryId,
  worktree: { _tag: "present", branch, base: "abc", port: 4100 },
  setup: { _tag: "done", command: "ran", notes: [] },
});
const thread = {
  id: "tthread00001",
  agentKey: "key1",
  title: "Fix login",
  place: { _tag: "active" },
  repositories: [membership("mweb00000001", "rweb00000001", "code/x")],
} as unknown as Thread;
const status = (over: Partial<PrStatus> = {}): PrStatus => ({
  ref,
  title: "Fix login",
  state: "open",
  head: HEAD,
  base: "main",
  checks: [],
  review: "none",
  comments: [],
  unresolved: null,
  merge: { can: true },
  ...over,
});
const at = (minute: number) => new Date(Date.UTC(2026, 10, 13, 0, minute)).toISOString();
const detail = (over: Partial<PrDetail> = {}): PrDetail => ({
  ref,
  title: "Fix login",
  body: "Fixes the login.\n\n- [ ] Tested on Safari\n- [x] Tested on Chrome",
  author: { id: "583231", name: "octocat" },
  state: "open",
  head: HEAD,
  headBranch: "code/x",
  base: "main",
  createdAt: at(0),
  updatedAt: at(9),
  mergedAt: null,
  closedAt: null,
  additions: 12,
  deletions: 3,
  changedFiles: 2,
  reviewers: [],
  labels: [{ name: "bug", color: "d73a4a", description: "Something isn't working" }],
  mergeability: "mergeable",
  behindBy: 3,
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
  me: { id: "583231", name: "octocat" },
  ...over,
});
const comment = (id: string, name: string, minute: number, body: string, bot = false) => ({
  id,
  kind: "issue-comment" as const,
  author: { id, name, ...(bot ? { bot: true } : {}) },
  body,
  at: at(minute),
  url: `https://github.com/acme/app/pull/7#${id}`,
  verdict: null,
  commit: null,
  reactions: [],
  canEdit: false,
});
const activity = (): PrActivity => ({
  comments: [
    comment("IC_1", "hubot", 1, "Build artifacts uploaded.", true),
    comment("IC_2", "monalisa", 2, "Could this handle empty passwords?"),
  ],
  threads: [
    {
      id: "PRRT_1",
      path: "src/login.ts",
      line: 4,
      side: "right",
      resolved: true,
      outdated: false,
      comments: [
        {
          id: "PRRC_1",
          author: { id: "9", name: "monalisa" },
          body: "Rename this.",
          at: at(3),
          url: null,
          reactions: [],
          canEdit: false,
        },
      ],
      commentCount: 1,
      moreComments: null,
    },
  ],
  commits: [{ oid: HEAD, headline: "Fix the login", at: at(4), author: "Pat" }],
  threadsTruncated: false,
});
const shown = (over: Partial<PrDetail> = {}, read: PrActivity | null = activity()): PrShown => ({
  ref: over.ref ?? ref,
  page: "https://github.com/acme/app/pull/7",
  detail: { value: detail(over), readAt: 1, failure: null },
  activity: { value: read, readAt: read === null ? null : 1, failure: null },
  breakdown: { value: null, readAt: null, failure: null },
});
const live = (value: PrStatus) => ({ status: value, readAt: 1, failure: null });

/** A call the backend refuses, with its coded failure. */
class Refused {
  constructor(readonly error: { code: string; message: string; detail: object }) {}
}

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

async function setup(
  states: Record<string, unknown> = {},
  shownThread: Thread = thread,
  answer: (member: string, input: unknown) => unknown = () => null,
  start: Partial<ThreadParams> = {},
  inSight = true,
) {
  const code = backend(async (member, input) => {
    const value = await answer(member, input);
    return value instanceof Refused
      ? ({ ok: false, error: value.error } as never)
      : { ok: true, value };
  });
  for (const [member, value] of Object.entries({
    repositories: [
      { id: "rweb00000001", title: "web", trust: { _tag: "repository" } },
      { id: "rapi00000001", title: "api", trust: { _tag: "repository" } },
    ],
    [settings.dropAgentCoAuthors.key]: false,
    [settings.diffLayout.key]: "stacked",
    [settings.diffWrap.key]: true,
    [settings.diffColors.key]: "red-green",
    agents: {},
    pullRequests: { mweb00000001: { ref, branch: "code/x", mergedAt: null } },
    prStatuses: { [prKey(ref)]: live(status()) },
    live: live(status()),
    shown: shown(),
    watches: {},
    handedOff: [],
    ...states,
  }))
    await code.set(member, value);
  const opened: string[] = [];
  const settingsOpened: unknown[] = [];
  const places: Partial<ThreadParams>[] = [];
  // The thread's place as the window keeps it: a change draws it again.
  function Located() {
    const [params, setParams] = useState<Partial<ThreadParams>>({ id: shownThread.id, ...start });
    return (
      <ThreadLocation.Provider
        value={{
          params,
          change: (patch) => {
            places.push(patch);
            setParams((before) => ({ ...before, ...patch }));
          },
        }}
      >
        <PrPanel thread={shownThread} />
      </ThreadLocation.Provider>
    );
  }
  const frame = inSight ? undefined : testFrame({ inSight: false });
  const window = await drawn(code.port, () => (frame ? frame.wrap(<Located />) : <Located />), {
    openExternal: async (url: string) => {
      opened.push(url);
    },
    openSettings: (page) => {
      settingsOpened.push(page);
    },
  });
  gone = window.gone;
  return { ...code, ...window, opened, places, settingsOpened };
}

const guideOf = (headSha: string): Guide => ({
  headSha,
  generatedAt: at(10),
  writer: { engine: "claude", model: "Opus 5.5" },
  stops: [
    {
      title: "The login checks the password first",
      summary: "Before, nothing checked it.",
      attention: { kind: "risk", note: "An empty password now fails." },
      excerpts: [{ path: "src/login.ts", side: "new", start: 2, end: 3, caption: "The check" }],
      files: [],
      notes: [{ path: "src/login.ts", line: 3, title: "Why here", body: "It runs first." }],
      questions: ["Why not check on the server?"],
    },
    {
      title: "Other files",
      summary: "Changed files the tour does not otherwise cover.",
      attention: null,
      excerpts: [],
      files: [{ path: "README.md" }],
      notes: [],
      questions: [],
    },
  ],
});

const diffFile = {
  path: "src/login.ts",
  from: null,
  status: "modified",
  kind: "text",
  additions: 2,
  deletions: 0,
  pair: "p",
  test: false,
  withheld: false,
  revision: null,
  lines: {
    kind: "text",
    hunks: [
      {
        id: "h1",
        folded: 0,
        lines: [
          { kind: "context", text: "export function login(password) {", old: 1, new: 1 },
          { kind: "add", text: '  if (password === "")', old: null, new: 2 },
          { kind: "add", text: '    throw new Error("empty");', old: null, new: 3 },
        ],
      },
    ],
  },
};
const diff = {
  value: { files: [diffFile], next: null, withheldPart: false, withheldReadable: false },
  readAt: 1,
  failure: null,
};

const onGuide = (guide: unknown) =>
  setup({ guide, diff }, thread, () => null, { panel: "pr", prTab: "guide" });

const text = (element: HTMLElement) => element.textContent ?? "";

test("no guide yet offers Write guide, which starts one for this pull request", async () => {
  const code = await onGuide({ guide: null, run: null, currentHeadSha: HEAD });
  expect(text(code.element)).toContain("No review guide yet");
  await act(async () => button(code.element, "Write guide")?.click());
  expect(code.calls.filter(([member]) => member === "write")).toEqual([["write", { pr: ref }]]);
});

test("a guide being written says so, and its button waits", async () => {
  const code = await onGuide({
    guide: null,
    run: { _tag: "Running", headSha: HEAD, startedAt: at(1) },
    currentHeadSha: HEAD,
  });
  expect(text(code.element)).toContain("Writing a review guide");
  expect(text(code.element)).toContain("You can leave; you will be told when it is ready.");
  expect(
    button(code.element, "Reading the change...")?.getAttribute("aria-disabled") ?? "true",
  ).not.toBe("false");
});

test("a run that failed says why, with its writer's words whole, and tries again", async () => {
  // A writer whose engine couldn't start, as Matter words it: its message, then its guidance.
  const detail =
    "Antigravity can't start in this folder without loading the folder's own setup, which this agent never does. Choose another engine.";
  const code = await onGuide({
    guide: null,
    run: { _tag: "Failed", headSha: HEAD, failedAt: at(2), detail },
    currentHeadSha: HEAD,
  });
  expect(text(code.element)).toContain("Could not write a review guide");
  expect(text(code.element)).toContain("Check the review guide's engine and model.");
  expect(code.element.querySelector(".code-guide-details pre")?.textContent).toBe(detail);
  await act(async () => button(code.element, "Open Review guide settings")?.click());
  expect(code.settingsOpened).toEqual(["guides"]);
  await act(async () => button(code.element, "Try again")?.click());
  expect(code.calls.some(([member]) => member === "write")).toBe(true);
});

test("a guide written before the latest push says so, with Rewrite", async () => {
  const code = await onGuide({ guide: guideOf(NEXT), run: null, currentHeadSha: HEAD });
  expect(text(code.element)).toContain("Written before the latest push.");
  await act(async () => button(code.element, "Rewrite")?.click());
  expect(code.calls.filter(([member]) => member === "write")).toHaveLength(1);
});

test("the tour: the rail, a stop with its attention, excerpt and lettered note, then the next", async () => {
  const code = await onGuide({ guide: guideOf(HEAD), run: null, currentHeadSha: HEAD });
  expect(text(code.element)).not.toContain("Written before the latest push.");
  expect(text(code.element)).toContain("0 of 2 read");
  expect(text(code.element)).toContain("Look closely");
  expect(text(code.element)).toContain("Stop 1 of 2");
  expect(text(code.element)).toContain("A risk to judge");
  expect(text(code.element)).toContain("An empty password now fails.");
  // The excerpt's lines, from the pull request's diff, with note A under line 3.
  expect(text(code.element)).toContain('throw new Error("empty");');
  expect(code.element.querySelector(".code-guide-line-note")?.textContent).toBe("AWhy here");
  await act(async () => button(code.element, "Next: Other files")?.click());
  expect(text(code.element)).toContain("Stop 2 of 2");
  expect(text(code.element)).toContain("1 of 2 read");
  expect(text(code.element)).toContain("Files in this stop");
  expect(text(code.element)).toContain("README.md");
  await act(async () => button(code.element, "Previous stop")?.click());
  expect(text(code.element)).toContain("Stop 1 of 2");
});

test("a stop's question asks the thread's agent, with the stop it was asked at", async () => {
  const code = await setup(
    { guide: { guide: guideOf(HEAD), run: null, currentHeadSha: HEAD }, diff },
    thread,
    (member) => (member === "ask" ? { threadId: thread.id, started: false } : null),
    { panel: "pr", prTab: "guide" },
  );
  await act(async () =>
    [...code.element.querySelectorAll("button")]
      .find((each) => each.textContent?.includes("Why not check on the server?"))
      ?.click(),
  );
  expect(code.calls.filter(([member]) => member === "ask")).toEqual([
    [
      "ask",
      {
        threadId: thread.id,
        pr: ref,
        stop: 0,
        question: "Why not check on the server?",
        suggested: true,
      },
    ],
  ]);
  expect(text(code.element)).toContain("Asked this thread's agent.");
});

test("the last stop's Finish review opens the review form", async () => {
  const code = await onGuide({ guide: guideOf(HEAD), run: null, currentHeadSha: HEAD });
  await act(async () => button(code.element, "Next stop")?.click());
  await act(async () => button(code.element, "Finish review")?.click());
  const open = document.querySelector<HTMLElement>('[role="dialog"]:not([hidden])');
  expect(open?.textContent).toContain("Submit review");
});

test("Write guide in the actions menu starts a guide and shows the Guide", async () => {
  const code = await setup(
    { guide: { guide: null, run: null, currentHeadSha: HEAD }, diff },
    thread,
  );
  await act(async () => button(code.element, "More pull request actions")?.click());
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (each) => each.textContent?.trim() === "Write guide",
  );
  await act(async () => item?.click());
  expect(code.calls.filter(([member]) => member === "write")).toEqual([["write", { pr: ref }]]);
  expect(code.places.at(-1)).toMatchObject({ prTab: "guide" });
});

test("Write guide from the menu that can't start says why on the Guide, over an older guide", async () => {
  const code = await setup(
    { guide: { guide: guideOf(HEAD), run: null, currentHeadSha: HEAD }, diff },
    thread,
    (member) =>
      member === "write"
        ? new Refused({ code: "HOST_UNREACHABLE", message: "GitHub didn't answer.", detail: {} })
        : null,
  );
  await act(async () => button(code.element, "More pull request actions")?.click());
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (each) => each.textContent?.trim() === "Write guide",
  );
  await act(async () => item?.click());
  expect(text(code.element)).toContain("Could not start a review guide");
  expect(text(code.element)).toContain("GitHub didn't answer.");
  expect(text(code.element)).toContain("Other files");
});

test("a Guide put out of sight still shows its guide, read as unseen so a run that ends is told", async () => {
  const code = await setup(
    { guide: { guide: guideOf(HEAD), run: null, currentHeadSha: HEAD }, diff },
    thread,
    () => null,
    { panel: "pr", prTab: "guide" },
    false,
  );
  expect(code.follows.filter(([member]) => member === "guide")).toEqual([
    ["guide", { pr: ref, seen: false }],
  ]);
  expect(text(code.element)).toContain("The login checks the password first");
  expect(text(code.element)).not.toContain("Reading the review guide");
});

test("a test file's excerpt opens in Code with test files still hidden, the setting left alone", async () => {
  const code = await setup(
    {
      // A head of its own: the tour starts at its first stop.
      guide: { guide: guideOf(OTHER), run: null, currentHeadSha: OTHER },
      diff: { ...diff, value: { ...diff.value, files: [{ ...diffFile, test: true }] } },
      [settings.diffHideTests.key]: true,
      [settings.diffWhitespace.key]: false,
      viewed: { value: { files: [], truncated: false }, readAt: 1, failure: null },
    },
    thread,
    () => null,
    { panel: "pr", prTab: "guide" },
  );
  await act(async () => button(code.element, "Open src/login.ts in your editor")?.click());
  // The file is found by its path's digest, which the page hashes on its own
  // time and waits for: the Code tab opens once it is there, and the file
  // shows once both digests are. Until then the Guide, whose excerpt is the
  // same file, is the tab shown.
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(code.places.at(-1)).toMatchObject({ prTab: "code" });
    const codeTab = [...code.element.querySelectorAll<HTMLElement>(".code-pr-body-tab")].find(
      (each) => !each.hidden,
    );
    expect(codeTab?.querySelector('[aria-label="src/login.ts"]')).not.toBeNull();
  });
});

test("reopening a pull request shows its detail and activity while its follow starts", async () => {
  const first = await setup();
  expect(first.element.textContent).toContain("Fixes the login.");
  expect(first.element.textContent).toContain("Could this handle empty passwords?");
  await first.gone();
  const returned = await setup({ shown: null });
  expect(returned.element.textContent).toContain("Fixes the login.");
  expect(returned.element.textContent).toContain("Could this handle empty passwords?");
  const newer = shown();
  await returned.set("shown", {
    ...newer,
    detail: { ...newer.detail, value: detail({ body: "Updated login description." }) },
    activity: { value: null, readAt: null, failure: null },
  });
  expect(returned.element.textContent).toContain("Updated login description.");
  expect(returned.element.textContent).toContain("Could this handle empty passwords?");
});

test("a reopened guide shows its kept file and still follows the live first page", async () => {
  const guide = { guide: guideOf(OTHER), run: null, currentHeadSha: OTHER };
  const states = { guide, shown: shown({ head: OTHER }) };
  const first = await setup({ ...states, diff }, thread, () => null, { prTab: "guide" });
  expect(first.element.textContent).toContain('throw new Error("empty")');
  await first.gone();
  const returned = await setup({ ...states, diff: null }, thread, () => null, { prTab: "guide" });
  expect(returned.element.textContent).toContain('throw new Error("empty")');
  expect(returned.listening("diff")).toBe(1);
  expect(returned.follows.filter(([member]) => member === "diff")).toEqual([
    ["diff", expect.objectContaining({ cursor: null })],
  ]);
  await returned.set("diff", diff);
  expect(returned.listening("diff")).toBe(0);
});

test("an access change discards the summary a reopened pull request was showing", async () => {
  const first = await setup();
  expect(first.element.textContent).toContain("Fixes the login.");
  await first.gone();
  const returned = await setup({ shown: null });
  expect(returned.element.textContent).toContain("Fixes the login.");
  await returned.set("readCache", { scope: 1, floor: 0, writes: {} });
  expect(returned.element.textContent).not.toContain("Fixes the login.");
  expect(returned.element.textContent).not.toContain("Could this handle empty passwords?");
});

test("a write discards kept activity and leaves the unaffected summary in view", async () => {
  const first = await setup();
  expect(first.element.textContent).toContain("Could this handle empty passwords?");
  await first.gone();
  const returned = await setup({
    shown: null,
    readCache: { scope: 0, floor: 0, writes: { [`activity:${prKey(ref)}`]: 1 } },
  });
  expect(returned.element.textContent).toContain("Fixes the login.");
  expect(returned.element.textContent).not.toContain("Could this handle empty passwords?");
});
