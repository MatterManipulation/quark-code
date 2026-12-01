// @vitest-environment jsdom
// A thread on several repositories in its header: each repository's standing
// read from Git as the header draws, again when Code checks the thread and as
// the switcher opens; the pills; and the switcher's own keys, which pick a
// repository and give the focus back.
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { Comparison } from "../../src/domain/diffs/shapes.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { ManyRepositories } from "../../ui/thread/ManyRepositories.tsx";
import { backend, button, drawn } from "./window-testing.tsx";

// jsdom lays nothing out, so nothing scrolls into view.
Element.prototype.scrollIntoView ??= () => {};

const worktree = { _tag: "present", branch: "code/x", base: "a".repeat(40), port: 4100 };
const repositories = [
  { id: "mweb00000001", repositoryId: "rweb00000001", worktree },
  { id: "mapi00000001", repositoryId: "rapi00000001", worktree: { ...worktree, port: 4101 } },
  { id: "mjob00000001", repositoryId: "rjob00000001", worktree: { ...worktree, port: 4102 } },
].map((each) => ({ ...each, setup: { _tag: "done", command: "none", notes: [] } }));
const thread = {
  id: "tthread00001",
  agentKey: "key1",
  repositories,
} as unknown as Thread;

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
  vi.unstubAllGlobals();
});

async function draw(
  standing: Record<string, unknown>,
  pullRequests: Record<string, unknown> = {},
  notLooked: Record<string, unknown> = {},
  currentThread = thread,
  counts: { additions: number; deletions: number }[] = [],
) {
  const code = backend((member, input) => {
    if (member === "discoverPrs") return { ok: true, value: notLooked };
    if (member === "standings")
      return {
        ok: true,
        value: Object.fromEntries(
          Object.entries(standing).map(([id, each]) => [id, { _tag: "read", standing: each }]),
        ),
      };
    if (member === "thread")
      return {
        ok: true,
        value: counts.map((_, index) => ({
          membershipId: repositories[index]?.id,
          shown: {
            _tag: "compared",
            comparison: new Comparison({
              repository: repositories[index]?.repositoryId ?? "",
              from: "a".repeat(40),
              to: "b".repeat(40),
            }),
          },
        })),
      };
    if (member === "files") {
      const { comparison } = input as { comparison: { repository: string } };
      const index = repositories.findIndex((each) => each.repositoryId === comparison.repository);
      return {
        ok: true,
        value: {
          files: [
            {
              ...counts[index],
              path: "src/app.ts",
              from: null,
              status: "modified",
              kind: "text",
              pair: "a>b",
              test: false,
            },
          ],
          next: null,
        },
      };
    }
    return { ok: true };
  });
  await code.set("repositories", [
    { id: "rweb00000001", title: "acme.web", source: { _tag: "created" } },
    { id: "rapi00000001", title: "acme.api", source: { _tag: "created" } },
    { id: "rjob00000001", title: "acme.jobs", source: { _tag: "created" } },
  ]);
  for (const [member, value] of [
    ["pullRequests", pullRequests],
    ["prStatuses", {}],
    ["checked", {}],
    ["chosen", { tthread00001: "mapi00000001" }],
    ["diffWhitespace", false],
    ["diffHideTests", false],
  ] as const)
    await code.set(member, value);
  const window = await drawn(code.port, () => (
    <ManyRepositories thread={currentThread} narrow={false} />
  ));
  gone = window.gone;
  return { code, element: window.element };
}

/** How many times every repository's standing was read, in one call each time. */
const asked = (code: Awaited<ReturnType<typeof draw>>["code"]) =>
  code.calls.filter(([member]) => member === "standings").length;

const changes = { _tag: "changes", files: 3, unpushed: null };
const unpushed = { _tag: "unpushed", head: "b".repeat(40), branch: "code/x", commits: 2 };

test("names the chosen repository's own part, the branch once and the pills", async () => {
  const { element } = await draw({
    mweb00000001: changes,
    mapi00000001: unpushed,
    mjob00000001: { _tag: "nothing" },
  });
  const switcher = element.querySelector(".code-switcher");
  expect(switcher?.textContent).toBe("3acme.api");
  expect(element.textContent).toContain("code/x");
  const pills = [...element.querySelectorAll(".code-many-pill")].map((each) => each.textContent);
  expect(pills).toEqual(["2 to commit or push"]);
});

