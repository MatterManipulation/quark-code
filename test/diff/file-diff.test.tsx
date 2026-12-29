// @vitest-environment jsdom
import type { Read } from "@matter/sdk/window";
import { act, useState } from "react";
import { expect, test } from "vitest";
import type { DiffFile, FileDiff as FileLines } from "../../src/domain/diffs/shapes.ts";
import { type Picked, picked } from "../../ui/diff/diff-rows.ts";
import { FileDiff, type Layout } from "../../ui/diff/FileDiff.tsx";
import { mounted } from "../mounted.tsx";

let waits = false;
let sayNear = () => {};
// IntersectionObserver isn't jsdom's: a file asked to read when near is near at
// once, or, while `waits`, when `sayNear` is called.
globalThis.IntersectionObserver = class {
  constructor(private readonly seen: IntersectionObserverCallback) {}
  observe(target: Element) {
    const boundingClientRect = target.getBoundingClientRect();
    sayNear = () =>
      this.seen(
        [{ target, isIntersecting: true, boundingClientRect } as IntersectionObserverEntry],
        this as never,
      );
    if (!waits) sayNear();
  }
  unobserve() {}
  disconnect() {}
} as unknown as typeof IntersectionObserver;

const file = (fields: Partial<DiffFile> = {}): DiffFile => ({
  path: "src/search.ts",
  from: null,
  status: "modified",
  kind: "text",
  additions: 1,
  deletions: 2,
  pair: "a:100644>b:100644",
  test: false,
  ...fields,
});

/** Two lines removed and one added in their place, between unchanged ones. */
const replaced: FileLines = {
  kind: "text",
  hunks: [
    {
      id: "replaced-six",
      folded: 4,
      lines: [
        { kind: "context", text: "five", old: 5, new: 5 },
        { kind: "del", text: "old six", old: 6, new: null },
        { kind: "del", text: "old seven", old: 7, new: null },
        { kind: "add", text: "new six", old: null, new: 6 },
        { kind: "context", text: "eight", old: 8, new: 7 },
      ],
    },
  ],
};

const ready = (value: FileLines): Read<FileLines, never> => ({ kind: "ready", value });

async function draw(props: Partial<Parameters<typeof FileDiff>[0]> & { layout?: Layout } = {}) {
  const drawn = (next: Partial<Parameters<typeof FileDiff>[0]>) => (
    <FileDiff
      file={file()}
      diff={ready(replaced)}
      again={() => {}}
      layout="stacked"
      wrap={false}
      {...props}
      {...next}
    />
  );
  const { element: host, redraw } = await mounted(drawn({}));
  return { host, redraw: (next: Parameters<typeof drawn>[0]) => redraw(drawn(next)) };
}

/** The lines' code in reading order, their numbers left out. */
const texts = (host: HTMLElement) =>
  [...host.querySelectorAll("code")].map((each) => each.textContent ?? "");

test("stacked draws a replaced line's removals before its addition; split puts them side by side", async () => {
  const { host, redraw } = await draw();
  expect(texts(host)).toEqual(["five", "old six", "old seven", "new six", "eight"]);
  await redraw({ layout: "split" });
  // Each unchanged line on both sides; the first removal beside the addition.
  expect(texts(host)).toEqual([
    "five",
    "five",
    "old six",
    "new six",
    "old seven",
    "eight",
    "eight",
  ]);
});

test("a renamed file says where it was; a binary one and one too large aren't drawn as lines", async () => {
  const { host, redraw } = await draw({
    file: file({ path: "src/find.ts", from: "src/search.ts", status: "renamed" }),
  });
  expect(host.querySelector("header")?.textContent).toContain("src/search.ts → src/find.ts");
  expect(host.querySelector("header")?.textContent).toContain("Renamed");
  await redraw({ file: file({ kind: "binary", additions: 0, deletions: 0 }) });
  expect(host.textContent).toContain("A binary file");
  expect(texts(host)).toEqual([]);
  await redraw({ diff: ready({ kind: "large", bytes: 2_000_000 }) });
  expect(host.textContent).toContain("Too large to show here.");
  expect(texts(host)).toEqual([]);
});

