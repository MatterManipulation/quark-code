// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { Comparison } from "../../src/domain/diffs/shapes.ts";
import { RepositoryFiles } from "../../ui/review/Files.tsx";
import { FileReadPanel } from "../../ui/review/file-admission.tsx";
import { ReviewPanel } from "../../ui/review/ReviewPanel.tsx";
import { backend, button, drawn } from "../thread/window-testing.tsx";

vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  useAgentConversation: () => ({ journal: undefined }),
}));
// jsdom has no viewport; these files stay outside it until an observer reports otherwise.
globalThis.IntersectionObserver = class {
  observe() {}
  disconnect() {}
} as unknown as typeof IntersectionObserver;

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});
const view = {
  layout: "stacked",
  wrap: true,
  whitespace: "hidden",
  hideTests: false,
  colors: "red-green",
} as const;

test.each([2, 7])("file navigation earns its place above %s changed files", async (count) => {
  const files = Array.from({ length: count }, (_, index) => ({
    path: `src/file${index}.ts`,
    from: null,
    status: "modified",
    kind: "text",
    additions: 1,
    deletions: 0,
    pair: "a>b",
    test: false,
  }));
  const code = backend((member) => ({
    ok: true,
    value:
      member === "files"
        ? { files, next: null }
        : member === "viewed"
          ? []
          : { kind: "text", hunks: [] },
  }));
  const window = await drawn(code.port, () => (
    <FileReadPanel>
      <RepositoryFiles
        threadId={"tthread00001" as never}
        membershipId={"mapp00000001" as never}
        comparison={
          new Comparison({ repository: "rharbor00001", from: "a".repeat(40), to: "b".repeat(40) })
        }
        view={view}
        nothing="No changes yet."
      />
    </FileReadPanel>
  ));
  gone = window.gone;
  expect(window.element.querySelector('[role="tree"]') !== null).toBe(count > 6);
  expect(window.element.textContent).toContain("src/file0.ts");
  expect(button(window.element, "Undo file src/file0.ts")?.textContent).toBe("Undo file…");
});

test("Show opens a Matter choice menu with all review scopes", async () => {
  const code = backend(() => ({ ok: true, value: [] }));
  for (const [member, value] of Object.entries({
    diffLayout: "stacked",
    diffWrap: true,
    diffWhitespace: true,
    diffHideTests: false,
    diffColors: "red-green",
    agents: {},
    checked: {},
  }))
    await code.set(member, value);
  const window = await drawn(code.port, () => (
    <ReviewPanel thread={{ id: "tthread00001", agentKey: "key1", repositories: [] } as never} />
  ));
  gone = window.gone;
  // Since your review is reached from Show alone: the bar holds Show and View.
  expect(
    [...window.element.querySelectorAll(".code-review-bar button")].map(
      (each) => each.getAttribute("aria-label") ?? each.textContent,
    ),
  ).toEqual(["Show", "View"]);
  const show = button(window.element, "Show");
  expect(show?.getAttribute("aria-haspopup")).toBe("listbox");
  await act(async () => show?.click());
  expect(
    [...window.element.querySelectorAll('[role="option"]')].map((item) =>
      item.textContent?.replace("✓", "").trim(),
    ),
  ).toEqual(["Whole thread", "One turn", "One commit", "Since your review", "History"]);
});
