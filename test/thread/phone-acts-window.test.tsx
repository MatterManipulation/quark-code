// @vitest-environment jsdom
// The thread's acts on a compact page: Scripts and Open in are rows of the
// sheet the window's title opens, their submenus unfolding there, and the
// header keeps its repository and Terminal.
import { testFrame } from "@matter/testing";
import type { MenuAction, MenuSubmenu } from "@matter/ui";
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import { commands } from "../../src/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { OpenIn } from "../../ui/around/OpenIn.tsx";
import { ActLink, makeActLink } from "../../ui/git/act-link.ts";
import { GitButton } from "../../ui/git/GitButton.tsx";
import { Header } from "../../ui/thread/Header.tsx";
import { Scripts } from "../../ui/thread/Scripts.tsx";
import { TerminalToggle } from "../../ui/thread/TerminalDrawer.tsx";
import { type Answer, backend, button, drawn } from "./window-testing.tsx";

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

const membership = {
  id: "mweb00000001",
  repositoryId: "rweb00000001",
  worktree: { _tag: "present", branch: "code/x", base: "abc", port: 4100 },
  setup: { _tag: "done", command: "ran", notes: [] },
};
const TARGETS = {
  folder: "/work",
  files: "File manager",
  editors: [{ id: "vscode", name: "Visual Studio Code" }],
  pages: [{ repository: "harbor", host: "GitHub", url: "https://github.com/acme/harbor" }],
  preview: "http://localhost:4173",
};

async function page({
  compact = true,
  here = false,
  names = ["Dev", "Test"] as readonly string[],
  trusted = true,
  place = { _tag: "active" } as object,
  repositories = [membership] as readonly object[],
  run = undefined as object | undefined,
  answer = (_member: string): Answer | undefined => undefined,
} = {}) {
  const code = backend(
    (member) =>
      answer(member) ??
      (member === "standing"
        ? { ok: true, value: { _tag: "changes", files: 1, unpushed: null } }
        : member === "scripts"
          ? { ok: true, value: { trusted, names } }
          : member === "targets"
            ? { ok: true, value: TARGETS }
            : { ok: true, value: undefined }),
  );
  for (const [member, value] of Object.entries({
    agents: {},
    checked: {},
    connections: [],
    syncRecords: {},
    stillWaiting: [],
    prStatuses: {},
    watches: {},
    terminal: "ready",
    scriptRuns: run === undefined ? {} : { [membership.id]: run },
    repositories: [
      {
        id: "rweb00000001",
        title: "web",
        source: { _tag: "remote", url: "git@github.com:acme/harbor.git" },
        trust: { _tag: "untrusted" },
      },
    ],
  }))
    await code.set(member, value);
  const thread = {
    id: "tthread00001",
    agentKey: "key1",
    title: "Fix it",
    place,
    repositories,
  } as unknown as Thread;
  const opened: string[] = [];
  const frame = testFrame({ compact });
  const changes = document.createElement("div");
  const link = makeActLink();
  const window = await drawn(
    code.port,
    () => (
      <ActLink.Provider value={link}>
        {frame.wrap(
          <Header
            thread={thread}
            actions={
              <>
                <Scripts thread={thread} />
                <GitButton thread={thread} client={{} as never} />
                <OpenIn
                  thread={thread}
                  client={
                    {
                      openExternal: async (url: string) => {
                        opened.push(url);
                        throw new Error("No browser here.");
                      },
                    } as never
                  }
                />
                <TerminalToggle thread={thread} />
              </>
            }
          />,
        )}
      </ActLink.Provider>
    ),
    {},
    here,
  );
  gone = window.gone;
  for (let i = 0; i < 4; i++) await act(async () => {});
  type Row = MenuAction | MenuSubmenu;
  const rows = () => frame.actions().more.flat() as readonly Row[];
  const row = (label: string) => rows().find((each) => each.label === label);
  const inside = (label: string) =>
    ((row(label) as MenuSubmenu | undefined)?.groups ?? []).flat() as readonly MenuAction[];
  return {
    ...code,
    ...window,
    opened,
    lead: () => frame.actions().lead?.label,
    rows: () => rows().map(({ label }) => label),
    row,
    inside: (label: string) => inside(label).map((each) => each.label),
    unfold: async (label: string) => {
      await act(async () => (row(label) as MenuSubmenu | undefined)?.onOpen?.());
      for (let i = 0; i < 3; i++) await act(async () => {});
    },
    choose: (label: string, within?: string) =>
      act(async () => {
        const found = within
          ? inside(within).find((each) => each.label === label)
          : (row(label) as MenuAction | undefined);
        if (found === undefined) throw new Error(`no row ${label}`);
        found.onSelect();
      }),
    key: () => act(async () => frame.runCommand(commands.openIn)),
    /** Changes covers the header, or is put away. */
    cover: (on: boolean) => act(async () => link.say({ slot: on ? changes : null })),
    changes,
    said: () => window.element.querySelector(".code-thread-said")?.textContent ?? "",
    calls: (member: string) =>
      code.calls.filter(([name]) => name === member).map(([, input]) => input),
  };
}

