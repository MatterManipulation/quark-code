// @vitest-environment jsdom
import { testFrame } from "@matter/testing";
import { act, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { Comparison } from "../../src/domain/diffs/shapes.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { RemoteFiles } from "../../ui/around/remote.tsx";
import { RepositoryFiles } from "../../ui/review/Files.tsx";
import { FileReadPanel } from "../../ui/review/file-admission.tsx";
import { ReviewPanel } from "../../ui/review/ReviewPanel.tsx";
import { ThreadLocation } from "../../ui/thread/location.tsx";
import type { ThreadParams } from "../../ui/thread/location-shape.ts";
import { backend, button, drawn } from "../thread/window-testing.tsx";

vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  useSidebar: () => ({ endPanelCollapsed: false, showEndPanel: () => {} }),
  useAgentConversation: () => ({ journal: undefined }),
}));
globalThis.IntersectionObserver = class {
  observe() {}
  disconnect() {}
} as unknown as typeof IntersectionObserver;
HTMLElement.prototype.scrollIntoView = vi.fn();
const view = {
  layout: "stacked",
  wrap: true,
  whitespace: "shown",
  hideTests: true,
  colors: "red-green",
} as const;
const repository = "rharbor00001";
const membership = "mharbor00001";
const thread = {
  id: "tthread00001",
  agentKey: "key",
  repositories: [
    {
      id: membership,
      repositoryId: repository,
      worktree: { _tag: "present" },
      setup: { _tag: "done", command: "none", notes: [] },
    },
  ],
} as never;
let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
  vi.restoreAllMocks();
});

// Fails if a default is written into the window's params: "This turn" would
// then stay on the turn shown first, and the newest commit would pin.
test("This turn follows each new turn until the person picks one; nothing absent is written", async () => {
  const sha = "a".repeat(40);
  let turns = [
    { _tag: "taken", point: 1, at: 1 },
    { _tag: "taken", point: 2, at: 2 },
  ];
  const code = backend((member) => ({
    ok: true,
    value:
      member === "turns"
        ? turns
        : member === "commits"
          ? [
              {
                membershipId: membership,
                listed: {
                  _tag: "listed",
                  commits: [{ sha, subject: "change", at: 1 }],
                  truncated: false,
                },
              },
            ]
          : member === "commit"
            ? { membershipId: membership, shown: { _tag: "unchanged" } }
            : [],
  }));
  for (const [member, value] of Object.entries({
    checked: {},
    agents: {},
    diffLayout: "stacked",
    diffWrap: true,
    diffWhitespace: false,
    diffHideTests: false,
    diffColors: "red-green",
  }))
    await code.set(member, value);
  let show: (params: ThreadParams) => void = () => {};
  const written: Partial<ThreadParams>[] = [];
  let latest: ThreadParams | undefined;
  const window = await drawn(code.port, () => {
    const [params, setParams] = useState<ThreadParams>({ id: "tthread00001", comparison: "turn" });
    show = setParams;
    latest = params;
    return (
      <ThreadLocation.Provider
        value={{
          params,
          change: (patch) => {
            written.push(patch);
            setParams((before) => ({ ...before, ...patch }));
          },
        }}
      >
        <ReviewPanel thread={thread} />
      </ThreadLocation.Provider>
    );
  });
  gone = window.gone;
  const turnRead = () => code.calls.filter(([member]) => member === "turn").at(-1)?.[1];
  expect(turnRead()).toMatchObject({ point: 2 });
  // The agent ends another turn: the panel follows it.
  turns = [...turns, { _tag: "taken", point: 3, at: 3 }];
  await act(async () => code.set("checked", { tthread00001: 3 }));
  expect(turnRead()).toMatchObject({ point: 3 });
  expect(written).toEqual([]);
  expect(latest?.point).toBeUndefined();
  // A turn an agent's open names is shown, and the person's pick is kept.
  await act(async () => show({ id: "tthread00001", comparison: "turn", point: 1 }));
  expect(turnRead()).toMatchObject({ point: 1 });
  // The commit shown first is the newest, and stays unwritten too.
  await act(async () => show({ id: "tthread00001", comparison: "commit" }));
  expect(code.calls.filter(([member]) => member === "commit").at(-1)?.[1]).toMatchObject({
    membershipId: membership,
    sha,
  });
  expect(written).toEqual([]);
  expect(latest?.commit).toBeUndefined();
  await act(async () => button(window.element, "Show")?.click());
  const history = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
    (option) => option.textContent === "History",
  );
  await act(async () => history?.click());
  expect(written).toEqual([{ comparison: "history" }]);
  await act(async () => show({ id: "tthread00001", comparison: "commit", commit: "f".repeat(40) }));
  expect(window.element.textContent).toContain("That commit is not on this thread's branch.");
});