test("a file not read yet says so, and one that failed offers Try again", async () => {
  let tries = 0;
  const { host, redraw } = await draw({ diff: { kind: "loading" } });
  expect(host.querySelector("[aria-busy='true']")?.textContent).toBe("Reading…");
  await redraw({
    diff: { kind: "failed", problem: { message: "Git took too long." } as never },
    again: () => {
      tries += 1;
    },
  });
  expect(host.textContent).toContain("Git took too long.");
  const button = [...host.querySelectorAll("button")].find(
    (each) => each.textContent === "Try again",
  );
  await act(async () => button?.click());
  expect(tries).toBe(1);
});

test("a file asks to be read once it nears the view, and folds away", async () => {
  let asked = 0;
  const { host } = await draw({
    diff: { kind: "idle" },
    onNear: () => {
      asked += 1;
    },
  });
  expect(asked).toBe(1);
  const fold = host.querySelector<HTMLButtonElement>("button[aria-label='Fold src/search.ts']");
  await act(async () => fold?.click());
  expect(host.textContent).not.toContain("Reading…");
  expect(host.querySelector("button[aria-label='Unfold src/search.ts']")).not.toBeNull();
});

test("each hunk's Undo names that hunk by its id in the diff drawn, in both layouts", async () => {
  const undone: [string, string][] = [];
  const later: FileLines = {
    kind: "text",
    hunks: [
      ...(replaced.kind === "text" ? replaced.hunks : []),
      {
        id: "added-twelve",
        folded: 3,
        lines: [{ kind: "add", text: "twelve", old: null, new: 12 }],
      },
    ],
  };
  const { host, redraw } = await draw({ diff: ready(later) });
  expect(host.querySelector("button[aria-label^='Undo the change']")).toBeNull();
  for (const layout of ["stacked", "split"] as const) {
    await redraw({ layout, undoHunk: (hunk, place) => undone.push([hunk, place]) });
    for (const place of ["line 12", "line 6"]) {
      const undo = host.querySelector<HTMLButtonElement>(
        `button[aria-label='Undo the change at ${place} of src/search.ts']`,
      );
      expect(undo).not.toBeNull();
      await act(async () => undo?.click());
    }
  }
  expect(undone).toEqual([
    ["added-twelve", "line 12"],
    ["replaced-six", "line 6"],
    ["added-twelve", "line 12"],
    ["replaced-six", "line 6"],
  ]);
});

/** A file whose lines take comments, with the box as the review panel draws one. */
function Commented({ layout, plain = false }: { layout: Layout; plain?: boolean }) {
  const [chosen, setChosen] = useState<Picked | null>(null);
  return (
    <FileDiff
      file={file()}
      diff={ready(replaced)}
      again={() => {}}
      layout={layout}
      wrap={false}
      plain={plain}
      commenting={{
        picked: chosen,
        pick: (at, extend) => setChosen((before) => picked(before, at, extend, 200)),
        box: chosen && <output>{`${chosen.side} ${chosen.from}-${chosen.to}`}</output>,
      }}
    />
  );
}

