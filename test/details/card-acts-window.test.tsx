// @vitest-environment jsdom
// The details card's acts: the Git act says its words under it, never in
// its button; while the thread's computer isn't reached every act on it is
// off; away from it, Open in offers editors that open over SSH here; and
// the setup banner says nothing past its truth: once the repository is
// trusted, a setup that hasn't run offers Run setup, not a review already
// done.
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { OpenIn } from "../../ui/around/OpenIn.tsx";
import { GitButton } from "../../ui/git/GitButton.tsx";
import { AddRepository } from "../../ui/thread/AddRepository.tsx";
import { Scripts } from "../../ui/thread/Scripts.tsx";
import { SetupPanel } from "../../ui/thread/SetupPanel.tsx";
import { backend, button, drawn } from "../thread/window-testing.tsx";

globalThis.ResizeObserver = class {
  observe() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const threadWith = (setup: unknown) =>
  ({
    id: "tthread00001",
    agentKey: "key1",
    title: "Fix the login",
    place: { _tag: "active" },
    repositories: [
      {
        id: "mweb00000001",
        repositoryId: "rweb00000001",
        worktree: { _tag: "present", branch: "code/x", base: "abc", port: 4100 },
        setup,
      },
    ],
  }) as unknown as Thread;
const done = { _tag: "done", command: "ran", notes: [] };

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const states = async (
  code: ReturnType<typeof backend>,
  trust: { readonly _tag: string } = { _tag: "untrusted" },
) => {
  await code.set("repositories", [
    { id: "rweb00000001", title: "web", source: { _tag: "created" }, trust },
  ]);
  for (const [member, value] of [
    ["settingUp", {}],
    ["checked", {}],
    ["connections", []],
    ["agents", {}],
    ["stillWaiting", []],
    ["pullRequests", {}],
    ["prStatuses", {}],
    ["watches", {}],
    ["editor", "none"],
  ] as const)
    await code.set(member, value);
};

test("the Git act's words are said under it, not in its button", async () => {
  const thread = threadWith(done);
  const code = backend((member) =>
    member === "standing"
      ? ({
          ok: false,
          error: { code: "GIT_TIMEOUT", message: "Git took too long.", detail: {} },
        } as never)
      : { ok: true },
  );
  await states(code);
  const window = await drawn(code.port, () => <GitButton thread={thread} client={{} as never} />);
  gone = window.gone;
  expect(
    [...window.element.querySelectorAll("h1")].some((each) => each.textContent === thread.title),
  ).toBe(false);
  const said = window.element.querySelector(".code-git-said");
  expect(said?.textContent).toContain("Git took too long.");
  expect(said?.textContent).toContain("Read again");
  expect(window.element.querySelector('fieldset[aria-label="Git"]')?.textContent).not.toContain(
    "Git took too long.",
  );
});

test("a diverged branch offers to merge origin’s commits", async () => {
  const thread = threadWith(done);
  const command = "git -C /w/t/m pull --no-rebase origin code/x";
  const code = backend((member) =>
    member === "standing"
      ? { ok: true, value: { _tag: "diverged", branch: "code/x", command } }
      : { ok: true },
  );
  await states(code);
  const window = await drawn(code.port, () => <GitButton thread={thread} client={{} as never} />);
  gone = window.gone;
  const said = window.element.querySelector(".code-git-said");
  expect(button(window.element, "Merge origin")).toBeDefined();
  expect(said?.textContent).toContain("Merge them before pushing");
});

test("what the Git button did is said until the agent's next turn starts", async () => {
  const thread = threadWith(done);
  const code = backend((member) =>
    member === "standing"
      ? {
          ok: true,
          value: { _tag: "unpushed", head: "a".repeat(40), branch: "code/x", commits: 1 },
        }
      : member === "push"
        ? { ok: true, value: { commit: "a".repeat(40), branch: "code/x" } }
        : { ok: true },
  );
  await states(code);
  await code.set("agents", { key1: { _tag: "open", running: false } });
  const window = await drawn(code.port, () => <GitButton thread={thread} client={{} as never} />);
  gone = window.gone;
  await act(async () => button(window.element, "Push")?.click());
  await act(async () => {});
  const said = () => window.element.querySelector(".code-git-said")?.textContent ?? "";
  expect(said()).toContain("Pushed to origin's code/x.");
  // The agent starts its next turn: what was pushed then is no longer the word.
  await code.set("agents", { key1: { _tag: "open", running: true } });
  expect(said()).not.toContain("Pushed to origin's code/x.");
});

test("with changes left after a commit of part of the work, its commits can still be pushed", async () => {
  const thread = threadWith(done);
  const head = "c".repeat(40);
  const code = backend((member) =>
    member === "standing"
      ? { ok: true, value: { _tag: "changes", files: 1, unpushed: { head, branch: "code/x" } } }
      : member === "push"
        ? { ok: true, value: { commit: head, branch: "code/x" } }
        : { ok: true },
  );
  await states(code);
  const window = await drawn(code.port, () => <GitButton thread={thread} client={{} as never} />);
  gone = window.gone;
  // Commit stays the first act; Push is offered in the notice.
  expect(button(window.element, "Commit")).toBeDefined();
  const said = window.element.querySelector(".code-git-said");
  expect(said?.textContent).toContain("Commits on code/x aren’t pushed yet.");
  await act(async () => button(said as HTMLElement, "Push")?.click());
  expect(code.calls).toContainEqual([
    "push",
    { threadId: thread.id, membershipId: "mweb00000001", head },
  ]);
});

test("a setup that waited for trust offers Run setup once the repository is trusted", async () => {
  const thread = threadWith({ _tag: "done", command: "untrusted", notes: [] });
  const code = backend((member) => ({
    ok: true,
    ...(member === "commandsTrust" ? { value: { trusted: true, changed: false } } : {}),
  }));
  await states(code, { _tag: "repository" });
  const window = await drawn(code.port, () => <SetupPanel thread={thread} />);
  gone = window.gone;
  expect(button(window.element, "Review commands…")).toBeUndefined();
  expect(button(window.element, "Run setup")).toBeDefined();
  expect(window.element.textContent).toContain("hasn't run in this worktree");
});

test("a kept failure says its next step where it is drawn, not its reason alone", async () => {
  const thread = threadWith({
    _tag: "failed",
    step: "setup",
    failure: {
      code: "SETUP_FAILED",
      reason: "The setup command failed (exit 1).",
      guidance: "Fix what it printed, then try again.",
      at: 1,
    },
    notes: [],
    output: "npm ERR! missing script",
  });
  const code = backend(() => ({ ok: true }));
  await states(code);
  const window = await drawn(code.port, () => <SetupPanel thread={thread} />);
  gone = window.gone;
  expect(window.element.textContent).toContain("The setup command failed (exit 1).");
  expect(window.element.textContent).toContain("Fix what it printed, then try again.");
});

test("an idle repository keeps a compact disabled Commit with its reason on hover", async () => {
  const thread = threadWith(done);
  const code = backend((member) =>
    member === "standing" ? { ok: true, value: { _tag: "nothing" } } : { ok: true },
  );
  await states(code);
  const window = await drawn(code.port, () => <GitButton thread={thread} client={{} as never} />);
  gone = window.gone;
  const commit = button(window.element, "Commit");
  expect(commit?.getAttribute("aria-disabled")).toBe("true");
  expect(window.element.querySelector(".code-git-said")?.textContent).not.toContain(
    "Nothing to commit",
  );
  expect(window.element.textContent).not.toContain("Nothing to commit");
  // Off, it is reached by the keys still, and says why.
  await act(async () => commit?.focus());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain("Nothing to commit");
});

test("a Git standing that fails to read again leaves Commit as it was, still pressable", async () => {
  const thread = threadWith(done);
  let failing = false;
  const code = backend((member) =>
    member !== "standing"
      ? { ok: true }
      : failing
        ? ({
            ok: false,
            error: { code: "GIT_TIMEOUT", message: "Git took too long.", detail: {} },
          } as never)
        : { ok: true, value: { _tag: "changes", files: 1, unpushed: null } },
  );
  await states(code);
  const window = await drawn(code.port, () => <GitButton thread={thread} client={{} as never} />);
  gone = window.gone;
  const commit = () => button(window.element, "Commit");
  expect(commit()?.getAttribute("data-variant")).toBeNull();
  expect(commit()?.getAttribute("aria-disabled")).toBeNull();
  failing = true;
  await act(async () => globalThis.dispatchEvent(new Event("focus")));
  expect(window.element.textContent).toContain("Git took too long.");
  expect(commit()?.getAttribute("data-variant")).toBeNull();
  expect(commit()?.getAttribute("aria-disabled")).toBeNull();
});

test("while the thread's computer isn't reached, Commit and the card's other acts on it are off", async () => {
  const thread = threadWith(done);
  const code = backend((member) =>
    member === "standing"
      ? {
          ok: true,
          value: {
            _tag: "changes",
            files: 1,
            unpushed: { head: "c".repeat(40), branch: "code/x" },
          },
        }
      : member === "scripts"
        ? { ok: true, value: { trusted: true, names: ["Dev", "Test"] } }
        : { ok: true },
  );
  await states(code);
  await code.set("syncRecords", {});
  await code.set("scriptRuns", {});
  const window = await drawn(code.port, () => (
    <>
      <Scripts thread={thread} />
      <GitButton thread={thread} client={{} as never} />
      <OpenIn thread={thread} client={{} as never} shown />
      <AddRepository thread={thread} />
    </>
  ));
  gone = window.gone;
  await act(async () => {});
  const acts = () =>
    ["Run Dev", "Script actions", "Commit", "Push", "Open in", "Add repository"].map((label) => {
      const each = button(window.element, label);
      const off = each?.disabled || each?.getAttribute("aria-disabled") === "true";
      return `${label}: ${each === undefined ? "none" : off ? "off" : "on"}`;
    });
  expect(acts()).toEqual([
    "Run Dev: on",
    "Script actions: on",
    "Commit: on",
    "Push: on",
    "Open in: on",
    "Add repository: on",
  ]);
  const back = await act(async () => window.away());
  expect(acts()).toEqual([
    "Run Dev: off",
    "Script actions: off",
    "Commit: off",
    "Push: off",
    "Open in: off",
    "Add repository: off",
  ]);
  expect(button(window.element, "Commit")?.getAttribute("data-variant")).toBeNull();
  await act(async () => back());
  expect(acts()[2]).toBe("Commit: on");
});

/** Open in's menu items, as the person reads them. */
const menuItems = () =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].map(
    (item) => item.textContent,
  );

