// @vitest-environment jsdom
// Changes while an agent works: each edit draws anew the lines of the file it
// changed, and no other's, while everything a file offers (Undo, a comment,
// unfolding) acts on the comparison now on screen. Counted by how often a
// file, and its lines, are drawn.
import { testFrame } from "@matter/testing";
import { SidebarLayout } from "@matter/ui";
import { act, useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { DiffFile } from "../../src/domain/diffs/shapes.ts";
import type { LineThreadShown } from "../../src/review/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { ReviewPanel } from "../../ui/review/ReviewPanel.tsx";
import { ThreadLocation } from "../../ui/thread/location.tsx";
import type { ThreadParams } from "../../ui/thread/location-shape.ts";
import { backend, button, drawn, PAGE_STATES, setLive } from "../thread/window-testing.tsx";

/** The files drawn since last asked, and those whose lines were, in order. */
const counts = vi.hoisted(() => ({ files: [] as string[], lines: [] as string[] }));
vi.mock("../../ui/diff/FileDiff.tsx", async (original) => {
  const real = await original<typeof import("../../ui/diff/FileDiff.tsx")>();
  const FileDiff: typeof real.FileDiff = (props) => {
    counts.files.push(props.file.path);
    return <real.FileDiff {...props} />;
  };
  return { ...real, FileDiff };
});
vi.mock("../../ui/diff/Lines.tsx", async (original) => {
  const real = await original<typeof import("../../ui/diff/Lines.tsx")>();
  const { memo } = await import("react");
  // Drawn where any of what it is given moved, as the real one is.
  const Lines = memo((props: Parameters<typeof real.Lines>[0]) => {
    counts.lines.push(props.path);
    return <real.Lines {...props} />;
  });
  return { ...real, Lines };
});

// jsdom lays nothing out, so there is nowhere to take the view.
Element.prototype.scrollIntoView = () => {};

const threadId = "tthread00001";
const repository = "rrepo0000001";
const thread = {
  id: threadId,
  agentKey: "key-a",
  title: "Fix",
  place: { _tag: "active" },
  repositories: [
    { id: "mrepo0000001", repositoryId: repository, worktree: { _tag: "present", branch: "x" } },
  ],
} as unknown as Thread;

const PATHS = ["a.ts", "b.ts", "c.ts"];
const sha = (n: number) => n.toString(16).padStart(40, "0");
/** What the worktree holds: its trees compared, each file's edits, and what is said on lines. */
let now: {
  from: number;
  to: number;
  edits: Record<string, number>;
  listed: readonly string[];
  conversations: readonly LineThreadShown[];
  viewed: readonly string[];
};
const pairOf = (path: string) => `a:1>b${now.edits[path] ?? 0}:1`;
const comparison = () => ({ repository, from: sha(now.from), to: sha(now.to) });
const fileOf = (path: string): DiffFile => ({
  path,
  from: null,
  status: "modified",
  kind: "text",
  additions: 1,
  deletions: 1,
  pair: pairOf(path),
  test: false,
});
const linesOf = (path: string) => ({
  kind: "text",
  hunks: [
    {
      id: `hunk-${path}`,
      folded: 4,
      lines: [
        { kind: "del", text: "old", old: 5, new: null },
        { kind: "add", text: `new ${now.edits[path] ?? 0}`, old: null, new: 5 },
        { kind: "context", text: "same", old: 6, new: 6 },
      ],
    },
  ],
});
const compared = (shown: object) => [
  { membershipId: "mrepo0000001", shown: { _tag: "compared", comparison: shown } },
];
const answers: Record<string, (input: never) => unknown> = {
  thread: () => compared(comparison()),
  turns: () => [{ _tag: "taken", point: 3, at: 1 }],
  turn: () => compared({ repository, from: sha(900), to: sha(901), points: true }),
  // With whitespace hidden, a file counts fewer lines: only the reread list says so.
  files: ({ whitespace }: { whitespace: string }) => ({
    files: now.listed.map((path) => ({
      ...fileOf(path),
      additions: whitespace === "hidden" ? 1 : 7,
    })),
    next: null,
  }),
  file: ({ file }: { file: DiffFile }) => linesOf(file.path),
  viewed: () => now.viewed.map((path) => ({ repositoryId: repository, path, pair: pairOf(path) })),
  lineThreads: () => now.conversations,
  lines: ({ from, to }: { from: number; to: number }) =>
    Array.from({ length: to - from + 1 }, (_, at) => `unchanged ${from + at}`),
  restore: () => ({ restored: [] }),
};

beforeEach(() => {
  now = { from: 1, to: 100, edits: {}, listed: PATHS, conversations: [], viewed: [] };
});

async function open() {
  const code = backend((member, input) => ({
    ok: true,
    // Each answer is made anew, as one that crossed from the backend is.
    value: structuredClone(answers[member]?.(input as never) ?? null),
  }));
  for (const [member, value] of Object.entries(PAGE_STATES)) setLive(code.port, member, value);
  const frame = testFrame({ compact: false, endPanel: true });
  let go: (to: Partial<ThreadParams>) => void = () => {};
  setLive(code.port, "agents", { "key-a": { _tag: "open", running: true } });
  const page = await drawn(code.port, () => {
    const [params, setParams] = useState<Partial<ThreadParams>>({});
    const change = (next: Partial<ThreadParams>) => setParams((was) => ({ ...was, ...next }));
    go = change;
    return frame.wrap(
      <ThreadLocation.Provider value={{ params, change }}>
        <SidebarLayout
          sidebar={null}
          endPanelLabel="Panel"
          endPanel={<ReviewPanel thread={thread} />}
        >
          {null}
        </SidebarLayout>
      </ThreadLocation.Provider>,
    );
  });
  const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));
  await settle();
  let checks = 0;
  const section = (path: string) =>
    page.element.querySelector<HTMLElement>(`section[aria-label="${path}"]`) as HTMLElement;
  const edited = (...paths: string[]) => {
    now.to += 1;
    for (const path of paths) now.edits[path] = (now.edits[path] ?? 0) + 1;
  };
  /** What `what` draws: the files, and the files whose lines are. */
  const drew = async (what: () => unknown) => {
    counts.files = [];
    counts.lines = [];
    await act(async () => void what());
    await settle();
    return { files: counts.files.toSorted(), lines: [...new Set(counts.lines)].toSorted() };
  };
  return {
    code,
    gone: page.gone,
    section,
    drew,
    go: (to: Partial<ThreadParams>) => go(to),
    listed: () =>
      [...page.element.querySelectorAll(".code-file")].map((each) =>
        each.getAttribute("aria-label"),
      ),
    press: async (path: string, words: string) => {
      const found = button(section(path), words);
      if (found === undefined) throw new Error(`No ${words} in ${path}`);
      await act(async () => found.click());
      await settle();
    },
    /** The agent's edit, read as its turn goes on: once in 3 s, so once a test. */
    editInTurn: (path: string) => {
      edited(path);
      return drew(() => setLive(code.port, "localChanges", 1));
    },
    /** The agent's edits, read as a turn ends, with the conversations on lines. */
    edit: (...paths: string[]) => {
      edited(...paths);
      checks += 1;
      return drew(() => setLive(code.port, "checked", { [threadId]: checks }));
    },
    last: (member: string) => code.calls.findLast(([each]) => each === member)?.[1],
  };
}

