// @vitest-environment jsdom
// Try again after a commit on a new branch failed past making the branch (a
// hook refused it): the dialog shows the worktree as it is now, on that
// branch, and no longer asks to make it, so Try again commits there instead
// of being refused as stale.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DiffFile } from "../../src/domain/diffs/shapes.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
globalThis.IntersectionObserver = class {
  observe() {}
  disconnect() {}
} as unknown as typeof IntersectionObserver;

const file: DiffFile = {
  path: "README.md",
  from: null,
  status: "modified",
  kind: "text",
  additions: 1,
  deletions: 0,
  pair: "a:100644>b:100644",
  test: false,
};
const look = (branch: string) => ({
  head: "a".repeat(40),
  branch,
  tree: "b".repeat(40),
  files: [file],
  folder: "/tmp/worktree",
  shell: "posix",
});

/** The worktree's branch as each capture reads it, and each commit asked. */
const world: { branch: string; held?: Promise<void> } = { branch: "code/fix" };
const commits: { shown: { branch: string }; newBranch?: string }[] = [];

/** Code's answer to each call: a capture reads the branch as it is (once a
 * commit was asked, held while `world.held` is); the first commit makes the branch, then its hook fails. */
const answer = async (input: Record<string, unknown>) => {
  if ("message" in input) {
    const asked = input as unknown as (typeof commits)[number];
    commits.push(asked);
    if (asked.newBranch !== undefined) world.branch = asked.newBranch;
    return commits.length === 1
      ? { ok: false, problem: { _tag: "COMMIT_FAILED", message: "The pre-commit hook failed." } }
      : { ok: true, value: { commit: "c".repeat(40), handed: "b".repeat(40), hookChanged: [] } };
  }
  // No draft; the capture as the worktree is now.
  if ("shown" in input) return { ok: true, value: null };
  const branch = world.branch;
  // Only a capture after a commit was asked waits.
  if (commits.length > 0) await world.held;
  return { ok: true, value: look(branch) };
};

// The window's hooks, as the dialog reads Code through them: each call busy
// while its answer is on the way, nothing waiting, every setting its default.
vi.mock("@matter/sdk/window", async (real) => {
  const { useCallback, useState } = await import("react");
  return {
    ...(await real<typeof import("@matter/sdk/window")>()),
    useCall: () => {
      const [busy, setBusy] = useState(false);
      const run = useCallback(async (input: Record<string, unknown>) => {
        setBusy(true);
        try {
          return await answer(input);
        } finally {
          setBusy(false);
        }
      }, []);
      return { run, busy, problem: undefined };
    },
    useLive: (_ref: unknown, select?: (value: readonly string[]) => unknown) =>
      select === undefined ? [] : select([]),
    useRead: () => ({ kind: "idle", again() {} }),
    useSetting: (setting: { default?: unknown }) => [setting?.default, () => {}],
  };
});

let cleanup: (() => void) | undefined;
beforeEach(() => {
  world.branch = "code/fix";
  world.held = undefined;
  commits.length = 0;
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

/** Types `value` into a field as a person would. */
const typed = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
  setter?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};
const submit = () => document.querySelector<HTMLButtonElement>("form button[type=submit]")?.click();

/** Draws the dialog and commits on the new branch `code/new`, which the hook refuses. */
async function failedOnNewBranch() {
  const { CommitDialog } = await import("../../ui/git/CommitDialog.tsx");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  await act(async () => {
    root.render(
      <CommitDialog
        at={{ threadId: "t1" as never, membershipId: "m1" as never }}
        repository={{ id: "r1" as never, title: "app" }}
        onClose={() => {}}
      />,
    );
  });
  await act(async () => typed(document.querySelector("textarea") as HTMLTextAreaElement, "Fix"));
  await act(async () =>
    document.querySelector<HTMLInputElement>(".code-git-new-branch input")?.click(),
  );
  await act(async () =>
    typed(document.querySelector("input[aria-label='New branch']") as HTMLInputElement, "code/new"),
  );
  await act(async () => submit());
  expect(commits[0]).toMatchObject({ shown: { branch: "code/fix" }, newBranch: "code/new" });
}

test("Try again after a hook refused a commit on a new branch commits on that branch", async () => {
  await failedOnNewBranch();
  // The hook's refusal stays said; the dialog shows the worktree on the new branch.
  expect(document.body.textContent).toContain("The pre-commit hook failed.");
  expect(document.querySelector<HTMLInputElement>(".code-git-new-branch input")?.checked).toBe(
    false,
  );
  expect(document.querySelector("input[aria-label='New branch']")).toBeNull();
  await act(async () => submit());
  expect(commits[1]?.shown.branch).toBe("code/new");
  expect(commits[1]?.newBranch).toBeUndefined();
});

test("Try again waits while the worktree is read again after that refusal", async () => {
  let release = () => {};
  world.held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await failedOnNewBranch();
  // The capture after the refusal is on its way: pressed now, nothing is sent.
  expect(document.querySelector<HTMLButtonElement>("form button[type=submit]")?.disabled).toBe(
    true,
  );
  await act(async () => submit());
  expect(commits).toHaveLength(1);
  await act(async () => release());
  await act(async () => submit());
  expect(commits[1]?.shown.branch).toBe("code/new");
  expect(commits[1]?.newBranch).toBeUndefined();
});
