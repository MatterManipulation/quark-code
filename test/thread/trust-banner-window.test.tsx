// @vitest-environment jsdom
// A refusal that only the person's trust ends is said once, on the thread,
// with the one way on: the Git button shows nothing of its own for it; a yes
// reads the thread again, and the banner stays only while a read is still
// refused.
import { testFrame } from "@matter/testing";
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { GitButton } from "../../ui/git/GitButton.tsx";
import { SetupPanel } from "../../ui/thread/SetupPanel.tsx";
import { backend, button, drawn } from "./window-testing.tsx";

const thread = {
  id: "tthread00001",
  agentKey: "key1",
  title: "Fix the login",
  place: { _tag: "active" },
  repositories: [
    {
      id: "mweb00000001",
      repositoryId: "rweb00000001",
      worktree: { _tag: "present", branch: "code/x", base: "abc", port: 4100 },
      setup: { _tag: "done", command: "ran", notes: [] },
    },
  ],
} as unknown as Thread;

const SAID = "This repository has Git settings or hooks of its own that you haven't trusted.";
const untrusted = {
  ok: false,
  error: {
    code: "GIT_SETTINGS_UNTRUSTED",
    message: SAID,
    guidance: "Review them on the Repositories page, then try again.",
    detail: {},
  },
} as never;

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

test("refused for trust: one banner on the thread with its card, nothing under the Git button", async () => {
  let refused = true;
  const code = backend((member) =>
    member === "standing"
      ? refused
        ? untrusted
        : { ok: true, value: { _tag: "clean", branch: "code/x" } }
      : { ok: true },
  );
  await code.set("repositories", [
    { id: "rweb00000001", title: "web", source: { _tag: "created" }, trust: { _tag: "untrusted" } },
  ]);
  for (const [member, value] of [
    ["settingUp", {}],
    ["checked", {}],
    ["connections", []],
    ["agents", {}],
    ["stillWaiting", []],
    ["pullRequests", {}],
    ["prStatuses", {}],
    ["watches", {}],
  ] as const)
    await code.set(member, value);
  const window = await drawn(code.port, () => (
    <>
      <SetupPanel thread={thread} />
      <GitButton thread={thread} client={{} as never} />
    </>
  ));
  gone = window.gone;
  const said = () => window.element.textContent?.split(SAID).length ?? 1;
  expect(said() - 1).toBe(1);
  expect(button(window.element, "Read again")).toBeUndefined();
  const review = [...window.element.querySelectorAll("button")].filter(
    (each) => each.textContent === "Review its Git settings…",
  );
  expect(review).toHaveLength(1);
  await act(async () => review[0]?.click());
  expect(code.calls).toContainEqual(["trust", { id: "rweb00000001" }]);
  // The yes moves what Code checked for the thread: the button reads again,
  // and with nothing refused the banner goes.
  refused = false;
  const standings = code.calls.filter(([member]) => member === "standing").length;
  await code.set("checked", { [thread.id]: 1 });
  await act(async () => {});
  expect(code.calls.filter(([member]) => member === "standing").length).toBeGreaterThan(standings);
  expect(window.element.textContent).not.toContain(SAID);
});

test("while its computer is away, a stopped setup's Try again and a review of commands are off", async () => {
  const code = backend(() => ({ ok: true, value: null }));
  await code.set("repositories", [
    { id: "rweb00000001", title: "web", source: { _tag: "created" }, trust: { _tag: "untrusted" } },
  ]);
  for (const [member, value] of [
    ["settingUp", {}],
    ["checked", {}],
    ["agents", {}],
    ["stillWaiting", []],
  ] as const)
    await code.set(member, value);
  const [member] = thread.repositories;
  // A thread of its own: what the other test's was refused stays its.
  const stopped = (setup: unknown) =>
    ({
      ...thread,
      id: "tthread00002",
      repositories: [{ ...member, setup }],
    }) as unknown as Thread;
  const window = await drawn(code.port, () => (
    <>
      <SetupPanel
        thread={stopped({
          _tag: "failed",
          step: "fetch",
          failure: { code: "GIT_FAILED", reason: "No." },
          notes: [],
          output: "",
        })}
      />
      <SetupPanel thread={stopped({ _tag: "done", command: "untrusted", notes: [] })} />
    </>
  ));
  gone = window.gone;
  const acts = () =>
    ["Try again", "Review commands…"].map((words) => button(window.element, words)?.disabled);
  expect(acts()).toEqual([false, false]);
  const back = await act(async () => window.away());
  expect(acts()).toEqual([true, true]);
  await act(async () => back());
  expect(acts()).toEqual([false, false]);
});

/** A page with a thread on `titles`, each waiting for its commands' trust. */
async function waiting(compact: boolean, titles: readonly string[]) {
  const code = backend(() => ({ ok: true, value: null }));
  await code.set(
    "repositories",
    titles.map((title, n) => ({
      id: `rrepo000000${n}`,
      title,
      source: { _tag: "created" },
      trust: { _tag: "untrusted" },
    })),
  );
  for (const [member, value] of [
    ["settingUp", {}],
    ["checked", {}],
    ["connections", []],
    ["agents", {}],
  ] as const)
    await code.set(member, value);
  const on = {
    ...thread,
    repositories: titles.map((_, n) => ({
      ...thread.repositories[0],
      id: `mrepo000000${n}`,
      repositoryId: `rrepo000000${n}`,
      setup: { _tag: "done", command: "held", notes: [] },
    })),
  } as unknown as Thread;
  const frame = testFrame({ compact });
  const window = await drawn(code.port, () => frame.wrap(<SetupPanel thread={on} />));
  gone = window.gone;
  await act(async () => {});
  const { element } = window;
  const lines = () => [...element.querySelectorAll<HTMLElement>("h2 > button")];
  return {
    ...code,
    element,
    lines: () => lines().map((each) => [each.textContent, each.getAttribute("aria-expanded")]),
    press: (at: number) => act(async () => lines()[at]?.click()),
    reviews: () =>
      [...element.querySelectorAll("button")].filter(
        (each) => each.textContent === "Review commands…",
      ),
  };
}

test("on a compact page several repositories' panels are one line each, one open at a time, with nothing lost", async () => {
  const { element, lines, press, reviews, calls } = await waiting(true, ["rivers", "lakes"]);
  expect(lines()).toEqual([
    ["riversCommands not trusted", "false"],
    ["lakesCommands not trusted", "false"],
  ]);
  expect(reviews()).toHaveLength(0);
  await press(1);
  expect(lines().map(([, open]) => open)).toEqual(["false", "true"]);
  expect(element.textContent).toContain("before Code can finish setting up the worktree.");
  await act(async () => reviews()[0]?.click());
  expect(calls).toContainEqual(["trust", { id: "rrepo0000001" }]);
  await press(0);
  expect(lines().map(([, open]) => open)).toEqual(["true", "false"]);
  await press(0);
  expect(reviews()).toHaveLength(0);
});

test("a repository's panel alone, and a computer's, are as they were", async () => {
  const one = await waiting(true, ["rivers"]);
  expect(one.lines()).toEqual([]);
  expect(one.reviews()).toHaveLength(1);
  await gone?.();
  const wide = await waiting(false, ["rivers", "lakes"]);
  expect(wide.lines()).toEqual([]);
  expect(wide.reviews()).toHaveLength(2);
});