/** Open in drawn away from the thread's computer, whose Code says it is
 * reached at `reached`, with the window's own `openExternal`. */
async function openInAway(reached: unknown) {
  const code = backend(() => ({
    ok: true,
    value: {
      folder: "/home/alex/t/tthread",
      files: "File manager",
      editors: [{ id: "sublime", name: "Sublime Text" }],
      pages: [{ repository: "harbor", host: "GitHub", url: "https://github.com/acme/harbor" }],
      preview: "http://localhost:4173",
      reached,
    },
  }));
  await states(code);
  await code.set("editor", "none");
  const opened: string[] = [];
  const thread = threadWith(done);
  // A window of the Tower's, looked at from another computer.
  const window = await drawn(
    code.port,
    () => (
      <OpenIn
        thread={thread}
        client={{ openExternal: async (url: string) => void opened.push(url) } as never}
        shown
      />
    ),
    {},
    false,
  );
  gone = window.gone;
  return { code, window, opened };
}

test("away from the thread's computer, Open in offers the editors with a link, then the pages", async () => {
  const { window, opened } = await openInAway({ host: "spark-f2d3.tail1234.ts.net", user: "alex" });
  // VS Code, T3's fallback, is the row's own press.
  const own = [...window.element.querySelectorAll("button")].find((each) =>
    each.textContent?.startsWith("Open in "),
  );
  expect(own?.textContent).toBe("Open in Visual Studio Code");
  await act(async () => own?.click());
  expect(opened).toEqual([
    "vscode://vscode-remote/ssh-remote+alex%40spark-f2d3.tail1234.ts.net/home/alex/t/tthread?windowId=_blank",
  ]);
  await act(async () => button(window.element, "Open in")?.click());
  await act(async () => {});
  // Never the editors found on the thread's computer, its file manager or its preview.
  expect(menuItems()).toEqual([
    "Visual Studio Code",
    "Visual Studio Code - Insiders",
    "Cursor",
    "Zed",
    "IntelliJ IDEA",
    "WebStorm",
    "PyCharm",
    "GoLand",
    "Rider",
    "CLion",
    "RubyMine",
    "PhpStorm",
    "GitHub",
    "Opens over SSH. Needs your key on here",
  ]);
  const zed = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent === "Zed",
  );
  await act(async () => zed?.click());
  expect(opened.at(-1)).toBe("zed://ssh/alex@spark-f2d3.tail1234.ts.net/home/alex/t/tthread");
});

