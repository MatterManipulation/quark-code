// @vitest-environment jsdom
// What the start page lists under "Just started": each thread it started as
// it is now, saying its state as the sidebar does, and none that is gone.
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Thread } from "../src/stored/threads.ts";
import { StartPlace } from "../ui/start/StartPlace.tsx";
import { backend, drawn } from "./thread/window-testing.tsx";

// Matter's box, as the page hears it: what was sent, with the command key
// held. A send the page refuses keeps the words, as the box does.
vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  NewConversation: ({ onSend }: { onSend: (sent: unknown) => Promise<void> }) => (
    <button
      type="button"
      onClick={() =>
        void onSend({
          message: { text: "Go", attachments: [] },
          engine: "opencode",
          choices: {},
          command: true,
        }).catch(() => {})
      }
    >
      Send and stay
    </button>
  ),
}));

const thread = (id: string, title: string): Thread =>
  ({
    id,
    agentKey: `key-${id}`,
    title,
    place: { _tag: "active" },
    order: 0,
    repositories: [],
    held: null,
  }) as unknown as Thread;
const a = thread("tthreadaaaaa", "Fix the login");
const b = thread("tthreadbbbbb", "Tidy the parser");
const open = (running: boolean, waiting = 0) => ({
  _tag: "open",
  engine: "opencode",
  running,
  standing: waiting > 0 ? "approval" : running ? "working" : null,
  problem: null,
  model: null,
});

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

test("Just started says each thread's state, and a deleted one is listed nowhere", async () => {
  const sent = [a, b];
  const code = backend((member) =>
    member === "begin"
      ? { ok: true, value: [{ _tag: "started", target: null, threadId: sent.shift()?.id }] }
      : { ok: true, value: [] },
  );
  for (const [member, value] of Object.entries({
    repositories: [],
    threads: [a, b],
    agents: { [`key-${a.id}`]: open(true), [`key-${b.id}`]: open(true, 1) },
    turns: {},
    syncRecords: {},
    progress: [],
    waitingForClone: {},
    lastTarget: null,
    pullRequests: {},
    prStatuses: {},
  }))
    await code.set(member, value);
  const window = await drawn(code.port, () => (
    <StartPlace client={{} as never} params={{ scratch: true }} />
  ));
  gone = window.gone;
  for (let n = 0; n < 2; n++)
    await act(async () =>
      [...window.element.querySelectorAll("button")]
        .find((each) => each.textContent === "Send and stay")
        ?.click(),
    );
  const rows = () =>
    [...window.element.querySelectorAll('section[aria-labelledby="code-started"] li')].map(
      (row) => row.textContent,
    );
  expect(rows()).toEqual(["Tidy the parserPending approval", "Fix the loginWorking"]);
  await code.set("agents", { [`key-${a.id}`]: open(false), [`key-${b.id}`]: open(true, 1) });
  await code.set("turns", { [`key-${a.id}`]: { _tag: "done", at: 1 } });
  expect(rows()).toEqual(["Tidy the parserPending approval", "Fix the loginCompleted"]);
  // Deleted: its row goes, and with the last one, the heading.
  await code.set("threads", [a]);
  expect(rows()).toEqual(["Fix the loginCompleted"]);
  await code.set("threads", []);
  expect(window.element.textContent).not.toContain("Just started");
});

test("From starts the thread from the branch picked, the default until then, and refuses one gone", async () => {
  let onOrigin = ["main", "develop"];
  const code = backend((member) =>
    member === "branches"
      ? { ok: true, value: onOrigin }
      : member === "begin"
        ? { ok: true, value: [{ _tag: "started", target: null, threadId: a.id }] }
        : { ok: true, value: [] },
  );
  const id = "rpay00000001";
  const record = (fetchedAt: number) => ({
    [id]: {
      fetchedAt,
      failure: null,
      files: { defaultBranch: "main", commit: null, files: { _tag: "current" } },
    },
  });
  for (const [member, value] of Object.entries({
    repositories: [
      {
        id,
        title: "pay.api",
        source: { _tag: "remote", url: "https://example.invalid/pay.api.git" },
        trust: { _tag: "untrusted" },
        settings: [],
      },
    ],
    threads: [],
    agents: {},
    turns: {},
    syncRecords: record(1),
    progress: [],
    waitingForClone: {},
    lastTarget: null,
    pullRequests: {},
    prStatuses: {},
  }))
    await code.set(member, value);
  const window = await drawn(code.port, () => (
    <StartPlace client={{} as never} params={{ repository: id as never }} />
  ));
  gone = window.gone;
  const from = () =>
    [...window.element.querySelectorAll("button")].find((each) =>
      each.getAttribute("aria-label")?.startsWith("From"),
    );
  const send = () =>
    act(async () =>
      [...window.element.querySelectorAll("button")]
        .find((each) => each.textContent === "Send and stay")
        ?.click(),
    );
  expect(from()?.getAttribute("aria-label")).toBe("From main, the default branch");
  await act(async () => from()?.click());
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(options.map((option) => option.textContent)).toEqual(["maindefault", "develop"]);
  await act(async () => options.find((option) => option.textContent === "develop")?.click());
  expect(from()?.getAttribute("aria-label")).toBe("From develop");
  await send();
  expect(code.calls.find(([member]) => member === "begin")?.[1]).toMatchObject({
    repositoryId: id,
    branch: "develop",
  });
  // A fetch since finds develop gone: said, and nothing starts from elsewhere.
  onOrigin = ["main"];
  await code.set("syncRecords", record(2));
  await act(async () => {});
  expect(window.element.querySelector("[role=alert]")?.textContent).toContain(
    "develop is no longer on origin",
  );
  const begun = code.calls.filter(([member]) => member === "begin").length;
  await send();
  expect(code.calls.filter(([member]) => member === "begin")).toHaveLength(begun);
});

