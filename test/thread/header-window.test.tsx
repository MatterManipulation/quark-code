// @vitest-environment jsdom
// The thread's header says the Git button's words in one place, under the
// repository line, never in the button's row; and the setup banner says
// nothing past its truth: once the repository is trusted, a setup that
// hasn't run offers Run setup, not a review already done.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { testFrame } from "@matter/testing";
import { Button } from "@matter/ui";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { commands } from "../../src/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { OpenIn } from "../../ui/around/OpenIn.tsx";
import { GitButton } from "../../ui/git/GitButton.tsx";
import { AddRepository } from "../../ui/thread/AddRepository.tsx";
import { Header, Said } from "../../ui/thread/Header.tsx";
import { Scripts } from "../../ui/thread/Scripts.tsx";
import { SetupPanel } from "../../ui/thread/SetupPanel.tsx";
import { TerminalToggle } from "../../ui/thread/TerminalDrawer.tsx";
import { backend, button, drawn } from "./window-testing.tsx";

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
  ] as const)
    await code.set(member, value);
};

test("a removed worktree is said in its row, with no Restore there and no banner over the conversation", async () => {
  const original = threadWith(done);
  const membership = original.repositories[0];
  if (!membership) throw new Error("The fixture needs a repository");
  const thread: Thread = {
    ...original,
    place: { _tag: "settled", at: 1, reason: "byHand" },
    repositories: [{ ...membership, worktree: { _tag: "removed", branch: "code/x", base: "abc" } }],
  };
  const code = backend(() => ({ ok: true }));
  await states(code);
  const window = await drawn(code.port, () => (
    <>
      <Header thread={thread} actions={null} />
      <SetupPanel thread={thread} />
      <p>Conversation starts here</p>
    </>
  ));
  gone = window.gone;
  expect(window.element.textContent).not.toContain("This worktree was removed");
  expect(window.element.textContent).toContain("Worktree removed");
  // The next message brings it back; by hand, from the thread's menu.
  expect(button(window.element, "Restore web worktree")).toBeUndefined();
  expect(window.element.textContent).toContain("Conversation starts here");
});

test("the Git button's words are said under the repository line, not in its row", async () => {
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
  const window = await drawn(code.port, () => (
    <Header thread={thread} actions={<GitButton thread={thread} client={{} as never} />} />
  ));
  gone = window.gone;
  expect(
    [...window.element.querySelectorAll("h1")].some((each) => each.textContent === thread.title),
  ).toBe(false);
  const said = window.element.querySelector(".code-thread-said");
  expect(said?.textContent).toContain("Git took too long.");
  expect(said?.textContent).toContain("Read again");
  expect(window.element.querySelector(".code-actions")?.textContent).not.toContain(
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
  const window = await drawn(code.port, () => (
    <Header thread={thread} actions={<GitButton thread={thread} client={{} as never} />} />
  ));
  gone = window.gone;
  const said = window.element.querySelector(".code-thread-said");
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
  const window = await drawn(code.port, () => (
    <Header thread={thread} actions={<GitButton thread={thread} client={{} as never} />} />
  ));
  gone = window.gone;
  await act(async () => button(window.element, "Push")?.click());
  await act(async () => {});
  const said = () => window.element.querySelector(".code-thread-said")?.textContent ?? "";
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
  const window = await drawn(code.port, () => (
    <Header thread={thread} actions={<GitButton thread={thread} client={{} as never} />} />
  ));
  gone = window.gone;
  // Commit stays the first act; Push is offered in the notice.
  expect(button(window.element, "Commit")).toBeDefined();
  const said = window.element.querySelector(".code-thread-said");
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
  const window = await drawn(code.port, () => (
    <Header thread={thread} actions={<GitButton thread={thread} client={{} as never} />} />
  ));
  gone = window.gone;
  const commit = window.element.querySelector<HTMLButtonElement>('button[aria-label="Commit"]');
  expect(commit?.getAttribute("aria-disabled")).toBe("true");
  expect(window.element.querySelector(".code-thread-said")?.textContent).not.toContain(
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
  const window = await drawn(code.port, () => (
    <Header thread={thread} actions={<GitButton thread={thread} client={{} as never} />} />
  ));
  gone = window.gone;
  const commit = () =>
    window.element.querySelector<HTMLButtonElement>('button[aria-label="Commit"]');
  expect(commit()?.getAttribute("data-variant")).toBe("primary");
  expect(commit()?.getAttribute("aria-disabled")).toBeNull();
  failing = true;
  await act(async () => globalThis.dispatchEvent(new Event("focus")));
  expect(window.element.textContent).toContain("Git took too long.");
  expect(commit()?.getAttribute("data-variant")).toBe("primary");
  expect(commit()?.getAttribute("aria-disabled")).toBeNull();
});

test("while the thread's computer isn't reached, Commit and the header's other acts on it are off", async () => {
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
    <Header
      thread={thread}
      addRepository={<AddRepository thread={thread} />}
      actions={
        <>
          <Scripts thread={thread} />
          <GitButton thread={thread} client={{} as never} />
          <OpenIn thread={thread} client={{} as never} />
          <TerminalToggle thread={thread} />
        </>
      }
    />
  ));
  gone = window.gone;
  await act(async () => {});
  const acts = () =>
    ["Run Dev", "Script actions", "Commit", "Push", "Open in", "Terminal", "Add repository"].map(
      (label) => {
        const each = button(window.element, label);
        const off = each?.disabled || each?.getAttribute("aria-disabled") === "true";
        return `${label}: ${each === undefined ? "none" : off ? "off" : "on"}`;
      },
    );
  expect(acts()).toEqual([
    "Run Dev: on",
    "Script actions: on",
    "Commit: on",
    "Push: on",
    "Open in: on",
    "Terminal: on",
    "Add repository: on",
  ]);
  const back = await act(async () => window.away());
  expect(acts()).toEqual([
    "Run Dev: off",
    "Script actions: off",
    "Commit: off",
    "Push: off",
    "Open in: off",
    "Terminal: off",
    "Add repository: off",
  ]);
  expect(
    window.element.querySelector('button[aria-label="Commit"]')?.getAttribute("data-variant"),
  ).toBeNull();
  await act(async () => back());
  expect(acts()[2]).toBe("Commit: on");
});