test("away, a computer that says no name offers no editor, and a phone only the pages", async () => {
  const unnamed = await openInAway(null);
  await act(async () => button(unnamed.window.element, "Open in")?.click());
  await act(async () => {});
  expect(menuItems()).toEqual(["GitHub", "No SSH route to here"]);
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  await unnamed.window.gone();
  gone = undefined;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)",
  );
  const phone = await openInAway({ host: "spark-f2d3.tail1234.ts.net", user: "alex" });
  // A repository with no page on a host: nothing opens from a phone.
  expect(button(phone.window.element, "Open in")).toBeUndefined();
  await phone.code.set("repositories", [
    {
      id: "rweb00000001",
      title: "web",
      source: { _tag: "remote", url: "git@github.com:acme/harbor.git" },
      trust: { _tag: "untrusted" },
    },
  ]);
  await act(async () => button(phone.window.element, "Open in")?.click());
  await act(async () => {});
  expect(menuItems()).toEqual(["GitHub"]);
});

test("a successful Git outcome expires after ten seconds", async () => {
  vi.useFakeTimers();
  const thread = threadWith(done);
  const code = backend((member) =>
    member === "standing"
      ? {
          ok: true,
          value: { _tag: "unpushed", head: "a".repeat(40), branch: "code/x", commits: 1 },
        }
      : member === "push"
        ? { ok: true, value: { commit: "a".repeat(40), branch: "code/x" } }
        : { ok: true },
  );
  await states(code);
  const window = await drawn(code.port, () => <GitButton thread={thread} client={{} as never} />);
  gone = window.gone;
  await act(async () => button(window.element, "Push")?.click());
  expect(window.element.textContent).toContain("Pushed to origin's code/x.");
  await act(async () => vi.advanceTimersByTime(9999));
  expect(window.element.textContent).toContain("Pushed to origin's code/x.");
  await act(async () => vi.advanceTimersByTime(1));
  expect(window.element.textContent).not.toContain("Pushed to origin's code/x.");
});
