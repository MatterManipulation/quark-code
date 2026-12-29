// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DiffLine, Hunk } from "../../src/domain/diffs/shapes.ts";
import { FileDiff } from "../../ui/diff/FileDiff.tsx";
import { type Layout, Lines } from "../../ui/diff/Lines.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

/** Hunks of ten added lines, twenty unchanged ones folded before each. */
const hunksOf = (count: number): Hunk[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `hunk-${index}`,
    folded: 20,
    lines: Array.from({ length: 10 }, (_, at): DiffLine => {
      const line = index * 30 + 21 + at;
      return { kind: "add", text: `added ${line}`, old: null, new: line };
    }),
  }));

/** The same lines with the unchanged ones before the first `count` hunks
 * replaced: more rows above the others, whose numbers stay. */
const replacedIn = (hunks: Hunk[], count: number): Hunk[] =>
  hunks.map((hunk, index) => {
    if (index >= count) return hunk;
    const numbers = Array.from({ length: 19 }, (_, at) => at + 2);
    const del = numbers.map(
      (at): DiffLine => ({ kind: "del", text: "before", old: index * 20 + at, new: null }),
    );
    const add = numbers.map(
      (at): DiffLine => ({ kind: "add", text: "after", old: null, new: index * 30 + at }),
    );
    return { ...hunk, folded: 1, lines: [...del, ...add, ...hunk.lines] };
  });

const draw = (props: Partial<Parameters<typeof Lines>[0]> = {}) =>
  act(async () =>
    root.render(
      <Lines
        path="package-lock.json"
        hunks={hunksOf(200)}
        layout="stacked"
        wrap
        unfolding={undefined}
        undoHunk={undefined}
        commenting={undefined}
        plain={false}
        whole={false}
        reach={undefined}
        {...props}
      />,
    ),
  );
const step = () => act(async () => vi.advanceTimersByTime(0));
const drawn = () => host.querySelectorAll(".code-line[data-kind]").length;
const line = (number: number) => host.querySelector(`[data-new-line="${number}"]`);
const page = () => host.innerHTML;

const rest = () => host.querySelector<HTMLElement>(".code-lines-rest");
/** The new number of the last line drawn. */
const lastLine = () =>
  Math.max(
    ...[...host.querySelectorAll<HTMLElement>("[data-new-line]")].map((each) =>
      Number(each.dataset.newLine),
    ),
  );
/** Folds and lines drawn: 2,200 of them in the file here. */
const rowsDrawn = () => host.querySelectorAll(".code-unfold, [data-new-line]").length;