test("away from the thread's computer, Open in offers only its repositories' pages", async () => {
  const code = backend(() => ({
    ok: true,
    value: {
      folder: "/project",
      files: "File manager",
      editors: [{ id: "vscode", name: "Visual Studio Code" }],
      pages: [{ repository: "harbor", host: "GitHub", url: "https://github.com/acme/harbor" }],
      preview: "http://localhost:4173",
    },
  }));
  await states(code);
  const thread = threadWith(done);
  // A window of the Tower's, looked at from another computer.
  const window = await drawn(
    code.port,
    () => <OpenIn thread={thread} client={{} as never} />,
    {},
    false,
  );
  gone = window.gone;
  // A repository with no page on a host: nothing opens from here.
  expect(button(window.element, "Open in")).toBeUndefined();
  for (const [url, offered] of [
    ["/home/t/web", false],
    ["https://git.example.com/acme/harbor.git", false],
    ["git@github.com:acme/harbor.git", true],
  ] as const) {
    await code.set("repositories", [
      {
        id: "rweb00000001",
        title: "web",
        source: { _tag: "remote", url },
        trust: { _tag: "untrusted" },
      },
    ]);
    expect(button(window.element, "Open in") !== undefined).toBe(offered);
  }
  await act(async () => button(window.element, "Open in")?.click());
  await act(async () => {});
  expect(
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].map(
      (item) => item.textContent,
    ),
  ).toEqual(["GitHub"]);
});

test("icon controls leave late Open in items full size, and their arrows stay in that menu", async () => {
  const css = document.createElement("style");
  css.textContent = readFileSync(resolve(import.meta.dirname, "../../ui/styles.css"), "utf8");
  document.head.append(css);
  try {
    let answer: (value: { ok: true; value: unknown }) => void = () => {};
    const targets = new Promise<{ ok: true; value: unknown }>((resolve) => {
      answer = resolve;
    });
    const code = backend(() => targets);
    await states(code);
    const thread = threadWith(done);
    const window = await drawn(code.port, () => (
      <Header
        thread={thread}
        actions={
          <>
            <OpenIn thread={thread} client={{} as never} />
            <Button className="code-header-control">Terminal</Button>
          </>
        }
      />
    ));
    gone = window.gone;
    // jsdom has no viewport: exercise the real icon-density CSS explicitly.
    window.element.querySelector(".code-thread-heading")?.setAttribute("data-actions", "inline");
    const trigger = button(window.element, "Open in");
    await act(async () => trigger?.click());
    // The menu is drawn over the window, outside the view.
    expect(document.body.textContent).toContain("Looking for apps…");
    await act(async () =>
      answer({
        ok: true,
        value: {
          folder: "/project",
          files: "File manager",
          editors: [{ id: "vscode", name: "Visual Studio Code" }],
          pages: [],
          preview: null,
        },
      }),
    );
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    expect(items.map((item) => item.textContent)).toEqual(["Visual Studio Code", "File manager"]);
    expect(trigger?.getAttribute("data-icon-only")).toBe("");
    expect(trigger?.textContent).toBe("");
    expect(getComputedStyle(items[0] as HTMLElement).width).not.toBe("30px");
    expect(document.activeElement).toBe(items[0]);
    await act(
      async () =>
        void items[0]?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
        ),
    );
    expect(document.activeElement).toBe(items[1]);
  } finally {
    css.remove();
  }
});

