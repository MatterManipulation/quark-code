// @vitest-environment jsdom
// A scratch thread's Files reads its folder again when a turn of the
// thread's agent ends: what the agent just wrote is there, without the
// person doing anything.
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { FilesPanel } from "../../ui/files/FilesPanel.tsx";
import { backend, button, drawn } from "../thread/window-testing.tsx";

const thread = {
  id: "tthread00001",
  agentKey: "key1",
  title: "Just talk",
  repositories: [],
} as unknown as Thread;

const file = (name: string) => ({ name, kind: "file", size: 12 });

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

test("a failed folder read can be retried without leaving Files", async () => {
  let readable = false;
  const code = backend(() =>
    readable
      ? { ok: true, value: { entries: [file("plan.md")], more: 0 } }
      : ({
          ok: false,
          error: { code: "FOLDER_FAILED", message: "The folder couldn't be read.", detail: {} },
        } as never),
  );
  await code.set("turns", {});
  const window = await drawn(code.port, () => <FilesPanel thread={thread} />);
  gone = window.gone;
  expect(window.element.textContent).toContain("The folder couldn't be read.");
  expect(button(window.element, "Try again")).toBeDefined();
  readable = true;
  await act(async () => button(window.element, "Try again")?.click());
  expect(window.element.textContent).toContain("plan.md");
  expect(window.element.textContent).not.toContain("The folder couldn't be read.");
});

test("the folder is read again when a turn ends, so what the agent wrote is there", async () => {
  let entries = [file("before.txt")];
  const code = backend((member) =>
    member === "folder" ? { ok: true, value: { entries, more: 0 } } : { ok: true },
  );
  await code.set("turns", { [thread.agentKey]: { _tag: "done", at: 1 } });
  const window = await drawn(code.port, () => <FilesPanel thread={thread} />);
  gone = window.gone;
  expect(window.element.textContent).not.toContain("Files");
  const names = () =>
    [...window.element.querySelectorAll(".code-files-name")].map((each) => each.textContent);
  expect(names()).toEqual(["before.txt"]);
  // The agent writes a file, and its turn ends.
  entries = [file("before.txt"), file("plan.md")];
  await code.set("turns", { [thread.agentKey]: { _tag: "done", at: 2 } });
  await act(async () => {});
  expect(names()).toEqual(["before.txt", "plan.md"]);
});

test("a sole root opens at first and the person can fold it again", async () => {
  const code = backend((member, input) =>
    member === "folder"
      ? {
          ok: true,
          value: {
            entries:
              (input as { path: string }).path === ""
                ? [{ name: "harbor", kind: "folder", size: 0 }]
                : [file("tides.js")],
            more: 0,
          },
        }
      : { ok: true },
  );
  await code.set("turns", {});
  const window = await drawn(code.port, () => <FilesPanel thread={thread} />);
  gone = window.gone;
  const folder = window.element.querySelector<HTMLButtonElement>(
    'button[role="treeitem"][aria-expanded]',
  );
  expect(folder?.getAttribute("aria-expanded")).toBe("true");
  expect(window.element.textContent).toContain("tides.js");
  await act(async () => folder?.click());
  expect(folder?.getAttribute("aria-expanded")).toBe("false");
  expect(window.element.textContent).not.toContain("tides.js");
});

test("a repository's worktree is named by its own part, its whole name and folder on hover", async () => {
  // Worktree folders are cut short on disk; their repositories' names aren't.
  const many = {
    ...thread,
    repositories: [
      {
        id: "magg00000001",
        repositoryId: "ragg00000001",
        folder: "acmecloud.service.pay.aggregatio",
      },
      { id: "mapi00000001", repositoryId: "rapi00000001", folder: "acmecloud.service.pay.api" },
    ],
  } as unknown as Thread;
  const code = backend((member) =>
    member === "folder"
      ? {
          ok: true,
          value: {
            entries: [
              { name: "acmecloud.service.pay.aggregatio", kind: "folder", size: 0 },
              { name: "acmecloud.service.pay.api", kind: "folder", size: 0 },
            ],
            more: 0,
          },
        }
      : { ok: true },
  );
  await code.set("turns", {});
  await code.set("repositories", [
    { id: "ragg00000001", title: "acmecloud.service.pay.aggregation-engine" },
    { id: "rapi00000001", title: "acmecloud.service.pay.api" },
  ]);
  const window = await drawn(code.port, () => <FilesPanel thread={many} />);
  gone = window.gone;
  const rows = [...window.element.querySelectorAll<HTMLElement>(".code-files-row")];
  expect(rows.map((row) => row.querySelector(".code-files-name")?.textContent)).toEqual([
    "aggregation-engine",
    "api",
  ]);
  expect(rows[0]?.title).toBe(
    "acmecloud.service.pay.aggregation-engine · acmecloud.service.pay.aggregatio",
  );
});
