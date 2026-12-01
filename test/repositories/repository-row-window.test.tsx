// @vitest-environment jsdom
// A cloned repository's row opens Code's clone of it, where the ignored
// files a `.worktreeinclude` names (a `.env`) are copied from.
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Repository } from "../../src/stored/repositories.ts";
import { RepositoriesPlace } from "../../ui/repositories/RepositoriesPlace.tsx";
import { RepositoryRow } from "../../ui/repositories/RepositoryRow.tsx";
import { backend, button, drawn } from "../thread/window-testing.tsx";

const row = {
  id: "rweb00000001",
  title: "web",
  source: { _tag: "created" },
} as unknown as Repository;

/** Opens the row's menu and chooses `name` in it. */
const choose = async (element: HTMLElement, title: string, name: string) => {
  await act(async () => button(element, `More for ${title}`)?.click());
  const entry = [...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].find((each) =>
    each.textContent?.startsWith(name),
  );
  await act(async () => (entry as HTMLElement | undefined)?.click());
};
/** The row's menu entries, as they read. */
const entries = () =>
  [...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].map((each) => [
    each.textContent,
    each.getAttribute("aria-disabled") === "true",
  ]);

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
  vi.restoreAllMocks();
});

test("Open folder opens Code's clone of it in the system's file manager", async () => {
  const code = backend((member) =>
    member === "folder" ? { ok: true, value: "/home/t/c/rweb00000001" } : { ok: true },
  );
  await code.set("syncRecords", {});
  await code.set("progress", []);
  await code.set("threads", []);
  const opened: string[] = [];
  const drawing = await drawn(code.port, () => <RepositoryRow row={row} current={false} />, {
    openPath: async (path: string) => void opened.push(path),
  });
  gone = drawing.gone;
  await choose(drawing.element, "web", "Open folder");
  expect(code.calls).toEqual([["folder", { id: row.id }]]);
  expect(opened).toEqual(["/home/t/c/rweb00000001"]);
});

test("a healthy row is its name and host; Fetch, with its time, Open folder and Remove are in its menu", async () => {
  const now = 2_000_000;
  const remote = {
    ...row,
    source: { _tag: "remote", url: "git@github.com:acme/web.git" },
  } as Repository;
  const code = backend(() => ({ ok: true }));
  await code.set("syncRecords", { [row.id]: { fetchedAt: now, failure: null } });
  await code.set("progress", []);
  await code.set("threads", []);
  const drawing = await drawn(code.port, () => <RepositoryRow row={remote} current={false} />);
  gone = drawing.gone;
  const format = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" });
  // One line: no address, no fetch time, no Remove on the row itself.
  expect(drawing.element.querySelector(".code-row-text")?.textContent).toBe("webGitHub");
  expect(button(drawing.element, "Remove web")).toBeUndefined();
  await act(async () => button(drawing.element, "More for web")?.click());
  expect(entries()).toEqual([
    [`FetchFetched ${format.format(now)}`, false],
    ["Open folder", false],
    ["Remove", false],
  ]);
  await act(async () => button(drawing.element, "More for web")?.click());
  await choose(drawing.element, "web", "Fetch");
  expect(code.calls).toEqual([["retry", { id: row.id }]]);
});

test("Remove a thread works in says why in words the keyboard reaches, and removes nothing", async () => {
  const code = backend(() => ({ ok: true }));
  await code.set("syncRecords", {});
  await code.set("progress", []);
  await code.set("threads", [
    { id: "tthread00001", repositories: [{ repositoryId: row.id }] },
    { id: "tthread00002", repositories: [{ repositoryId: row.id }] },
  ]);
  const drawing = await drawn(code.port, () => <RepositoryRow row={row} current={false} />);
  gone = drawing.gone;
  await act(async () => button(drawing.element, "More for web")?.click());
  expect(entries().at(-1)).toEqual(["Remove2 threads work in it, so it can’t be removed", true]);
  await choose(drawing.element, "web", "Remove");
  expect(code.calls).toEqual([]);
});

