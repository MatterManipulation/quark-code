// @vitest-environment jsdom
import { act, useState } from "react";
import { afterEach, expect, test } from "vitest";
import { type PrStatus, prKey, ReadHead } from "../../src/domain/prs/model.ts";
import { settings } from "../../src/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { GitButton } from "../../ui/git/GitButton.tsx";
import { Header } from "../../ui/thread/Header.tsx";
import { backend, button, drawn } from "../thread/window-testing.tsx";

const HEAD = ReadHead.make("a".repeat(40));
const NEXT = ReadHead.make("b".repeat(40));
const ref = { repo: { host: "github.com", owner: "acme", name: "app" }, number: 7 } as const;
const thread = {
  id: "tthread00001",
  agentKey: "key1",
  title: "Fix login",
  place: { _tag: "active" },
  repositories: [
    {
      id: "mweb00000001",
      repositoryId: "rweb00000001",
      worktree: { _tag: "present", branch: "code/x", base: "abc", port: 4100 },
      setup: { _tag: "done", command: "ran", notes: [] },
    },
  ],
} as unknown as Thread;
const status = (over: Partial<PrStatus> = {}): PrStatus => ({
  ref,
  title: "Fix login",
  state: "open",
  head: HEAD,
  base: "main",
  checks: [],
  review: "none",
  comments: [],
  unresolved: null,
  merge: { can: true },
  ...over,
});
const live = (value: PrStatus) => ({ [prKey(ref)]: { status: value, readAt: 1, failure: null } });
let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

async function setup(
  standing: () => unknown | Promise<unknown> = () => ({
    _tag: "pr",
    number: 7,
    page: "https://github.com/acme/app/pull/7",
  }),
  shownThread: Thread = thread,
  /** How a lookup on the host ends, as the button asks for one. */
  lookup: () => "found" | "unreachable" = () => "found",
  /** What Create PR's draft answers. */
  drafted: () => unknown = () => ({ title: "Fix login", body: "Reviewed text", drafted: true }),
) {
  const code = backend(async (member) =>
    member === "discoverPrs"
      ? {
          ok: true,
          value:
            lookup() === "unreachable"
              ? {
                  mweb00000001: {
                    code: "HOST_UNREACHABLE",
                    reason: "GitHub couldn't be reached.",
                    guidance: "Check your internet connection, then check again.",
                    at: 1,
                  },
                }
              : {},
        }
      : {
          ok: true,
          value:
            member === "standing"
              ? await standing()
              : member === "draftPr"
                ? await drafted()
                : member === "prSubject"
                  ? "Fix the login form"
                  : undefined,
        },
  );
  for (const [member, value] of Object.entries({
    repositories: [{ id: "rweb00000001", title: "web", trust: { _tag: "repository" } }],
    [settings.dropAgentCoAuthors.key]: false,
    localChanges: 0,
    settingUp: {},
    checked: {},
    connections: [],
    agents: {},
    stillWaiting: [],
    pullRequests: { mweb00000001: { ref, branch: "code/x", mergedAt: null } },
    prStatuses: live(status()),
    live: live(status())[prKey(ref)],
    watches: {},
  }))
    await code.set(member, value);
  const opened: string[] = [];
  const client = { openExternal: (url: string) => opened.push(url) };
  let setThread: (next: Thread) => void = () => {};
  const window = await drawn(code.port, () => {
    const [now, set] = useState(shownThread);
    setThread = set;
    return <Header thread={now} actions={<GitButton thread={now} client={client as never} />} />;
  });
  gone = window.gone;
  /** Code's copy of the thread changes, as a read of Git keeps a branch. */
  const move = (next: Thread) => act(async () => setThread(next));
  return { ...code, ...window, opened, move };
}
/** What the host last said of every pull request, and of the one the header shows. */
const shown = async (
  code: { set: (member: string, value: unknown) => Promise<void> },
  all: Record<string, unknown>,
) => {
  await code.set("prStatuses", all);
  await code.set("live", Object.values(all)[0] ?? null);
};
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]') as HTMLElement;
const submit = async () =>
  act(async () => {
    document
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });

