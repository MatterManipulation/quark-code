// @vitest-environment jsdom
// Changes in a thread on several repositories: a repository where nothing
// changed has no section, unless conversations on its lines would go with
// it; those stay where they show, with a comparison or without. A pick in
// the header's switcher waits until Changes is in front, then goes there.
import { act, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { Comparison } from "../../src/domain/diffs/shapes.ts";
import type { Section } from "../../src/review/service.ts";
import type { MembershipId } from "../../src/stored/ids.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { choose } from "../../ui/git/chosen.ts";
import { FileReadPanel } from "../../ui/review/file-admission.tsx";
import { Sections } from "../../ui/review/Sections.tsx";
import { backend, drawn } from "../thread/window-testing.tsx";

vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  useAgentConversation: () => ({ journal: { entries: [] }, state: {} }),
}));

globalThis.IntersectionObserver ??= class {
  observe() {}
  disconnect() {}
} as unknown as typeof IntersectionObserver;

const ids = ["web", "api", "job"] as const;
const membershipOf = (name: string) => `m${name}00000001` as MembershipId;
const repositoryOf = (name: string) => `r${name}00000001`;
const thread = {
  id: "tthread00001",
  agentKey: "key1",
  repositories: ids.map((name) => ({
    id: membershipOf(name),
    repositoryId: repositoryOf(name),
    worktree: { _tag: "present", branch: "code/x", base: "a".repeat(40), port: 4100 },
    setup: { _tag: "done", command: "none", notes: [] },
  })),
} as unknown as Thread;
const comparison = (name: string) =>
  new Comparison({ repository: repositoryOf(name), from: "a".repeat(40), to: "b".repeat(40) });
const sections = ids.map((name) => ({
  membershipId: membershipOf(name),
  shown: { _tag: "compared" as const, comparison: comparison(name) },
}));
const file = {
  path: "src/app.ts",
  from: null,
  status: "modified",
  kind: "text",
  additions: 2,
  deletions: 0,
  pair: "a>b",
  test: false,
};

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

const conversation = {
  id: "lthread00001",
  repositoryId: repositoryOf("api"),
  path: "src/old.ts",
  pair: "a>b",
  side: "new",
  from: 1,
  to: 1,
  quoted: "const old = 1;",
  resolved: false,
  messages: [{ author: "person", text: "Why did this go?", at: 1 }],
  outdated: true,
};
const view = {
  layout: "stacked",
  wrap: true,
  whitespace: "shown",
  hideTests: false,
  colors: "red-green",
} as const;

/** Code as Changes reads it: only web still has a changed file; api's and
 * job's were put back, and api has a conversation on its lines. */
async function code() {
  const port = backend((member, input) => {
    if (member === "files") {
      const { comparison: asked } = input as { comparison: Comparison };
      return {
        ok: true,
        value: { files: asked.repository === repositoryOf("web") ? [file] : [], next: null },
      };
    }
    if (member === "lineThreads") return { ok: true, value: [conversation] };
    if (member === "viewed") return { ok: true, value: [] };
    return { ok: true };
  });
  await port.set(
    "repositories",
    ids.map((name) => ({
      id: repositoryOf(name),
      title: `acme.${name}`,
      source: { _tag: "created" },
    })),
  );
  for (const [member, value] of [
    ["checked", {}],
    ["pullRequests", {}],
    ["prStatuses", {}],
  ] as const)
    await port.set(member, value);
  return port;
}

const labels = (element: HTMLElement) =>
  [...element.querySelectorAll("section.code-review-section")].map((each) =>
    each.getAttribute("aria-label"),
  );

test("a repository whose changes were put back keeps its section while it has conversations", async () => {
  const port = await code();
  const window = await drawn(port.port, () => (
    <FileReadPanel>
      <Sections
        thread={thread}
        sections={sections}
        view={view}
        again={() => {}}
        nothing="No changes yet."
      />
    </FileReadPanel>
  ));
  gone = window.gone;
  await act(async () => {});
  // job, with nothing changed and nothing said, has no section.
  expect(labels(window.element)).toEqual(["acme.web", "acme.api"]);
  const api = window.element.querySelector('section[aria-label="acme.api"]');
  expect(api?.textContent).toContain("Why did this go?");
});

test("a repository with nothing to compare in a view still shows its conversations", async () => {
  const port = await code();
  // Since your review, after everything was marked reviewed.
  const reviewed: readonly Section[] = ids.map((name) => ({
    membershipId: membershipOf(name),
    shown: { _tag: "unchanged" as const },
  }));
  const window = await drawn(port.port, () => (
    <FileReadPanel>
      <Sections
        thread={thread}
        sections={reviewed}
        view={view}
        again={() => {}}
        nothing="No changes since your review."
      />
    </FileReadPanel>
  ));
  gone = window.gone;
  await act(async () => {});
  expect(labels(window.element)).toEqual(["acme.api"]);
  expect(window.element.textContent).toContain("Why did this go?");
});

