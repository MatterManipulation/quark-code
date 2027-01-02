// @vitest-environment jsdom
// Worktrees on a phone: no title or explanation; Kept after settling first,
// with why each is kept and Delete now, then In use; a group with nothing in
// it isn't drawn. The search, Refresh and Cleanup settings are in the dock,
// and a row opens its thread.
import { testClient, testFrame } from "@matter/testing";
import { act } from "react";
import { expect, test } from "vitest";
import { WorktreesPlace } from "../../ui/worktrees/WorktreesPlace.tsx";
import { backend, button, drawn, PAGE_STATES } from "../thread/window-testing.tsx";

const row = (
  name: string,
  title: string,
  kept: boolean,
  counts: { changed?: number; loose?: number; settling?: "keeps" | "removes" } = {},
) => ({
  membershipId: `m${name.padEnd(11, "0")}`,
  threadId: `t${name.padEnd(11, "0")}`,
  title,
  repository: "harbor-web",
  branch: `code/${name}`,
  kept,
  cleanup: null,
  facts: {
    _tag: "read",
    changed: counts.changed ?? 0,
    untracked: 0,
    loose: counts.loose ?? 0,
    ignored: 0,
    settling: counts.settling ?? "removes",
    revision: "r1",
  },
});
const chart = row("chart", "Fix the tide chart", false, { changed: 7, settling: "keeps" });
const ferry = row("ferry", "Write tests for the ferry timetable", false);
const bundler = row("bundler", "Try the new bundler", true, { changed: 5, settling: "keeps" });

/** `rows` null: the list is never read. */
async function phone(rows: readonly ReturnType<typeof row>[] | null) {
  const code = backend((member) =>
    member === "worktrees"
      ? rows === null
        ? new Promise<never>(() => {})
        : { ok: true, value: rows }
      : member === "worktreeSize"
        ? { ok: true, value: { bytes: 1.5 * 1024 ** 3, complete: true } }
        : { ok: true, value: [] },
  );
  for (const [member, value] of Object.entries(PAGE_STATES)) await code.set(member, value);
  const opened: string[] = [];
  const frame = testFrame({ compact: true });
  const client = testClient({
    openSettings: async (section) => {
      opened.push(typeof section === "string" ? section : "");
    },
  });
  const window = await drawn(code.port, () =>
    frame.wrap(<WorktreesPlace client={client} params={{}} />),
  );
  const heads = () =>
    [...window.element.querySelectorAll(".code-wt-head")].map((each) => each.textContent);
  const titles = () =>
    [...window.element.querySelectorAll(".code-wt-title")].map((each) => each.textContent);
  return { ...window, code, opened, heads, titles };
}

test("on a phone Kept after settling comes first, with why and Delete now, then In use", async () => {
  const view = await phone([chart, ferry, bundler]);
  expect(view.element.querySelector(".code-page-head")).toBeNull();
  expect(view.element.textContent).not.toContain("The folder each thread");
  expect(view.heads()).toEqual(["Kept after settling", "In use"]);
  expect(view.titles()).toEqual([
    "Try the new bundler",
    "Fix the tide chart",
    "Write tests for the ferry timetable",
  ]);
  const [kept, inUse] = view.element.querySelectorAll<HTMLElement>(".code-wt-rows");
  expect(kept?.querySelector(".code-wt-why")?.textContent).toBe("5 files with uncommitted changes");
  expect(button(kept as HTMLElement, "Delete now")).toBeDefined();
  expect(button(inUse as HTMLElement, "Delete now")).toBeUndefined();
  expect(inUse?.querySelector(".code-wt-count")?.textContent).toBe("7 files");
  // A row's words open its thread.
  await act(async () => view.element.querySelector<HTMLButtonElement>(".code-wt-open")?.click());
  expect(
    view.navigationRequests.filter((each) => each.how === "navigate").map((each) => each.params),
  ).toEqual([{ id: bundler.threadId }]);
});

test("a group with nothing in it isn't drawn; the dock's dots hold Refresh and Cleanup settings", async () => {
  const view = await phone([chart, ferry]);
  expect(view.heads()).toEqual(["In use"]);
  const read = () => view.code.calls.filter(([member]) => member === "worktrees").length;
  const before = read();
  const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const pick = async (words: string) => {
    await act(async () => button(document.body, "More")?.click());
    await act(async () =>
      items()
        .find((each) => each.textContent?.includes(words))
        ?.click(),
    );
  };
  // With a mouse its rows are words alone, as on the desk.
  await act(async () => button(document.body, "More")?.click());
  expect(items().map((each) => each.querySelector("svg"))).toEqual([null, null]);
  await act(async () => button(document.body, "More")?.click());
  await pick("Refresh");
  expect(read()).toBe(before + 1);
  await pick("Cleanup settings");
  expect(view.opened).toEqual(["storage"]);
});

test("while the list is read the dots still open Cleanup settings; only Refresh waits", async () => {
  const view = await phone(null);
  await act(async () => button(document.body, "More")?.click());
  const item = (words: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((each) =>
      each.textContent?.includes(words),
    );
  expect(item("Refresh")?.hasAttribute("aria-disabled")).toBe(true);
  await act(async () => item("Cleanup settings")?.click());
  expect(view.opened).toEqual(["storage"]);
});
