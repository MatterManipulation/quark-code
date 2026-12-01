// @vitest-environment jsdom
// A thread where a conversation or another quark holds it. Framed, Matter's
// head names it, says its state and where it works, and opens it: Code adds
// only what matters now, the step it is on (thinking, a call, a reply) or
// what it asks, and nothing at rest. Beside a conversation it is the thread's own conversation. The
// conversation is a stand-in: Matter draws the real one (Matter's own tests).
import type { AgentJournal } from "@matter/sdk";
import { testClient, testWindowPort } from "@matter/testing";
import type { FilePlace } from "@matter/ui";
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { openInService } from "../../src/around/service.ts";
import { threadListService } from "../../src/list/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

/** The journal Matter has for the thread's agent, as the test says it. */
let journal: AgentJournal | undefined;
vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  useAgentConversation: () => (journal ? { journal } : {}),
  AgentConversation: ({
    agent,
    onOpenFile,
  }: {
    agent: { key: string };
    onOpenFile(file: FilePlace): void;
  }) => (
    <section aria-label={`Conversation ${agent.key}`}>
      <button type="button" onClick={() => onOpenFile({ path: "web/src/a.ts", line: 3 })}>
        web/src/a.ts:3
      </button>
    </section>
  ),
}));

const thread = {
  id: "tthread00001",
  agentKey: "key1",
  title: "Particle masses",
  repositories: [{ id: "m1", repositoryId: "r1", folder: "web", worktree: { _tag: "present" } }],
  place: { _tag: "active" },
} as unknown as Thread;

const agent = (running: boolean, waiting = 0) => ({
  _tag: "open",
  engine: "claude",
  running,
  standing: waiting > 0 ? "approval" : running ? "working" : null,
  model: null,
  problem: null,
});

const journalOf = (
  entries: AgentJournal["entries"],
  waiting: AgentJournal["state"]["waiting"] = [],
) => ({ state: { waiting }, entries }) as unknown as AgentJournal;

const step = (
  id: string,
  title: string,
  status: "pending" | "in_progress" | "completed",
  extra: { described?: string; parent?: string } = {},
): AgentJournal["entries"][number] => ({
  kind: "tool",
  id,
  at: 1,
  turn: "t1",
  title,
  status,
  ...extra,
});

function code(running: boolean, waiting = 0) {
  const run = testWindowPort();
  run.on(openInService.openFile, (input) => ({
    opened: false,
    path: "/x",
    place: input.path,
  }));
  run.set(threadsService.threads, [thread]);
  run.set(threadsService.agents, { [thread.agentKey]: agent(running, waiting) } as never);
  run.set(
    threadListService.turns,
    (running
      ? { [thread.agentKey]: { _tag: "at", standing: "working", since: null } }
      : {}) as never,
  );
  run.set(repositoriesService.repositories, [{ id: "r1", title: "particles" }] as never);
  return run;
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  journal = undefined;
});

/** The thread drawn where it is held, and where it asked to open. */
async function held(
  run: ReturnType<typeof testWindowPort>,
  place: "preview" | "pane",
  framed = true,
) {
  const { ThreadGluon } = await import("../../ui/list/ThreadGluon.tsx");
  const opened: unknown[] = [];
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () =>
    root.render(
      run.window(
        <Suspense fallback={<p>Waiting</p>}>
          <ThreadGluon
            id={thread.id}
            place={place}
            framed={framed}
            client={testClient()}
            open={(...at: unknown[]) => void opened.push(at)}
          />
        </Suspense>,
      ).element,
    ),
  );
  cleanup = async () => {
    await act(async () => root.unmount());
    element.remove();
  };
  return { element, opened };
}

test("framed, a thread at rest adds nothing under Matter's head", async () => {
  const { element } = await held(code(false), "preview");
  expect(element.textContent).toBe("");
});

test("framed, a thread at work before its first call says it thinks, and then that it writes", async () => {
  const ended = [
    step("c0", "Edit particles.py", "completed"),
    { kind: "turn", id: "t0", at: 1, outcome: "completed" } as AgentJournal["entries"][number],
  ];
  journal = journalOf(ended);
  const { element } = await held(code(true), "preview");
  expect(element.textContent).toBe("Thinking");
  await cleanup?.();
  journal = journalOf([
    ...ended,
    step("c1", "Read particles.py", "completed"),
    {
      kind: "reply",
      id: "r1",
      at: 2,
      turn: "t1",
      text: "The masses",
    } as AgentJournal["entries"][number],
  ]);
  const writing = await held(code(true), "preview");
  expect(writing.element.textContent).toBe("Writing a reply");
});

test("framed, a thread at work says the step it is on, as the quark whose tool it is describes it, and not a subagent's", async () => {
  journal = journalOf([
    step("c0", "Edit particles.py", "completed"),
    { kind: "turn", id: "t0", at: 1, outcome: "completed" } as AgentJournal["entries"][number],
    step("c1", "Read particles.py", "completed"),
    step("c2", "mcp__matter__code_reply", "completed", { described: "Reply on particles.py:4" }),
    step("c3", "Search the web", "in_progress", { parent: "c9" }),
  ]);
  const { element } = await held(code(true), "preview");
  expect(element.textContent).toBe("Reply on particles.py:4");
});

test("framed, a thread that waits for the person says what it asks", async () => {
  journal = journalOf(
    [step("c1", "Run the tests", "pending")],
    [{ id: "a1", title: "Run npm test in particles?", kind: "approval" }],
  );
  const { element } = await held(code(true, 1), "preview");
  expect(element.textContent).toBe("Run npm test in particles?");
});

test("in a quark's own box, a thread names itself and opens its place", async () => {
  const { element, opened } = await held(code(false), "preview", false);
  expect(element.textContent).toContain("Particle masses");
  const open = [...element.querySelectorAll("button")].find((each) => each.textContent === "Open");
  await act(async () => open?.click());
  expect(opened).toEqual([["thread", { id: thread.id }]]);
});

test("beside a conversation, a thread is its own conversation, and a file its agent names opens in Code's Files", async () => {
  const { element, opened } = await held(code(false), "pane");
  const conversation = element.querySelector('[aria-label="Conversation key1"]');
  expect(conversation).not.toBeNull();
  await act(async () => conversation?.querySelector("button")?.click());
  expect(opened).toEqual([
    ["thread", { id: thread.id, panel: "files", file: "web/src/a.ts", line: 3 }],
  ]);
});
