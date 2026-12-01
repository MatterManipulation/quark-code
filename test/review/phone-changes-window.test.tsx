// @vitest-environment jsdom
// Changes on a compact page, as it was drawn: the thread's one Git act in its
// dock, named for the repository in view, what it says shown there too; a
// file's row its name, its folder quiet, its lines and its tick; Show, the
// tree and Undo still there, out of the way.
import { testClient, testFrame } from "@matter/testing";
import { act, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { Comparison } from "../../src/domain/diffs/shapes.ts";
import { ActLink, makeActLink } from "../../ui/git/act-link.ts";
import { GitButton } from "../../ui/git/GitButton.tsx";
import { ReviewPanel } from "../../ui/review/ReviewPanel.tsx";
import { Header } from "../../ui/thread/Header.tsx";
import { type Answer, backend, button, drawn } from "../thread/window-testing.tsx";

vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  useSidebar: () => ({ endPanelCollapsed: false, showEndPanel: () => {} }),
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

const HEAD = "c".repeat(40);
const memberships = ["matter", "quarks"].map((name, n) => ({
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
  additions: 5,
  deletions: 1,
  pair: `a>${path}`,
  test: false,
});
const CHANGED = { _tag: "changes", files: 1, unpushed: null };
const UNPUSHED = { _tag: "unpushed", head: HEAD, branch: "code/x", commits: 1 };
const refusal = (code: string, detail: object = {}): Answer => ({
  ok: false,
  error: { code, message: "Git didn't push.", detail } as never,
});

async function page({
  compact = true,
  paths = ["area/one.ts", "two.ts"] as readonly string[],
  repositories = 1,
  titles = memberships.map(({ folder }) => folder),
  standing = (_membership: string): unknown => CHANGED,
  push = async (): Promise<Answer> => ({ ok: true, value: { commit: HEAD, branch: "code/x" } }),
} = {}) {
  const code = backend(async (member, input) => {
    const { membershipId = "" } = (input ?? {}) as { membershipId?: string };
    switch (member) {
      case "thread": {
        const at = memberships.find((each) => each.id === membershipId);
        const comparison = new Comparison({
          repository: at?.repositoryId ?? "",
          from: "a".repeat(40),
          to: "b".repeat(40),
        });
        return { ok: true, value: [{ membershipId, shown: { _tag: "compared", comparison } }] };
      }
      case "files":
        return { ok: true, value: { files: paths.map(file), next: null } };
      case "standing":
        return { ok: true, value: standing(membershipId) };
      case "push":
        return push();
      case "discoverPrs":
        return { ok: true, value: {} };
      default:
        return { ok: true, value: [] };
    }
  });
  for (const [member, value] of Object.entries({
    diffLayout: "stacked",
    diffWrap: true,
    diffWhitespace: false,
    diffHideTests: false,
    diffColors: "red-green",
    agents: {},
    checked: {},
    connections: [],
    stillWaiting: [],
    prStatuses: {},
    watches: {},
    repositories: memberships.map(({ repositoryId }, n) => ({
      id: repositoryId,
      title: titles[n],
      trust: { _tag: "untrusted" },
    })),
  }))
    await code.set(member, value);
  const thread = {
    id: "tthread00001",
    agentKey: "key1",
    title: "Fix it",
    place: { _tag: "active" },
    repositories: memberships.slice(0, repositories),
  } as never;
  const frame = testFrame({ compact });
  let setFront: (front: boolean) => void = () => {};
  const window = await drawn(
    code.port,
    () => {
      const [link] = useState(makeActLink);
      const [front, set] = useState(true);
      setFront = set;
      return (
        <ActLink.Provider value={link}>
          {frame.wrap(
            <>
              <Header
                thread={thread}
                actions={<GitButton thread={thread} client={testClient()} />}
              />
              <ReviewPanel thread={thread} front={front} />
            </>,
          )}
        </ActLink.Provider>
      );
      // A phone is at no thread's computer.
    },
    {},
    !compact,
  );
  gone = window.gone;
  for (let i = 0; i < 4; i++) await act(async () => {});
  const { element } = window;
  const dock = () => element.querySelector<HTMLElement>(".matter-dock-foot > section");
  return {
    ...code,
    ...window,
    acts: frame.actions,
    dock,
    lead: () => dock()?.querySelector<HTMLElement>(".matter-dock-lead button") ?? null,
    press: (name: string) => act(async () => button(element, name)?.click()),
    sheet: () => frame.actions().lead?.label,
    said: () => element.querySelector<HTMLElement>(".code-act-said"),
    header: () => element.querySelector<HTMLElement>(".code-thread-said"),
    body: () => element.querySelector<HTMLElement>(".code-review-body") as HTMLElement,
    front: (on: boolean) => act(async () => setFront(on)),
    pushes: () => code.calls.filter(([name]) => name === "push").map(([, input]) => input),
    /** Scrolls so that the section at `at` is the one in view. */
    view: (at: number) =>
      act(async () => {
        const body = element.querySelector<HTMLElement>(".code-review-body") as HTMLElement;
        body.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
        for (const [n, each] of [...body.querySelectorAll("[data-section]")].entries())
          each.getBoundingClientRect = () => ({ top: 100 + (n - at) * 900 }) as DOMRect;
        body.dispatchEvent(new Event("scroll"));
        await new Promise((done) => setTimeout(done, 40));
      }),
  };
}

test("the header's Git act is the dock's too, in words, and opens its dialog", async () => {
  const { dock, lead, sheet, element, acts } = await page();
  expect(dock()?.textContent).toBe("0 of 2 viewedCommit");
  // It waits for the person in both, which lights the title's dot.
  for (const each of [acts().lead, acts().dock]) expect(each).toMatchObject({ waiting: true });
  expect(lead()?.querySelector("svg")).toBeNull();
  // One act: the sheet's is the same.
  expect(sheet()).toBe("Commit");
  await act(async () => lead()?.click());
  expect(element.querySelector('[role="dialog"]')).not.toBeNull();
});

test("off, it says why over the dock; with no file to go to the act is there alone", async () => {
  const { dock, lead } = await page({ paths: [], standing: () => ({ _tag: "nothing" }) });
  expect(dock()?.textContent).toBe("Commit");
  expect(lead()?.getAttribute("aria-disabled")).toBe("true");
  await act(async () => lead()?.click());
  expect(dock()?.querySelector('[role="status"]')?.textContent).toBe("Nothing to commit");
});

test("a push is busy in the dock, and what refused it is said in Changes, where the person is", async () => {
  let end: (answer: Answer) => void = () => {};
  const { lead, said, header, pushes } = await page({
    standing: () => UNPUSHED,
    push: () =>
      new Promise((done) => {
        end = done;
      }),
  });
  await act(async () => lead()?.click());
  expect(lead()?.textContent).toBe("Pushing…");
  expect(lead()?.getAttribute("aria-busy")).toBe("true");
  await act(async () =>
    end(refusal("GIT_REFUSED", { output: "pre-push: two tests fail", command: "git push origin" })),
  );
  expect(said()?.textContent).toContain("Git didn't push.");
  expect(said()?.textContent).toContain("pre-push: two tests fail");
  expect(said()?.textContent).toContain("git push origin");
  expect(header()?.textContent).toBe("");
  expect(pushes()).toHaveLength(1);
});

test.each(["REPOSITORY_UNTRUSTED", "GIT_SETTINGS_UNTRUSTED"])(
  "refused for trust (%s), Changes offers it: the banner is under the panel",
  async (refused) => {
    const { lead, said, calls } = await page({
      standing: () => UNPUSHED,
      push: async () => refusal(refused, { settings: [], path: "/w" }),
    });
    await act(async () => lead()?.click());
    await act(async () => {});
    const trust = button(said() as HTMLElement, "Trust matter…");
    expect(trust).toBeDefined();
    await act(async () => trust?.click());
    expect(calls).toContainEqual(["trust", { id: "rrepo0000000" }]);
  },
);

test("with Changes put away, what it says is the header's again", async () => {
  const { lead, said, header, front } = await page({
    standing: () => UNPUSHED,
    push: async () => refusal("GIT_REFUSED"),
  });
  await act(async () => lead()?.click());
  await act(async () => {});
  expect(said()?.textContent).toContain("Git didn't push.");
  await front(false);
  expect(header()?.textContent).toContain("Git didn't push.");
});

test("with several repositories it is named for the one in view, and acts on it", async () => {
  const { lead, sheet, view, pushes, dock } = await page({
    repositories: 2,
    standing: (id) => (id === "mrepo0000001" ? UNPUSHED : CHANGED),
  });
  expect(dock()?.textContent).toBe("0 of 4 viewedCommit matter");
  expect(sheet()).toBe("Commit matter");
  await view(1);
  await act(async () => {});
  expect(lead()?.textContent).toBe("Push quarks");
  await act(async () => lead()?.click());
  expect(pushes()).toEqual([
    { threadId: "tthread00001", membershipId: "mrepo0000001", head: HEAD },
  ]);
});

test("a long repository name gives way in the dock, its end kept, and is whole in the sheet", async () => {
  const { lead, sheet } = await page({
    repositories: 2,
    titles: ["harbour-lights-and-tide-tables", "quarks"],
  });
  expect(lead()?.textContent).toBe("Commit …tide-tables");
  expect(lead()?.getAttribute("aria-description")).toBe("Commit harbour-lights-and-tide-tables");
  expect(sheet()).toBe("Commit harbour-lights-and-tide-tables");
});

test("a push goes on while the view moves to another repository, and Changes is put away", async () => {
  let end: (answer: Answer) => void = () => {};
  const { lead, view, front, pushes, calls, sheet } = await page({
    repositories: 2,
    standing: () => UNPUSHED,
    push: () =>
      new Promise((done) => {
        end = done;
      }),
  });
  await view(1);
  await act(async () => {});
  await act(async () => lead()?.click());
  expect(lead()?.textContent).toBe("Pushing…");
  await view(0);
  expect(lead()?.textContent).toBe("Pushing…");
  await front(false);
  expect(sheet()).toBe("Pushing…");
  await act(async () => end({ ok: true, value: { commit: HEAD, branch: "code/x" } }));
  await act(async () => {});
  // Ended, the thread's own is back: the header's chosen one, the first.
  expect(sheet()).toBe("Push matter");
  expect(pushes()).toHaveLength(1);
  expect(calls.filter(([name]) => name === "push")).toHaveLength(1);
});

test("what refused it stays while the view moves, until Changes is put away", async () => {
  const { lead, view, said } = await page({
    repositories: 2,
    standing: () => UNPUSHED,
    push: async () => refusal("GIT_REFUSED"),
  });
  await view(0);
  await act(async () => lead()?.click());
  await act(async () => {});
  await view(1);
  await act(async () => {});
  expect(said()?.textContent).toContain("Git didn't push.");
  expect(lead()?.textContent).toBe("Push matter");
});

test("a file's row: its name, then its folder, its lines and its tick; its name folds it", async () => {
  const { element } = await page();
  const row = element.querySelector<HTMLElement>(".code-file-head") as HTMLElement;
  expect(row.textContent).toBe("one.tsareaAdded+5−1Viewed");
  const name = row.querySelector<HTMLButtonElement>("button.code-file-path");
  expect(name?.getAttribute("aria-label")).toBe("Fold area/one.ts");
  expect(name?.getAttribute("aria-expanded")).toBe("true");
  await act(async () => name?.click());
  expect(name?.getAttribute("aria-label")).toBe("Unfold area/one.ts");
  expect(row.closest(".code-file")?.hasAttribute("data-folded")).toBe(true);
  expect(row.querySelector('input[aria-label="Viewed area/one.ts"]')).not.toBeNull();
});

test("Undo file is at the end of its lines, and Show with its options scrolls with the files", async () => {
  const { element, body } = await page();
  const undo = button(element, "Undo file area/one.ts");
  expect(undo?.closest(".code-file-head")).toBeNull();
  expect(undo?.closest(".code-file")?.getAttribute("aria-label")).toBe("area/one.ts");
  expect(body().firstElementChild?.className).toBe("code-review-bar");
  expect(
    [...body().querySelectorAll(".code-review-bar button")].map(
      (each) => each.getAttribute("aria-label") ?? each.textContent,
    ),
  ).toEqual(["Show", "View"]);
});

test("Go to a file is in the options, and opens the tree over its files", async () => {
  const { element, press } = await page({
    paths: Array.from({ length: 8 }, (_, n) => `area/f${n}.ts`),
  });
  const tree = () => element.querySelector<HTMLElement>('[role="tree"]');
  const drawn = () => tree()?.closest("[hidden]") === null;
  expect(button(element, "Go to a file")).toBeUndefined();
  expect(tree() !== null && drawn()).toBe(false);
  await press("View");
  expect(button(element, "Go to a file")?.getAttribute("aria-expanded")).toBe("false");
  await press("Go to a file");
  // The options close, and the focus is in the tree.
  expect(button(element, "Go to a file")).toBeUndefined();
  expect(drawn()).toBe(true);
  expect(tree()?.contains(document.activeElement)).toBe(true);
  await press("View");
  expect(button(element, "Go to a file")?.getAttribute("aria-expanded")).toBe("true");
  await press("Go to a file");
  expect(drawn()).toBe(false);
  expect(document.activeElement).toBe(button(element, "View"));
});

test("few files have no tree to go to, and several repositories each name theirs", async () => {
  const few = await page();
  await few.press("View");
  expect(button(few.element, "Go to a file")).toBeUndefined();
  await gone?.();
  const several = await page({
    repositories: 2,
    paths: Array.from({ length: 8 }, (_, n) => `area/f${n}.ts`),
  });
  await several.press("View");
  expect(button(several.element, "Go to a file")).toBeUndefined();
  await several.press("Go to a file in quarks");
  const section = several.element.querySelectorAll("[data-section]")[1];
  expect(section?.contains(document.activeElement)).toBe(true);
  expect(document.activeElement?.closest('[role="tree"]')).not.toBeNull();
});

test("on a computer Changes and the Git act are as they were", async () => {
  const { element, dock, body, said, sheet } = await page({
    compact: false,
    repositories: 2,
    paths: Array.from({ length: 8 }, (_, n) => `area/f${n}.ts`),
  });
  expect(dock()).toBeNull();
  expect(said()).toBeNull();
  expect(sheet()).toBe("Commit");
  expect(body().querySelector(".code-review-bar")).toBeNull();
  expect(element.querySelectorAll('[role="tree"]')).toHaveLength(2);
  expect(element.querySelector('[role="tree"]')?.closest("[hidden]")).toBeNull();
  const row = element.querySelector<HTMLElement>(".code-file-head") as HTMLElement;
  expect(row.querySelector(".code-fold")).not.toBeNull();
  expect(row.textContent).toBe("area/f0.tsAdded+5−1ViewedUndo file…");
});