test("a pick made while Changes is behind another tab takes Changes there once it is in front", async () => {
  const port = await code();
  const scrolled: string[] = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.getAttribute("aria-label") ?? "");
  };
  let show: (front: boolean) => void = () => {};
  const window = await drawn(port.port, () => {
    const [front, setFront] = useState(false);
    show = setFront;
    return (
      <div hidden={!front}>
        <FileReadPanel>
          <Sections
            thread={thread}
            sections={sections}
            view={view}
            again={() => {}}
            nothing="No changes yet."
          />
        </FileReadPanel>
      </div>
    );
  });
  gone = window.gone;
  await act(async () => {});
  await act(async () => choose(thread.id, membershipOf("web")));
  expect(scrolled).toEqual([]);
  await act(async () => show(true));
  expect(scrolled).toEqual(["acme.web"]);
  // Taken once: Changes drawn again doesn't go there again.
  await act(async () => show(false));
  await act(async () => show(true));
  expect(scrolled).toEqual(["acme.web"]);
});

/** Changes in front, its jumps recorded by the section they went to. */
async function inFront(port: Awaited<ReturnType<typeof code>>) {
  const scrolled: string[] = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.getAttribute("aria-label") ?? "");
  };
  const window = await drawn(port.port, () => (
    <FileReadPanel>
      <Sections
        thread={thread}
        sections={sections}
        view={view}
        again={() => {}}
        nothing="No changes yet."
      />
    </FileReadPanel>
  ));
  gone = window.gone;
  await act(async () => {});
  return scrolled;
}

test("the same repository picked again, after scrolling away, is gone to again", async () => {
  const scrolled = await inFront(await code());
  await act(async () => choose(thread.id, membershipOf("web")));
  expect(scrolled).toEqual(["acme.web"]);
  await act(async () => choose(thread.id, membershipOf("web")));
  expect(scrolled).toEqual(["acme.web", "acme.web"]);
});

test("Changes counts a repository being read and one whose setup waits apart from those unchanged", async () => {
  // job's setup waits for its commands' trust; api isn't read yet.
  const waiting = {
    ...thread,
    repositories: thread.repositories.map((each) =>
      each.id === membershipOf("job")
        ? { ...each, setup: { _tag: "done", command: "untrusted", notes: [] } }
        : each,
    ),
  } as unknown as Thread;
  const port = backend((member) => {
    if (member === "files") return { ok: true, value: { files: [], next: null } };
    if (member === "lineThreads" || member === "viewed") return { ok: true, value: [] };
    return { ok: true };
  });
  await port.set(
    "repositories",
    ids.map((name) => ({
      id: repositoryOf(name),
      title: `acme.${name}`,
      source: { _tag: "created" },
    })),
  );
  for (const [member, value] of [
    ["checked", {}],
    ["pullRequests", {}],
    ["prStatuses", {}],
  ] as const)
    await port.set(member, value);
  let read: (now: typeof sections) => void = () => {};
  const window = await drawn(port.port, () => {
    const [now, setNow] = useState<typeof sections>(
      sections.map((each) =>
        each.membershipId === membershipOf("api")
          ? { ...each, shown: { _tag: "reading" } as never }
          : each,
      ),
    );
    read = setNow;
    return (
      <FileReadPanel>
        <Sections
          thread={waiting}
          sections={now}
          view={view}
          again={() => {}}
          nothing="No changes yet."
        />
      </FileReadPanel>
    );
  });
  gone = window.gone;
  await act(async () => {});
  // One line while reading: nothing called changed or unchanged before it is read.
  expect(window.element.textContent).toContain("Reading 1 of 3 repositories…");
  expect(window.element.textContent).not.toContain("more changed");
  expect(window.element.textContent).not.toContain("No changes");
  await act(async () => read(sections));
  await act(async () => {});
  expect(window.element.textContent).toContain("No changes in 2 repositories · 1 needs setup.");
});

test("a thread whose worktrees were removed says so in Changes, not a blank panel", async () => {
  const port = await code();
  const removed = (names: readonly string[]) =>
    names.map((name) => ({
      membershipId: membershipOf(name),
      shown: { _tag: "removed" } as never,
    }));
  let show: (now: typeof sections) => void = () => {};
  const window = await drawn(port.port, () => {
    const [now, setNow] = useState<typeof sections>(removed(["web"]));
    show = setNow;
    return (
      <FileReadPanel>
        <Sections
          thread={thread}
          sections={now}
          view={view}
          again={() => {}}
          nothing="No changes yet."
        />
      </FileReadPanel>
    );
  });
  gone = window.gone;
  await act(async () => {});
  expect(window.element.textContent).toContain(
    "Worktree removed. Sending a message brings it back.",
  );
  await act(async () => show(removed(ids)));
  expect(window.element.textContent).toContain(
    "Worktrees removed. Sending a message brings them back.",
  );
});
