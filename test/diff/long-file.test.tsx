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

/** The same lines, with `count` removed ones more at the start of a hunk. */
const removedIn = (hunks: Hunk[], hunk: number, count: number): Hunk[] =>
  hunks.map((each, index) => {
    if (index !== hunk) return each;
    const removed = Array.from(
      { length: count },
      (_, at): DiffLine => ({ kind: "del", text: "removed", old: 5_000 + at, new: null }),
    );
    return { ...each, lines: [...removed, ...each.lines] };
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
        {...props}
      />,
    ),
  );
const step = () => act(async () => vi.advanceTimersByTime(0));
const drawn = () => host.querySelectorAll(".code-line[data-kind]").length;
const line = (number: number) => host.querySelector(`[data-new-line="${number}"]`);
const page = () => host.innerHTML;

test.each(["stacked", "split"] as Layout[])(
  "a long file is drawn from its top in steps, and ends as one drawn at once (%s)",
  async (layout) => {
    const undoHunk = () => {};
    await draw({ layout, undoHunk, whole: true });
    const atOnce = page();
    await act(async () => root.render(null));
    await draw({ layout, undoHunk });
    const steps = [host.querySelectorAll("[data-new-line]").length];
    while (host.querySelector(".code-lines-rest")) {
      await step();
      steps.push(host.querySelectorAll("[data-new-line]").length);
    }
    // 2,200 rows, 500 a step: 11 of them a hunk, one its fold.
    expect(steps).toEqual([454, 909, 1_363, 1_818, 2_000]);
    expect(page()).toBe(atOnce);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("a file of 500 rows is drawn at once", async () => {
  const lines = hunksOf(50).flatMap((hunk) => hunk.lines);
  await draw({ hunks: [{ id: "all", folded: 0, lines }] });
  expect(drawn()).toBe(500);
  expect(vi.getTimerCount()).toBe(0);
});

test("a hunk's Undo is for all its lines while they are being drawn", async () => {
  const undone: string[] = [];
  const lines = hunksOf(60).flatMap((hunk) => hunk.lines);
  const whole = lines.map((each, at) => ({ ...each, new: at + 1 }));
  await draw({
    hunks: [{ id: "all", folded: 0, lines: whole }],
    undoHunk: (hunk, place) => undone.push(`${hunk}: ${place}`),
  });
  expect(drawn()).toBe(500);
  host.querySelector<HTMLElement>(".code-hunk-undo")?.click();
  expect(undone).toEqual(["all: lines 1–600"]);
});

test("what is typed on the last line drawn stays, however the lines above it change", async () => {
  // The 500th row: the 45th hunk's fourth line.
  const last = 45 * 30 + 24;
  const threads = new Map([[`new:${last}`, <Draft key="draft" />]]);
  const commenting = { picked: null, pick: () => {}, box: null, threads };
  await draw({ commenting });
  expect(line(last)).not.toBeNull();
  expect(line(last + 1)).toBeNull();
  const field = host.querySelector("input");
  await act(async () => host.querySelector<HTMLElement>(".code-line-threads button")?.click());
  const unfolding = {
    unfolded: { 1: Array(20).fill("unfolded") },
    problem: undefined,
    unfold: async () => {},
  };
  for (const props of [
    { hunks: removedIn(hunksOf(200), 3, 120) },
    { unfolding },
    {
      hunks: hunksOf(200).map((hunk, at) =>
        at === 3 ? { ...hunk, lines: hunk.lines.slice(5) } : hunk,
      ),
    },
    { hunks: hunksOf(46) },
    { hunks: hunksOf(400) },
  ]) {
    await draw({ commenting, ...props });
    expect(host.querySelector("input")).toBe(field);
    expect(field?.value).toBe("typed");
  }
});

test("another layout, or a last line gone, draws the rest at once: nothing drawn is taken away", async () => {
  await draw();
  await draw({ layout: "split" });
  expect(host.querySelectorAll("[data-new-line]")).toHaveLength(2_000);
  await draw();
  expect(drawn()).toBe(2_000);
  await act(async () => root.render(null));
  await draw();
  await draw({ hunks: hunksOf(200).filter((_, at) => at !== 45) });
  expect(drawn()).toBe(1_990);
});

test("what is copied before all is drawn is copied whole", async () => {
  await draw();
  expect(drawn()).toBeLessThan(500);
  await act(async () => document.dispatchEvent(new Event("copy")));
  expect(drawn()).toBe(2_000);
});

test("a long file come to from above is drawn in steps; from below, or for a line of it, at once", async () => {
  let near: (isIntersecting: boolean) => void = () => {};
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(say: (entries: unknown[]) => void) {
        near = (isIntersecting) => say([{ isIntersecting, boundingClientRect: { height: 900 } }]);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const top = vi.spyOn(Element.prototype, "getBoundingClientRect");
  const drawFile = (revealLine?: number) =>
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
          onNear={() => {}}
          {...(revealLine === undefined ? {} : { revealLine, kept: true })}
        />,
      ),
    );
  const hunks = hunksOf(200);
  await drawFile();
  for (const [from, lines] of [
    [120, 454],
    [-4_000, 2_000],
    [120, 454],
  ] as const) {
    top.mockReturnValue(new DOMRect(0, from, 900, 900));
    expect(drawn()).toBe(0);
    await act(async () => near(true));
    expect(drawn()).toBe(lines);
    await act(async () => near(false));
  }
  await drawFile(5_000);
  expect(line(5_000)).toBeNull();
  expect(line(5_001)).not.toBeNull();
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
