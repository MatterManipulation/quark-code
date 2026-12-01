// @vitest-environment jsdom
// The Git act is the window's own lead act: said once, drawn in the header on
// a computer, and in the title's sheet on a compact page, where what it
// starts (a push, a dialog, a failure) is the page's still.
import { testClient, testFrame } from "@matter/testing";
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { GitButton } from "../../ui/git/GitButton.tsx";
import { Header } from "../../ui/thread/Header.tsx";
import { type Answer, backend, button, drawn } from "../thread/window-testing.tsx";

const HEAD = "a".repeat(40);
const at = { threadId: "tthread00001", membershipId: "mweb00000001" };
const thread = {
  id: at.threadId,
  agentKey: "key1",
  title: "Fix login",
  place: { _tag: "active" },
  repositories: [
    {
      id: at.membershipId,
      repositoryId: "rweb00000001",
      worktree: { _tag: "present", branch: "code/x", base: "abc", port: 4100 },
      setup: { _tag: "done", command: "ran", notes: [] },
    },
  ],
} as unknown as Thread;
const UNPUSHED = { _tag: "unpushed", head: HEAD, branch: "code/x", commits: 1 };
const PART = { _tag: "changes", files: 1, unpushed: { head: HEAD, branch: "code/x" } };
const refusal = (code: string, detail: object = {}): Answer => ({
  ok: false,
  error: { code, message: "Git didn't push.", detail } as never,
});

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

async function page(
  standing: unknown,
  { compact = true, push }: { compact?: boolean; push?: () => Promise<Answer> } = {},
) {
  const code = backend(async (member) =>
    member === "standing"
      ? { ok: true, value: await standing }
      : member === "push" && push !== undefined
        ? push()
        : member === "mergeOrigin"
          ? { ok: true, value: null }
          : { ok: true },
  );
  for (const [member, value] of Object.entries({
    repositories: [{ id: "rweb00000001", title: "web", trust: { _tag: "untrusted" } }],
    checked: {},
    connections: [],
    agents: {},
    stillWaiting: [],
    prStatuses: {},
    watches: {},
  }))
    await code.set(member, value);
  const frame = testFrame({ compact });
  const window = await drawn(code.port, () =>
    frame.wrap(
      <Header thread={thread} actions={<GitButton thread={thread} client={testClient()} />} />,
    ),
  );
  gone = window.gone;
  return {
    ...code,
    ...window,
    /** The row the sheet opens with. */
    lead: () => frame.actions().lead,
    choose: (label: string) =>
      act(async () => {
        const row = frame.actions().lead;
        if (row?.label !== label) throw new Error(`No ${label}`);
        row.onSelect();
      }),
    said: () => window.element.querySelector<HTMLElement>(".code-thread-said") as HTMLElement,
    pushes: () => code.calls.filter(([member]) => member === "push").map(([, input]) => input),
  };
}

test("on a compact page the Git act is the sheet's row, and its second stays in the page's notice", async () => {
  const code = await page(PART);
  expect(code.lead()).toMatchObject({
    label: "Commit",
    disabled: false,
    busy: false,
    waiting: true,
  });
  expect(button(code.element, "Commit")).toBeUndefined();
  expect(code.said().textContent).toBe("Commits on code/x aren’t pushed yet.Push");
  await act(async () => button(code.said(), "Push")?.click());
  expect(code.pushes()).toEqual([{ ...at, head: HEAD }]);
});

test("Commit chosen in the sheet opens its dialog over the page", async () => {
  const code = await page({ ...PART, unpushed: null });
  await code.choose("Commit");
  expect(code.element.querySelector('[role="dialog"]')).not.toBeNull();
});

test("on a computer it leads in the header, its second in the notice under it", async () => {
  const code = await page(PART, { compact: false });
  const acts = [...code.element.querySelectorAll(".code-git button")];
  expect(acts.map((each) => [each.textContent, each.getAttribute("data-variant")])).toEqual([
    ["Commit", "primary"],
  ]);
  expect(code.said().textContent).toBe("Commits on code/x aren’t pushed yet.Push");
});