test("repository rows leave the copy explanation to the page", async () => {
  const code = backend(() => ({ ok: true }));
  await code.set("syncRecords", {
    rlocal000001: { fetchedAt: 1, failure: null },
    rremote00001: { fetchedAt: 1, failure: null },
  });
  await code.set("progress", []);
  await code.set("threads", []);
  const folder = {
    id: "rlocal000001",
    title: "wordcount",
    source: { _tag: "remote", url: "/home/me/wordcount" },
  } as unknown as Repository;
  const address = {
    id: "rremote00001",
    title: "app",
    source: { _tag: "remote", url: "https://github.com/acme/app.git" },
  } as unknown as Repository;
  const copy = "Code works in its own copy. Push sends commits to the source you added.";
  const local = await drawn(code.port, () => <RepositoryRow row={folder} current={false} />);
  expect(local.element.textContent).not.toContain(copy);
  await local.gone();
  const remote = await drawn(code.port, () => <RepositoryRow row={address} current={false} />);
  gone = remote.gone;
  expect(remote.element.textContent).not.toContain(copy);
});

test("the Repositories page opens the clone through its window client", async () => {
  const path = "/workspace/clones/web";
  const code = backend((member) =>
    member === "folder" ? { ok: true, value: path } : { ok: true, value: [] },
  );
  for (const [member, value] of Object.entries({
    repositories: [row],
    syncRecords: {},
    progress: [],
    threads: [],
    agents: {},
    turns: {},
    pullRequests: {},
    prStatuses: {},
    connections: [],
    checking: [],
    tokensToDelete: [],
    ghSignIn: { _tag: "idle" },
  }))
    await code.set(member, value);
  const opened: string[] = [];
  const drawing = await drawn(code.port, () => (
    <RepositoriesPlace
      params={{}}
      client={
        {
          openPath: async (folder: string) => {
            opened.push(folder);
          },
        } as never
      }
    />
  ));
  gone = drawing.gone;
  await choose(drawing.element, "web", "Open folder");
  expect(opened).toEqual([path]);
});

test("the copy explanation is said once above several repositories", async () => {
  const code = backend(() => ({ ok: true, value: [] }));
  for (const [member, value] of Object.entries({
    repositories: [row, { ...row, id: "rsecond00001", title: "api" }],
    syncRecords: {},
    progress: [],
    threads: [],
    agents: {},
    turns: {},
    pullRequests: {},
    prStatuses: {},
    connections: [],
    checking: [],
    tokensToDelete: [],
    ghSignIn: { _tag: "idle" },
  }))
    await code.set(member, value);
  const window = await drawn(code.port, () => (
    <RepositoriesPlace client={{} as never} params={{}} />
  ));
  gone = window.gone;
  expect(window.element.textContent?.match(/Code works in its own copy/g)).toHaveLength(1);
});

test("Open folder is offered only at the repository's computer, and says when the folder doesn't open", async () => {
  const code = backend((member) =>
    member === "folder" ? { ok: true, value: "/home/t/c/rweb00000001" } : { ok: true },
  );
  await code.set("syncRecords", {});
  await code.set("progress", []);
  await code.set("threads", []);
  const away = await drawn(code.port, () => <RepositoryRow row={row} current={false} />, {}, false);
  await act(async () => button(away.element, "More for web")?.click());
  expect(entries().map(([name]) => name)).not.toContain("Open folder");
  await act(async () => button(away.element, "More for web")?.click());
  await away.gone();
  const drawing = await drawn(code.port, () => <RepositoryRow row={row} current={false} />, {
    openPath: async () => {
      throw new Error("The folder is gone.");
    },
  });
  gone = drawing.gone;
  await choose(drawing.element, "web", "Open folder");
  await act(async () => {});
  expect(drawing.element.textContent).toContain("The folder is gone.");
});