test.each(["stacked", "split"] as Layout[])(
  "a long file is drawn from its top in steps, and ends as one drawn at once (%s)",
  async (layout) => {
    const undoHunk = () => {};
    await draw({ layout, undoHunk, whole: true });
    const atOnce = page();
    expect(rowsDrawn()).toBe(2_200);
    await act(async () => root.render(null));
    await draw({ layout, undoHunk });
    for (let before = 0; rest() !== null; await step()) {
      const added = rowsDrawn() - before;
      expect(added).toBeGreaterThan(400);
      expect(added).toBeLessThanOrEqual(500);
      before = rowsDrawn();
      // The scroll bar is as long as it will be.
      expect(rest()?.style.height).toBe(`${(2_200 - before) * 20}px`);
    }
    expect(page()).toBe(atOnce);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("a step draws its own rows alone", async () => {
  const commenting = { picked: null, pick: () => {}, box: null, can: vi.fn(() => true) };
  await draw({ commenting });
  while (rest() !== null) await step();
  expect(commenting.can).toHaveBeenCalledTimes(2_000);
});

test("a file closed as it is drawn is drawn no further", async () => {
  await draw();
  expect(vi.getTimerCount()).toBe(1);
  await act(async () => root.render(null));
  expect(vi.getTimerCount()).toBe(0);
});

test("a file of 500 rows is drawn at once", async () => {
  const lines = hunksOf(50).flatMap((hunk) => hunk.lines);
  await draw({ hunks: [{ id: "all", folded: 0, lines }] });
  expect(drawn()).toBe(500);
  expect(vi.getTimerCount()).toBe(0);
});

test.each([false, true])(
  "a hunk has one Undo, for all its lines, as they are being drawn (plain: %s)",
  async (plain) => {
    const undone: string[] = [];
    const lines = hunksOf(60).flatMap((hunk) => hunk.lines);
    const whole = lines.map((each, at) => ({ ...each, new: at + 1 }));
    await draw({
      plain,
      hunks: [{ id: "all", folded: 0, lines: whole }],
      undoHunk: (hunk, place) => undone.push(`${hunk}: ${place}`),
    });
    expect(rest()).not.toBeNull();
    await step();
    const buttons = host.querySelectorAll<HTMLElement>(".code-hunk-undo");
    expect(buttons).toHaveLength(1);
    buttons[0]?.click();
    expect(undone).toEqual(["all: lines 1–600"]);
  },
);

test("what is typed on the last line drawn stays, however many rows come above it", async () => {
  await draw();
  const last = lastLine();
  await act(async () => root.render(null));
  const threads = new Map([[`new:${last}`, <Draft key="draft" />]]);
  const commenting = { picked: null, pick: () => {}, box: null, threads };
  await draw({ commenting });
  const field = host.querySelector("input");
  await act(async () => host.querySelector<HTMLElement>(".code-line-threads button")?.click());
  const unfolding = {
    unfolded: { 1: Array(20).fill("unfolded") },
    problem: undefined,
    unfold: async () => {},
  };
  const changes = [
    { hunks: replacedIn(hunksOf(200), 5) },
    { hunks: replacedIn(hunksOf(200), 6) },
    { unfolding },
    { hunks: hunksOf(100) },
    { hunks: hunksOf(400) },
  ];
  // While it is being drawn, and once it is.
  for (const props of [...changes, ...changes]) {
    await draw({ commenting, ...props });
    expect(host.querySelector("input")).toBe(field);
    expect(field?.value).toBe("typed");
    await step();
  }
});

test("what is typed in a file that opened with 500 rows or fewer stays, however many come", async () => {
  const removed = Array.from(
    { length: 60 },
    (_, at): DiffLine => ({ kind: "del", text: "before", old: at + 1, new: null }),
  );
  const under = (count: number): Hunk[] => {
    const added = Array.from(
      { length: count },
      (_, at): DiffLine => ({ kind: "add", text: "after", old: null, new: at + 1 }),
    );
    return [{ id: "all", folded: 0, lines: [...added, ...removed] }];
  };
  const threads = new Map([["old:50", <Draft key="draft" />]]);
  const commenting = { picked: null, pick: () => {}, box: null, threads };
  await draw({ commenting, hunks: under(1) });
  const field = host.querySelector("input");
  await act(async () => host.querySelector<HTMLElement>(".code-line-threads button")?.click());
  for (const count of [80, 300, 900, 2]) {
    await draw({ commenting, hunks: under(count) });
    expect(host.querySelector("input")).toBe(field);
    expect(field?.value).toBe("typed");
    expect(drawn()).toBe(count + 60);
  }
});

test("a file read again as it is drawn goes on from where it was", async () => {
  await draw();
  const cleared = vi.spyOn(globalThis, "clearTimeout");
  await draw({ hunks: hunksOf(200) });
  // However often it is read, no step is put off.
  expect(cleared).not.toHaveBeenCalled();
  cleared.mockRestore();
  for (let reads = 0; reads < 10 && rest() !== null; reads += 1) {
    const before = lastLine();
    await draw({ hunks: replacedIn(hunksOf(200), reads % 2) });
    expect(line(before)).not.toBeNull();
    await step();
  }
  expect(rest()).toBeNull();
  // Once drawn, a file is drawn at once: nothing in view goes.
  await draw({ hunks: hunksOf(400) });
  expect(drawn()).toBe(4_000);
});

test("a line to reach is drawn at once, with those above it, and stays", async () => {
  const reach = { side: "new", line: 3_015 } as const;
  await draw();
  await draw({ reach });
  // In a fold: to the line after it.
  expect(line(3_021)).not.toBeNull();
  expect(rest()).not.toBeNull();
  const before = rowsDrawn();
  await draw();
  expect(rowsDrawn()).toBe(before);
  await draw({ reach: { side: "new", line: 21 } });
  expect(rowsDrawn()).toBe(before);
  await step();
  expect(rowsDrawn()).toBeGreaterThan(before);
  await act(async () => root.render(null));
  await draw({ hunks: replacedIn(hunksOf(200), 100), reach: { side: "old", line: 1_500 } });
  expect(host.querySelector('[data-old-line="1500"]')).not.toBeNull();
  expect(rest()).not.toBeNull();
  // Past the file's last line: to its end.
  await draw({ reach: { side: "new", line: 40_000 } });
  expect(line(6_000)).not.toBeNull();
  expect(rest()).toBeNull();
});

test("what is copied is drawn whole first, where it reaches lines to come", async () => {
  await draw();
  const copy = () => act(async () => document.dispatchEvent(new Event("copy")));
  const [first, second] = [line(21), line(22)];
  if (!first || !second) throw new Error("the first lines are drawn");
  const before = rowsDrawn();
  await copy();
  document.getSelection()?.setBaseAndExtent(first, 0, second, 1);
  await copy();
  expect(rowsDrawn()).toBe(before);
  document.getSelection()?.selectAllChildren(document.body);
  await copy();
  expect(rowsDrawn()).toBe(2_200);
  document.getSelection()?.removeAllRanges();
});

test("a long file come to from above is drawn in steps; from below at once, until it is folded", async () => {
  let near: (isIntersecting: boolean) => void = () => {};
  let watched: Element | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(say: (entries: unknown[]) => void) {
        near = (isIntersecting) =>
          say([{ target: watched, isIntersecting, boundingClientRect: { height: 900 } }]);
      }
      observe(target: Element) {
        watched = target;
      }
      unobserve() {}
      disconnect() {}
    },
  );
  const top = vi.spyOn(Element.prototype, "getBoundingClientRect");
  const hunks = hunksOf(200);
  const drawFile = (props: { folded?: boolean; revealLine?: number } = {}) =>
    act(async () =>
      root.render(
        <FileDiff
          file={{
            path: "package-lock.json",
            from: null,
            status: "modified",
            kind: "text",
            additions: 2_000,
            deletions: 0,
            pair: "",
            test: false,
          }}
          diff={{ kind: "ready", value: { kind: "text", hunks } }}
          again={() => {}}
          layout="stacked"
          wrap
          folded={false}
          onNear={() => {}}
          {...props}
        />,
      ),
    );
  const comeTo = async (from: number) => {
    top.mockReturnValue(new DOMRect(0, from, 900, 900));
    await act(async () => near(false));
    expect(drawn()).toBe(0);
    await act(async () => near(true));
    top.mockReturnValue(new DOMRect(0, 120, 900, 900));
  };
  await drawFile();
  await comeTo(120);
  expect(rest()).not.toBeNull();
  await comeTo(-4_000);
  expect(rest()).toBeNull();
  await drawFile({ folded: true });
  await drawFile();
  expect(rest()).not.toBeNull();
  await drawFile({ revealLine: 5_001 });
  expect(line(5_001)).not.toBeNull();
  expect(rest()).not.toBeNull();
  top.mockRestore();
  vi.unstubAllGlobals();
});

function Draft() {
  const [text, setText] = useState("");
  return (
    <>
      <input value={text} readOnly />
      <button type="button" onClick={() => setText("typed")}>
        Type
      </button>
    </>
  );
}