test("a line picked for a comment, and Shift to another, put the box under the last", async () => {
  const order = (host: HTMLElement) =>
    [...host.querySelectorAll("code, output")].map((each) => each.textContent ?? "");
  const expected = {
    stacked: {
      range: ["five", "old six", "old seven", "new six", "eight", "new 5-7"],
      removed: ["five", "old six", "old 6-6", "old seven", "new six", "eight"],
    },
    split: {
      range: ["five", "five", "old six", "new six", "old seven", "eight", "eight", "new 5-7"],
      removed: ["five", "five", "old six", "new six", "old 6-6", "old seven", "eight", "eight"],
    },
  };
  for (const layout of ["stacked", "split"] as const) {
    const { element: host } = await mounted(<Commented layout={layout} />);
    const button = (label: string) =>
      host.querySelector<HTMLButtonElement>(`button[aria-label='${label}']`);
    await act(async () => button("Comment on line 5")?.click());
    await act(async () =>
      button("Comment on line 7")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, shiftKey: true }),
      ),
    );
    expect(order(host)).toEqual(expected[layout].range);
    await act(async () => button("Comment on removed line 6")?.click());
    expect(order(host)).toEqual(expected[layout].removed);
    // An unchanged line takes one comment, on its new side, whatever the layout.
    expect(host.querySelectorAll("button[aria-label='Comment on line 7']")).toHaveLength(1);
    expect(host.querySelector("button[aria-label='Comment on removed line 8']")).toBeNull();
  }
});

test("a file folds when marked Viewed and opens when unmarked", async () => {
  const { host, redraw } = await draw({ foldedWhen: true });
  expect(host.querySelector("button[aria-label='Unfold src/search.ts']")).not.toBeNull();
  expect(host.querySelectorAll("code")).toHaveLength(0);
  await redraw({ foldedWhen: false });
  expect(host.querySelector("button[aria-label='Fold src/search.ts']")).not.toBeNull();
});

/** Runs with a file near only when told to, as a browser says it a frame late. */
async function watched(run: (near: () => Promise<void>) => Promise<void>) {
  waits = true;
  try {
    await run(() => act(async () => sayNear()));
  } finally {
    waits = false;
  }
}

/** The height kept for lines that aren't drawn, under the header: never the
 * section's own, which would turn off the browser's scroll anchoring. */
function roomKept(host: HTMLElement) {
  expect(host.querySelector("section")?.getAttribute("style")).toBeNull();
  return host.querySelector<HTMLElement>("section > :last-child")?.style.height;
}

test("a file that starts folded is its header alone, and unfolds away from the view without its lines", () =>
  watched(async (near) => {
    const { host, redraw } = await draw({ folded: true, onNear: () => {} });
    expect(roomKept(host)).toBe("");
    // jsdom lays nothing out, so it isn't in view: the room its lines take.
    await redraw({ folded: false });
    expect(texts(host)).toEqual([]);
    expect(roomKept(host)).toBe("120px");
    await redraw({ folded: true });
    expect(roomKept(host)).toBe("");
    await redraw({ folded: false });
    await near();
    expect(texts(host)).toHaveLength(5);
    expect(roomKept(host)).toBe("");
  }));

test("a file folded after its lines were drawn, as when ticked Viewed, unfolds away from the view without them", () =>
  watched(async (near) => {
    const { host, redraw } = await draw({ folded: false, onNear: () => {} });
    await near();
    expect(texts(host)).toHaveLength(5);
    // The press that folds it leaves the focus in its header.
    host.querySelector<HTMLElement>("section button")?.focus();
    await redraw({ folded: true });
    (document.activeElement as HTMLElement).blur();
    await redraw({ folded: false });
    expect(texts(host)).toEqual([]);
    expect(roomKept(host)).toBe("120px");
  }));

test("a file unfolded in view has its lines at once, before the browser says it is near", () =>
  watched(async () => {
    const { host, redraw } = await draw({ folded: true, onNear: () => {} });
    const section = host.querySelector<HTMLElement>("section");
    if (section) section.getBoundingClientRect = () => ({ top: 10, bottom: 200 }) as DOMRect;
    await redraw({ folded: false });
    expect(texts(host)).toHaveLength(5);
  }));

