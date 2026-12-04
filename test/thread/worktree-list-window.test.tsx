// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import type { WorktreeRow } from "../../src/threads/service.ts";
import { Row, WorktreesPlace } from "../../ui/worktrees/WorktreesPlace.tsx";
import { backend, button, drawn } from "./window-testing.tsx";

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

const row = {
  membershipId: "mapp00000001",
  threadId: "tthread00001",
  repositoryId: "ratlas000001",
  repository: "Atlas",
  title: "Add totals",
  branch: "code/add-totals",
  kept: false,
  cleanup: null,
  facts: {
    _tag: "read",
    changed: 1,
    untracked: 0,
    loose: 0,
    ignored: 0,
    settling: "keeps",
    revision: "shown",
  },
} as WorktreeRow;

test("a worktree names its thread and uncommitted changes; only large sizes appear", async () => {
  let bytes = 3600;
  const code = backend(() => ({ ok: true, value: { bytes, complete: true } }));
  let opened = 0;
  const drawing = await drawn(code.port, () => (
    <ul aria-label="Worktrees">
      <Row
        row={row}
        again={() => {}}
        open={() => {
          opened += 1;
        }}
      />
    </ul>
  ));
  gone = drawing.gone;
  expect(drawing.element.querySelector('[aria-label="Worktrees"]')?.textContent).toContain(
    "Active · 1 file with uncommitted changes",
  );
  expect(drawing.element.textContent).not.toMatch(/KB|bytes/);
  // The thread names the row; its repository is often every row's.
  expect(drawing.element.querySelector("h3")?.textContent).toBe("Add totals");
  await act(async () => button(drawing.element, "Add totals")?.click());
  expect(opened).toBe(1);
  await gone();
  gone = undefined;
  bytes = 1024 ** 3;
  const large = await drawn(code.port, () => (
    <Row row={{ ...row, membershipId: "mlarge000001" as never }} again={() => {}} open={() => {}} />
  ));
  gone = large.gone;
  expect(large.element.textContent).toContain("1 GB");
});

test("a kept worktree's Delete now asks Matter with the displayed revision", async () => {
  const code = backend(() => ({ ok: true, value: null }));
  const drawing = await drawn(code.port, () => (
    <Row row={{ ...row, kept: true }} again={() => {}} open={() => {}} />
  ));
  gone = drawing.gone;
  await act(async () => button(drawing.element, "Delete now")?.click());
  expect(code.calls).toContainEqual([
    "removeKeptWorktree",
    { membershipId: row.membershipId, revision: "shown" },
  ]);
});

test("a clean folder made again in a settled thread reads Active, with no Delete now", async () => {
  const code = backend(() => ({ ok: true, value: null }));
  const drawing = await drawn(code.port, () => (
    <Row
      row={{
        ...row,
        kept: true,
        facts: {
          _tag: "read",
          revision: "shown",
          changed: 0,
          untracked: 0,
          loose: 0,
          ignored: 0,
          settling: "removes",
        },
      }}
      again={() => {}}
      open={() => {}}
    />
  ));
  gone = drawing.gone;
  expect(drawing.element.textContent).toContain("Active · No uncommitted changes");
  expect(drawing.element.textContent).not.toContain("removed");
  expect(button(drawing.element, "Delete now")).toBeUndefined();
});

/** The Worktrees page with no worktrees, `client` as Matter hands it. */
const emptyPage = async (client?: Parameters<typeof drawn>[2]) => {
  const code = backend((member) => ({ ok: true, value: member === "worktrees" ? [] : null }));
  for (const [member, value] of Object.entries({
    repositories: [],
    threads: [],
    agents: {},
    settingUp: {},
    turns: {},
    pullRequests: {},
    prStatuses: {},
    deleted: [],
  }))
    await code.set(member, value);
  const drawing = await drawn(code.port, () => <WorktreesPlace />, client);
  gone = drawing.gone;
  return drawing;
};

test("Cleanup settings opens Code's Storage settings", async () => {
  const opened: unknown[] = [];
  const drawing = await emptyPage({
    openSettings: async (page) => {
      opened.push(page);
    },
  });
  await act(async () => button(drawing.element, "Cleanup settings")?.click());
  expect(opened).toEqual(["storage"]);
});

test("the Worktrees page says its name in a heading", async () => {
  const drawing = await emptyPage();
  await act(async () => {});
  expect(
    [...drawing.element.querySelectorAll("main :is(h1, h2)")].map((each) => each.textContent),
  ).toEqual(["Worktrees"]);
});