test("the header measures its real toolbar before choosing its density", async () => {
  const measurements: (() => void)[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(read: () => void) {
        measurements.push(read);
      }
      observe() {}
      disconnect() {}
    },
  );
  const code = backend(() => ({ ok: true, value: null }));
  await states(code);
  const window = await drawn(code.port, () => (
    <Header thread={threadWith(done)} actions={<Button>Terminal</Button>} />
  ));
  gone = window.gone;
  const box = window.element.querySelector<HTMLElement>(".code-thread-heading");
  const name = window.element.querySelector<HTMLElement>(".code-thread-repository");
  const actions = window.element.querySelector<HTMLElement>(".code-header-actions");
  if (!box || !name || !actions) throw Error("No header");
  expect(actions.classList.contains("matter-menu")).toBe(false);
  actions.style.maxWidth = "120px";
  actions.style.maxHeight = "40px";
  actions.style.translate = "30px 0";
  name.parentElement?.style.setProperty("column-gap", "8px");
  Object.defineProperty(box, "clientWidth", { value: 715 });
  Object.defineProperty(name, "scrollWidth", {
    get: () => (name.style.whiteSpace === "nowrap" ? 210 : 100),
  });
  let controls = 480;
  actions.getBoundingClientRect = () => ({ width: controls }) as DOMRect;
  await act(async () => {
    for (const measure of measurements) measure();
  });
  expect(box.dataset.actions).toBe("inline");
  controls = 490;
  await act(async () => {
    for (const measure of measurements) measure();
  });
  expect(box.dataset.actions).toBe("menu");
  expect(actions.style.maxWidth).toBe("");
  expect(actions.style.maxHeight).toBe("");
  expect(actions.style.translate).toBe("");
});

test("Open in's command reveals a folded toolbar and focuses its submenu", async () => {
  const frame = testFrame();
  const code = backend(() => ({
    ok: true,
    value: { folder: "/work", files: "File manager", editors: [], pages: [], preview: null },
  }));
  await states(code);
  const window = await drawn(code.port, () =>
    frame.wrap(
      <Header
        thread={threadWith(done)}
        actions={<OpenIn thread={threadWith(done)} client={{} as never} />}
      />,
    ),
  );
  gone = window.gone;
  expect(button(window.element, "Thread actions")?.getAttribute("aria-expanded")).toBe("false");
  await act(async () => frame.runCommand(commands.openIn));
  expect(button(window.element, "Thread actions")?.getAttribute("aria-expanded")).toBe("true");
  const item = document.querySelector('[role="menuitem"]');
  expect(item?.textContent).toBe("File manager");
  expect(document.activeElement).toBe(item);
});

test("the PR slot stays before the outcome regardless of action render order", async () => {
  const code = backend(() => ({ ok: true }));
  await states(code);
  const window = await drawn(code.port, () => (
    <Header
      thread={threadWith(done)}
      actions={
        <>
          <Said>Push completed</Said>
          <Said at="pr">Pull request #7</Said>
        </>
      }
    />
  ));
  gone = window.gone;
  const words = window.element.querySelector("header")?.textContent ?? "";
  expect(words.indexOf("Pull request #7")).toBeLessThan(words.indexOf("Push completed"));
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
  const window = await drawn(code.port, () => (
    <Header thread={thread} actions={<GitButton thread={thread} client={{} as never} />} />
  ));
  gone = window.gone;
  await act(async () => button(window.element, "Push")?.click());
  expect(window.element.textContent).toContain("Pushed to origin's code/x.");
  await act(async () => vi.advanceTimersByTime(9999));
  expect(window.element.textContent).toContain("Pushed to origin's code/x.");
  await act(async () => vi.advanceTimersByTime(1));
  expect(window.element.textContent).not.toContain("Pushed to origin's code/x.");
});
