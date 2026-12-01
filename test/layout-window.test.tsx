// @vitest-environment jsdom
import { act, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { RepositoriesPlace } from "../ui/repositories/RepositoriesPlace.tsx";
import { StartPlace } from "../ui/start/StartPlace.tsx";
import { WorktreesPlace } from "../ui/worktrees/WorktreesPlace.tsx";
import { backend, button, drawn } from "./thread/window-testing.tsx";

// Matter owns the composer; this test draws Code's page around its slot.
vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  NewConversation: () => <textarea aria-label="Message" />,
}));

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

test.each([
  ["New thread", StartPlace, "No repository"],
  ["Repositories", RepositoriesPlace, "Add"],
  ["Worktrees", WorktreesPlace, "Refresh"],
] as const)(
  "%s leaves its title to the frame and keeps its controls",
  async (title, Place, control) => {
    const code = backend(() => ({ ok: true, value: [] }));
    for (const [member, value] of Object.entries({
      threads: [],
      agents: {},
      turns: {},
      pullRequests: {},
      prStatuses: {},
      syncRecords: {},
      progress: [],
      waitingForClone: {},
      lastTarget: null,
      connections: [],
      checking: [],
      tokensToDelete: [],
      ghSignIn: { _tag: "idle" },
    }))
      await code.set(member, value);
    const window = await drawn(code.port, () => <Place client={{} as never} params={{}} />);
    gone = window.gone;
    expect(button(window.element, control)).toBeDefined();
    const headings = [...window.element.querySelectorAll('h1,h2,h3,[role="heading"]')];
    expect(headings.some((each) => each.tagName === "H1" && each.textContent === title)).toBe(
      false,
    );
    expect(button(window.element, title)).toBeDefined();
  },
);

test("Repositories keeps its search above the list", async () => {
  const code = backend(() => ({ ok: true, value: [] }));
  await code.set(
    "repositories",
    Array.from({ length: 8 }, (_, index) => ({
      id: `r${String(index).padStart(11, "0")}`,
      title: `Project ${index}`,
      source: { _tag: "created" },
      trust: { _tag: "repository" },
      trustedSettings: [],
    })),
  );
  for (const [member, value] of Object.entries({
    threads: [],
    agents: {},
    turns: {},
    pullRequests: {},
    prStatuses: {},
    syncRecords: {},
    progress: [],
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
  expect(window.element.querySelector('input[aria-label="Search repositories"]')).not.toBeNull();
  expect(window.element.textContent).toContain("Project 7");
});

test.each([false, true])(
  "Repositories leaves connections to Settings (connections param: %s)",
  async (connections) => {
    const code = backend(() => ({ ok: true, value: [] }));
    for (const [member, value] of Object.entries({
      threads: [],
      agents: {},
      turns: {},
      pullRequests: {},
      prStatuses: {},
      syncRecords: {},
      progress: [],
      connections: [],
      checking: [],
      tokensToDelete: [],
      ghSignIn: { _tag: "idle" },
    }))
      await code.set(member, value);
    const opened: (string | undefined)[] = [];
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = () => {};
    try {
      const window = await drawn(code.port, () => (
        <RepositoriesPlace
          client={{ openSettings: (page: string | undefined) => opened.push(page) } as never}
          params={connections ? { connections: true } : {}}
        />
      ));
      gone = window.gone;
      expect(opened).toEqual(connections ? ["connections"] : []);
      expect(button(window.element, "Add")).toBeDefined();
      expect(window.element.textContent).not.toContain("Connect GitHub or Bitbucket");
      expect(window.element.querySelector('[aria-label="How Code signs in to GitHub"]')).toBeNull();
      expect(
        window.element.querySelector('[aria-label="How Code signs in to Bitbucket"]'),
      ).toBeNull();
    } finally {
      Element.prototype.scrollIntoView = before;
    }
  },
);

test("the Connections route opens Settings each time an existing Repositories window receives it", async () => {
  const code = backend(() => ({ ok: true, value: [] }));
  for (const [member, value] of Object.entries({
    threads: [],
    agents: {},
    turns: {},
    pullRequests: {},
    prStatuses: {},
    syncRecords: {},
    progress: [],
  }))
    await code.set(member, value);
  const opened: (string | undefined)[] = [];
  const client = { openSettings: (page: string | undefined) => opened.push(page) };
  let go!: (params: { connections?: true }) => void;
  function Page() {
    const [params, change] = useState<{ connections?: true }>({});
    go = change;
    return <RepositoriesPlace client={client as never} params={params} />;
  }
  const window = await drawn(code.port, Page);
  gone = window.gone;
  // The route arrives, Settings opens, and the place moves off the route:
  // the window then draws it with what it moved to.
  const arrives = async () => {
    await act(async () => go({ connections: true }));
    expect(window.navigationRequests.at(-1)).toEqual({
      on: "here",
      how: "navigate",
      view: "repositories",
      params: {},
    });
    await act(async () => go({}));
  };
  await arrives();
  expect(opened).toEqual(["connections"]);
  await arrives();
  expect(opened).toEqual(["connections", "connections"]);
  expect(window.navigationRequests).toHaveLength(2);
});

test("an accepted clone closes the address field", async () => {
  const code = backend((member) =>
    member === "clone"
      ? {
          ok: true,
          value: {
            id: "rharbor00001",
            title: "Harbor",
            source: { _tag: "remote", url: "https://example.invalid/harbor.git" },
            trust: { _tag: "untrusted" },
            trustedSettings: [],
          },
        }
      : { ok: true, value: [] },
  );
  for (const [member, value] of Object.entries({
    threads: [],
    agents: {},
    turns: {},
    pullRequests: {},
    prStatuses: {},
    syncRecords: {},
    progress: [],
    waitingForClone: {},
    lastTarget: null,
  }))
    await code.set(member, value);
  const window = await drawn(code.port, () => <StartPlace client={{} as never} params={{}} />);
  gone = window.gone;
  const { act } = await import("react");
  await act(async () => button(window.element, "Clone repository…")?.click());
  const field = window.element.querySelector<HTMLInputElement>(
    'input[aria-label="Clone a repository by its address"]',
  );
  expect(field).not.toBeNull();
  // The address takes the repository row's place: the menu is away while it is open.
  expect(window.element.querySelector(".code-repos-button")).toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      field,
      "https://example.invalid/harbor.git",
    );
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button(window.element, "Clone")?.click());
  expect(code.calls).toContainEqual(["clone", { source: "https://example.invalid/harbor.git" }]);
  expect(
    window.element.querySelector('input[aria-label="Clone a repository by its address"]'),
  ).toBeNull();
  expect(window.element.querySelector(".code-repos-button")).not.toBeNull();
});
