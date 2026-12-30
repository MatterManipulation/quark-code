// @vitest-environment jsdom
// Code in the hand, as a whole window: a thread's own "…", its panel as pages
// with no strip of tabs, the files as rows, a comment in a sheet, and New
// thread with its message first.
import { testClient, testFrame } from "@matter/testing";
import type { MenuGroups } from "@matter/ui";
import { act, Suspense } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import ui from "../../ui/index.tsx";
import { typeInto } from "../mounted.tsx";
import { backend, button, drawn, PAGE_STATES } from "./window-testing.tsx";

const sides = vi.hoisted(() => ({
  picked: 0,
  shown: 0,
  /** What each page's "…" was given, the last first. */
  menus: [] as unknown[],
}));
vi.mock("@matter/ui", async (original) => {
  const real = await original<typeof import("@matter/ui")>();
  return {
    ...real,
    useInHand: () => true,
    // Matter's pages, which a test's frame has none of: the panel is up.
    useSidebar: () => ({
      collapsed: true,
      endPanelCollapsed: false,
      showEndPanel: () => {
        sides.shown += 1;
      },
      picked: () => {
        sides.picked += 1;
      },
    }),
    WindowActions: ({ more }: { more: unknown }) => {
      sides.menus.unshift(more);
      return null;
    },
    NewConversation: ({ label }: { label: string }) => <textarea aria-label={label} />,
    AgentConversation: () => <p>The conversation</p>,
  };
});
Element.prototype.scrollIntoView = () => {};
beforeEach(() => {
  sides.picked = 0;
  sides.shown = 0;
  sides.menus = [];
});

const REPOSITORY = "r00000000001";
const sha = (n: number) => n.toString(16).padStart(40, "0");
const threadOf = (id: string, title: string) => ({
  id,
  agentKey: id,
  title,
  place: { _tag: "active" },
  order: 0,
  activeAt: 0,
  repositories: [
    {
      id: id.replace("t", "m"),
      repositoryId: REPOSITORY,
      folder: "app",
      start: null,
      worktree: { _tag: "present", branch: "code/x", base: sha(1), port: 4100 },
      setup: { _tag: "done", command: "none", notes: [] },
    },
  ],
  held: null,
});
const A = threadOf("t00000000001", "Fix login");
const B = threadOf("t00000000002", "Other work");
const fileOf = (path: string) => ({
  path,
  from: null,
  status: "modified",
  kind: "text",
  additions: 1,
  deletions: 0,
  pair: `${path}:1`,
  test: false,
});
const lines = {
  kind: "text",
  hunks: [
    { id: "h", folded: 0, lines: [{ kind: "add", text: "const a = 1;", old: null, new: 5 }] },
  ],
};
const answers: Record<string, unknown> = {
  thread: [
    {
      membershipId: "m00000000001",
      shown: {
        _tag: "compared",
        comparison: { repository: REPOSITORY, from: sha(1), to: sha(2) },
      },
    },
  ],
  files: { files: ["src/scale.ts", "src/chart.ts"].map(fileOf), next: null },
  file: lines,
  standing: { _tag: "changes", files: 2, unpushed: null },
  discoverPrs: {},
  branches: ["main"],
  localChanges: 0,
};