test("Scripts and Open in are the sheet's rows, the Git act its first, and the header keeps Terminal", async () => {
  const { element, lead, rows, inside, row } = await page({ here: true });
  expect(lead()).toBe("Commit");
  expect(rows()).toEqual(["Run Dev", "Script actions", "Open in"]);
  expect(inside("Script actions")).toEqual(["Run Test", "Add action"]);
  // Every row of the group is signed, or none may be.
  expect(["Run Dev", "Script actions", "Open in"].map((each) => row(each)?.icon)).toEqual([
    "run",
    "more",
    "ownWindow",
  ]);
  expect(
    [...element.querySelectorAll("header button")].map(
      (each) => each.getAttribute("aria-label") ?? each.textContent,
    ),
  ).toEqual(["Terminal"]);
});

test("a computer's header is as it was: its own buttons, and no rows", async () => {
  const { element, rows } = await page({ compact: false, here: true });
  expect(rows()).toEqual([]);
  for (const label of ["Run Dev", "Script actions", "Open in", "Terminal"])
    expect(button(element, label)).toBeDefined();
});

test("a script runs and stops from its row, the others from Script actions", async () => {
  const { choose, rows, row, set, calls } = await page();
  await choose("Run Dev");
  await choose("Run Test", "Script actions");
  expect(calls("runScript")).toEqual([
    { membershipId: membership.id, name: "Dev" },
    { membershipId: membership.id, name: "Test" },
  ]);
  await set("scriptRuns", {
    [membership.id]: { name: "Dev", running: true, code: null, output: "", failure: null },
  });
  expect(rows()).toEqual(["Stop Dev", "Script actions", "Open in"]);
  // The same row, whatever its words: the focus and an unfolded submenu stay.
  expect(row("Stop Dev")?.id).toBe("run");
  await choose("Stop Dev");
  expect(calls("stopScript")).toEqual([{ membershipId: membership.id }]);
});

test("a script waits with its reason, and is off while its computer isn't reached", async () => {
  const { row, inside, away, unfold } = await page({ trusted: false });
  expect(row("Run Dev")?.disabled).toBe(
    "Trust this repository's commands on Repositories to run its scripts",
  );
  await unfold("Script actions");
  expect(inside("Script actions")).toEqual(["Run Test"]);
  const back = await act(async () => away());
  for (const label of ["Run Dev", "Script actions", "Open in"])
    expect(row(label)?.disabled).toBe(true);
  await act(async () => back());
});

test.each([
  ["one script, away from its computer", { names: ["Dev"] }, ["Run Dev", "Open in"]],
  ["none, at its computer", { names: [], here: true }, ["Add action", "Open in"]],
  ["none, away from it", { names: [] }, ["Open in"]],
])("with %s", async (_name, options, expected) => {
  const { rows } = await page(options);
  expect(rows()).toEqual(expected);
});

test("Open in looks for what opens as it unfolds, and away from its computer lists the pages alone", async () => {
  const { unfold, inside, calls, choose, opened } = await page();
  expect(calls("targets")).toEqual([]);
  expect(inside("Open in")).toEqual(["Looking for apps…"]);
  await unfold("Open in");
  expect(inside("Open in")).toEqual(["GitHub"]);
  await choose("GitHub", "Open in");
  expect(opened).toEqual(["https://github.com/acme/harbor"]);
});

test("at its computer Open in lists its editors, its folder, the pages and Preview, looked for each time", async () => {
  const { unfold, inside, calls } = await page({ here: true });
  await unfold("Open in");
  expect(inside("Open in")).toEqual(["Visual Studio Code", "File manager", "GitHub", "Preview"]);
  const looked = calls("targets").length;
  await unfold("Open in");
  expect(calls("targets").length).toBe(looked + 1);
});

test("what failed is said in the header, and in Changes while that covers it", async () => {
  const { unfold, choose, said, cover, changes } = await page({
    run: { name: "Dev", running: false, code: 3, output: "port in use", failure: null },
  });
  expect(said()).toContain("Dev failed (exit 3)");
  await unfold("Open in");
  await choose("GitHub", "Open in");
  await act(async () => {});
  expect(said()).toContain("No browser here.");
  await cover(true);
  expect(said()).toBe("");
  expect(changes.textContent).toContain("Dev failed (exit 3)");
  expect(changes.textContent).toContain("No browser here.");
  await cover(false);
  expect(said()).toContain("Dev failed (exit 3)");
});

test.each([
  ["merged", { place: { _tag: "settled", reason: "merged", at: 1 } }],
  ["on no repository", { repositories: [], here: true }],
])("Open in stays a row of a thread %s, which has no Git act", async (_name, options) => {
  const { lead, rows } = await page({ names: [], ...options });
  expect(lead()).toBeUndefined();
  expect(rows()).toContain("Open in");
});

test("Open in's key does nothing on a compact page, where no menu of it stands", async () => {
  const { key, element } = await page({ here: true });
  await key();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(button(element, "Thread actions")).toBeUndefined();
});
