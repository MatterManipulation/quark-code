// @vitest-environment jsdom
// The whole thread's Changes on many repositories: each repository is read in
// a call of its own, a few at a time in the thread's order, and drawn in its
// place as its read lands, while one line says how many are still read.
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { Comparison } from "../../src/domain/diffs/shapes.ts";
import { choose } from "../../ui/git/chosen.ts";
import { ReviewPanel } from "../../ui/review/ReviewPanel.tsx";
import { backend, drawn } from "../thread/window-testing.tsx";

/** How often a problem was drawn; past `DRAWN_MOST` it stops, so drawing one
 * for ever is a failure here, not a test that never ends. */
const drew = vi.hoisted(() => ({ times: 0 }));
const DRAWN_MOST = 60;
vi.mock("@matter/ui", async (original) => {
  const ui = await original<typeof import("@matter/ui")>();
  return {
    ...ui,
    useSidebar: () => ({ endPanelCollapsed: false }),
    ProblemNotice: (props: Parameters<typeof ui.ProblemNotice>[0]) => {
      if (props.problem && ++drew.times > DRAWN_MOST)
        throw new Error("A problem was drawn for ever.");
      return <ui.ProblemNotice {...props} />;
    },
  };
});
globalThis.IntersectionObserver = class {
  observe() {}
  disconnect() {}
} as unknown as typeof IntersectionObserver;
Element.prototype.scrollIntoView ??= () => {};

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
  drew.times = 0;
});

const COUNT = 6;
const memberships = Array.from({ length: COUNT }, (_, n) => ({
  id: `mrepo${String(n).padStart(7, "0")}`,
  repositoryId: `rrepo${String(n).padStart(7, "0")}`,
  folder: `repo${n}`,
  worktree: { _tag: "present", branch: `code/b${n}`, base: "a".repeat(40), port: 4100 + n },
  setup: { _tag: "done", command: "none", notes: [] },
}));

test("each repository's changes land in its place, a few reads at a time", async () => {
  const waiting = new Map<string, () => void>();
  const code = backend((member, input) => {
    if (member === "thread") {
      const { membershipId } = input as { membershipId: string };
      const n = memberships.findIndex((each) => each.id === membershipId);
      const comparison = new Comparison({
        repository: memberships[n]?.repositoryId ?? "",
        from: "a".repeat(40),
        to: "b".repeat(40),
      });
      return new Promise((resolve) =>
        waiting.set(membershipId, () =>
          resolve({ ok: true, value: [{ membershipId, shown: { _tag: "compared", comparison } }] }),
        ),
      );
    }
    if (member === "files")
      return {
        ok: true,
        value: {
          files: [
            {
              path: `changed-in-${(input as { comparison: { repository: string } }).comparison.repository}.ts`,
              from: null,
              status: "added",
              kind: "text",
              additions: 1,
              deletions: 0,
              pair: "a>b",
              test: false,
            },
          ],
          next: null,
        },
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
    repositories: memberships.map((each, n) => ({ id: each.repositoryId, title: `service-${n}` })),
  }))
    await code.set(member, value);
  const window = await drawn(code.port, () => (
    <ReviewPanel
      thread={{ id: "tthread00001", agentKey: "key1", repositories: memberships } as never}
    />
  ));
  gone = window.gone;
  const names = () =>
    [...window.element.querySelectorAll(".code-review-section")].map((each) =>
      each.getAttribute("aria-label"),
    );
  const sectionOf = (n: number) =>
    window.element.querySelector(`.code-review-section[aria-label="service-${n}"]`);
  // Nothing is said changed before it is read: one line says how far.
  const progress = () => window.element.querySelector(".code-review-progress summary")?.textContent;
  expect(names()).toEqual([]);
  expect(progress()).toBe("Reading 6 of 6 repositories…");
  expect([...waiting.keys()]).toEqual(memberships.slice(0, 4).map((each) => each.id));
  // The second lands first: it is drawn, the others still counted as read.
  await act(async () => waiting.get(memberships[1]?.id ?? "")?.());
  await act(async () => {});
  expect(sectionOf(1)?.textContent).toContain("changed-in-rrepo0000001.ts");
  expect(names()).toEqual(["service-1"]);
  expect(progress()).toBe("Reading 5 of 6 repositories…");
  // Its place to read went to the next in order.
  expect(waiting.has(memberships[4]?.id ?? "")).toBe(true);
  expect(waiting.has(memberships[5]?.id ?? "")).toBe(false);
  for (const each of memberships) await act(async () => waiting.get(each.id)?.());
  await act(async () => waiting.get(memberships[5]?.id ?? "")?.());
  await act(async () => {});
  // Each in its place, in the thread's order.
  expect(names()).toEqual(memberships.map((_, n) => `service-${n}`));
  expect(progress()).toBeUndefined();
  for (let n = 0; n < COUNT; n++)
    expect(sectionOf(n)?.textContent).toContain(`changed-in-rrepo000000${n}.ts`);
});

