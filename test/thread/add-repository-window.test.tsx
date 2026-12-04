// @vitest-environment jsdom
// Add repository in a thread's details card: the cloned repositories the thread
// hasn't got, in Matter's own menu, and Add asks for the one picked.
import { testWindowPort } from "@matter/testing";
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { AddRepository } from "../../ui/thread/AddRepository.tsx";
import { setLive } from "./window-testing.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const thread = {
  id: "tthread00001",
  agentKey: "key1",
  title: "Fix the login",
  repositories: [{ id: "mone00000001", repositoryId: "rweb00000001" }],
} as unknown as Thread;

const made = (id: string, title: string) => ({ id, title, source: { _tag: "created" } });

/** Code's backend as the window reaches it: these live states, and each call recorded. */
function backend() {
  const calls: [string, unknown][] = [];
  const run = testWindowPort();
  run.on(threadsService.addRepository, (input) => {
    calls.push(["addRepository", input]);
    return undefined as never;
  });
  run.set(repositoriesService.repositories, [
    made("rweb00000001", "web"),
    made("rapi00000001", "api"),
    made("rdocs0000001", "docs"),
  ] as never);
  run.set(repositoriesService.syncRecords, {});
  /** Changes a live state, as Code's copy changing would. */
  const set = (member: string, value: unknown) => act(async () => setLive(run, member, value));
  return { run, calls, set };
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

async function draw(run: ReturnType<typeof testWindowPort>) {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () =>
    root.render(
      run.window(
        <Suspense fallback={<p>Waiting</p>}>
          <AddRepository thread={thread} />
        </Suspense>,
      ).element,
    ),
  );
  cleanup = async () => {
    await act(async () => root.unmount());
    element.remove();
  };
  return document.body;
}

const click = (element: Element | null | undefined) =>
  act(async () => (element as HTMLElement).click());
const button = (element: HTMLElement, words: string) =>
  [...element.querySelectorAll("button")].find(
    (each) => each.textContent === words || each.getAttribute("aria-label") === words,
  );

test("offers the repositories the thread hasn't got in Matter's menu, and adds the one picked", async () => {
  const code = backend();
  const element = await draw(code.run);
  await click(button(element, "Add repository"));
  expect(element.querySelector("select")).toBeNull();
  const menu = element.querySelector<HTMLButtonElement>('button[aria-label="Repository to add"]');
  expect(menu?.getAttribute("aria-haspopup")).toBe("listbox");
  await click(menu);
  const options = [...element.querySelectorAll('[role="option"]')];
  expect(options.map((each) => each.textContent?.replace("✓", "").trim())).toEqual(["api", "docs"]);
  await click(options[1]);
  await click(button(element, "Add"));
  expect(code.calls).toEqual([
    ["addRepository", { threadId: thread.id, repositoryId: "rdocs0000001" }],
  ]);
});

test("a repository picked and then removed elsewhere is said gone, never swapped for another", async () => {
  const code = backend();
  const element = await draw(code.run);
  await click(button(element, "Add repository"));
  await click(element.querySelector('button[aria-label="Repository to add"]'));
  await click([...element.querySelectorAll('[role="option"]')][1]);
  // docs is removed in another window before Add is pressed.
  await code.set("repositories", [made("rweb00000001", "web"), made("rapi00000001", "api")]);
  expect(element.textContent).toContain(
    "The repository you picked isn't there any more: pick another.",
  );
  expect(element.querySelector('button[aria-label="Repository to add"]')?.textContent?.trim()).toBe(
    "",
  );
  await click(button(element, "Add"));
  expect(code.calls).toEqual([]);
  // A new pick adds that one.
  await click(element.querySelector('button[aria-label="Repository to add"]'));
  await click([...element.querySelectorAll('[role="option"]')][0]);
  expect(element.textContent).not.toContain("isn't there any more");
  await click(button(element, "Add"));
  expect(code.calls).toEqual([
    ["addRepository", { threadId: thread.id, repositoryId: "rapi00000001" }],
  ]);
});

test("with no other repository, the dialog says where to add one and returns focus on cancel", async () => {
  const code = backend();
  await code.set("repositories", [made("rweb00000001", "web")]);
  const element = await draw(code.run);
  await click(button(element, "Add repository"));
  expect(element.textContent).toContain("Clone another repository on the Repositories page first.");
  expect(button(element, "Add")?.disabled).toBe(true);
  await click(button(element, "Cancel"));
  expect(element.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(button(element, "Add repository"));
});
