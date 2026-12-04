// @vitest-environment jsdom
// Settings → Storage: the rules as their controls, the last run in one line
// with its details a step away, and Clean up now.
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import { type CleanupReport, DEFAULT_RULES } from "../../src/list/cleanup-rules.ts";
import { Storage } from "../../ui/settings/StorageSettings.tsx";
import { backend, button, drawn } from "../thread/window-testing.tsx";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const gone of cleanup.splice(0)) await gone();
});

const report: CleanupReport = {
  trigger: "manual",
  finishedAt: Date.now(),
  entries: [
    {
      outcome: "removed",
      why: "Merged into its thread's branch.",
      threadId: "tthread00001",
      title: "Add totals",
      repository: "Atlas",
      branch: "code/icons",
      subagent: "Row icons",
      bytes: 3.1 * 1024 ** 3,
    },
  ],
  omitted: 0,
  counts: { removed: 1, kept: 0, failed: 0 },
  bytesFreed: 3.1 * 1024 ** 3,
};

async function show() {
  const source = backend(() => ({ ok: true }));
  await source.set("storageRules", DEFAULT_RULES);
  await source.set("cleanupReport", null);
  const view = await drawn(source.port, () => <Storage />);
  cleanup.push(view.gone);
  return { ...source, ...view };
}

const control = (element: HTMLElement, label: string) => {
  const found = element.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  if (found === null) throw new Error(`No ${label}`);
  return found;
};

test("the rules show as set, and a change saves them whole", async () => {
  const view = await show();
  const merged = control(view.element, "Delete merged subagent worktrees");
  expect(merged.getAttribute("aria-checked")).toBe("true");
  expect(control(view.element, "Keep a worktree with").hasAttribute("disabled")).toBe(true);
  await act(async () => merged.click());
  expect(view.calls).toContainEqual([
    "setStorageRules",
    { rules: { ...DEFAULT_RULES, mergedCopies: false } },
  ]);
});

test("the last run is one line, its details are a step away, and Clean up now runs one", async () => {
  const view = await show();
  expect(view.element.textContent).toContain("Not run yet.");
  await act(async () => button(view.element, "Clean up now")?.click());
  expect(view.calls.map(([member]) => member)).toContain("cleanUpNow");
  await view.set("cleanupReport", report);
  expect(view.element.querySelector('[role="status"]')?.textContent).toMatch(
    /^Last run .+: 1 removed, 0 kept\. 3\.1 GB recovered\.$/,
  );
  const details = view.element.querySelector("details");
  expect(details?.open).toBe(false);
  expect(details?.textContent).toContain("Add totals · Atlas · code/icons · Subagent · Row icons");
  expect(details?.textContent).toContain("Merged into its thread's branch. 3.1 GB");
});
