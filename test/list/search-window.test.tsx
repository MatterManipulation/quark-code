// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { SearchResults } from "../../ui/list/Search.tsx";
import { backend, drawn } from "../thread/window-testing.tsx";

/** How often a problem was drawn; past `DRAWN_MOST` it stops, so drawing one
 * for ever is a failure here, not a test that never ends. */
const drew = vi.hoisted(() => ({ times: 0 }));
const DRAWN_MOST = 60;
vi.mock("@matter/ui", async (original) => {
  const ui = await original<typeof import("@matter/ui")>();
  return {
    ...ui,
    ProblemNotice: (props: Parameters<typeof ui.ProblemNotice>[0]) => {
      if (props.problem && ++drew.times > DRAWN_MOST)
        throw new Error("A problem was drawn for ever.");
      return <ui.ProblemNotice {...props} />;
    },
  };
});

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
  drew.times = 0;
});
test.each([true, false])(
  "a search result is T3's search row: its repository, title, time and matching words (in live list: %s)",
  async (live) => {
    const thread = {
      id: "tthread00001",
      agentKey: "key1",
      title: "Fix the harbor tide",
      place: { _tag: "settled", at: 1, reason: "byHand" },
      order: 0,
      activeAt: 0,
      held: null,
      repositories: [
        {
          id: "mharbor00001",
          repositoryId: "rharbor00001",
          folder: "harbor",
          start: null,
          worktree: { _tag: "planned" },
          setup: null,
        },
      ],
    };
    const code = backend((member) => ({
      ok: true,
      value:
        member === "thread"
          ? thread
          : [
              {
                threadId: "tthread00001",
                title: "Fix the harbor tide",
                place: live ? "active" : "settled",
                matched: "title",
                said: null,
              },
            ],
    }));
    await code.set("threads", live ? [thread] : []);
    await code.set("agents", {
      key1: {
        _tag: "open",
        engine: "codex",
        model: "luna",
        running: false,
        standing: null,
        problem: null,
      },
    });
    await code.set("turns", {});
    await code.set("repositories", [{ id: "rharbor00001", title: "Harbor" }]);
    await code.set("pullRequests", {});
    await code.set("prStatuses", {});
    const window = await drawn(code.port, () => (
      <SearchResults
        query="harbor tide"
        // The window's own computer alone, as a window with no other computer reads it.
        computers={[{ on: "here" as never, name: "here", icon: "desktop", own: true, threads: [] }]}
        current={"here/tthread00001" as never}
        navigate={() => {}}
        picked={() => {}}
        now={1000}
      />
    ));
    gone = window.gone;
    expect(code.calls.filter(([member]) => member === "thread")).toHaveLength(live ? 0 : 1);
    const selected = window.element.querySelector('button[aria-current="page"]');
    expect(selected?.getAttribute("aria-label")).toBe("Fix the harbor tide, Harbor");
    // Settled a moment before the search's clock: its time, and no status.
    expect(selected?.textContent).toBe("HFix the harbor tidenow");
    expect(selected?.hasAttribute("data-settled")).toBe(true);
    expect([...window.element.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual([
      "harbor",
      "tide",
    ]);
  },
);

test("a search result opens the same hover card as the thread's row", async () => {
  const thread = {
    id: "tthread00001",
    agentKey: "key1",
    title: "Fix the harbor tide",
    place: { _tag: "active" },
    order: 0,
    activeAt: 0,
    held: null,
    repositories: [
      {
        id: "mharbor00001",
        repositoryId: "rharbor00001",
        folder: "harbor",
        worktree: {
          _tag: "present",
          branch: "code/fix-the-tide",
          base: "0".repeat(40),
          port: 4100,
        },
        setup: { _tag: "done" },
      },
    ],
  };
  const code = backend(() => ({
    ok: true,
    value: [
      {
        threadId: "tthread00001",
        title: "Fix the harbor tide",
        place: "active",
        matched: "title",
        said: null,
      },
    ],
  }));
  await code.set("threads", [thread]);
  await code.set("agents", {
    key1: {
      _tag: "open",
      engine: "codex",
      model: "luna",
      running: false,
      standing: null,
      problem: null,
    },
  });
  await code.set("turns", {});
  await code.set("repositories", [{ id: "rharbor00001", title: "Harbor" }]);
  await code.set("pullRequests", {});
  await code.set("prStatuses", {});
  const window = await drawn(code.port, () => (
    <SearchResults
      query="tide"
      computers={[{ on: "here" as never, name: "here", icon: "desktop", own: true, threads: [] }]}
      current={undefined}
      navigate={() => {}}
      picked={() => {}}
      now={1000}
    />
  ));
  gone = window.gone;
  vi.useFakeTimers();
  try {
    await act(
      async () =>
        void window.element
          .querySelector(".code-search-row")
          ?.dispatchEvent(new PointerEvent("pointerover", { pointerType: "mouse", bubbles: true })),
    );
    await act(async () => void vi.advanceTimersByTime(150));
    const card = window.element.querySelector(".code-hover-card");
    expect(card?.textContent).toContain("Fix the harbor tide");
    expect(card?.textContent).toContain("Harbor");
    expect(card?.textContent).toContain("code/fix-the-tide");
    expect(card?.textContent).toContain("luna");
  } finally {
    vi.useRealTimers();
  }
});

// A search that can't be decoded is a defect, whose problem is made anew at
// each draw.
test("a search that can't be decoded says so and draws no more, and what to do beside it", async () => {
  const code = backend((member) => ({ ok: true, value: member === "search" ? "no hits" : [] }));
  for (const member of ["threads", "repositories"]) await code.set(member, []);
  for (const member of ["agents", "turns", "pullRequests", "prStatuses"])
    await code.set(member, {});
  const window = await drawn(code.port, () => (
    <SearchResults
      query="harbor"
      computers={[{ on: "here" as never, name: "here", icon: "desktop", own: true, threads: [] }]}
      current={undefined}
      navigate={() => {}}
      picked={() => {}}
      now={1000}
    />
  ));
  gone = window.gone;
  await act(async () => {});
  expect(window.element.querySelector('[role="alert"]')?.textContent).toBeTruthy();
  const drawnOnce = drew.times;
  await act(async () => new Promise((done) => setTimeout(done, 50)));
  expect(drew.times).toBe(drawnOnce);
  expect(code.calls.filter(([member]) => member === "search")).toHaveLength(1);
});
