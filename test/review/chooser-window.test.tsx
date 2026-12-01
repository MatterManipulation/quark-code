// @vitest-environment jsdom
import { act } from "react";
import { expect, test } from "vitest";
import { OneCommit } from "../../ui/review/OneCommit.tsx";
import { backend, button, drawn } from "../thread/window-testing.tsx";

test("fifty commits stay grouped by repository and the chosen membership and commit reach the reader", async () => {
  const sha = (index: number) => index.toString(16).padStart(40, "0");
  const memberships = ["mharbor00001", "mmeadow00001"] as const;
  const repositories = ["rharbor00001", "rmeadow00001"] as const;
  const lists = memberships.map((membershipId, repository) => ({
    membershipId,
    listed: {
      _tag: "listed",
      commits: Array.from({ length: 25 }, (_, index) => ({
        sha: sha(index + 1),
        subject: `${repository === 0 ? "Harbor" : "Meadow"} change ${index + 1}`,
        at: Date.now(),
      })),
      truncated: false,
    },
  }));
  const code = backend((member, input) => ({
    ok: true,
    value:
      member === "commits"
        ? lists
        : member === "commit"
          ? {
              membershipId: (input as { membershipId: string }).membershipId,
              shown: { _tag: "unchanged" },
            }
          : [],
  }));
  await code.set("checked", {});
  await code.set(
    "repositories",
    repositories.map((id, index) => ({ id, title: index === 0 ? "Harbor" : "Meadow" })),
  );
  const window = await drawn(code.port, () => (
    <OneCommit
      thread={
        {
          id: "tchooser0001",
          agentKey: "key1",
          repositories: memberships.map((id, index) => ({
            id,
            repositoryId: repositories[index],
            worktree: { _tag: "planned" },
            setup: null,
          })),
        } as never
      }
      view={{
        layout: "stacked",
        wrap: true,
        whitespace: "hidden",
        hideTests: false,
        colors: "red-green",
      }}
    />
  ));
  try {
    const picker = button(window.element, "Commit");
    expect(picker?.labels?.[0]?.textContent).toBe("Commit");
    await act(async () => picker?.click());
    const list = window.element.querySelector('[role="listbox"][aria-label="Commit"]');
    expect(list?.querySelectorAll('[role="option"]').length).toBe(50);
    expect(
      [...(list?.querySelectorAll('[role="group"]') ?? [])].map((group) =>
        group.getAttribute("aria-label"),
      ),
    ).toEqual(["Harbor", "Meadow"]);
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.activeElement?.textContent).toContain("Meadow change 25");
    await act(async () => (document.activeElement as HTMLButtonElement).click());
    expect(code.calls.filter(([member]) => member === "commit").at(-1)).toEqual([
      "commit",
      { threadId: "tchooser0001", membershipId: "mmeadow00001", sha: sha(25) },
    ]);
    expect(picker?.textContent).toContain("Meadow change 25");
  } finally {
    await window.gone();
  }
});
