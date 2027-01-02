// @vitest-environment jsdom
// Code in the hand, as a whole window: a thread's own "…", its panel as pages
// with no strip of tabs, the files as rows, a comment in a sheet, and New
// thread with its message first.
import { gluonKey } from "@matter/sdk";
import { testClient, testFrame } from "@matter/testing";
import type { MenuGroups } from "@matter/ui";
import { act, type ReactNode, Suspense } from "react";
import { expect, test, vi } from "vitest";
import ui from "../../ui/index.tsx";
import { typeInto } from "../mounted.tsx";
import { type Answer, backend, button, drawn, PAGE_STATES, ref } from "./window-testing.tsx";

vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  NewConversation: ({ label }: { label: string }) => <textarea aria-label={label} />,
  AgentConversation: ({ after }: { after?: ReactNode }) => (
    <>
      <p>The conversation</p>
      {after}
    </>
  ),
}));
Element.prototype.scrollIntoView = () => {};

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

/** Which of the window's pages the person is on. */
type On = "list" | "thread" | "panel";

async function open(
  at: { view: string; params: object },
  {
    on = "thread",
    hand = true,
    answer = {},
    states = {},
  }: {
    on?: On;
    hand?: boolean;
    answer?: Record<string, Answer | Promise<Answer>>;
    states?: Record<string, unknown>;
  } = {},
) {
  const code = backend((member) => answer[member] ?? { ok: true, value: answers[member] ?? [] });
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
    ...states,
  }))
    await code.set(member, value);
  const frame = testFrame({ hand, endPanel: on === "panel" });
  const window = await drawn(
    code.port,
    () => frame.wrap(<Suspense>{ui.View && <ui.View client={testClient()} />}</Suspense>),
    {},
    true,
    { at },
  );
  const settle = async () => {
    for (let i = 0; i < 6; i++) await act(async () => {});
  };
  await settle();
  const { element } = window;
  /** The page in front: the others are inert. */
  const page = (): On =>
    element.querySelector(".matter-end-panel:not([inert])")
      ? "panel"
      : element.querySelector(".matter-sidebar:not([inert])")
        ? "list"
        : "thread";
  // From the list, as the person goes there: its first row, or New thread.
  if (on === "thread")
    await act(async () => {
      if (at.view === "start") frame.actions().dock?.onSelect();
      else element.querySelector<HTMLElement>("[data-row]")?.click();
    });
  await settle();
  const back = async () => {
    await act(async () => void frame.back());
    await settle();
  };
  return { ...code, ...window, frame, page, back, settle };
}
const labels = (groups: MenuGroups) => groups.map((group) => group.map(({ label }) => label));
const choose = (groups: MenuGroups, label: string) =>
  act(async () => {
    const row = groups.flat().find((each) => each.label === label);
    if (row === undefined || !("onSelect" in row)) throw new Error(`No ${label}`);
    row.onSelect();
  });
const field = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);

