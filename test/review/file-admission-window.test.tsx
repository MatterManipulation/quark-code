// @vitest-environment jsdom

import { testClient, testFailure, testWindowPort } from "@matter/testing";
import { act, useState } from "react";
import { expect, test, vi } from "vitest";
import { Comparison } from "../../src/domain/diffs/shapes.ts";
import { reviewService } from "../../src/review/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { RepositoryFiles } from "../../ui/review/Files.tsx";
import { FileReadPanel } from "../../ui/review/file-admission.tsx";
import { button, drawn, onAllMethods, setLive } from "../thread/window-testing.tsx";

vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  useAgentConversation: () => ({ journal: { entries: [] }, state: {} }),
  AgentConversation: () => null,
  useSidebar: () => ({ endPanelCollapsed: false }),
}));

const observers = new Set<(near?: boolean) => void>();
const watching = new Map<string, (near: boolean) => void>();
const positions = new Map<string, number>();
globalThis.IntersectionObserver = class {
  constructor(callback: IntersectionObserverCallback) {
    this.near = (near = true) =>
      callback(
        [{ isIntersecting: near } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      );
  }
  near: (near?: boolean) => void;
  label = "";
  observe(element: Element) {
    this.label = element.getAttribute("aria-label") ?? "";
    watching.set(this.label, this.near);
    element.getBoundingClientRect = () =>
      DOMRect.fromRect({ y: positions.get(this.label) ?? 0, width: 100, height: 20 });
    observers.add(this.near);
  }
  disconnect() {
    observers.delete(this.near);
    watching.delete(this.label);
  }
} as unknown as typeof IntersectionObserver;

test.each([2, 200])("Files opens during a turn with %s pending file diffs", async (count) => {
  const thread = {
    id: "tthread00001",
    agentKey: "key1",
    title: "App",
    place: { _tag: "active" },
    held: null,
    repositories: [
      {
        id: "mapp00000001",
        repositoryId: "rharbor00001",
        folder: "app",
        start: null,
        worktree: { _tag: "present" },
        setup: { _tag: "done", notes: [] },
      },
    ],
  } as unknown as Thread;
  const comparison = new Comparison({
    repository: "rharbor00001",
    from: "a".repeat(40),
    to: "b".repeat(40),
  });
  const calls: string[] = [];
  const active = new Set<string>();
  let peak = 0;
  let filePeak = 0;
  const refused: string[] = [];
  const run = testWindowPort();
  let releaseFile = () => {};
  const fileGate = new Promise<void>((resolve) => {
    releaseFile = resolve;
  });
  let n = 0;
  onAllMethods(run, async (member) => {
    const id = `${member}:${n++}`;
    calls.push(id);
    if (active.size >= 64) {
      refused.push(member);
      throw testFailure({ code: "QUARK_BUSY", message: "Code has too many calls running" });
    }
    active.add(id);
    peak = Math.max(peak, active.size);
    filePeak = Math.max(filePeak, [...active].filter((each) => each.startsWith("file:")).length);
    try {
      if (member === "file") await fileGate;
      if (member === "thread")
        return [
          { membershipId: thread.repositories[0]?.id, shown: { _tag: "compared", comparison } },
        ];
      if (member === "files")
        return {
          files: Array.from({ length: count }, (_, idx) => ({
            path: `file${idx}.ts`,
            from: null,
            status: "added",
            kind: "text",
            additions: 1,
            deletions: 0,
            pair: "a>b",
            test: false,
          })),
          next: null,
        };
      if (member === "file") return { kind: "text", hunks: [] };
      if (member === "standing") return { _tag: "changes", files: 1, unpushed: null };
      if (member === "commandsTrust") return { kind: "trusted", commands: {} };
      if (member === "folder")
        return { entries: [{ name: "app", kind: "folder", size: 0 }], more: 0 };
      return [];
    } finally {
      active.delete(id);
    }
  });
  for (const [key, value] of Object.entries({
    threads: [thread],
    deleted: [],
    readCache: { scope: 0, floor: 0, writes: {} },
    repositories: [
      {
        id: "rharbor00001",
        title: "App",
        source: { _tag: "local" },
        trust: { _tag: "trusted" },
        trustedSettings: [],
      },
    ],
    agents: {
      key1: {
        _tag: "open",
        engine: "opencode",
        model: null,
        running: false,
        standing: null,
        problem: null,
      },
    },
    settingUp: {},
    syncRecords: {},
    chosen: {},
    stillWaiting: [],
    connections: [],
    pullRequests: {},
    prStatuses: {},
    drawers: {},
    holds: {},
    turns: { key1: { _tag: "done", at: 1 } },
    checked: {},
    watches: {},
    scriptRuns: {},
    diffLayout: "stacked",
    diffWrap: true,
    diffWhitespace: false,
    diffHideTests: false,
    diffColors: "red-green",
  }))
    setLive(run, key, value);
  setLive(run, "localChanges", 0, { threadId: thread.id });
  setLive(run, "live", null, { threadId: thread.id, membershipId: "mapp00000001" });
  setLive(run, "servers", { looked: true, servers: [] }, { threadId: thread.id });
  setLive(run, "browser", "unavailable");
  setLive(run, "terminal", "unavailable");
  const release = releaseFile;
  // Code's window, drawn by its places as Matter draws it, at the thread.
  const { default: ui } = await import("../../ui/index.tsx");
  const Places = ui.View;
  if (!Places) throw new Error("Code has no window");
  const window = await drawn(run, () => <Places client={testClient()} />, {}, true, {
    at: { view: "thread", params: { id: thread.id } },
  });
  try {
    await act(async () => {
      for (const near of observers) near();
    });
    const tally = (values: readonly string[]) =>
      Object.fromEntries(
        [...new Set(values)].map((member) => [
          member,
          values.filter((each) => each === member).length,
        ]),
      );
    const snapshot = () => ({
      total: calls.length,
      started: tally(calls.map((each) => each.split(":")[0] ?? "")),
      active: tally([...active].map((each) => each.split(":")[0] ?? "")),
      refused: tally(refused),
      peak,
    });
    const changes = snapshot();
    // The next turn starts while the previous comparison's file reads are
    // still pending. Files rereads its folder at the turn-state change.
    await act(async () => {
      setLive(run, "agents", {
        key1: {
          _tag: "open",
          engine: "opencode",
          model: null,
          running: true,
          standing: "working",
          problem: null,
        },
      });
      setLive(run, "turns", { key1: { _tag: "working", since: 2 } });
    });
    const files = [...window.element.querySelectorAll('[role="tab"]')].find(
      (each) => each.textContent === "Files",
    ) as HTMLButtonElement | undefined;
    await act(async () => files?.click());
    expect(files?.getAttribute("aria-selected")).toBe("true");
    const tree = window.element.querySelector('[role="tree"][aria-label="The thread\'s folder"]');
    // This is the product assertion. With 200 near files it fails: Files
    // shows QUARK_BUSY while one thread's agent is working.
    expect.soft(tree?.querySelector('[role="treeitem"]')).not.toBeNull();
    expect(Object.keys(changes.active)).toEqual(["file"]);
    expect(changes.active.file).toBe(Math.min(count, 6));
    expect(filePeak).toBeLessThanOrEqual(6);
    await act(async () => release());
    const again = [...(tree?.querySelectorAll("button") ?? [])].find(
      (each) => each.textContent === "Try again",
    );
    if (again) await act(async () => again.click());
    expect(tree?.querySelector('[role="treeitem"]')).not.toBeNull();
    expect(active.size).toBe(0);
    expect(filePeak).toBeLessThanOrEqual(6);
  } finally {
    await act(async () => release());
    await window.gone();
  }
});

async function queuedFiles(count: number) {
  const files = Array.from({ length: count }, (_, n) => ({
    path: `file${n}.ts`,
    from: null,
    status: "modified",
    kind: "text",
    additions: 1,
    deletions: 1,
    pair: "a>b",
    test: false,
  }));
  const run = testWindowPort();
  run.on(reviewService.files, () => ({ files, next: null }) as never);
  run.on(reviewService.viewed, () => []);
  run.on(reviewService.lineThreads, () => []);
  const requests: string[] = [];
  const pending = new Map<string, { end(failed?: boolean): void; signal: AbortSignal }>();
  run.on(
    reviewService.file,
    ({ file }, signal) =>
      new Promise((resolve, reject) => {
        const path = file.path;
        requests.push(path);
        pending.set(path, {
          signal,
          end: (failed = false) => {
            pending.delete(path);
            if (failed) {
              reject(testFailure({ code: "READ_FAILED", message: "The read failed" }));
            } else {
              resolve({
                kind: "text",
                hunks: [
                  {
                    id: "hunk",
                    folded: 0,
                    lines: [{ kind: "add", text: `answer ${path}`, old: null, new: 1 }],
                  },
                ],
              } as never);
            }
          },
        });
      }),
  );
  for (let n = 0; n < count; n++) positions.set(`file${n}.ts`, window.innerHeight + 100 + n * 40);
  let compare = (_revision: number) => {};
  let hideWhitespace = (_hidden: boolean) => {};
  const shown = await drawn(run, () => {
    const [revision, setRevision] = useState(0);
    const [hidden, setHidden] = useState(false);
    compare = setRevision;
    hideWhitespace = setHidden;
    return (
      <FileReadPanel>
        <RepositoryFiles
          threadId={"tthread00001" as never}
          membershipId={"mapp00000001" as never}
          comparison={
            new Comparison({
              repository: "rharbor00001",
              from: "a".repeat(40),
              to: revision === 0 ? "b".repeat(40) : "c".repeat(40),
            })
          }
          view={{
            layout: "stacked",
            wrap: true,
            whitespace: hidden ? "hidden" : "shown",
            hideTests: false,
            colors: "red-green",
          }}
          nothing="No changes"
        />
      </FileReadPanel>
    );
  });
  const release = () => {
    for (const each of [...pending.values()]) each.end();
  };
  return { shown, requests, pending, release, compare, hideWhitespace };
}

test("a row whose sides stay the same reads nothing for a new comparison", async () => {
  const { shown, requests, pending, release, compare } = await queuedFiles(1);
  try {
    await act(async () => watching.get("file0.ts")?.(true));
    expect(requests).toHaveLength(1);
    await act(async () => release());
    await act(async () => compare(1));
    expect(requests).toHaveLength(1);
    expect(pending.size).toBe(0);
    expect(shown.element.querySelector('[aria-label="file0.ts"]')?.textContent).toContain(
      "answer file0.ts",
    );
  } finally {
    await act(async () => release());
    await shown.gone();
    positions.clear();
  }
});

test("a stationary row reads a new input without another intersection event", async () => {
  const { shown, requests, pending, release, hideWhitespace } = await queuedFiles(1);
  try {
    await act(async () => watching.get("file0.ts")?.(true));
    expect(requests).toHaveLength(1);
    await act(async () => release());
    expect(pending.size).toBe(0);
    await act(async () => hideWhitespace(true));
    expect(requests).toHaveLength(2);
    expect(pending.size).toBe(1);
    await act(async () => release());
    expect(shown.element.querySelector('[aria-label="file0.ts"]')?.textContent).toContain(
      "answer file0.ts",
    );
  } finally {
    await act(async () => release());
    await shown.gone();
    positions.clear();
  }
});

test("a waiting row leaves without reading; the nearest waiter goes next and a reading row keeps its answer", async () => {
  const { shown, requests, pending, release } = await queuedFiles(9);
  try {
    // Arrival order is the reverse of proximity.
    await act(async () => {
      for (const near of [...observers].reverse()) near();
    });
    expect(requests).toEqual([
      "file0.ts",
      "file1.ts",
      "file2.ts",
      "file3.ts",
      "file4.ts",
      "file5.ts",
    ]);
    await act(async () => {
      watching.get("file6.ts")?.(false);
      watching.get("file1.ts")?.(false);
      positions.set("file8.ts", 0);
      pending.get("file0.ts")?.end();
    });
    expect(requests.at(-1)).toBe("file8.ts");
    expect(requests).not.toContain("file6.ts");
    expect(pending.size).toBe(6);
    expect(pending.get("file1.ts")?.signal.aborted).toBe(false);
    await act(async () => release());
    expect(requests).toContain("file7.ts");
    await act(async () => release());
    expect(pending.size).toBe(0);
    expect(requests).not.toContain("file6.ts");
    expect(shown.element.querySelector('[aria-label="file1.ts"]')?.textContent).toContain(
      "answer file1.ts",
    );
  } finally {
    await act(async () => release());
    await shown.gone();
    positions.clear();
  }
});

test("a failed read gives its place back and Try again waits for admission", async () => {
  const { shown, requests, pending, release } = await queuedFiles(8);
  try {
    await act(async () => {
      for (const near of observers) near();
    });
    expect(pending.size).toBe(6);
    await act(async () => pending.get("file0.ts")?.end(true));
    expect(requests.at(-1)).toBe("file6.ts");
    expect(pending.size).toBe(6);
    const file = shown.element.querySelector<HTMLElement>('[aria-label="file0.ts"]');
    if (!file) throw new Error("No file row");
    const again = button(file, "Try again");
    expect(again).toBeDefined();
    await act(async () => again?.click());
    expect(requests).toHaveLength(7);
    await act(async () => pending.get("file1.ts")?.end());
    expect(requests).toHaveLength(8);
    expect(requests.at(-1)).toBe("file0.ts");
    expect(pending.size).toBe(6);
    await act(async () => release());
    await act(async () => release());
    expect(pending.size).toBe(0);
    expect(file.textContent).toContain("answer file0.ts");
  } finally {
    await act(async () => release());
    await shown.gone();
    positions.clear();
  }
});
