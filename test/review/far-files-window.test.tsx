// @vitest-environment jsdom
// A long diff draws only what is near the view: a file far from it keeps its
// room and none of its lines, and draws them again as it comes near; and the
// files waiting to be read are each measured once to choose the nearest.
import { testWindowPort } from "@matter/testing";
import { act, useState } from "react";
import { afterEach, expect, test } from "vitest";
import { Comparison } from "../../src/domain/diffs/shapes.ts";
import { reviewService } from "../../src/review/service.ts";
import { RepositoryFiles } from "../../ui/review/Files.tsx";
import { FileReadPanel } from "../../ui/review/file-admission.tsx";
import { ThreadLocation } from "../../ui/thread/location.tsx";
import { drawn } from "../thread/window-testing.tsx";

/** Each file's observer, by its path: reports it near or far, as tall as given. */
const watching = new Map<string, (near: boolean, height?: number) => void>();
let measured = 0;
globalThis.IntersectionObserver = class {
  constructor(private readonly callback: IntersectionObserverCallback) {}
  label = "";
  observe(element: Element) {
    this.label = element.getAttribute("aria-label") ?? "";
    element.getBoundingClientRect = () => {
      measured++;
      return DOMRect.fromRect({ y: 2000, width: 100, height: 20 });
    };
    watching.set(this.label, (near, height) =>
      this.callback(
        [
          {
            isIntersecting: near,
            boundingClientRect: DOMRect.fromRect({ width: 100, height: height ?? 0 }),
          } as IntersectionObserverEntry,
        ],
        this as unknown as IntersectionObserver,
      ),
    );
  }
  disconnect() {
    watching.delete(this.label);
  }
} as unknown as typeof IntersectionObserver;

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
  watching.clear();
  measured = 0;
});

const shownFiles = async (count: number) => {
  const files = Array.from({ length: count }, (_, n) => ({
    path: `file${n}.ts`,
    from: null,
    status: "modified",
    kind: "text",
    additions: 3,
    deletions: 0,
    pair: "a>b",
    test: false,
  }));
  const run = testWindowPort();
  run.on(reviewService.files, () => ({ files, next: null }) as never);
  run.on(
    reviewService.file,
    ({ file }) =>
      ({
        kind: "text",
        hunks: [
          {
            id: "hunk",
            folded: 0,
            lines: [1, 2, 3].map((line) => ({
              kind: "add",
              text: `line ${line} of ${file.path}`,
              old: null,
              new: line,
            })),
          },
        ],
      }) as never,
  );
  run.on(reviewService.viewed, () => []);
  run.on(reviewService.lineThreads, () => []);
  let go = (_params: { file?: string; line?: number }) => {};
  const window = await drawn(run, () => {
    const [params, setParams] = useState<{ file?: string; line?: number }>({});
    go = setParams;
    return (
      <ThreadLocation.Provider value={{ params: params as never }}>
        <FileReadPanel>
          <RepositoryFiles
            threadId={"tthread00001" as never}
            membershipId={"mapp00000001" as never}
            comparison={
              new Comparison({
                repository: "rharbor00001",
                from: "a".repeat(40),
                to: "b".repeat(40),
              })
            }
            view={{
              layout: "stacked",
              wrap: true,
              whitespace: "shown",
              hideTests: false,
              colors: "red-green",
            }}
            nothing="No changes"
          />
        </FileReadPanel>
      </ThreadLocation.Provider>
    );
  });
  gone = window.gone;
  const hold = () => run.hold(reviewService.file);
  const section = (path: string) =>
    window.element.querySelector<HTMLElement>(`section[aria-label="${path}"]`);
  return { window, section, hold, link: (params: { file?: string; line?: number }) => go(params) };
};

test("a file far from the view keeps its room and none of its lines, until it comes near", async () => {
  const { section } = await shownFiles(3);
  for (let round = 0; round < 3; round++)
    await act(async () => {
      for (const near of watching.values()) near(true);
    });
  expect(section("file1.ts")?.textContent).toContain("line 3 of file1.ts");
  await act(async () => watching.get("file1.ts")?.(false, 140));
  expect(section("file1.ts")?.textContent).not.toContain("line 3 of file1.ts");
  expect(section("file1.ts")?.querySelectorAll(".code-line")).toHaveLength(0);
  expect(section("file1.ts")?.style.minHeight).toBe("140px");
  // Its header stays, with its name and Viewed.
  expect(section("file1.ts")?.textContent).toContain("file1.ts");
  expect(section("file0.ts")?.textContent).toContain("line 3 of file0.ts");
  await act(async () => watching.get("file1.ts")?.(true, 140));
  expect(section("file1.ts")?.textContent).toContain("line 3 of file1.ts");
  expect(section("file1.ts")?.style.minHeight).toBe("");
});

test("a file with lines picked to comment on stays drawn far from the view", async () => {
  const { section } = await shownFiles(2);
  for (let round = 0; round < 3; round++)
    await act(async () => {
      for (const near of watching.values()) near(true);
    });
  const comment = section("file1.ts")?.querySelector<HTMLButtonElement>(
    '[aria-label="Comment on line 2"]',
  );
  await act(async () => comment?.click());
  const box = section("file1.ts")?.querySelector(".code-comment-box");
  expect(box).not.toBeNull();
  await act(async () => watching.get("file1.ts")?.(false, 140));
  expect(section("file1.ts")?.querySelector(".code-comment-box")).toBe(box);
  expect(section("file1.ts")?.textContent).toContain("line 3 of file1.ts");
});

test("each file waiting to be read is measured once to choose the nearest", async () => {
  const { hold } = await shownFiles(60);
  const release = hold();
  measured = 0;
  await act(async () => {
    for (const near of watching.values()) near(true);
  });
  // Sorting by a measure taken in each comparison measured some 700 times.
  expect(measured).toBeLessThanOrEqual(60);
  await act(async () => release());
});

/** Draws every file, then takes file1 far from the view. */
const fileOneAway = async (shown: Awaited<ReturnType<typeof shownFiles>>) => {
  for (let round = 0; round < 3; round++)
    await act(async () => {
      for (const near of watching.values()) near(true);
    });
  expect(shown.section("file1.ts")?.textContent).toContain("line 3 of file1.ts");
};

test("a link to a line of a file far from the view draws it and takes the view to that line", async () => {
  const scrolled: Element[] = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
  const shown = await shownFiles(3);
  await fileOneAway(shown);
  await act(async () => watching.get("file1.ts")?.(false, 140));
  expect(shown.section("file1.ts")?.querySelectorAll(".code-line")).toHaveLength(0);
  await act(async () => shown.link({ file: "file1.ts", line: 2 }));
  const line = shown.section("file1.ts")?.querySelector('[data-new-line="2"]');
  expect(line).not.toBeNull();
  expect(scrolled).toContain(line);
  // Still named by the link, it stays drawn far from the view.
  await act(async () => watching.get("file1.ts")?.(false, 140));
  expect(shown.section("file1.ts")?.querySelector('[data-new-line="2"]')).not.toBeNull();
});

test("a file holding the focus stays drawn far from the view", async () => {
  const shown = await shownFiles(3);
  await fileOneAway(shown);
  shown
    .section("file1.ts")
    ?.querySelector<HTMLButtonElement>('[aria-label="Comment on line 2"]')
    ?.focus();
  await act(async () => watching.get("file1.ts")?.(false, 140));
  expect(shown.section("file1.ts")?.textContent).toContain("line 3 of file1.ts");
});