const typed = (field: HTMLTextAreaElement, text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
const box = (section: HTMLElement) =>
  section.querySelector<HTMLTextAreaElement>(".code-comment-form textarea");

test("an edit draws the lines of the file it changed alone, and each other file once", async () => {
  const page = await open();
  expect(page.listed()).toEqual(PATHS);
  const { files, lines } = await page.editInTurn("b.ts");
  expect(page.section("b.ts").textContent).toContain("new 1");
  expect(lines).toEqual(["b.ts"]);
  // Once for the comparison that moved, not for each read that starts or lands.
  expect(files.filter((path) => path !== "b.ts")).toEqual(["a.ts", "c.ts"]);
});

test("Undo and unfolding after an edit to another file act on the comparison now on screen", async () => {
  const page = await open();
  await page.edit("b.ts");
  await page.press("a.ts", "Undo the change at line 5 of a.ts");
  expect(page.last("restore")).toMatchObject({
    target: { kind: "hunk", path: "a.ts", hunk: "hunk-a.ts", comparison: comparison() },
  });
  await page.press("a.ts", "Show unchanged lines");
  expect(page.last("lines")).toMatchObject({ path: "a.ts", comparison: comparison() });
  expect(page.section("a.ts").textContent).toContain("unchanged 4");
  // The branch took in main: the side compared from moved, no file's pair did.
  now.from += 1;
  await page.edit();
  expect(page.section("a.ts").textContent).toContain("unchanged 4");
  await page.press("a.ts", "Undo file a.ts");
  expect(page.last("restore")).toMatchObject({
    target: { kind: "file", path: "a.ts", source: sha(now.from) },
  });
});

test("a comment being written survives edits and is sent on the comparison now on screen", async () => {
  const page = await open();
  await page.press("a.ts", "Comment on line 5");
  const field = box(page.section("a.ts")) as HTMLTextAreaElement;
  await typed(field, "Why?");
  await page.edit("b.ts");
  await page.edit("c.ts");
  expect(box(page.section("a.ts"))).toBe(field);
  expect(field.value).toBe("Why?");
  expect(page.section("a.ts").querySelectorAll("[data-picked]")).toHaveLength(1);
  await page.press("a.ts", "Send");
  expect(page.last("comment")).toMatchObject({
    path: "a.ts",
    range: { side: "new", from: 5, to: 5 },
    text: "Why?",
    comparison: comparison(),
  });
  expect(box(page.section("a.ts"))).toBeNull();
});

test("a comment being written stays as the agent edits its file, on the lines it was begun on", async () => {
  const page = await open();
  await page.press("a.ts", "Comment on line 5");
  const field = box(page.section("a.ts")) as HTMLTextAreaElement;
  await typed(field, "Why?");
  const begun = { comparison: comparison(), pair: pairOf("a.ts") };
  await page.edit("a.ts");
  expect(box(page.section("a.ts"))).toBe(field);
  expect(field.value).toBe("Why?");
  expect(page.section("a.ts").textContent).toContain("new 0");
  await page.press("a.ts", "Send");
  expect(page.last("comment")).toMatchObject({ path: "a.ts", text: "Why?", ...begun });
  // Sent, the file is as the agent left it.
  expect(box(page.section("a.ts"))).toBeNull();
  expect(page.section("a.ts").textContent).toContain("new 1");
});

test("a comment being written stays as its file leaves the changes, in its place, until Send or Cancel", async () => {
  for (const [listed, shown] of [
    // Put back as it was; renamed; the only file there was.
    [["a.ts", "c.ts"], PATHS],
    [
      ["a.ts", "c.ts", "d.ts"],
      [...PATHS, "d.ts"],
    ],
    [[], ["b.ts"]],
  ] as const) {
    now.listed = PATHS;
    const page = await open();
    await page.press("b.ts", "Comment on line 5");
    const field = box(page.section("b.ts")) as HTMLTextAreaElement;
    await typed(field, "Why?");
    const begun = { comparison: comparison(), pair: pairOf("b.ts") };
    now.listed = listed;
    await page.edit();
    expect(page.listed()).toEqual(shown);
    expect(box(page.section("b.ts"))).toBe(field);
    expect(field.value).toBe("Why?");
    const sends = listed.length > 0;
    await page.press("b.ts", sends ? "Send" : "Cancel");
    if (sends) expect(page.last("comment")).toMatchObject({ path: "b.ts", text: "Why?", ...begun });
    expect(page.listed()).toEqual(shown.filter((path) => path !== "b.ts"));
    await page.gone();
  }
});

test("the agent's answer on a line shows at once, a reply being written kept", async () => {
  const asked = {
    id: "lfirst000001",
    repositoryId: repository,
    path: "a.ts",
    pair: pairOf("a.ts"),
    side: "new",
    from: 5,
    to: 5,
    quoted: "new 0",
    resolved: false,
    outdated: false,
    messages: [{ author: "person", text: "Why?", at: 1 }],
  } as unknown as LineThreadShown;
  now.conversations = [asked];
  const page = await open();
  const reply = page.section("a.ts").querySelector("textarea") as HTMLTextAreaElement;
  await typed(reply, "And then?");
  now.conversations = [
    { ...asked, messages: [...asked.messages, { author: "agent", text: "For speed.", at: 2 }] },
  ];
  await page.edit();
  expect(page.section("a.ts").textContent).toContain("For speed.");
  expect(page.section("a.ts").querySelector("textarea")).toBe(reply);
  expect(reply.value).toBe("And then?");
});

test("a file marked Viewed folds alone, and one that leaves the list and comes back is drawn", async () => {
  const page = await open();
  const folded = () => PATHS.filter((path) => page.section(path)?.dataset.folded !== undefined);
  now.viewed = ["a.ts"];
  await page.drew(() =>
    page.section("a.ts").querySelector<HTMLInputElement>(".code-viewed input")?.click(),
  );
  expect(folded()).toEqual(["a.ts"]);
  now.listed = ["a.ts", "c.ts"];
  await page.edit();
  expect(page.listed()).toEqual(["a.ts", "c.ts"]);
  now.listed = PATHS;
  await page.edit();
  expect(page.listed()).toEqual(PATHS);
  expect(page.section("b.ts").textContent).toContain("new 0");
  // Edited since it was viewed: its mark no longer holds.
  now.viewed = [];
  await page.edit("a.ts");
  expect(folded()).toEqual([]);
});

test("another layout, wrap, whitespace or turn draws every file's lines anew", async () => {
  const page = await open();
  for (const [setting, value] of [
    ["diffLayout", "split"],
    ["diffWrap", false],
    ["diffWhitespace", true],
  ] as const)
    expect((await page.drew(() => setLive(page.code.port, setting, value))).lines, setting).toEqual(
      PATHS,
    );
  expect(page.section("a.ts").querySelector(".code-diffstat")?.textContent).toBe("+1−1");
  await page.press("a.ts", "Undo the change at line 5 of a.ts");
  expect(page.last("restore")).toMatchObject({ target: { whitespace: "hidden" } });
  expect((await page.drew(() => page.go({ comparison: "turn" }))).lines).toEqual(PATHS);
  await page.press("a.ts", "Undo the change at line 5 of a.ts");
  expect(page.last("restore")).toMatchObject({ target: { comparison: { to: sha(901) } } });
  await page.drew(() => page.go({ comparison: "thread" }));
  await page.press("a.ts", "Undo the change at line 5 of a.ts");
  expect(page.last("restore")).toMatchObject({ target: { comparison: comparison() } });
});
