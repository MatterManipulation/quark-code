// @vitest-environment jsdom
// While a thread's first message waits for its worktree, its box takes no
// other message: one written meanwhile would reach the agent first and be
// answered first. Once it has gone, or once it couldn't, the box is open.
// The conversation is a stand-in that shows what Code asked of Matter's box.
import { testClient, testWindowPort } from "@matter/testing";
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  AgentConversation: ({ closed, placeholder }: { closed?: string; placeholder?: string }) => (
    <textarea
      aria-label="Message"
      disabled={closed !== undefined}
      placeholder={closed ?? placeholder}
    />
  ),
}));

const held = (failure: unknown) => ({
  message: { id: "m1", text: "Write a poem" },
  failure,
});
const thread = (with_: unknown) =>
  ({
    id: "tthread00001",
    agentKey: "key1",
    title: "Poem",
    repositories: [],
    place: { _tag: "active" },
    held: with_,
  }) as unknown as Thread;

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

async function box(shown: Thread) {
  const { Chat } = await import("../../ui/thread/Chat.tsx");
  const run = testWindowPort();
  run.set(threadsService.agents, { [shown.agentKey]: { _tag: "open" } } as never);
  run.set(threadsService.settingUp, {});
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () =>
    root.render(
      run.window(
        <Suspense fallback={<p>Waiting</p>}>
          <Chat
            thread={shown}
            client={testClient()}
            opening={{ busy: false, problem: undefined }}
            reopen={() => {}}
            showFile={() => {}}
          />
        </Suspense>,
      ).element,
    ),
  );
  cleanup = async () => {
    await act(async () => root.unmount());
    element.remove();
  };
  return element.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');
}

test("while the first message waits for its worktree, the box says why it takes none", async () => {
  const field = await box(thread(held(null)));
  expect(field?.disabled).toBe(true);
  expect(field?.placeholder).toBe("You can write once your first message reaches the agent");
});

test("once the first message went, or couldn't, the box takes messages", async () => {
  expect((await box(thread(null)))?.disabled).toBe(false);
  await cleanup?.();
  const failed = { reason: "The agent couldn't start.", at: 1 };
  expect((await box(thread(held(failed))))?.disabled).toBe(false);
});
