// @vitest-environment jsdom
import { act, type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { DiffLine, Hunk } from "../../src/domain/diffs/shapes.ts";
import type { Picked } from "../../ui/diff/diff-rows.ts";
import { type Layout, Lines, LinkedLines, type Unfolding } from "../../ui/diff/Lines.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

// jsdom lays nothing out: a stretch is near the view when a test says so.
const seen = new Map<Element, (near: boolean) => void>();
const browsers = globalThis.IntersectionObserver;
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  globalThis.IntersectionObserver = class {
    constructor(private readonly say: IntersectionObserverCallback) {}
    observe(target: Element) {
      seen.set(target, (isIntersecting) =>
        this.say(
          [{ target, isIntersecting }] as unknown as IntersectionObserverEntry[],
          this as never,
        ),
      );
    }
    unobserve(target: Element) {
      seen.delete(target);
    }
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  globalThis.IntersectionObserver = browsers;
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

const draw = (props: Partial<Parameters<typeof Lines>[0]>, around = (lines: ReactNode) => lines) =>
  act(async () =>
    root.render(
      around(
        <Lines
          path="package-lock.json"
          hunks={hunksOf(100)}
          layout="stacked"
          wrap
          unfolding={undefined}
          undoHunk={undefined}
          commenting={undefined}
          plain={false}
          {...props}
        />,
      ),
    ),
  );
const near = (stretch: number, isNear = true) =>
  act(async () => [...seen.values()][stretch]?.(isNear));
const drawn = () => host.querySelectorAll(".code-line[data-kind]").length;
const line = (number: number) => host.querySelector(`[data-new-line="${number}"]`);

test.each(["stacked", "split"] as Layout[])(
  "a long file's lines are drawn a hundred at a time, as they near the view (%s)",
  async (layout) => {
    const perRow = layout === "split" ? 2 : 1;
    await draw({ layout });
    expect(seen.size).toBe(10);
    expect(drawn()).toBe(0);
    await near(3);
    expect(drawn()).toBe(100 * perRow);
    expect(line(30 * 30 + 21)).not.toBeNull();
    // Away again, they leave the room they took.
    const stretch = [...seen.keys()][3];
    if (stretch) stretch.getBoundingClientRect = () => ({ height: 2_040 }) as DOMRect;
    await near(3, false);
    expect(drawn()).toBe(0);
    expect([...seen.keys()].map((each) => (each.firstChild as HTMLElement).style.height)).toEqual(
      // Ten hunks and their folds, but for the one drawn, whose height is known.
      Array.from({ length: 10 }, (_, at) => (at === 3 ? "2040px" : "2200px")),
    );
  },
);

test("a file of 400 lines is drawn whole, as its rows alone", async () => {
  await draw({ hunks: hunksOf(40) });
  expect(seen.size).toBe(0);
  expect(drawn()).toBe(400);
  expect(
    [...(host.querySelector(".code-lines")?.children ?? [])].map((each) => each.className),
  ).toEqual(hunksOf(40).flatMap(() => ["code-hunk-tools", ...Array(10).fill("code-line")]));
});

test("what is typed on a line stays, away from the view and as lines above it are unfolded", async () => {
  const picked: Picked = { side: "new", from: 1_521, to: 1_521 };
  const commenting = { picked, pick: () => {}, box: <Draft /> };
  await draw({ commenting });
  expect(drawn()).toBe(100);
  const field = host.querySelector("input");
  await act(async () => host.querySelector<HTMLElement>(".code-comment-box button")?.click());
  expect(field?.value).toBe("typed");
  await near(5, false);
  const unfolding: Unfolding = {
    unfolded: { 1501: Array(20).fill("unfolded"), 1: Array(20).fill("unfolded") },
    problem: undefined,
    unfold: async () => {},
  };
  await draw({ commenting, unfolding });
  expect(line(1_501)).not.toBeNull();
  expect(host.querySelector("input")).toBe(field);
  expect(field?.value).toBe("typed");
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

test("the lines a link names are drawn, and those above them that would move them", async () => {
  await draw({}, (lines) => (
    <LinkedLines value={{ path: "package-lock.json", side: "new", from: 1_521, to: 1_522 }}>
      {lines}
    </LinkedLines>
  ));
  expect(line(1_521)).not.toBeNull();
  expect(line(1_220)).toBeNull();
  expect(line(1_221)).not.toBeNull();
  expect(drawn()).toBe(200);
});

test("selected text is drawn whole to be copied, and only then", async () => {
  await draw({});
  await near(1);
  await near(8);
  const [from, to] = [line(321), line(2_421)];
  if (!from || !to) throw new Error("the lines near the view are drawn");
  document.getSelection()?.setBaseAndExtent(from, 0, to, 1);
  expect(drawn()).toBe(200);
  await act(async () => document.dispatchEvent(new Event("copy", { bubbles: true })));
  // jsdom's `containsNode` takes the stretches around it too; a browser's doesn't.
  for (const between of [621, 1_221, 2_121]) expect(line(between)).not.toBeNull();
  document.getSelection()?.removeAllRanges();
});

test("a hunk longer than a stretch has one Undo, at its start, for all its lines", async () => {
  const undone: string[] = [];
  const lines = hunksOf(60).flatMap((hunk) => hunk.lines);
  const whole = lines.map((each, at) => ({ ...each, new: at + 1 }));
  await draw({
    hunks: [{ id: "all", folded: 0, lines: whole }],
    undoHunk: (hunk, place) => undone.push(`${hunk}: ${place}`),
  });
  for (const at of seen.keys()) await act(async () => seen.get(at)?.(true));
  expect(drawn()).toBe(600);
  const buttons = host.querySelectorAll<HTMLElement>(".code-hunk-undo");
  expect(buttons).toHaveLength(1);
  buttons[0]?.click();
  expect(undone).toEqual(["all: lines 1–600"]);
});