test("an open Create PR card refuses a different pushed head", async () => {
  let head = HEAD;
  const code = await setup(() => ({ _tag: "pushed", head, branch: "code/x", host: "github.com" }));
  // The branch has no pull request yet.
  await code.set("pullRequests", {});
  await act(async () => button(code.element, "Create PR")?.click());
  head = NEXT;
  await code.set("checked", { [thread.id]: 1 });
  await submit();
  expect(code.calls.filter(([member]) => member === "createPr")).toEqual([]);
  expect(dialog().textContent).toContain("Commit aaaaaaa.");
  expect(dialog().textContent).toContain("The branch changed; close and open this again.");
  expect(button(dialog(), "Create pull request")?.disabled).toBe(true);
});

test("a local change and window focus update the Git action without reopening", async () => {
  let changed = false;
  const code = await setup(() =>
    changed ? { _tag: "changes", files: 1, unpushed: null } : { _tag: "nothing" },
  );
  expect(button(code.element, "Commit")?.getAttribute("aria-disabled")).toBe("true");
  changed = true;
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(button(code.element, "Commit")).toBeDefined();
  changed = false;
  await code.set("localChanges", 2);
  expect(button(code.element, "Commit")?.getAttribute("aria-disabled")).toBe("true");
});
test("a host closure refreshes the local next action without focus or a file change", async () => {
  let closed = false;
  const code = await setup(() =>
    closed
      ? { _tag: "pushed", head: HEAD, branch: "code/x", host: "github.com" }
      : { _tag: "pr", number: 7, page: "https://github.com/acme/app/pull/7" },
  );
  closed = true;
  await shown(code, live(status({ state: "closed", merge: { can: false, why: "Closed" } })));
  expect(button(code.element, "Create PR")).toBeDefined();
  expect(code.element.querySelector('button[aria-label="Watch PR"]')).toBeNull();
});
test("a merged thread is one line, Merged #7 → main, with no Restore once its worktree went", async () => {
  const merged = {
    ...thread,
    place: { _tag: "settled", reason: "merged", at: 1 },
    repositories: thread.repositories.map((m) => ({
      ...m,
      worktree: { _tag: "removed", branch: "code/x", base: HEAD },
    })),
  } as Thread;
  const code = await setup(undefined, merged);
  expect(button(code.element, "Merged #7")).toBeDefined();
  expect(code.element.textContent).toContain("→ main");
  // The next message brings the worktree back; by hand it is in the thread's menu.
  expect(code.element.textContent).not.toContain("Restore");
  expect(code.element.textContent).not.toContain("Worktrees removed");
});

test("a failed lookup of the branch's pull request is said, with Try again asking now", async () => {
  let lookup: "found" | "unreachable" = "unreachable";
  const code = await setup(
    () => ({ _tag: "pushed", head: HEAD, branch: "code/x", host: "github.com" }),
    thread,
    () => lookup,
  );
  // None kept: the look for one failed.
  await code.set("pullRequests", {});
  // Not read as no pull request: Create PR stays the button, and the line says why.
  expect(button(code.element, "Create PR")).toBeDefined();
  expect(code.element.textContent).toContain(
    "Code couldn't look for this branch's pull request. GitHub couldn't be reached.",
  );
  lookup = "found";
  await act(async () => button(code.element, "Try again")?.click());
  const asked = code.calls.filter(([member]) => member === "discoverPrs");
  expect(asked.at(-1)?.[1]).toMatchObject({ membershipId: "mweb00000001", again: true });
  expect(code.element.textContent).not.toContain("Code couldn't look for");
});

test("coming back to the front reads Git once and looks for every pull request once", async () => {
  const code = await setup(() => ({
    _tag: "pushed",
    head: HEAD,
    branch: "code/x",
    host: "github.com",
  }));
  const asked = (name: string) => code.calls.filter(([member]) => member === name).length;
  const [reads, looks] = [asked("standing"), asked("discoverPrs")];
  // The window's focus and its page showing again come together: one return.
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(asked("standing")).toBe(reads + 1);
  expect(asked("discoverPrs")).toBe(looks + 1);
  // Every look is local Git's, or the host's through the lane: none both.
  expect(
    code.calls.some(
      ([member, input]) =>
        member === "standing" && (input as { localOnly?: boolean }).localOnly !== true,
    ),
  ).toBe(false);
});

