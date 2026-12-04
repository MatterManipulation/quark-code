// @vitest-environment jsdom
import { act, useState } from "react";
import { afterEach, expect, test } from "vitest";
import type { WorktreeRow } from "../../src/threads/service.ts";
import { Row } from "../../ui/worktrees/WorktreesPlace.tsx";
import { backend, button, drawn } from "./window-testing.tsx";

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});
test("Delete now hands the displayed revision to Matter before a refreshed row arrives", async () => {
  const row = {
    membershipId: "mweb00000001",
    threadId: "tthread00001",
    repository: "web",
    branch: "code/x",
    title: "Fix login",
    kept: true,
    cleanup: null,
    facts: {
      _tag: "read",
      revision: "reviewed",
      changed: 1,
      untracked: 0,
      loose: 0,
      ignored: 0,
      settling: "keeps",
    },
  } satisfies WorktreeRow;
  let update: (row: WorktreeRow) => void = () => {};
  const code = backend(() => ({ ok: true }));
  function View() {
    const [now, setNow] = useState<WorktreeRow>(row);
    update = setNow;
    return <Row row={now} open={() => {}} again={() => {}} />;
  }
  const window = await drawn(code.port, View);
  gone = window.gone;
  await act(async () => button(window.element, "Delete now")?.click());
  await act(async () =>
    update({
      ...row,
      branch: "code/new",
      facts: { ...row.facts, revision: "unreviewed", changed: 2 },
    }),
  );
  expect(code.calls.filter(([member]) => member === "removeKeptWorktree")).toEqual([
    ["removeKeptWorktree", { membershipId: row.membershipId, revision: "reviewed" }],
  ]);
});