test("reads every repository in one call as it draws, when Code checks the thread and as the switcher opens", async () => {
  const { code, element } = await draw({
    mweb00000001: { _tag: "nothing" },
    mapi00000001: { _tag: "nothing" },
    mjob00000001: { _tag: "nothing" },
  });
  expect(asked(code)).toBe(1);
  // A turn ends: every repository, chosen or not, is read again (the agent
  // may have switched a branch), still in one call.
  await code.set("checked", { tthread00001: 1 });
  expect(asked(code)).toBe(2);
  await act(async () => element.querySelector<HTMLButtonElement>(".code-switcher")?.click());
  expect(asked(code)).toBe(3);
  expect(code.calls.some(([member]) => member === "standing")).toBe(false);
});

test("groups the repositories by what waits on the person, each with its why", async () => {
  const { element } = await draw({
    mweb00000001: changes,
    mapi00000001: unpushed,
    mjob00000001: { _tag: "nothing" },
  });
  await act(async () => button(element, "acme.api")?.click());
  const groups = [...document.querySelectorAll('[role="group"]')];
  const rows = (group: Element | undefined) =>
    [...(group?.querySelectorAll('[role="option"]') ?? [])].map((each) => each.textContent);
  expect(groups.map((group) => group.textContent)).toEqual([
    "Waits on you2web3 files to commitapi2 commits to push",
    "All clear1jobs",
  ]);
  expect(rows(groups[0])).toEqual(["web3 files to commit", "api2 commits to push"]);
  expect(rows(groups[1])).toEqual([]);
  await act(async () => button(document.body, "jobs")?.click());
  expect(rows(groups[1])).toEqual(["jobsNo changes yet"]);
});

test("opens a single group directly, naming all three different branches", async () => {
  const branches = ["code/web", "code/api", "code/jobs"];
  const currentThread: Thread = {
    ...thread,
    repositories: thread.repositories.map((each, index) =>
      each.worktree._tag === "present"
        ? { ...each, worktree: { ...each.worktree, branch: branches[index] ?? "" } }
        : each,
    ),
  };
  const { element } = await draw(
    Object.fromEntries(repositories.map((each) => [each.id, { _tag: "nothing" }])),
    {},
    {},
    currentThread,
  );
  await act(async () => button(element, "acme.api")?.click());
  expect(document.querySelector('[role="group"]')).toBeNull();
  expect([...document.querySelectorAll('[role="option"]')].map((each) => each.textContent)).toEqual(
    ["webcode/webNo changes yet", "apicode/apiNo changes yet", "jobscode/jobsNo changes yet"],
  );
});

test("names what the line counts mean", async () => {
  const { element } = await draw(
    { mweb00000001: changes, mapi00000001: changes, mjob00000001: changes },
    {},
    {},
    thread,
    [
      { additions: 11, deletions: 7 },
      { additions: 1, deletions: 1 },
    ],
  );
  await act(async () => button(element, "acme.api")?.click());
  expect(document.querySelector('[aria-label="11 lines added, 7 removed"]')?.textContent).toBe(
    "+11−7",
  );
  expect(document.querySelector('[aria-label="1 line added, 1 removed"]')?.textContent).toBe(
    "+1−1",
  );
});

test("a repository's row shows its pull request only while the worktree is on its branch", async () => {
  const kept = (number: number, branch: string) => ({
    ref: { repo: { host: "github", owner: "acme", name: "x" }, number },
    branch,
    mergedAt: null,
  });
  const { element } = await draw(
    { mweb00000001: unpushed, mapi00000001: unpushed, mjob00000001: unpushed },
    // web's is from the branch its worktree is on; jobs' from one an agent left.
    { mweb00000001: kept(12, "code/x"), mjob00000001: kept(7, "code/old") },
  );
  await act(async () => element.querySelector<HTMLButtonElement>(".code-switcher")?.click());
  const row = (name: string) =>
    [...document.querySelectorAll('[role="option"]')].find((each) =>
      each.textContent?.startsWith(name),
    )?.textContent ?? "";
  expect(row("web")).toContain("#12");
  expect(row("jobs")).toContain("2 commits to push");
  expect(row("jobs")).not.toContain("#7");
});