test("a pull request kept for a branch the worktree has left neither shows nor merges", async () => {
  // An agent checked out another branch: the worktree is on it now.
  const moved = {
    ...thread,
    repositories: thread.repositories.map((m) => ({
      ...m,
      worktree: { _tag: "present", branch: "code/other", base: "abc", port: 4100 },
    })),
  } as Thread;
  const code = await setup(
    () => ({ _tag: "pushed", head: HEAD, branch: "code/other", host: "github.com" }),
    moved,
  );
  expect(button(code.element, "Create PR")).toBeDefined();
  expect(button(code.element, "Merge…")).toBeUndefined();
  expect(code.element.textContent).not.toContain("#7");
});

test("a detached worktree shows no pull request, though the branch it was last on has one", async () => {
  // The agent checked out a commit by its SHA: Code keeps the last branch's
  // name for making the worktree again, but Git says it is on none.
  const code = await setup(() => ({ _tag: "detached" }));
  expect(code.element.textContent).not.toContain("#7");
  expect(button(code.element, "Merge…")).toBeUndefined();
  expect(button(code.element, "View PR #7")).toBeUndefined();
});

test("a pull request the look keeps after Git's read is the button's at once, never Create PR beside it", async () => {
  // Git's read said pushed with none kept; then the look found one on GitHub.
  const code = await setup(() => ({
    _tag: "pushed",
    head: HEAD,
    branch: "code/x",
    host: "github.com",
  }));
  await code.set("pullRequests", {});
  expect(button(code.element, "Create PR")).toBeDefined();
  await code.set("pullRequests", { mweb00000001: { ref, branch: "code/x", mergedAt: null } });
  expect(button(code.element, "Create PR")).toBeUndefined();
  expect(button(code.element, "View PR #7")).toBeDefined();
});

test("a return looks for pull requests once Git's read of the chosen worktree ended, by the branch it kept", async () => {
  let answer: () => void = () => {};
  let held = false;
  const code = await setup(() =>
    held
      ? new Promise((resolve) => {
          answer = () =>
            resolve({ _tag: "pushed", head: HEAD, branch: "code/y", host: "github.com" });
        })
      : { _tag: "pushed", head: HEAD, branch: "code/x", host: "github.com" },
  );
  const looks = () => code.calls.filter(([member]) => member === "discoverPrs").length;
  const before = looks();
  // Back to the window after a switch made in a terminal: Git is read first.
  held = true;
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(looks()).toBe(before);
  await act(async () => answer());
  expect(looks()).toBe(before + 1);
});

test("a repository's branch moved, as a read of Git keeps it, is looked for again", async () => {
  const code = await setup(() => ({
    _tag: "pushed",
    head: HEAD,
    branch: "code/x",
    host: "github.com",
  }));
  const looks = () => code.calls.filter(([member]) => member === "discoverPrs").length;
  const before = looks();
  await code.move({
    ...thread,
    repositories: thread.repositories.map((each) => ({
      ...each,
      worktree: { _tag: "present", branch: "code/y", base: "abc", port: 4100 },
    })),
  } as Thread);
  expect(looks()).toBe(before + 1);
});

test("Create PR fills Title with the commit's subject, and says when no draft was available", async () => {
  const code = await setup(
    () => ({ _tag: "pushed", head: HEAD, branch: "code/x", host: "github.com" }),
    thread,
    () => "found",
    () => ({ title: "Fix the login form", body: "", drafted: false }),
  );
  await code.set("pullRequests", {});
  await act(async () => button(code.element, "Create PR")?.click());
  const title = dialog().querySelector<HTMLInputElement>("input");
  expect(title?.value).toBe("Fix the login form");
  expect(dialog().textContent).toContain(
    "No draft was available: the title is the commit's subject.",
  );
  expect(button(dialog(), "Create pull request")?.disabled).toBe(false);
});
