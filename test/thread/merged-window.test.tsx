// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { GitButton } from "../../ui/git/GitButton.tsx";
import { ThreadList } from "../../ui/list/ThreadList.tsx";
import { NotRestored } from "../../ui/thread/Chat.tsx";
import { Header } from "../../ui/thread/Header.tsx";
import { ThreadLocation } from "../../ui/thread/location.tsx";
import { backend, drawn } from "./window-testing.tsx";

const ref = { repo: { host: "github.com", owner: "acme", name: "app" }, number: 7 } as const;
const threadAt = (_tag: "present" | "removed") =>
  ({
    id: "tthread00001",
    agentKey: "key1",
    title: "Fix login",
    order: 0,
    place: { _tag: "settled", reason: "merged", at: 1 },
    held: null,
    repositories: [
      {
        id: "mweb00000001",
        repositoryId: "rweb00000001",
        worktree: {
          _tag,
          branch: "code/x",
          base: "abc",
          ...(_tag === "present" ? { port: 4100 } : {}),
        },
        setup: { _tag: "done", command: "ran", notes: [] },
      },
    ],
  }) as unknown as Thread;
let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
  localStorage.clear();
});
async function setup(thread: Thread) {
  const code = backend((member) => ({
    ok: true,
    value:
      member === "standing"
        ? { _tag: "pr", number: 7, page: "https://github.com/acme/app/pull/7" }
        : null,
  }));
  for (const [member, value] of Object.entries({
    threads: [thread],
    turns: {},
    repositories: [{ id: "rweb00000001", title: "web" }],
    settingUp: {},
    checked: {},
    connections: [],
    agents: {},
    stillWaiting: [],
    pullRequests: { mweb00000001: { ref, branch: "code/x", mergedAt: 1 } },
    // A restart keeps the rows; it has no live status to tell it merged.
    prStatuses: {},
    watches: {},
  }))
    await code.set(member, value);
  return code;
}

test.each(["present", "removed"] as const)(
  "the header keeps Merged once with its worktree %s",
  async (state) => {
    const thread = threadAt(state);
    const code = await setup(thread);
    const window = await drawn(code.port, () => (
      <Header thread={thread} actions={<GitButton thread={thread} client={{} as never} />} />
    ));
    gone = window.gone;
    expect(window.element.textContent?.match(/Merged/g) ?? []).toHaveLength(1);
  },
);

test.each(["present", "removed"] as const)(
  "the Settled row is T3's slim row, its merged pull request in its hover card, with its worktree %s",
  async (state) => {
    const code = await setup(threadAt(state));
    const window = await drawn(code.port, () => (
      <ThreadList current={undefined} navigate={() => {}} />
    ));
    gone = window.gone;
    const settled = [...window.element.querySelectorAll("button")].find((each) =>
      each.textContent?.includes("Settled"),
    );
    await act(async () => settled?.click());
    const row = window.element.querySelector('[role="button"][aria-label^="Fix login"]');
    expect(row).not.toBeNull();
    // No badge on the slim row, as T3's: its hover card names the merged pull request.
    expect(row?.querySelectorAll('[aria-label^="PR #"]')).toHaveLength(0);
    vi.useFakeTimers();
    try {
      await act(
        async () =>
          void row?.dispatchEvent(
            new PointerEvent("pointerover", { pointerType: "mouse", bubbles: true }),
          ),
      );
      await act(async () => void vi.advanceTimersByTime(150));
      expect(window.element.querySelector(".code-hover-card")?.textContent).toContain("#7");
    } finally {
      vi.useRealTimers();
    }
  },
);

/** A thread of `count` repositories whose pull requests all merged, their
 * worktrees removed after. */
const manyMerged = (count: number) => {
  const ids = Array.from({ length: count }, (_, at) => String(at + 1).padStart(2, "0"));
  const thread = {
    ...threadAt("removed"),
    repositories: ids.map((at) => ({
      id: `mrepo000000${at}`,
      repositoryId: `rrepo000000${at}`,
      folder: `repo-${at}`,
      worktree: { _tag: "removed", branch: "feature/dark-mode", base: "abc" },
      setup: { _tag: "done", command: "ran", notes: [] },
    })),
  } as unknown as Thread;
  const states = {
    repositories: ids.map((at) => ({ id: `rrepo000000${at}`, title: `service.${at}` })),
    pullRequests: Object.fromEntries(
      ids.map((at) => [
        `mrepo000000${at}`,
        {
          ref: {
            repo: { host: "github.com", owner: "acme", name: `service-${at}` },
            number: 10 + Number(at),
          },
          branch: "feature/dark-mode",
          mergedAt: 1,
        },
      ]),
    ),
  };
  return { thread, states };
};