// Picked in the details card before Changes has read it, a repository is gone
// to once its section is there, not lost while the first ones land.
test("a repository picked while Changes still reads it is gone to once its section is drawn", async () => {
  const waiting = new Map<string, () => void>();
  const code = backend((member, input) => {
    if (member === "thread") {
      const { membershipId } = input as { membershipId: string };
      const comparison = new Comparison({
        repository: memberships.find((each) => each.id === membershipId)?.repositoryId ?? "",
        from: "a".repeat(40),
        to: "b".repeat(40),
      });
      return new Promise((resolve) =>
        waiting.set(membershipId, () =>
          resolve({ ok: true, value: [{ membershipId, shown: { _tag: "compared", comparison } }] }),
        ),
      );
    }
    if (member === "files")
      return {
        ok: true,
        value: {
          files: [
            {
              path: "changed.ts",
              from: null,
              status: "added",
              kind: "text",
              additions: 1,
              deletions: 0,
              pair: "a>b",
              test: false,
            },
          ],
          next: null,
        },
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
    chosen: {},
    repositories: memberships.map((each, n) => ({ id: each.repositoryId, title: `service-${n}` })),
  }))
    await code.set(member, value);
  const scrolled: (string | null)[] = [];
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
    this: Element,
  ) {
    scrolled.push(this.getAttribute("data-section"));
  });
  const window = await drawn(code.port, () => (
    <ReviewPanel
      thread={{ id: "tthread00001", agentKey: "key1", repositories: memberships } as never}
    />
  ));
  gone = window.gone;
  const target = memberships[4]?.id ?? "";
  await act(async () => choose("tthread00001" as never, target as never));
  // The first ones land: the pick waits for its own.
  for (const each of memberships.slice(0, 4)) await act(async () => waiting.get(each.id)?.());
  await act(async () => {});
  expect(scrolled).toEqual([]);
  // Its section is drawn: Changes goes to it, once.
  await act(async () => waiting.get(target)?.());
  await act(async () => waiting.get(memberships[5]?.id ?? "")?.());
  await act(async () => {});
  expect(scrolled).toEqual([`code-section-${target}`]);
  scroll.mockRestore();
});

/** The panel on `memberships`, each repository's read held until the test
 * answers it: with nothing changed, as failed, or with what can't be decoded. */
async function heldReads(answer: "unchanged" | "failed" | "undecodable" = "unchanged") {
  const waiting = new Map<string, () => void>();
  const started: string[] = [];
  const code = backend((member, input) => {
    if (member !== "thread") return { ok: true, value: [] };
    const { membershipId } = input as { membershipId: string };
    started.push(membershipId);
    return new Promise((resolve) =>
      waiting.set(membershipId, () => {
        waiting.delete(membershipId);
        resolve(
          answer === "failed"
            ? ({ ok: false, error: { code: "STORE_FAILED", message: "No store" } } as never)
            : {
                ok: true,
                value:
                  answer === "undecodable"
                    ? [{ membershipId: 1 }]
                    : [{ membershipId, shown: { _tag: "unchanged" } }],
              },
        );
      }),
    );
  });
  for (const [member, value] of Object.entries({
    diffLayout: "stacked",
    diffWrap: true,
    diffWhitespace: false,
    diffHideTests: false,
    diffColors: "red-green",
    agents: {},
    checked: {},
    repositories: memberships.map((each, n) => ({ id: each.repositoryId, title: `service-${n}` })),
  }))
    await code.set(member, value);
  const window = await drawn(code.port, () => (
    <ReviewPanel
      thread={{ id: "tthread00001", agentKey: "key1", repositories: memberships } as never}
    />
  ));
  gone = window.gone;
  return { code, window, waiting, started };
}

test("a repository read and due again waits behind those still waiting for their first read", async () => {
  const { code, waiting, started } = await heldReads();
  expect(started).toEqual(memberships.slice(0, 4).map((each) => each.id));
  // News while the first four read: each is due again.
  await code.set("checked", { tthread00001: 1 });
  await act(async () => waiting.get(memberships[0]?.id ?? "")?.());
  // The next to read is the fifth, never yet read, not the first again.
  expect(started.slice(4)).toEqual([memberships[4]?.id]);
  await act(async () => waiting.get(memberships[1]?.id ?? "")?.());
  expect(started.slice(4)).toEqual([memberships[4]?.id, memberships[5]?.id]);
});

test("Try again reads every repository again through the same few at a time", async () => {
  const { window, waiting, started } = await heldReads("failed");
  for (let round = 0; round < 3; round++)
    for (const each of [...waiting.values()]) await act(async () => each());
  const before = started.length;
  const again = [...window.element.querySelectorAll("button")].find(
    (each) => each.textContent === "Try again",
  );
  expect(again).toBeDefined();
  await act(async () => again?.click());
  expect(started.length - before).toBe(4);
});

// A read that can't be decoded is a defect, whose problem is made anew at each
// draw: it is said once, and said again only for a new read.
test("a read that can't be decoded says so and draws no more, until Try again reads it again", async () => {
  const { window, waiting, started } = await heldReads("undecodable");
  for (let round = 0; round < 3; round++)
    for (const each of [...waiting.values()]) await act(async () => each());
  const said = () => window.element.querySelector(".code-review-note")?.textContent;
  expect(said()).toContain("Try again");
  const drawnOnce = drew.times;
  await act(async () => new Promise((done) => setTimeout(done, 50)));
  expect(drew.times).toBe(drawnOnce);
  // Each repository was read once; Try again reads them once more, and it is said again.
  expect(started).toHaveLength(COUNT);
  await act(async () =>
    [...window.element.querySelectorAll("button")]
      .find((each) => each.textContent === "Try again")
      ?.click(),
  );
  for (let round = 0; round < 3; round++)
    for (const each of [...waiting.values()]) await act(async () => each());
  expect(started).toHaveLength(2 * COUNT);
  expect(said()).toContain("Try again");
});