async function open(at: { view: string; params: object }) {
  const code = backend((member) => ({ ok: true, value: answers[member] ?? [] }));
  for (const [member, value] of Object.entries({
    ...PAGE_STATES,
    threads: [A, B],
    repositories: [
      {
        id: REPOSITORY,
        title: "app",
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
  }))
    await code.set(member, value);
  const frame = testFrame({ compact: true });
  const window = await drawn(
    code.port,
    () => frame.wrap(<Suspense>{ui.View && <ui.View client={testClient()} />}</Suspense>),
    {},
    true,
    { at },
  );
  for (let i = 0; i < 6; i++) await act(async () => {});
  return { ...code, ...window, frame };
}
const labels = (groups: MenuGroups) => groups.map((group) => group.map(({ label }) => label));
const choose = (groups: MenuGroups, label: string) =>
  act(async () => {
    const row = groups.flat().find((each) => each.label === label);
    if (row === undefined || !("onSelect" in row)) throw new Error(`No ${label}`);
    row.onSelect();
  });
/** The "…" that has a row called `label`, as it is now. */
const menuWith = (label: string) => {
  const found = (sides.menus as MenuGroups[]).find((groups) =>
    groups.some((group) => group.some((each) => each.label === label)),
  );
  if (found === undefined) throw new Error(`No menu has ${label}`);
  return found;
};
const field = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);

test("Changes is a page named by its files, which are rows, the first unfolded; no strip of tabs", async () => {
  const { element } = await open({
    view: "thread",
    params: { id: A.id, panel: "changes" },
  });
  expect(element.querySelector('[role="tablist"]')).toBeNull();
  expect(element.querySelector(".matter-end-panel")?.getAttribute("aria-label")).toBe(
    "2 files changed",
  );
  const folds = [...element.querySelectorAll(".code-file-path[aria-expanded]")];
  expect(folds.map((each) => each.getAttribute("aria-expanded"))).toEqual(["true", "false"]);
  // The one act in the bar is the Git act, in its words.
  const bar = element.querySelector<HTMLElement>('section[aria-label="Changes"].matter-dock');
  const acts = [...(bar?.querySelectorAll("button") ?? [])];
  expect(acts.map((each) => each.getAttribute("aria-label") ?? each.textContent)).toEqual([
    "Commit",
  ]);
});

test("a line pressed asks for the comment in a sheet, which sends it to the agent", async () => {
  const { element, calls } = await open({
    view: "thread",
    params: { id: A.id, panel: "changes" },
  });
  await act(async () => button(element, "Comment on line 5")?.click());
  const sheet = field<HTMLElement>('[role="dialog"]');
  expect(sheet?.querySelector("h2")?.textContent).toBe("Comment on line 5");
  await typeInto(sheet?.querySelector("textarea"), "Why not a hook?");
  await act(async () => button(sheet as HTMLElement, "Send")?.click());
  expect(calls.find(([member]) => member === "comment")?.[1]).toMatchObject({
    path: "src/scale.ts",
    text: "Why not a hook?",
  });
});

test("a link to another thread puts the panel's page away; another tab of the same thread doesn't", async () => {
  const window = await open({ view: "thread", params: { id: A.id, panel: "changes" } });
  await window.navigate({ view: "thread", params: { id: A.id, panel: "files" } });
  expect(sides.picked).toBe(0);
  // Fails if thread B opens under the changes that were up for thread A.
  await window.navigate({ view: "thread", params: { id: B.id } });
  expect(sides.picked).toBe(1);
});

test("New thread has its message focused and where it works as a chip, whose sheet a pick closes", async () => {
  const { element } = await open({ view: "start", params: {} });
  expect(document.activeElement?.getAttribute("aria-label")).toBe("The first message");
  expect(element.querySelector(".code-start-rows")).toBeNull();
  await act(async () => button(element, "Repository: app")?.click());
  expect(field('[role="dialog"] h2')?.textContent).toBe("Work in");
  await act(async () => button(document.body, "No repository")?.click());
  expect(field('[role="dialog"]')).toBeNull();
  expect(button(element, "Repository: No repository")).toBeDefined();
  // Cloning another is a sheet of its own.
  await act(async () => button(element, "Repository: No repository")?.click());
  await act(async () => button(document.body, "Clone repository…")?.click());
  expect(field('[role="dialog"] h2')?.textContent).toBe("Clone a repository");
});

test("the thread's … holds what the panel has and what is done to the thread, renamed in a sheet", async () => {
  const { calls } = await open({ view: "thread", params: { id: A.id } });
  const groups = menuWith("Rename");
  expect(labels(groups)).toEqual([
    ["Files", "Terminal", "Details"],
    ["Rename", "Pin", "Settle", "Snooze"],
    ["Delete…"],
  ]);
  await choose(groups, "Rename");
  const name = field<HTMLInputElement>('[role="dialog"] input');
  expect(name?.value).toBe("Fix login");
  await typeInto(name, "Fix the login page");
  await act(async () => button(document.body, "Rename")?.click());
  expect(calls).toContainEqual(["rename", { threadId: A.id, title: "Fix the login page" }]);
});
