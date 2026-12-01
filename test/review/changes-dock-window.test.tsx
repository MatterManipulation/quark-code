// @vitest-environment jsdom
// Changes' dock on a compact page: how many files are viewed, and the file
// before and after. Nothing of it on a computer.
import { testFrame } from "@matter/testing";
import { act, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { Comparison } from "../../src/domain/diffs/shapes.ts";
import { fileToward } from "../../ui/review/file-toward.ts";
import { ReviewPanel } from "../../ui/review/ReviewPanel.tsx";
import { backend, button, drawn } from "../thread/window-testing.tsx";

vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  useSidebar: () => ({ endPanelCollapsed: false }),
}));
globalThis.IntersectionObserver = class {
  observe() {}
  disconnect() {}
} as unknown as typeof IntersectionObserver;

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

const memberships = ["one", "two"].map((name, n) => ({
  id: `mrepo000000${n}`,
  repositoryId: `rrepo000000${n}`,
  folder: name,
  worktree: { _tag: "present", branch: "code/x", base: "a".repeat(40), port: 4100 + n },
  setup: { _tag: "done", command: "none", notes: [] },
}));
const file = (path: string) => ({
  path,
  from: null,
  status: "added",
  kind: "text",
  additions: 1,
  deletions: 0,
  pair: `a>${path}`,
  test: false,
});

async function changes(
  compact: boolean,
  paths: readonly string[],
  { repositories = 1, viewed = [] as readonly string[] } = {},
) {
  const code = backend((member, input) => {
    if (member === "thread") {
      const { membershipId } = input as { membershipId: string };
      const at = memberships.find((each) => each.id === membershipId);
      const comparison = new Comparison({
        repository: at?.repositoryId ?? "",
        from: "a".repeat(40),
        to: "b".repeat(40),
      });
      return {
        ok: true,
        value: [{ membershipId, shown: { _tag: "compared", comparison } }],
      };
    }
    if (member === "files") return { ok: true, value: { files: paths.map(file), next: null } };
    if (member === "viewed")
      return {
        ok: true,
        value: viewed.map((path) => ({ repositoryId: "rrepo0000000", path, pair: `a>${path}` })),
      };
    return { ok: true, value: [] };
  });
  for (const [member, value] of Object.entries({
    diffLayout: "stacked",
    diffWrap: true,
    diffWhitespace: false,
    diffHideTests: false,
    diffColors: "red-green",
    agents: {},
    checked: {},
    repositories: memberships.map(({ repositoryId, folder }) => ({
      id: repositoryId,
      title: folder,
    })),
  }))
    await code.set(member, value);
  let setFront: (front: boolean) => void = () => {};
  const frame = testFrame({ compact });
  const window = await drawn(code.port, () => {
    const [front, set] = useState(true);
    setFront = set;
    return frame.wrap(
      <ReviewPanel
        front={front}
        thread={
          {
            id: "tthread00001",
            agentKey: "key1",
            repositories: memberships.slice(0, repositories),
          } as never
        }
      />,
    );
  });
  gone = window.gone;
  await act(async () => {});
  await act(async () => {});
  const { element } = window;
  return {
    element,
    front: (on: boolean) => act(async () => setFront(on)),
    dock: () => element.querySelector<HTMLElement>(".matter-dock-foot > section"),
    page: () => element.querySelector<HTMLElement>(".code-review-body"),
  };
}

test("on a compact page the dock says how many are viewed, in place of the line over the files", async () => {
  const { dock, page } = await changes(true, ["a.ts", "b.ts", "c.ts"], { viewed: ["b.ts"] });
  expect(dock()?.getAttribute("aria-label")).toBe("Changes");
  expect(dock()?.textContent).toBe("1 of 3 viewed");
  expect(page()?.textContent).not.toContain("of 3 viewed");
  expect(
    [...(dock()?.querySelectorAll("button") ?? [])].map((each) => each.getAttribute("aria-label")),
  ).toEqual(["Previous file", "Next file"]);
});

test("its arrows take the view to the file before and after, under what stays at the top", async () => {
  const { element, page } = await changes(true, ["a.ts", "b.ts", "c.ts"]);
  const body = page() as HTMLElement;
  let top = 0;
  const went: number[] = [];
  body.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
  body.scrollBy = ((to: ScrollToOptions) => {
    top += to.top ?? 0;
    went.push(top);
  }) as typeof body.scrollBy;
  body.scrollTo = ((to: ScrollToOptions) => {
    top = to.top ?? 0;
    went.push(top);
  }) as typeof body.scrollTo;
  Object.defineProperty(body, "scrollHeight", { value: 2000 });
  for (const [at, each] of [...body.querySelectorAll("[data-anchor]")].entries())
    each.getBoundingClientRect = () => ({ top: 100 + at * 500 - top }) as DOMRect;
  const press = (name: string) => act(async () => button(element, name)?.click());
  await press("Next file");
  await press("Next file");
  await press("Next file");
  await press("Previous file");
  await press("Previous file");
  expect(went).toEqual([500, 1000, 2000, 1000, 500]);
});

test("several repositories: one dock, and the sum of their files", async () => {
  const { element, dock } = await changes(true, ["a.ts", "b.ts"], {
    repositories: 2,
    viewed: ["b.ts"],
  });
  expect(element.querySelectorAll(".matter-dock-foot > section")).toHaveLength(1);
  expect(dock()?.textContent).toBe("1 of 4 viewed");
  expect(dock()?.querySelectorAll("button")).toHaveLength(2);
});

test("none with another tab in front, nor where there is no other file to go to", async () => {
  const some = await changes(true, ["a.ts", "b.ts"]);
  await some.front(false);
  expect(some.dock()).toBeNull();
  await some.front(true);
  expect(some.dock()).not.toBeNull();
  await some.element.remove();
  await gone?.();
  const one = await changes(true, ["a.ts"]);
  expect(one.dock()).toBeNull();
});

test("on a computer the line stays over the files and there is no dock", async () => {
  const { element, page } = await changes(false, ["a.ts", "b.ts"]);
  expect(element.querySelector(".matter-dock-foot")).toBeNull();
  expect(page()?.querySelector(".code-hint")?.textContent).toBe("0 of 2 viewed");
  expect(button(element, "Next file")).toBeUndefined();
});

test("the file toward: the next one under the top, the one before it, or none", () => {
  expect(fileToward([0, 300, 700], 1)).toBe(300);
  expect(fileToward([-400, -100, 300], 1)).toBe(300);
  expect(fileToward([-400, -100, 300], -1)).toBe(-100);
  // Where a press left it, half a pixel off.
  expect(fileToward([-400, 0.5, 300], -1)).toBe(-400);
  expect(fileToward([-400, -0.5], 1)).toBeUndefined();
  expect(fileToward([0, 300], -1)).toBeUndefined();
});