test("thirteen merged pull requests take one line, listed in the thread's Pull requests tab", async () => {
  const { thread, states } = manyMerged(13);
  const code = await setup(thread);
  for (const [member, value] of Object.entries(states)) await code.set(member, value);
  const changes: Record<string, unknown>[] = [];
  const window = await drawn(code.port, () => (
    <ThreadLocation.Provider
      value={{ params: { id: thread.id }, change: (patch) => void changes.push(patch) }}
    >
      <Header thread={thread} actions={<GitButton thread={thread} client={{} as never} />} />
    </ThreadLocation.Provider>
  ));
  gone = window.gone;
  const text = window.element.textContent ?? "";
  expect(text).toContain("13 pull requests merged");
  expect(text).not.toContain("Worktrees removed");
  // No line a pull request, no branch hint as a line: it is on hover.
  expect(text.match(/Merged #/g) ?? []).toHaveLength(0);
  expect(text).not.toContain("Branches remain");
  // Nothing to read with every worktree removed: the switcher names its list.
  expect(text).not.toContain("Reading…");
  // No list of repositories, each with its Restore: the switcher holds them.
  expect(window.element.querySelector(".code-thread-repositories")).toBeNull();
  expect(
    [...window.element.querySelectorAll("button")].filter((each) =>
      each.textContent?.includes("Restore"),
    ),
  ).toHaveLength(0);
  const merged = [...window.element.querySelectorAll("button")].find(
    (each) => each.textContent === "13 pull requests merged",
  );
  await act(async () => merged?.click());
  expect(changes).toEqual([{ panel: "pr", pr: undefined, held: undefined }]);
});

test("while a turn makes the worktrees again, the line says Restoring worktrees…", async () => {
  const { thread, states } = manyMerged(13);
  const code = await setup(thread);
  for (const [member, value] of Object.entries(states)) await code.set(member, value);
  await code.set("settingUp", {
    mrepo00000001: { step: "worktree", stepSince: 1, notes: [], output: [] },
  });
  const window = await drawn(code.port, () => (
    <Header thread={thread} actions={<GitButton thread={thread} client={{} as never} />} />
  ));
  gone = window.gone;
  expect(window.element.textContent).toContain("Restoring worktrees…");
  expect(window.element.textContent).not.toContain("Worktrees removed");
});

test("a restore that stopped says why beside Send, with Try again", async () => {
  const { thread, states } = manyMerged(2);
  const failed = {
    ...thread,
    repositories: thread.repositories.map((m) => ({
      ...m,
      setup: {
        _tag: "failed",
        step: "worktree",
        failure: {
          code: "BRANCH_GONE",
          reason: "service.01 has no branch feature/dark-mode.",
          at: 2,
        },
        notes: [],
        output: "",
      },
    })),
  } as unknown as Thread;
  const code = await setup(failed);
  for (const [member, value] of Object.entries(states)) await code.set(member, value);
  const window = await drawn(code.port, () => <NotRestored thread={failed} />);
  gone = window.gone;
  expect(window.element.textContent).toContain(
    "Couldn’t restore its worktree: service.01 has no branch feature/dark-mode.",
  );
  const again = [...window.element.querySelectorAll("button")].find(
    (each) => each.textContent === "Try again",
  );
  await act(async () => again?.click());
  expect(code.calls.filter(([member]) => member === "runSetup")).toHaveLength(2);
});

test("Merged #25 opens its pull request's tab and shows the panel in the same press", async () => {
  const { thread, states } = manyMerged(1);
  const code = await setup(thread);
  for (const [member, value] of Object.entries(states)) await code.set(member, value);
  const changes: Record<string, unknown>[] = [];
  const window = await drawn(code.port, () => (
    <ThreadLocation.Provider
      value={{ params: { id: thread.id }, change: (patch) => void changes.push(patch) }}
    >
      <Header thread={thread} actions={<GitButton thread={thread} client={{} as never} />} />
    </ThreadLocation.Provider>
  ));
  gone = window.gone;
  await act(async () =>
    [...window.element.querySelectorAll("button")]
      .find((each) => each.textContent === "Merged #11")
      ?.click(),
  );
  expect(changes).toEqual([{ panel: "pr", pr: "mrepo00000001", held: undefined }]);
});

test("the merged line and the switcher are named by their words, the hint a description", async () => {
  const { thread, states } = manyMerged(13);
  const code = await setup(thread);
  for (const [member, value] of Object.entries(states)) await code.set(member, value);
  const window = await drawn(code.port, () => (
    <Header thread={thread} actions={<GitButton thread={thread} client={{} as never} />} />
  ));
  gone = window.gone;
  const merged = [...window.element.querySelectorAll("button")].find(
    (each) => each.textContent === "13 pull requests merged",
  );
  expect(merged?.getAttribute("aria-label")).toBe("13 pull requests merged");
  expect(merged?.getAttribute("aria-description")).toContain("Branches remain");
  expect(window.element.querySelector(".code-switcher")?.getAttribute("aria-label")).toBe(
    "Repositories",
  );
});
