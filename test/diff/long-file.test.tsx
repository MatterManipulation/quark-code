// @vitest-environment jsdom
import { act, type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DiffLine, Hunk } from "../../src/domain/diffs/shapes.ts";
import type { Picked } from "../../ui/diff/diff-rows.ts";
import { FileDiff } from "../../ui/diff/FileDiff.tsx";
import { isLong, type Layout, Lines, LinkedLines, type Unfolding } from "../../ui/diff/Lines.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

// jsdom lays nothing out: a stretch is near the view when a test says so.
const seen = new Map<Element, (near: boolean) => void>();
const browsers = globalThis.IntersectionObserver;
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  globalThis.IntersectionObserver = class {
    get scrollMargin() {
      return "";
    }
    constructor(private readonly say: IntersectionObserverCallback) {}
    observe(target: Element) {
      seen.set(target, (isIntersecting) =>
        this.say(
          [
            { target, isIntersecting, boundingClientRect: target.getBoundingClientRect() },
          ] as unknown as IntersectionObserverEntry[],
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
  const picked: Picked = { side: "new", from: 1_551, to: 1_551 };
  const commenting = { picked, pick: () => {}, box: <Draft /> };
  await draw({ commenting });
  expect(drawn()).toBe(100);
  const field = host.querySelector("input");
  await act(async () => host.querySelector<HTMLElement>(".code-comment-box button")?.click());
  expect(field?.value).toBe("typed");
  await near(5, false);
  const unfolding: Unfolding = {
    unfolded: { 1531: Array(20).fill("unfolded"), 1: Array(20).fill("unfolded") },
    problem: undefined,
    unfold: async () => {},
  };
  await draw({ commenting, unfolding });
  expect(line(1_531)).not.toBeNull();
  expect(host.querySelector("input")).toBe(field);
  expect(field?.value).toBe("typed");
});

/** The same lines, with `count` removed ones more at the start of a hunk. */
const removedIn = (hunks: Hunk[], hunk: number, count: number): Hunk[] =>
  hunks.map((each, index) =>
    index !== hunk
      ? each
      : {
          ...each,
          lines: [
            ...Array.from(
              { length: count },
              (_, at): DiffLine => ({ kind: "del", text: "removed", old: 5_000 + at, new: null }),
            ),
            ...each.lines,
          ],
        },
  );

/** Types on the lines, draws the file as each of `then`, and says what is still typed. */
async function typedThrough(lines: readonly number[], first: Hunk[], then: readonly Hunk[][]) {
  const threads = new Map(lines.map((each) => [`new:${each}`, <Draft key="draft" />]));
  const commenting = { picked: null, pick: () => {}, box: null, threads };
  await draw({ hunks: first, commenting });
  const fields = [...host.querySelectorAll("input")];
  expect(fields).toHaveLength(lines.length);
  for (const button of host.querySelectorAll<HTMLElement>(".code-line-threads button"))
    await act(async () => button.click());
  for (const hunks of then) {
    await draw({ hunks, commenting });
    expect([...host.querySelectorAll("input")]).toEqual(fields);
    expect(fields.map((field) => field.value)).toEqual(lines.map(() => "typed"));
  }
}

test.each([
  ["in the stretch before", 12],
  ["just before the edge", 19],
  ["at the edge", 20],
  ["inside the stretch", 22],
])("what is typed beside a stretch's edge stays as lines come and go %s", async (_, hunk) => {
  // Stretches end at lines 600 and 900, and start at 621.
  const hunks = hunksOf(100);
  const without = hunks.map((each, index) =>
    index === hunk ? { ...each, lines: each.lines.slice(2) } : each,
  );
  await typedThrough([600, 625, 715, 900], hunks, [
    removedIn(hunks, hunk, 1),
    hunks,
    removedIn(hunks, hunk, 150),
    without,
    hunks,
  ]);
});

test("what is typed stays as the end of a hunk that starts its stretch goes", async () => {
  const hunks = removedIn(hunksOf(100), 12, 5);
  const without = hunks.map((each, index) =>
    index === 19 ? { ...each, lines: each.lines.slice(0, 5) } : each,
  );
  await typedThrough([625], hunks, [without, hunks]);
});

test("what is typed stays as a file grows past 400 lines and back", async () => {
  const short = hunksOf(40).map((each, index) =>
    index === 39 ? { ...each, lines: each.lines.slice(1) } : each,
  );
  const long = removedIn(short, 3, 6);
  await typedThrough([25, 600], short, [long, short]);
  await act(async () => root.render(null));
  await typedThrough([25, 600], long, [short, long]);
});

test("what is typed on picked lines stays as lines come in the stretch before", async () => {
  const commenting = {
    picked: { side: "new", from: 900, to: 900 } as Picked,
    pick: () => {},
    box: <Draft />,
  };
  // Drawn, then picked: the stretches it had are the ones held.
  await draw({ commenting: { ...commenting, picked: null } });
  await draw({ commenting });
  const field = host.querySelector("input");
  await act(async () => host.querySelector<HTMLElement>(".code-comment-box button")?.click());
  await draw({ commenting, hunks: removedIn(hunksOf(100), 12, 1) });
  expect(host.querySelector("input")).toBe(field);
  expect(field?.value).toBe("typed");
});

test("with nothing typed, a file is drawn in stretches once it grows long, and leaves the page once short", async () => {
  const drawFile = (count: number) => {
    const value = { kind: "text", hunks: hunksOf(count) } as const;
    return act(async () =>
      root.render(
        <FileDiff
          file={{
            path: "package-lock.json",
            from: null,
            status: "modified",
            kind: "text",
            additions: count * 10,
            deletions: 0,
            pair: "",
            test: false,
          }}
          diff={{ kind: "ready", value } as Parameters<typeof FileDiff>[0]["diff"]}
          again={() => {}}
          layout="stacked"
          wrap
          onNear={() => {}}
          commenting={{ picked: null, pick: () => {}, box: null, threads: new Map() }}
          kept={isLong(value)}
        />,
      ),
    );
  };
  const file = () => host.querySelector(".code-file") as Element;
  await drawFile(5);
  await act(async () => seen.get(file())?.(true));
  expect(drawn()).toBe(50);
  await drawFile(2_000);
  // The file itself, and its stretches.
  expect(seen.size).toBe(1 + 200);
  expect(drawn()).toBe(0);
  await drawFile(5);
  expect(seen.size).toBe(1);
  expect(drawn()).toBe(50);
  file().getBoundingClientRect = () => ({ height: 1_100 }) as DOMRect;
  await act(async () => seen.get(file())?.(false));
  expect(drawn()).toBe(0);
});

test("with nothing typed, no stretch outgrows a hundred lines however often lines are added", async () => {
  for (let edit = 0; edit <= 200; edit += 1)
    await draw({ hunks: removedIn(hunksOf(100), 50, edit * 25) });
  for (const say of [...seen.values()]) await act(async () => say(true));
  expect(drawn()).toBe(6_000);
  const sizes = [...seen.keys()].map((each) => each.querySelectorAll(".code-line").length);
  expect(sizes).toEqual(Array(60).fill(100));
});

test("a long file is drawn whole where a browser can't say what nears the view inside a scroller", async () => {
  const { prototype } = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  expect("scrollMargin" in prototype).toBe(true);
  await draw({});
  expect(drawn()).toBe(1_000);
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

test.each([{ layout: "split" }, { wrap: false }] as const)(
  "the line at the top of the view stays there, drawn, as the file is drawn anew: %o",
  async (props) => {
    const inView = (lines: ReactNode) => <div className="code-review-body">{lines}</div>;
    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    spy.mockImplementation(function (this: HTMLElement) {
      const number = Number(this.dataset.newLine);
      const isAnew = this.closest('[data-layout="stacked"][data-wrap]') === null;
      const top = isAnew ? 640 : 40;
      if (this.className === "code-lines") return new DOMRect(0, -9_000, 900, 90_000);
      return number ? new DOMRect(0, top + (number - 1_521) * 20, 900, 20) : new DOMRect();
    });
    await draw({}, inView);
    await near(5);
    await draw(props, inView);
    spy.mockRestore();
    expect(host.querySelector(".code-review-body")?.scrollTop).toBe(600);
    // With those around it, so none in view is seen empty.
    for (const each of [1_221, 1_521, 1_821]) expect(line(each)).not.toBeNull();
    expect(line(2_121)).toBeNull();
  },
);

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
