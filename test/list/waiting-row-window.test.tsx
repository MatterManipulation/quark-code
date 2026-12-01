// @vitest-environment jsdom
// A row waiting on the person says what it waits on: the title of the
// question or approval, where its branch was.
import type { AgentJournal } from "@matter/sdk";
import { afterEach, expect, test, vi } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { ThreadList } from "../../ui/list/ThreadList.tsx";
import { backend, drawn } from "../thread/window-testing.tsx";

let journal: AgentJournal | undefined;
vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  useAgentConversation: () => (journal ? { journal } : {}),
}));

const thread = {
  id: "tthreadaaaaa",
  agentKey: "key-a",
  title: "Label the change",
  place: { _tag: "active" },
  order: 1,
  activeAt: 0,
  repositories: [
    {
      id: "mharbor00001",
      repositoryId: "rharbor00001",
      folder: "harbor",
      worktree: { _tag: "present", branch: "code/label", base: "0".repeat(40), port: 4100 },
      setup: { _tag: "done" },
    },
  ],
  held: null,
} as unknown as Thread;

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
  journal = undefined;
});

test("a row waiting on a question says the question's title where its branch was", async () => {
  journal = {
    state: { waiting: [{ id: "q1", kind: "question", title: "Review label" }] },
    entries: [],
  } as unknown as AgentJournal;
  const code = backend(() => ({ ok: true, value: null }));
  for (const [member, value] of Object.entries({
    threads: [thread],
    agents: {
      "key-a": {
        _tag: "open",
        engine: "claude",
        running: false,
        standing: "input",
        model: null,
        problem: null,
      },
    },
    turns: { "key-a": { _tag: "at", standing: "input", since: 1 } },
    repositories: [{ id: "rharbor00001", title: "harbor" }],
    pullRequests: {},
    prStatuses: {},
  }))
    await code.set(member, value);
  const drawing = await drawn(code.port, () => (
    <ThreadList current={undefined} navigate={() => {}} />
  ));
  gone = drawing.gone;
  const line = drawing.element.querySelector(".code-trow-line3");
  expect(line?.textContent).toContain("Review label");
  expect(line?.textContent).not.toContain("code/label");
});