test("Push pressed keeps the focus while its words change", async () => {
  let end: (answer: Answer) => void = () => {};
  const code = await page(UNPUSHED, {
    compact: false,
    push: () =>
      new Promise((resolve) => {
        end = resolve;
      }),
  });
  const push = button(code.element, "Push");
  push?.focus();
  await act(async () => push?.click());
  expect(document.activeElement).toBe(button(code.element, "Pushing…"));
  await act(async () => end({ ok: true, value: { commit: HEAD, branch: "code/x" } }));
  expect(document.activeElement).toBe(button(code.element, "Push"));
});

test("a row that is off says why, and while Git is first read that it is, never busy", async () => {
  let read: (standing: unknown) => void = () => {};
  const code = await page(
    new Promise((resolve) => {
      read = resolve;
    }),
  );
  expect(code.lead()).toMatchObject({ label: "Git", disabled: "Reading Git status", busy: false });
  await act(async () => read({ _tag: "nothing" }));
  expect(code.lead()).toMatchObject({
    label: "Commit",
    disabled: "Nothing to commit",
    busy: false,
  });
});

test("away, it is off without a reason: Matter's line says it", async () => {
  const code = await page(PART);
  const back = await act(async () => code.away());
  expect(code.lead()).toMatchObject({ label: "Commit", disabled: true });
  await act(async () => back());
  expect(code.lead()?.disabled).toBe(false);
});

test("a push goes on while its sheet is shut, and a hook's refusal is the page's to say", async () => {
  let end: (answer: Answer) => void = () => {};
  const code = await page(UNPUSHED, {
    push: () =>
      new Promise((resolve) => {
        end = resolve;
      }),
  });
  await code.choose("Push");
  expect(code.lead()).toMatchObject({ label: "Pushing…", busy: true });
  // Shut and opened again: the one call is under way still.
  await code.set("checked", { [thread.id]: 1 });
  expect(code.lead()).toMatchObject({ label: "Pushing…", busy: true });
  expect(code.pushes()).toHaveLength(1);
  await act(async () =>
    end(refusal("GIT_REFUSED", { output: "pre-push: two tests fail", command: "git push origin" })),
  );
  expect(code.lead()).toMatchObject({ label: "Push", busy: false });
  expect(code.said().textContent).toContain("Git didn't push.");
  expect(code.said().textContent).toContain("pre-push: two tests fail");
  expect(code.said().textContent).toContain("git push origin");
});

test("a push refused for trust offers Trust on the page, and the yes pushes", async () => {
  let refused = true;
  const code = await page(UNPUSHED, {
    push: async () =>
      refused
        ? refusal("REPOSITORY_UNTRUSTED")
        : { ok: true, value: { commit: HEAD, branch: "code/x" } },
  });
  await code.choose("Push");
  const trust = button(code.said(), "Trust web…");
  expect(trust).toBeDefined();
  refused = false;
  await act(async () => trust?.click());
  expect(code.calls).toContainEqual(["trust", { id: "rweb00000001" }]);
  await code.set("repositories", [
    { id: "rweb00000001", title: "web", trust: { _tag: "repository" } },
  ]);
  await act(async () => {});
  expect(code.pushes()).toHaveLength(2);
  expect(code.said().textContent).toContain("Pushed to origin's code/x.");
});

test("Merge origin says what it waits for, and merges", async () => {
  const code = await page({
    _tag: "diverged",
    branch: "code/x",
    head: HEAD,
    remote: "b".repeat(40),
    command: "git pull",
  });
  expect(code.lead()).toMatchObject({
    label: "Merge origin",
    disabled: false,
    detail: expect.stringContaining("before pushing"),
  });
  await code.choose("Merge origin");
  await act(async () => {});
  expect(code.calls.map(([member]) => member)).toContain("mergeOrigin");
  expect(code.said().textContent).toContain("Merged origin’s commits.");
});