test("an explicit file pages into view, reads it even outside the viewport and reveals bounded context", async () => {
  const file = {
    path: "z.test.ts",
    from: null,
    status: "modified",
    kind: "text",
    additions: 1,
    deletions: 1,
    pair: "pair",
    test: true,
  };
  const code = backend((member, input) => ({
    ok: true,
    value:
      member === "files"
        ? (input as { after?: string }).after === undefined
          ? { files: [{ ...file, path: "a.txt", test: false }], next: "a.txt" }
          : { files: [file], next: null }
        : member === "file"
          ? {
              kind: "text",
              hunks: [
                {
                  id: "h",
                  folded: 1000,
                  lines: [{ kind: "context", text: "last", old: 1001, new: 1001 }],
                },
              ],
            }
          : member === "lines"
            ? ["497", "498", "499", "selected line 500", "501", "502", "503"]
            : [],
  }));
  const params: ThreadParams = {
    id: "tthread00001",
    panel: "changes",
    repository,
    file: file.path,
    line: 500,
  };
  const window = await drawn(code.port, () => (
    <ThreadLocation.Provider value={{ params }}>
      <FileReadPanel>
        <RepositoryFiles
          threadId={params.id}
          membershipId={membership}
          comparison={new Comparison({ repository, from: "a".repeat(40), to: "b".repeat(40) })}
          view={view}
          nothing="No changes"
        />
      </FileReadPanel>
    </ThreadLocation.Provider>
  ));
  gone = window.gone;
  expect(window.element.textContent).toContain("selected line 500");
  expect(code.calls.filter(([member]) => member === "lines").map(([, input]) => input)).toEqual([
    {
      threadId: params.id,
      comparison: new Comparison({ repository, from: "a".repeat(40), to: "b".repeat(40) }),
      path: file.path,
      from: 497,
      to: 503,
    },
  ]);
  expect(window.element.querySelector('[data-new-line="500"]')?.textContent).toContain(
    "selected line 500",
  );
});

// Fails if a file's section is found by a document-wide id: the second window
// on the thread would scroll the first one's copy of the line.
test("a jump to a line lands in the window that asked, though another draws the same file", async () => {
  const file = {
    path: "a.txt",
    from: null,
    status: "modified",
    kind: "text",
    additions: 1,
    deletions: 0,
    pair: "pair",
    test: false,
  };
  const code = backend((member) => ({
    ok: true,
    value:
      member === "files"
        ? { files: [file], next: null }
        : member === "file"
          ? {
              kind: "text",
              hunks: [
                {
                  id: "h",
                  folded: 0,
                  lines: [
                    { kind: "context", text: "one", old: 1, new: 1 },
                    { kind: "add", text: "two", old: null, new: 2 },
                  ],
                },
              ],
            }
          : [],
  }));
  const scrolled: Element[] = [];
  vi.mocked(HTMLElement.prototype.scrollIntoView).mockImplementation(function (this: Element) {
    scrolled.push(this);
  });
  const comparison = new Comparison({ repository, from: "a".repeat(40), to: "b".repeat(40) });
  const files = (params: ThreadParams) => () => (
    <ThreadLocation.Provider value={{ params }}>
      <FileReadPanel>
        <RepositoryFiles
          threadId={params.id}
          membershipId={membership}
          comparison={comparison}
          view={view}
          nothing="No changes"
        />
      </FileReadPanel>
    </ThreadLocation.Provider>
  );
  // The first window shows the file too, so it reads it and draws its lines.
  const first = await drawn(
    code.port,
    files({ id: "tthread00001", panel: "changes", repository, file: "a.txt" }),
  );
  scrolled.length = 0;
  const second = await drawn(
    code.port,
    files({ id: "tthread00001", panel: "changes", repository, file: "a.txt", line: 2 }),
  );
  gone = async () => {
    await second.gone();
    await first.gone();
  };
  expect(first.element.querySelector('[data-new-line="2"]')).not.toBeNull();
  const row = second.element.querySelector('[data-new-line="2"]');
  expect(row).not.toBeNull();
  expect(scrolled.at(-1)).toBe(row);
  expect(scrolled.some((element) => first.element.contains(element))).toBe(false);
  vi.mocked(HTMLElement.prototype.scrollIntoView).mockReset();
});

