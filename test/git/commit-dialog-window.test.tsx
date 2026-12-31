// @vitest-environment jsdom
// The commit review names its destination and lists files compactly. It uses
// the real window hooks over the backend port, as a quark's window does.
import { act } from "react";
import { expect, test, vi } from "vitest";
import type { DiffFile } from "../../src/domain/diffs/shapes.ts";
import { CommitDialog } from "../../ui/git/CommitDialog.tsx";
import { typeInto } from "../mounted.tsx";
import { type Answer, backend, button, drawn } from "../thread/window-testing.tsx";

/** The files drawn, in order. */
const files = vi.hoisted(() => [] as string[]);
vi.mock("../../ui/diff/FileDiff.tsx", async (original) => {
  const { FileDiff, ...rest } = await original<typeof import("../../ui/diff/FileDiff.tsx")>();
  return {
    ...rest,
    FileDiff: (props: Parameters<typeof FileDiff>[0]) => {
      files.push(props.file.path);
      return <FileDiff {...props} />;
    },
  };
});

globalThis.IntersectionObserver = class {
  constructor(readonly on: IntersectionObserverCallback) {}
  observe(target: Element) {
    const boundingClientRect = target.getBoundingClientRect();
    this.on(
      [{ isIntersecting: true, target, boundingClientRect } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
  unobserve() {}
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
async function state(code: ReturnType<typeof backend>) {
  await code.set("stillWaiting", []);
  await code.set("diffLayout", "stacked");
  await code.set("diffWrap", true);
  await code.set("diffColors", "red-green");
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
  await drawn(code.port, () => (
    <CommitDialog at={at} repository={{ id: "r1" as never, title: "app" }} onClose={() => {}} />
  ));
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

test("typing the message draws no file again, and a file unpicked before it stays so", async () => {
  const code = backend((member) => ({ ok: true, value: member === "look" ? LOOK : null }));
  await state(code);
  await drawn(code.port, () => (
    <CommitDialog at={at} repository={{ id: "r1" as never, title: "app" }} onClose={() => {}} />
  ));
  const box = () => document.querySelector<HTMLInputElement>('[aria-label="Commit README.md"]');
  await act(async () => box()?.click());
  expect(box()?.checked).toBe(false);
  files.length = 0;
  const message = document.querySelector<HTMLTextAreaElement>("textarea");
  await typeInto(message, "Fix login");
  expect(message?.value).toBe("Fix login");
  expect(files).toEqual([]);
  await act(async () =>
    document
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(code.calls.find(([member]) => member === "commit")?.[1]).toMatchObject({
    message: "Fix login",
    shown: { files: ["src/login.ts"] },
  });
});

test("a capture on the default branch starts on its generated feature branch, its files fixed while it commits", async () => {
  let ended = () => {};
  const commit = new Promise<Answer>((resolve) => {
    ended = () => resolve({ ok: true, value: null });
  });
  const code = backend((member) =>
    member === "commit"
      ? commit
      : {
          ok: true,
          value:
            member === "look"
              ? { ...LOOK, branch: "main", defaultBranch: "main", newBranch: "code/fix-login" }
              : member === "draftCommit"
                ? "Fix login"
                : null,
        },
  );
  await state(code);
  await drawn(code.port, () => (
    <CommitDialog at={at} repository={{ id: "r1" as never, title: "app" }} onClose={() => {}} />
  ));
  const branch = [...document.querySelectorAll<HTMLInputElement>("input")].find(
    (i) => i.value === "code/fix-login",
  );
  expect(branch).toBeDefined();
  const box = () => document.querySelector<HTMLInputElement>('[aria-label="Commit README.md"]');
  expect(box()?.disabled).toBe(false);
  await act(async () =>
    document
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(code.calls.find(([member]) => member === "commit")?.[1]).toMatchObject({
    newBranch: "code/fix-login",
  });
  expect(box()?.disabled).toBe(true);
  await act(async () => ended());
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
        error: { code: "PUSH_FAILED", message: "The hook refused this push." },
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
  await drawn(code.port, () => (
    <CommitDialog
      at={at}
      repository={{ id: "r1" as never, title: "app" }}
      onClose={(done) => {
        closed = done;
      }}
    />
  ));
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
  await drawn(code.port, () => (
    <CommitDialog
      at={at}
      repository={{ id: "r1" as never, title: "app" }}
      onClose={(committed) => closed.push(committed)}
    />
  ));
  await act(async () => button(document.body, "Commit and push")?.click());
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog?.textContent).toContain("Pushing the committed changes");
  expect(dialog?.textContent).not.toContain("Still waiting on Git");
  await code.set("stillWaiting", [at.membershipId]);
  expect(dialog?.textContent).toContain("Still waiting on Git");
  await act(async () => button(document.body, "Cancel")?.click());
  expect(closed).toEqual([made]);
});

test("a repository that can't be trusted says why, and nothing is committed", async () => {
  const code = backend((member) =>
    member === "trust"
      ? {
          ok: false,
          error: { code: "COMMANDS_INVALID", message: "The commands file is broken." } as never,
        }
      : {
          ok: true,
          value: member === "look" ? LOOK : member === "draftCommit" ? "Fix login" : null,
        },
  );
  await state(code);
  await code.set("repositories", [
    { id: "r1", title: "app", source: { _tag: "created" }, trust: { _tag: "untrusted" } },
  ]);
  await drawn(code.port, () => (
    <CommitDialog at={at} repository={{ id: "r1" as never, title: "app" }} onClose={() => {}} />
  ));
  await act(async () => {
    document
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(document.body.textContent).toContain("The commands file is broken.");
  expect(code.calls.some(([member]) => member === "commit")).toBe(false);
});
