// @vitest-environment jsdom
// The repository's scripts in the thread's details card, as T3's project
// scripts: Run the one run last (else the first), the others and Add action
// in its menu.
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { Scripts } from "../../ui/thread/Scripts.tsx";
import { backend, button, drawn } from "./window-testing.tsx";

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

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

test("the card runs the first script, offers the others and Add action, and stops a running one", async () => {
  const code = backend((member) =>
    member === "scripts"
      ? { ok: true, value: { trusted: true, names: ["Dev", "Test"] } }
      : member === "openFile"
        ? { ok: true, value: { opened: true, path: "/w/.matter/code.json", place: "" } }
        : { ok: true, value: undefined },
  );
  for (const [member, value] of Object.entries({ chosen: {}, scriptRuns: {} }))
    await code.set(member, value);
  const window = await drawn(code.port, () => <Scripts thread={thread} />);
  gone = window.gone;
  await act(async () => {});
  await act(async () => button(window.element, "Run Dev")?.click());
  expect(code.calls.find(([member]) => member === "runScript")?.[1]).toEqual({
    membershipId: "mweb00000001",
    name: "Dev",
  });
  await act(async () => button(window.element, "Script actions")?.click());
  const items = [...document.querySelectorAll('[role="menuitem"]')].map((each) => each.textContent);
  expect(items).toEqual(["Run Test", "Add action"]);
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((each) => each.textContent === "Add action")
      ?.click(),
  );
  expect(code.calls.find(([member]) => member === "openFile")?.[1]).toMatchObject({
    membershipId: "mweb00000001",
    path: ".matter/code.json",
  });
  await code.set("scriptRuns", {
    mweb00000001: { name: "Dev", running: true, code: null, output: "", failure: null },
  });
  await act(async () => button(window.element, "Stop Dev")?.click());
  expect(code.calls.some(([member]) => member === "stopScript")).toBe(true);
});

test("a failed script shows its exit status and lets the person reveal its output", async () => {
  const code = backend(() => ({ ok: true, value: { trusted: true, names: ["Dev"] } }));
  await code.set("scriptRuns", {
    mweb00000001: { name: "Dev", running: false, code: 3, output: "port in use", failure: null },
  });
  const window = await drawn(code.port, () => <Scripts thread={thread} />);
  gone = window.gone;
  const notice = window.element.querySelector('[role="status"]');
  expect(notice?.textContent).toContain("Dev failed (exit 3)");
  const output = button(window.element, "Script output");
  expect(output).toBeDefined();
  expect(window.element.textContent).not.toContain("port in use");
  await act(async () => output?.click());
  expect(window.element.textContent).toContain("port in use");
});

test("Add action tells the person what to create when the worktree opens instead", async () => {
  const opened: string[] = [];
  const code = backend((member, input) => {
    if (member === "scripts") return { ok: true, value: { trusted: false, names: [] } };
    if (member === "openFile" && (input as { openFolderIfMissing?: boolean }).openFolderIfMissing)
      return { ok: true, value: { opened: false, path: "/worktree", place: "", create: true } };
    return { ok: false, error: { code: "FILE_GONE", message: "The file is gone." } as never };
  });
  await code.set("scriptRuns", {});
  const window = await drawn(code.port, () => <Scripts thread={thread} />, {
    openPath: async (path) => void opened.push(path),
  });
  gone = window.gone;
  await act(async () => button(window.element, "Add action")?.click());
  expect(opened).toEqual(["/worktree"]);
  expect(window.element.textContent).toContain("Create .matter/code.json in this worktree.");
});

test("trusting the chosen repository enables its scripts in the open card", async () => {
  let trusted = false;
  const code = backend(() => ({ ok: true, value: { trusted, names: ["Dev"] } }));
  const repository = { id: "rweb00000001", trust: { _tag: "untrusted" } };
  await code.set("repositories", [repository]);
  await code.set("scriptRuns", {});
  const window = await drawn(code.port, () => <Scripts thread={thread} />);
  gone = window.gone;
  expect(button(window.element, "Run Dev")?.disabled).toBe(true);
  trusted = true;
  await code.set("repositories", [{ ...repository, trust: { _tag: "commands", hash: "new" } }]);
  expect(button(window.element, "Run Dev")?.disabled).toBe(false);
});

test("trusting repository settings makes the scripts available in the open card", async () => {
  const repository = {
    id: "rweb00000001",
    trust: { _tag: "commands", hash: "same" },
    trustedSettings: [],
  };
  let allowed = false;
  const code = backend((member) =>
    member === "scripts" && !allowed
      ? {
          ok: false,
          error: { code: "GIT_SETTINGS_UNTRUSTED", message: "Trust these settings." } as never,
        }
      : { ok: true, value: { trusted: true, names: ["Dev"] } },
  );
  await code.set("repositories", [repository]);
  await code.set("scriptRuns", {});
  const window = await drawn(code.port, () => <Scripts thread={thread} />);
  gone = window.gone;
  expect(button(window.element, "Run Dev")).toBeUndefined();

  allowed = true;
  await code.set("repositories", [{ ...repository, trustedSettings: ["trusted"] }]);
  expect(button(window.element, "Run Dev")?.disabled).toBe(false);
});

test("away from the thread's computer, Add action isn't offered: its editor would open there", async () => {
  const listing = (names: readonly string[]) =>
    backend((member) =>
      member === "scripts"
        ? { ok: true, value: { trusted: true, names } }
        : { ok: true, value: undefined },
    );
  const none = listing([]);
  for (const [member, value] of Object.entries({ chosen: {}, scriptRuns: {} }))
    await none.set(member, value);
  const empty = await drawn(none.port, () => <Scripts thread={thread} />, {}, false);
  await act(async () => {});
  expect(button(empty.element, "Add action")).toBeUndefined();
  await empty.gone();
  const some = listing(["Dev", "Test"]);
  for (const [member, value] of Object.entries({ chosen: {}, scriptRuns: {} }))
    await some.set(member, value);
  const window = await drawn(some.port, () => <Scripts thread={thread} />, {}, false);
  gone = window.gone;
  await act(async () => {});
  expect(button(window.element, "Run Dev")).toBeDefined();
  await act(async () => button(window.element, "Script actions")?.click());
  expect(
    // Matter's menu is drawn in the window's layer, over the page.
    [...document.querySelectorAll('[role="menuitem"]')].map((each) => each.textContent),
  ).toEqual(["Run Test"]);
});

test("the script run last comes first, Run on the row, the others in its menu", async () => {
  const code = backend(() => ({ ok: true, value: { trusted: true, names: ["Dev", "Test"] } }));
  await code.set("scriptRuns", {
    mweb00000001: { name: "Test", running: false, code: 0, output: "", failure: null },
  });
  const window = await drawn(code.port, () => <Scripts thread={thread} />);
  gone = window.gone;
  await act(async () => {});
  expect(button(window.element, "Run Test")).toBeDefined();
  expect(button(window.element, "Run Dev")).toBeUndefined();
  await act(async () => button(window.element, "Script actions")?.click());
  const items = [...document.querySelectorAll('[role="menuitem"]')].map((each) => each.textContent);
  expect(items).toEqual(["Run Dev", "Add action"]);
});