test("a file's open in the editor: the editor there at the thread's computer, else a link to one here, never on a phone", async () => {
  const file = {
    path: "a.txt",
    from: null,
    status: "modified",
    kind: "text",
    additions: 1,
    deletions: 1,
    pair: "pair",
    test: false,
  };
  const code = backend((member) => ({
    ok: true,
    value:
      member === "files"
        ? { files: [file], next: null }
        : member === "file"
          ? { kind: "text", hunks: [] }
          : member === "targets"
            ? {
                folder: "/home/alex/t/tthread00001",
                files: "File manager",
                editors: [],
                pages: [],
                preview: null,
                reached: { host: "spark-f2d3.tail1234.ts.net", user: "alex" },
              }
            : [],
  }));
  await code.set("editor", "cursor");
  const thread = {
    id: "tthread00001",
    repositories: [{ id: membership, repositoryId: repository, folder: "harbor" }],
  } as unknown as Thread;
  const opened: string[] = [];
  const client = { openExternal: async (url: string) => void opened.push(url) } as never;
  const params: ThreadParams = { id: "tthread00001", panel: "changes", repository };
  const files = () => (
    <RemoteFiles thread={thread} client={client}>
      <ThreadLocation.Provider value={{ params }}>
        <FileReadPanel>
          <RepositoryFiles
            threadId={params.id}
            membershipId={membership}
            comparison={new Comparison({ repository, from: "a".repeat(40), to: "b".repeat(40) })}
            view={view}
            nothing="No changes"
          />
        </FileReadPanel>
      </ThreadLocation.Provider>
    </RemoteFiles>
  );
  const editor = (element: HTMLElement) =>
    element.querySelector("button[aria-label='Open a.txt in your editor']");
  const at = await drawn(code.port, files);
  expect(editor(at.element)).not.toBeNull();
  await at.gone();
  // The thread's computer's window, looked at from another: the person's
  // editor here, by its link to the worktree's file over SSH.
  const away = await drawn(code.port, files, {}, false);
  for (let i = 0; i < 3; i++) await act(async () => {});
  await act(async () => (editor(away.element) as HTMLButtonElement | null)?.click());
  expect(opened).toEqual([
    "cursor://vscode-remote/ssh-remote+alex%40spark-f2d3.tail1234.ts.net/home/alex/t/tthread00001/harbor/a.txt:1:1",
  ]);
  await away.gone();
  // A phone has no editor to take a link.
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 15)");
  const phone = await drawn(code.port, files, {}, false);
  gone = phone.gone;
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(editor(phone.element)).toBeNull();
});

// A pick writes the window's place, which shows the line: the box keeps the
// focus its field took, so a phone's keyboard rises and stays.
test.each([true, false])(
  "a line picked for a comment leaves the focus in its box (compact %s)",
  async (compact) => {
    const file = {
      path: "a.txt",
      from: null,
      status: "modified",
      kind: "text",
      additions: 1,
      deletions: 0,
      pair: "pair",
      test: false,
    };
    const code = backend((member) => ({
      ok: true,
      value:
        member === "files"
          ? { files: [file], next: null }
          : member === "file"
            ? {
                kind: "text",
                hunks: [
                  { id: "h", folded: 0, lines: [{ kind: "add", text: "two", old: null, new: 2 }] },
                ],
              }
            : [],
    }));
    const frame = testFrame({ compact });
    // Read once it nears the view, as it does at once here.
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private readonly seen: IntersectionObserverCallback) {}
        observe() {
          this.seen([{ isIntersecting: true } as IntersectionObserverEntry], this as never);
        }
        disconnect() {}
      },
    );
    const window = await drawn(code.port, () => {
      const [params, setParams] = useState<ThreadParams>({ id: "tthread00001" });
      return (
        <ThreadLocation.Provider
          value={{ params, change: (patch) => setParams((before) => ({ ...before, ...patch })) }}
        >
          {frame.wrap(
            <FileReadPanel>
              <RepositoryFiles
                threadId={params.id}
                membershipId={membership}
                comparison={
                  new Comparison({ repository, from: "a".repeat(40), to: "b".repeat(40) })
                }
                view={view}
                nothing="No changes"
              />
            </FileReadPanel>,
          )}
        </ThreadLocation.Provider>
      );
    });
    gone = async () => {
      await window.gone();
      vi.unstubAllGlobals();
    };
    await act(async () => {});
    await act(async () => button(window.element, "Comment on line 2")?.click());
    await act(async () => {});
    expect(document.activeElement).toBe(window.element.querySelector("textarea"));
  },
);