test("a pushed repository whose pull request couldn't be looked for says so, not that it is ready for one", async () => {
  const pushed = { _tag: "pushed", head: "b".repeat(40), branch: "code/x", host: "bitbucket.org" };
  const { element } = await draw(
    { mweb00000001: pushed, mapi00000001: pushed, mjob00000001: { _tag: "nothing" } },
    {},
    { mweb00000001: { code: "HOST_UNREACHABLE", reason: "Bitbucket couldn't be reached.", at: 1 } },
  );
  await act(async () => element.querySelector<HTMLButtonElement>(".code-switcher")?.click());
  const row = (name: string) =>
    [...document.querySelectorAll('[role="option"]')].find((each) =>
      each.textContent?.startsWith(name),
    )?.textContent ?? "";
  expect(row("web")).toContain(
    "Couldn’t look for its pull request: Bitbucket couldn't be reached.",
  );
  expect(row("api")).toContain("Ready for a pull request");
});

test("a repository shows the pull request of the branch Git has it on now, and none detached", async () => {
  const kept = (number: number, branch: string) => ({
    ref: { repo: { host: "github", owner: "acme", name: "x" }, number },
    branch,
    mergedAt: null,
  });
  const { element } = await draw(
    {
      // web was checked out at a commit by its SHA: on no branch.
      mweb00000001: { _tag: "detached" },
      mapi00000001: unpushed,
      // jobs' read from before its switch to code/x, its pull request code/old's.
      mjob00000001: { _tag: "pr", number: 7, page: "https://x/7", branch: "code/old" },
    },
    { mweb00000001: kept(12, "code/x"), mjob00000001: kept(7, "code/old") },
  );
  await act(async () => element.querySelector<HTMLButtonElement>(".code-switcher")?.click());
  // All clear opened, so its rows show.
  await act(async () => document.querySelector<HTMLButtonElement>(".code-switcher-fold")?.click());
  const row = (name: string) =>
    [...document.querySelectorAll('[role="option"]')].find((each) =>
      each.textContent?.startsWith(name),
    )?.textContent ?? "";
  expect(row("web")).toContain("On no branch");
  expect(row("web")).not.toContain("#12");
  expect(row("jobs")).not.toContain("#7");
});

test('a pushed repository\'s row follows the pull request the look keeps, not "Ready for a pull request"', async () => {
  const pushed = { _tag: "pushed", head: "b".repeat(40), branch: "code/x", host: "github.com" };
  const { element } = await draw(
    { mweb00000001: pushed, mapi00000001: pushed, mjob00000001: { _tag: "nothing" } },
    {
      mweb00000001: {
        ref: { repo: { host: "github.com", owner: "acme", name: "web" }, number: 12 },
        branch: "code/x",
        mergedAt: null,
      },
    },
  );
  await act(async () => element.querySelector<HTMLButtonElement>(".code-switcher")?.click());
  await act(async () => document.querySelector<HTMLButtonElement>(".code-switcher-fold")?.click());
  const row = (name: string) =>
    [...document.querySelectorAll('[role="option"]')].find((each) =>
      each.textContent?.startsWith(name),
    )?.textContent ?? "";
  expect(row("web")).toContain("#12");
  expect(row("web")).not.toContain("Ready for a pull request");
  expect(row("api")).toContain("Ready for a pull request");
});