test("From says why origin's branches couldn't be read, and reads them again", async () => {
  let refused = true;
  const code = backend((member) =>
    member === "branches"
      ? refused
        ? ({
            ok: false,
            error: {
              code: "GIT_SETTINGS_UNTRUSTED",
              message: "Code's clone has settings of its own you haven't trusted.",
              guidance: "Review them on Repositories.",
            },
          } as never)
        : { ok: true, value: ["main", "develop"] }
      : { ok: true, value: [] },
  );
  const id = "rpay00000001";
  for (const [member, value] of Object.entries({
    repositories: [
      {
        id,
        title: "pay.api",
        source: { _tag: "remote", url: "https://example.invalid/pay.api.git" },
        trust: { _tag: "untrusted" },
        settings: [],
      },
    ],
    threads: [],
    agents: {},
    turns: {},
    syncRecords: {
      [id]: {
        fetchedAt: 1,
        failure: null,
        files: { defaultBranch: "main", commit: null, files: { _tag: "current" } },
      },
    },
    progress: [],
    waitingForClone: {},
    lastTarget: null,
    pullRequests: {},
    prStatuses: {},
  }))
    await code.set(member, value);
  const window = await drawn(code.port, () => (
    <StartPlace client={{} as never} params={{ repository: id as never }} />
  ));
  gone = window.gone;
  await act(async () => {});
  const problem = window.element.querySelector(".code-from-problem");
  expect(problem?.textContent).toContain("settings of its own");
  refused = false;
  await act(async () =>
    [...(problem?.querySelectorAll("button") ?? [])]
      .find((each) => each.textContent === "Try again")
      ?.click(),
  );
  await act(async () => {});
  expect(window.element.querySelector(".code-from-problem")).toBeNull();
  expect(window.element.querySelector("button[aria-label^=From]")?.hasAttribute("disabled")).toBe(
    false,
  );
});

test("several repositories tick in one search list, say their count, and all go to the start", async () => {
  const code = backend((member) =>
    member === "begin"
      ? { ok: true, value: [{ _tag: "started", target: null, threadId: a.id }] }
      : { ok: true, value: [] },
  );
  const row = (id: string, title: string) => ({
    id,
    title,
    source: { _tag: "local", path: `/repos/${title}` },
    trust: { _tag: "repository" },
    settings: [],
  });
  const titles = Array.from({ length: 9 }, (_, at) => `acmecloud.lib.${"abcdefghi"[at]}`);
  const ids = titles.map((_, at) => `rrepo0000${at}0`);
  const record = Object.fromEntries(
    ids.map((id) => [
      id,
      {
        fetchedAt: 1,
        failure: null,
        files: { defaultBranch: "main", commit: null, files: { _tag: "current" } },
      },
    ]),
  );
  for (const [member, value] of Object.entries({
    repositories: ids.map((id, at) => row(id, titles[at] ?? "")),
    threads: [],
    agents: {},
    turns: {},
    syncRecords: record,
    progress: [],
    waitingForClone: {},
    lastTarget: null,
    pullRequests: {},
    prStatuses: {},
  }))
    await code.set(member, value);
  const window = await drawn(code.port, () => (
    <StartPlace client={{} as never} params={{ repository: ids[0] as never }} />
  ));
  gone = window.gone;
  const picker = () =>
    [...window.element.querySelectorAll("button")].find(
      (each) =>
        each.getAttribute("aria-haspopup") === "menu" && each.className.includes("code-repos"),
    );
  expect(picker()?.textContent).toBe("acmecloud.lib.a");
  await act(async () => picker()?.click());
  // The shared start said once, the search there for many, each name its own part.
  expect(document.querySelector(".code-repos-prefix")?.textContent).toBe("acmecloud.lib.…");
  expect(document.querySelector('input[aria-label="Search repositories"]')).not.toBeNull();
  const item = (title: string) =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find(
      (each) => each.getAttribute("aria-label") === title,
    );
  await act(async () => item("acmecloud.lib.c")?.click());
  await act(async () => item("acmecloud.lib.e")?.click());
  expect(picker()?.textContent).toBe("3 repositories");
  await act(async () =>
    [...window.element.querySelectorAll("button")]
      .find((each) => each.textContent === "Send and stay")
      ?.click(),
  );
  expect(code.calls.find(([member]) => member === "begin")?.[1]).toMatchObject({
    repositoryId: ids[0],
    more: [ids[2], ids[4]],
  });
});