test("Changes is a page named by its files, which are rows, the first unfolded; no strip of tabs", async () => {
  const { element } = await open(
    {
      view: "thread",
      params: { id: A.id, panel: "changes" },
    },
    { on: "panel" },
  );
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
  const { element, calls } = await open(
    {
      view: "thread",
      params: { id: A.id, panel: "changes" },
    },
    { on: "panel" },
  );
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
  const { navigate, page } = await open(
    { view: "thread", params: { id: A.id, panel: "changes" } },
    { on: "panel" },
  );
  await navigate({ view: "thread", params: { id: A.id, panel: "files" } });
  expect(page()).toBe("panel");
  // Fails if thread B opens under the changes that were up for thread A.
  await navigate({ view: "thread", params: { id: B.id } });
  expect(page()).toBe("thread");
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
  const { calls, frame } = await open({ view: "thread", params: { id: A.id } });
  const groups = frame.actions().more;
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

const DONE = { [A.agentKey]: { _tag: "done", at: 1 } };
const changes = { view: "thread", params: { id: A.id, panel: "changes" } };
const held = (shown: number) => ({
  [A.id]: {
    items: [ref("tab", "page")],
    shown: { key: gluonKey(ref("tab", "page")), run: "r", count: shown },
  },
});

test("Back keeps a comment with words in it, and closes an empty one", async () => {
  const { element, back, page } = await open(changes, { on: "panel" });
  await act(async () => button(element, "Comment on line 5")?.click());
  const words = () => field<HTMLTextAreaElement>('[role="dialog"] textarea');
  await typeInto(words(), "Why not a hook?");
  await back();
  expect(words()?.value).toBe("Why not a hook?");
  await typeInto(words(), "");
  await back();
  expect(words()).toBeNull();
  expect(page()).toBe("panel");
});

test("a reply that ends under Changes or the list is unread until its conversation shows", async () => {
  const { calls, set, back, settle, page } = await open(changes, { on: "panel" });
  const seen = () => calls.filter(([member]) => member === "seen");
  await set("turns", DONE);
  await settle();
  expect(seen()).toEqual([]);
  await back();
  expect(page()).toBe("thread");
  expect(seen()).toEqual([["seen", { threadId: A.id }]]);
});

test("a reply that ends while another window covers Code's is unread until its conversation shows", async () => {
  const { calls, set, settle, frame, page } = await open({ view: "thread", params: { id: A.id } });
  const seen = () => calls.filter(([member]) => member === "seen");
  expect(page()).toBe("thread");
  await act(async () => frame.setInSight(false));
  await set("turns", DONE);
  await settle();
  expect(seen()).toEqual([]);
  await act(async () => frame.setInSight(true));
  await settle();
  expect(seen()).toEqual([["seen", { threadId: A.id }]]);
});

test("what an agent shows opens over its conversation, and moves nobody off the list or Changes", async () => {
  const over = await open({ view: "thread", params: { id: A.id } });
  await over.set("holds", held(1));
  await over.settle();
  expect(over.page()).toBe("panel");
  await over.gone();

  const away = await open({ view: "thread", params: { id: A.id } }, { on: "list" });
  await away.set("holds", held(1));
  await away.settle();
  expect(away.page()).toBe("list");
  // It is there once they open the thread.
  await act(async () => away.element.querySelector<HTMLElement>("[data-row]")?.click());
  expect(away.page()).toBe("thread");
  expect(labels(away.frame.actions().more)[0]).toContain("page");
  await away.gone();

  const reading = await open(changes, { on: "panel" });
  await reading.set("holds", held(1));
  await reading.settle();
  expect(reading.element.querySelector(".matter-end-panel")?.getAttribute("aria-label")).toBe(
    "2 files changed",
  );
});

test("an Un-settle the thread's … couldn't do says why", async () => {
  const { element, frame, set, settle } = await open(
    { view: "thread", params: { id: A.id } },
    { answer: { unsettle: { ok: false, error: { code: "NO", message: "It can't come back." } } } },
  );
  await set("threads", [{ ...A, place: { _tag: "settled", at: 1, reason: "byHand" } }, B]);
  await choose(frame.actions().more, "Un-settle");
  await settle();
  expect(element.querySelector(".matter-sidebar-main")?.textContent).toContain(
    "It can't come back.",
  );
});

test("after Files, the head's glyph is Changes again and Files is in the … once", async () => {
  const { element, frame, back, page } = await open({ view: "thread", params: { id: A.id } });
  await choose(frame.actions().more, "Files");
  expect(page()).toBe("panel");
  const panel = () => element.querySelector(".matter-end-panel")?.getAttribute("aria-label");
  expect(panel()).toBe("Files");
  await back();
  expect(page()).toBe("thread");
  expect(panel()).toMatch(/changed|Changes/);
  expect(
    labels(frame.actions().more)
      .flat()
      .filter((label) => label === "Files"),
  ).toEqual(["Files"]);
});

test("with more files than a glance holds, Changes' … goes to one", async () => {
  const many = ["a", "b", "c", "d", "e", "f", "g"].map((name) => fileOf(`src/${name}.ts`));
  const { element, frame } = await open(changes, {
    on: "panel",
    answer: { files: { ok: true, value: { files: many, next: null } } },
  });
  const tree = () => element.querySelector<HTMLElement>(".code-tree-opened");
  expect(tree()?.hidden).toBe(true);
  await choose(frame.actions().more, "Go to a file");
  expect(tree()?.hidden).toBe(false);
  // The one picked unfolds.
  await act(async () => tree()?.querySelector<HTMLElement>('[data-path="src/e.ts"]')?.click());
  expect(button(element, "Fold src/e.ts")).toBeDefined();
});

test("a thread deleted or settled from its … leaves the person at the list; one that failed doesn't", async () => {
  for (const act_ of ["Delete…", "Settle"]) {
    const { frame, page, settle, gone } = await open({ view: "thread", params: { id: A.id } });
    await choose(frame.actions().more, act_);
    await settle();
    expect(page()).toBe("list");
    await gone();
  }
  const failed = { ok: false, error: { code: "NO", message: "It is at work." } } as const;
  const { frame, page, settle } = await open(
    { view: "thread", params: { id: A.id } },
    { answer: { settle: failed } },
  );
  await choose(frame.actions().more, "Settle");
  await settle();
  expect(page()).toBe("thread");
});

const agentOf = (running: boolean) => ({
  [A.agentKey]: {
    _tag: "open",
    engine: "claude",
    running,
    standing: null,
    model: null,
    problem: null,
  },
});
const rest = { states: { agents: agentOf(false) } };
const card = (element: HTMLElement) => element.querySelector(".code-changed-card");
/** What Changes' own calls were asked: each repository's comparison, then its files. */
const reads = (calls: readonly [string, unknown][]) =>
  calls
    .filter(
      ([member, input]) =>
        member === "files" ||
        (member === "thread" && (input as { membershipId?: string }).membershipId !== undefined),
    )
    .map(([member]) => member);

test("after the last answer a row says what changed; pressed, Changes shows it at once and reads anew", async () => {
  // What Code's calls answer now, which an edit made elsewhere moves.
  const answer: Record<string, Answer | Promise<Answer>> = {};
  const { element, calls, page, back, settle } = await open(
    { view: "thread", params: { id: A.id } },
    { ...rest, answer },
  );
  const press = async () => {
    await act(async () => card(element)?.querySelector("button")?.click());
    await settle();
    expect(page()).toBe("panel");
  };
  const title = () => element.querySelector(".matter-end-panel")?.getAttribute("aria-label");
  expect(card(element)?.textContent).toBe("2 files changed+2");
  expect(reads(calls)).toEqual(["thread", "files"]);
  // A file is edited in a terminal, and Changes' own read takes a while.
  let landed = (_: Answer) => {};
  answer.thread = new Promise<Answer>((resolve) => {
    landed = resolve;
  });
  const paths = ["src/scale.ts", "src/chart.ts", "src/axis.ts"];
  answer.files = { ok: true, value: { files: paths.map(fileOf), next: null } };
  await press();
  expect(title()).toBe("2 files changed");
  expect(element.querySelectorAll(".code-file")).toHaveLength(2);
  expect(reads(calls)).toEqual(["thread", "files", "thread"]);
  const comparison = { repository: REPOSITORY, from: sha(1), to: sha(3) };
  const shown = { _tag: "compared", comparison };
  await act(async () => landed({ ok: true, value: [{ membershipId: "m00000000001", shown }] }));
  await settle();
  expect(title()).toBe("3 files changed");
  expect(element.querySelectorAll(".code-file")).toHaveLength(3);
  // Back, the row says the new numbers, with nothing more read.
  await back();
  expect(card(element)?.textContent).toBe("3 files changed+3");
  expect(reads(calls)).toEqual(["thread", "files", "thread", "files"]);
  // Each opening reads once more; an unchanged comparison's files are not.
  await press();
  expect(reads(calls)).toEqual(["thread", "files", "thread", "files", "thread"]);
});

test("no row while a turn runs; the next is read once as it ends, with the conversation in sight", async () => {
  const { element, calls, set, back, settle, page, navigate } = await open(
    { view: "thread", params: { id: A.id } },
    { states: { agents: agentOf(true) } },
  );
  expect(card(element)).toBeNull();
  expect(reads(calls)).toEqual([]);
  await set("agents", agentOf(false));
  await settle();
  expect(card(element)).not.toBeNull();
  await set("agents", agentOf(true));
  expect(card(element)).toBeNull();
  // It ends with the person at the list: read once they are back.
  await back();
  await set("agents", agentOf(false));
  await settle();
  expect(page()).toBe("list");
  expect(reads(calls)).toEqual(["thread", "files"]);
  await act(async () => element.querySelector<HTMLElement>("[data-row]")?.click());
  await settle();
  expect(card(element)).not.toBeNull();
  expect(reads(calls)).toEqual(["thread", "files", "thread"]);
  // Opened again in the middle of a turn, it reads nothing.
  await set("agents", agentOf(true));
  await navigate({ view: "thread", params: { id: B.id } });
  await settle();
  await navigate({ view: "thread", params: { id: A.id } });
  await settle();
  expect(element.textContent).toContain("The conversation");
  expect(reads(calls)).toEqual(["thread", "files", "thread"]);
});

test("the row says what is left once Code checked the worktrees again, as after a merge or a restore", async () => {
  const answer: Record<string, Answer> = {};
  const { element, calls, set, settle } = await open(
    { view: "thread", params: { id: A.id } },
    { ...rest, answer },
  );
  expect(card(element)?.textContent).toBe("2 files changed+2");
  // One file is restored: another comparison, with one file in it.
  const comparison = { repository: REPOSITORY, from: sha(1), to: sha(3) };
  const shown = { _tag: "compared", comparison };
  answer.thread = { ok: true, value: [{ membershipId: "m00000000001", shown }] };
  answer.files = { ok: true, value: { files: [fileOf("src/scale.ts")], next: null } };
  await set("checked", { [A.id]: 1 });
  await settle();
  expect(card(element)?.textContent).toBe("1 file changed+1");
  // Then it is merged: nothing of the thread's own is left.
  const same = [{ membershipId: "m00000000001", shown: { _tag: "unchanged" } }];
  answer.thread = { ok: true, value: same };
  await set("checked", { [A.id]: 2 });
  await settle();
  expect(card(element)).toBeNull();
  expect(reads(calls)).toEqual(["thread", "files", "thread", "files", "thread"]);
});

test("no row where nothing changed, where the read failed, or at a desk", async () => {
  const at = { view: "thread", params: { id: A.id } };
  const same = [{ membershipId: "m00000000001", shown: { _tag: "unchanged" } }];
  const failed = { ok: false, error: { code: "NO", message: "Git stopped." } } as const;
  for (const [how, reading] of [
    [{ ...rest, answer: { thread: { ok: true, value: same } } }, ["thread"]],
    [{ ...rest, answer: { files: failed } }, ["thread", "files"]],
  ] as const) {
    const { element, calls, gone } = await open(at, how);
    expect(element.textContent).toContain("The conversation");
    expect(card(element)).toBeNull();
    // Nothing tries again by itself.
    expect(reads(calls)).toEqual(reading);
    await gone();
  }
  const desk = await open(at, { ...rest, hand: false });
  expect(desk.element.textContent).toContain("The conversation");
  expect(card(desk.element)).toBeNull();
});