test("a conversation is drawn under the line it ends on in both layouts, and above when its line isn't drawn", async () => {
  const order = (host: HTMLElement) =>
    [...host.querySelectorAll("code, aside")].map((each) => each.textContent ?? "");
  const threads = new Map([
    ["new:6", <aside key="six">on new six</aside>],
    ["old:7", <aside key="seven">on old seven</aside>],
    ["new:40", <aside key="forty">on a line not shown</aside>],
  ]);
  const commenting = { picked: null, pick: () => {}, box: null, threads };
  const { host, redraw } = await draw({ commenting });
  expect(order(host)).toEqual([
    "on a line not shown",
    "five",
    "old six",
    "old seven",
    "on old seven",
    "new six",
    "on new six",
    "eight",
  ]);
  await redraw({ layout: "split" });
  expect(order(host)).toEqual([
    "on a line not shown",
    "five",
    "five",
    "old six",
    "new six",
    "on new six",
    "old seven",
    "on old seven",
    "eight",
    "eight",
  ]);
});

test("a file's path opens it at its first changed line where the panel offers it, and is words elsewhere", async () => {
  const asked: (number | undefined)[] = [];
  const { host, redraw } = await draw();
  expect(host.querySelector("button[aria-label='Open src/search.ts in your editor']")).toBeNull();
  await redraw({ openFile: (line) => asked.push(line) });
  const open = host.querySelector<HTMLButtonElement>(
    "button[aria-label='Open src/search.ts in your editor']",
  );
  await act(async () => open?.click());
  // The first line the new side shows: five, at 5.
  expect(asked).toEqual([5]);
});

test("on a compact page each hunk's Undo and the lines folded over it stay, in both layouts", async () => {
  const undone: [string, string][] = [];
  const { host, redraw } = await draw({
    plain: true,
    undoHunk: (hunk, place) => undone.push([hunk, place]),
  });
  for (const layout of ["stacked", "split"] as const) {
    await redraw({ layout });
    expect(host.querySelectorAll(".code-unfold")).toHaveLength(1);
    const undo = host.querySelector<HTMLButtonElement>(
      "button[aria-label='Undo the change at line 6 of src/search.ts']",
    );
    await act(async () => undo?.click());
  }
  expect(undone).toEqual([
    ["replaced-six", "line 6"],
    ["replaced-six", "line 6"],
  ]);
});

test.each(["stacked", "split"] as const)(
  "on a compact page a line's number is what comments on it, by the same name (%s)",
  async (layout) => {
    const { element: host } = await mounted(<Commented layout={layout} plain />);
    const button = (label: string) =>
      host.querySelector<HTMLButtonElement>(`button[aria-label='${label}']`);
    // Every line with a place takes one, its numbers inside.
    expect(
      [...host.querySelectorAll(".code-lines button[aria-label^='Comment on']")].map((each) =>
        each.getAttribute("aria-label"),
      ),
    ).toEqual([
      "Comment on line 5",
      "Comment on removed line 6",
      ...(layout === "split" ? ["Comment on line 6"] : []),
      "Comment on removed line 7",
      ...(layout === "split" ? [] : ["Comment on line 6"]),
      "Comment on line 7",
    ]);
    expect(button("Comment on line 5")?.textContent).toBe(layout === "split" ? "5" : "55");
    await act(async () => button("Comment on line 5")?.click());
    expect(host.querySelector("output")?.textContent).toBe("new 5-5");
    // A keyboard's Shift still takes the lines between.
    await act(async () =>
      button("Comment on line 7")?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, shiftKey: true }),
      ),
    );
    expect(host.querySelector("output")?.textContent).toBe("new 5-7");
  },
);

test("on a compact page a line that takes no comment has its numbers and no press", async () => {
  const { host } = await draw({
    plain: true,
    commenting: { picked: null, pick: () => {}, box: null, can: (at) => at.line === 5 },
  });
  expect(host.querySelectorAll(".code-lines button[aria-label^='Comment on']")).toHaveLength(1);
  expect(host.querySelectorAll(".code-number")).toHaveLength(10);
});
