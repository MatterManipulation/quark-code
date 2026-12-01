// @vitest-environment jsdom
// Commit carries the reviewed capture through trust and continues on the yes.
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import { CommitDialog } from "../../ui/git/CommitDialog.tsx";
import { backend, button, drawn } from "../thread/window-testing.tsx";

const look = {
  head: "a".repeat(40),
  branch: "code/fix",
  tree: "b".repeat(40),
  files: [
    {
      path: "plan.md",
      from: null,
      status: "modified",
      kind: "text",
      additions: 1,
      deletions: 0,
      pair: "a:100644>b:100644",
      test: false,
    },
  ],
  folder: "/tmp/worktree",
  shell: "posix",
};
let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

test.each([
  [true, false],
  [false, false],
  [true, true],
  [false, true],
])("Commit trust answer %s, with push %s, retains the reviewed capture", async (yes, andPush) => {
  const code = backend((member) =>
    member === "look"
      ? { ok: true, value: { ...look, remote: andPush } }
      : member === "draftCommit"
        ? { ok: true, value: "Update the plan" }
        : member === "trust"
          ? ({ ok: yes, value: null } as never)
          : member === "commit"
            ? {
                ok: true,
                value: {
                  commit: "c".repeat(40),
                  branch: look.branch,
                  handed: look.tree,
                  hookChanged: [],
                },
              }
            : { ok: true, value: null },
  );
  await code.set("repositories", [{ id: "rrepo0000001", trust: { _tag: "untrusted" } }]);
  await code.set("stillWaiting", []);
  await code.set("diffLayout", "stacked");
  await code.set("diffWrap", true);
  const window = await drawn(code.port, () => (
    <CommitDialog
      at={{ threadId: "tthread00001" as never, membershipId: "mapp00000001" as never }}
      repository={{ id: "rrepo0000001" as never, title: "app" }}
      onClose={() => {}}
    />
  ));
  gone = window.gone;
  const commit = button(document.body, andPush ? "Commit and push" : "Commit");
  expect(commit?.disabled).toBe(false);
  expect(button(document.body, "Trust app…")).toBeUndefined();
  await act(async () => commit?.click());
  const actions = code.calls.filter(
    ([member]) => member === "trust" || member === "commit" || member === "push",
  );
  expect(actions.map(([member]) => member)).toEqual(
    yes ? (andPush ? ["trust", "commit", "push"] : ["trust", "commit"]) : ["trust"],
  );
  if (yes && andPush) expect(actions[2]?.[1]).toMatchObject({ head: "c".repeat(40) });
  if (yes)
    expect(actions[1]?.[1]).toMatchObject({
      shown: { head: look.head, branch: look.branch, tree: look.tree, files: ["plan.md"] },
      message: "Update the plan",
    });
});
