// @vitest-environment jsdom
// The commit review names its destination and lists files compactly. It uses
// the real window hooks over the backend port, as a quark's window does.
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import type { DiffFile } from "../../src/domain/diffs/shapes.ts";
import { CommitDialog } from "../../ui/git/CommitDialog.tsx";
import { DialogFile } from "../../ui/git/DialogFile.tsx";
import { backend, button, drawn } from "../thread/window-testing.tsx";

globalThis.IntersectionObserver = class {
  constructor(readonly on: IntersectionObserverCallback) {}
  observe(target: Element) {
    this.on(
      [{ isIntersecting: true, target } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
  disconnect() {}
} as unknown as typeof IntersectionObserver;

const file = (path: string): DiffFile => ({
  path,
  from: null,
  status: "modified",
  kind: "text",
  additions: 1,
  deletions: 0,
  pair: "a:100644>b:100644",
  test: false,
});
const LOOK = {
  head: "a".repeat(40),
  branch: "code/fix",
  tree: "b".repeat(40),
  files: [file("README.md"), file("src/login.ts")],
  folder: "/tmp/worktree",
  shell: "posix",
};
const at = { threadId: "t1" as never, membershipId: "m1" as never };
let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

async function state(code: ReturnType<typeof backend>) {
  await code.set("stillWaiting", []);
  await code.set("diffLayout", "stacked");
  await code.set("diffWrap", true);
}

test("shows the reviewed branch and lets each compact file open for inspection", async () => {
  const code = backend((member) => ({
    ok: true,
    value:
      member === "look"
        ? LOOK
        : member === "file"
          ? {
              kind: "text",
              hunks: [
                {
                  id: "h1",
                  folded: 0,
                  lines: [{ kind: "add", text: "reviewed code", old: null, new: 1 }],
                },
              ],
            }
          : null,
  }));
  await state(code);
  const window = await drawn(code.port, () => (
    <CommitDialog at={at} repository={{ id: "r1" as never, title: "app" }} onClose={() => {}} />
  ));
  gone = window.gone;
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog?.textContent).toContain("code/fix");
  expect(dialog?.textContent).toContain("README.md");
  expect(dialog?.textContent).toContain("login.ts");
  expect(button(document.body, "Unfold README.md")).toBeDefined();
  expect(code.calls.filter(([member]) => member === "file")).toHaveLength(0);
  await act(async () => button(document.body, "Unfold README.md")?.click());
  expect(dialog?.textContent).toContain("reviewed code");
  expect(code.calls.filter(([member]) => member === "file")).toHaveLength(1);
  expect(button(document.body, "Fold README.md")).toBeDefined();
  expect(button(document.body, "Unfold src/login.ts")).toBeDefined();
});

test("a file can't be deselected while its commit runs", async () => {
  const code = backend(() => ({ ok: true }));
  await state(code);
  const window = await drawn(code.port, () => (
    <DialogFile
      at={at}
      from={LOOK.head}
      to={LOOK.tree}
      file={file("README.md")}
      picked
      disabled
      onPick={() => {}}
    />
  ));
  gone = window.gone;
  expect(
    window.element.querySelector<HTMLInputElement>('[aria-label="Commit README.md"]')?.disabled,
  ).toBe(true);
});

test("a capture on the default branch starts on its generated feature branch", async () => {
  const code = backend((member) => ({
    ok: true,
    value:
      member === "look"
        ? { ...LOOK, branch: "main", defaultBranch: "main", newBranch: "code/fix-login" }
        : member === "draftCommit"
          ? "Fix login"
          : null,
  }));
  await state(code);
  const window = await drawn(code.port, () => (
    <CommitDialog at={at} repository={{ id: "r1" as never, title: "app" }} onClose={() => {}} />
  ));
  gone = window.gone;
  const branch = [...document.querySelectorAll<HTMLInputElement>("input")].find(
    (i) => i.value === "code/fix-login",
  );
  expect(branch).toBeDefined();
  expect(document.querySelector<HTMLInputElement>('input[type="checkbox"][checked]')).toBeDefined();
  await act(async () =>
    document
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(code.calls.find(([member]) => member === "commit")?.[1]).toMatchObject({
    newBranch: "code/fix-login",
  });
});

test("commit and push keeps the successful commit and retries only its exact head after a push refusal", async () => {
  const committed = {
    commit: "c".repeat(40),
    branch: LOOK.branch,
    handed: LOOK.tree,
    hookChanged: [],
  };
  let refused = true;
  let closed: unknown;
  const code = backend((member) => {
    if (member === "push" && refused)
      return {
        ok: false,
        error: { code: "PUSH_FAILED", message: "The hook refused this push." } as never,
      };
    return {
      ok: true,
      value:
        member === "look"
          ? { ...LOOK, remote: true }
          : member === "draftCommit"
            ? "Fix login"
            : member === "commit"
              ? committed
              : member === "push"
                ? { commit: committed.commit, branch: LOOK.branch }
                : null,
    };
  });
  await state(code);
  const window = await drawn(code.port, () => (
    <CommitDialog
      at={at}
      repository={{ id: "r1" as never, title: "app" }}
      onClose={(done) => {
        closed = done;
      }}
    />
  ));
  gone = window.gone;
  await act(async () => button(document.body, "Commit and push")?.click());
  expect(closed).toBeUndefined();
  expect(document.body.textContent).toContain("The hook refused this push.");
  expect(document.body.textContent).not.toContain("A hook changed 0 files");
  expect(code.calls.filter(([member]) => member === "push")).toEqual([
    ["push", { ...at, head: committed.commit }],
  ]);
  refused = false;
  await act(async () => button(document.body, "Push committed changes")?.click());
  expect(closed).toEqual(committed);
  expect(code.calls.filter(([member]) => member === "commit")).toHaveLength(1);
  expect(code.calls.filter(([member]) => member === "push")).toEqual([
    ["push", { ...at, head: committed.commit }],
    ["push", { ...at, head: committed.commit }],
  ]);
});

test("a push after the commit that takes long says so, and can be cancelled", async () => {
  const made = {
    commit: "c".repeat(40),
    branch: LOOK.branch,
    handed: LOOK.tree,
    hookChanged: [],
  };
  const code = backend((member) =>
    member === "push"
      ? new Promise(() => {})
      : {
          ok: true,
          value:
            member === "look"
              ? { ...LOOK, remote: true }
              : member === "draftCommit"
                ? "Fix login"
                : member === "commit"
                  ? made
                  : null,
        },
  );
  await state(code);
  const closed: unknown[] = [];
  const window = await drawn(code.port, () => (
    <CommitDialog
      at={at}
      repository={{ id: "r1" as never, title: "app" }}
      onClose={(committed) => closed.push(committed)}
    />
  ));
  gone = window.gone;
  await act(async () => button(document.body, "Commit and push")?.click());
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog?.textContent).toContain("Pushing the committed changes");
  expect(dialog?.textContent).not.toContain("Still waiting on Git");
  await code.set("stillWaiting", [at.membershipId]);
  expect(dialog?.textContent).toContain("Still waiting on Git");
  await act(async () => button(document.body, "Cancel")?.click());
  expect(closed).toEqual([made]);
});