test("a row's name keeps its end in a narrow switcher, and its branch gives way first", async () => {
  // A line with room for ten characters of seven pixels: the switcher beside
  // Terminal at its narrowest.
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  const context = HTMLCanvasElement.prototype.getContext;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains("code-switcher-row-name") ? 70 : 0;
    },
  });
  HTMLCanvasElement.prototype.getContext = (() => ({
    font: "",
    measureText: (text: string) => ({ width: text.length * 7 }),
  })) as never;
  try {
    const { code, element } = await draw({
      mweb00000001: unpushed,
      mapi00000001: unpushed,
      mjob00000001: { _tag: "nothing" },
    });
    await code.set("repositories", [
      { id: "rweb00000001", title: "acme.payments-service-3", source: { _tag: "created" } },
      { id: "rapi00000001", title: "acme.payments-service-2", source: { _tag: "created" } },
      { id: "rjob00000001", title: "acme.jobs", source: { _tag: "created" } },
    ]);
    await act(async () => element.querySelector<HTMLButtonElement>(".code-switcher")?.click());
    const own = [...document.querySelectorAll(".code-switcher-row-own")].map(
      (each) => each.textContent,
    );
    // The shared start is said once, at the switcher; each row's own part
    // keeps its end, which tells the two apart.
    expect(own).toContain("…service-3");
    expect(own).toContain("…service-2");
  } finally {
    if (width) Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
    HTMLCanvasElement.prototype.getContext = context;
  }
});

test("its keys move, pick and close, and the focus goes back to the switcher", async () => {
  const { code, element } = await draw({
    mweb00000001: changes,
    mapi00000001: unpushed,
    mjob00000001: { _tag: "nothing" },
  });
  const switcher = element.querySelector<HTMLButtonElement>(".code-switcher");
  await act(async () => switcher?.click());
  const search = document.querySelector<HTMLInputElement>('input[role="combobox"]');
  expect(document.activeElement).toBe(search);
  const active = () =>
    document.getElementById(search?.getAttribute("aria-activedescendant") ?? "")?.textContent;
  // The chosen one is where the keys start.
  expect(active()).toBe("api2 commits to push");
  // The field as it is now: the popover is drawn anew each time it opens.
  const press = (key: string) =>
    act(async () => {
      document
        .querySelector('[role="dialog"]:not([data-closing]) input[role="combobox"]')
        ?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
  await press("ArrowUp");
  expect(active()).toBe("web3 files to commit");
  await press("Enter");
  expect(code.calls).toContainEqual([
    "choose",
    { threadId: "tthread00001", membershipId: "mweb00000001" },
  ]);
  expect(
    document.querySelector('[role="dialog"][aria-label="Repositories"]:not([data-closing])'),
  ).toBeNull();
  expect(document.activeElement).toBe(switcher);
  expect(switcher?.textContent).toBe("3acme.web");
  // Escape closes it, with the focus back on the switcher.
  await act(async () => switcher?.click());
  await press("Escape");
  expect(
    document.querySelector('[role="dialog"][aria-label="Repositories"]:not([data-closing])'),
  ).toBeNull();
  expect(document.activeElement).toBe(switcher);
});

test("search finds by the name's own part and says when nothing matches", async () => {
  const { element } = await draw({
    mweb00000001: changes,
    mapi00000001: unpushed,
    mjob00000001: { _tag: "nothing" },
  });
  await act(async () => element.querySelector<HTMLButtonElement>(".code-switcher")?.click());
  const search = document.querySelector<HTMLInputElement>('input[role="combobox"]');
  const type = (text: string) =>
    act(async () => {
      if (search === null) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, text);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await type("jo");
  expect([...document.querySelectorAll('[role="option"]')].map((each) => each.textContent)).toEqual(
    ["jobsNo changes yet"],
  );
  await type("acme");
  expect(document.body.textContent).toContain("No repository matches.");
  expect(button(document.body, "Add repository")).toBeDefined();
});

test.each([
  ["a finger", true],
  ["a mouse", false],
])(
  "opened by %s, its search has the focus only where no keyboard rises over the rows",
  async (_name, finger) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("pointer: coarse") && finger,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { element } = await draw({
      mweb00000001: { _tag: "changes", files: 1, unpushed: null },
      mapi00000001: { _tag: "changes", files: 1, unpushed: null },
    });
    await act(async () =>
      element.querySelector<HTMLElement>(".code-many-pill, .code-many-pills button")?.click(),
    );
    const search = element.querySelector<HTMLInputElement>('input[aria-label="Find a repository"]');
    expect(search).not.toBeNull();
    expect(document.activeElement === search).toBe(!finger);
    // Reached by a press, it searches as before.
    await act(async () => search?.focus());
    expect(document.activeElement).toBe(search);
  },
);
