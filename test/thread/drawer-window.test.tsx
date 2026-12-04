// @vitest-environment jsdom
// The terminal drawer as a window draws it: without Terminal it says what to
// do and asks for nothing; opened, it asks for the thread's terminal and
// draws Terminal's gluon at its size; reopened it draws what Code answers
// then (a new terminal where the old one was gone); a refusal offers Try again;
// a terminal answered late is drawn only by the thread and worktree that asked.
import { type TestWindowPort, testFrame } from "@matter/testing";
import { act, useRef } from "react";
import { afterEach, expect, test } from "vitest";
import type { Drawer } from "../../src/stored/terminals.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { TerminalDrawer, useTerminalToggle } from "../../ui/thread/TerminalDrawer.tsx";
import { type Answer, backend, button, drawn, ref } from "./window-testing.tsx";

const worktree = (port: number) => ({ _tag: "present", branch: "code/x", base: "abc", port });
const thread = {
  id: "tthread00001",
  agentKey: "key1",
  title: "Fix the login",
  repositories: [
    { id: "mapp00000001", repositoryId: "rapp00000001", worktree: worktree(4100) },
    { id: "mlib00000001", repositoryId: "rlib00000001", worktree: worktree(4101) },
  ],
} as unknown as Thread;

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

/** The title row's Terminal action, as a button of its own here: the
 * details card's tests press the action itself. */
function TerminalToggle({ thread }: { thread: Thread }) {
  const own = useRef<HTMLButtonElement>(null);
  const terminal = useTerminalToggle(thread, () => own.current);
  return (
    <button
      ref={own}
      type="button"
      aria-label="Terminal"
      aria-pressed={terminal.open}
      disabled={terminal.off}
      onClick={terminal.toggle}
    />
  );
}

async function draw(port: TestWindowPort, frame = testFrame()) {
  const window = await drawn(port, () =>
    frame.wrap(
      <>
        <TerminalToggle thread={thread} />
        <TerminalDrawer thread={thread} />
      </>,
    ),
  );
  cleanup = window.gone;
  return window.element;
}

const drawer = (open: boolean): Record<string, Drawer> => ({
  [thread.id]: { open, height: 280, hasTerminal: open },
});

test("without Terminal the drawer says what to do, and asks for no terminal", async () => {
  const code = backend(() => ({ ok: true }));
  await code.set("drawers", drawer(true));
  await code.set("terminal", "unavailable");
  const element = await draw(code.port);
  expect(element.querySelector("[aria-label='Terminal'][role]")).toBeNull();
  expect(element.textContent).toContain(
    "The terminal drawer needs Terminal: install it from Quarks, or turn it on in Settings → Quarks.",
  );
  expect(code.calls).toEqual([]);
  // Terminal comes: the terminal is asked for then.
  await code.set("terminal", "connected");
  expect(code.calls.map(([member]) => member)).toEqual(["showTerminal"]);
});

test("the Terminal button opens the drawer, which draws the thread's terminal at its size", async () => {
  const code = backend((member) =>
    member === "showTerminal"
      ? { ok: true, value: { gluon: ref("terminal", "term1") } }
      : { ok: true },
  );
  await code.set("drawers", {});
  await code.set("terminal", "connected");
  const element = await draw(code.port);
  expect(element.querySelector("section")).toBeNull();
  await act(async () => button(element, "Terminal")?.click());
  expect(code.calls).toEqual([["setDrawer", { threadId: thread.id, open: true }]]);
  await code.set("drawers", drawer(true));
  expect(element.querySelector("h2")?.textContent).toBe("Terminal");
  expect(element.querySelectorAll('button[aria-label="Terminal"]')).toHaveLength(1);
  expect(button(element, "Hide the terminal")?.getAttribute("data-icon-only")).toBe("");
  const box = element.querySelector("section[aria-label='Terminal'] output");
  expect(box?.textContent).toBe("terminal:term1");
  expect(box?.getAttribute("data-fill")).toBe("true");
  expect(element.querySelector<HTMLElement>("section")?.style.height).toBe("280px");
  // The drawer has no repository menu of its own: the card's choice is its.
  expect(element.querySelector("section[aria-label='Terminal'] select")).toBeNull();
  await code.set("chosen", { [thread.id]: "mlib00000001" });
  expect(code.calls.filter(([member]) => member === "showTerminal")).toHaveLength(2);
  // The button closes it again.
  await act(async () => button(element, "Terminal")?.click());
  expect(code.calls.at(-1)).toEqual(["setDrawer", { threadId: thread.id, open: false }]);
});

// Closed from the title row while the focus is in the drawer (in its
// terminal), the focus doesn't go with the drawer: it stays on Terminal.
test("hiding the terminal with the title row's Terminal keeps the focus on that button", async () => {
  const code = backend((member) =>
    member === "showTerminal"
      ? { ok: true, value: { gluon: ref("terminal", "term1") } }
      : { ok: true },
  );
  await code.set("terminal", "connected");
  await code.set("drawers", drawer(true));
  const element = await draw(code.port);
  button(element, "Hide the terminal")?.focus();
  await act(async () => button(element, "Terminal")?.click());
  expect(code.calls.at(-1)).toEqual(["setDrawer", { threadId: thread.id, open: false }]);
  await code.set("drawers", drawer(false));
  expect(element.querySelector("section")).toBeNull();
  expect(document.activeElement).toBe(button(element, "Terminal"));
});

test("reopened, it draws the terminal Code answers then, a new one where the old was gone", async () => {
  let next = 1;
  const code = backend((member) =>
    member === "showTerminal"
      ? { ok: true, value: { gluon: ref("terminal", `term${next++}`) } }
      : { ok: true },
  );
  await code.set("terminal", "connected");
  await code.set("drawers", drawer(true));
  const element = await draw(code.port);
  expect(element.querySelector("output")?.textContent).toBe("terminal:term1");
  await act(async () => button(element, "Hide the terminal")?.click());
  expect(code.calls.at(-1)).toEqual(["setDrawer", { threadId: thread.id, open: false }]);
  // The focus goes to the title row's Terminal, not lost with the drawer.
  expect(document.activeElement).toBe(button(element, "Terminal"));
  await code.set("drawers", drawer(false));
  expect(element.querySelector("output")).toBeNull();
  await code.set("drawers", drawer(true));
  expect(element.querySelector("output")?.textContent).toBe("terminal:term2");
});

test("a refusal says why and offers Try again", async () => {
  let refuse = true;
  const code = backend((member) =>
    member !== "showTerminal"
      ? { ok: true }
      : refuse
        ? ({
            ok: false,
            error: {
              code: "TERMINAL_NOT_OPENED",
              message: "Terminal didn't open the thread's terminal: no shell",
              detail: { said: "no shell" },
            },
          } as never)
        : { ok: true, value: { gluon: ref("terminal", "term1") } },
  );
  await code.set("terminal", "connected");
  await code.set("drawers", drawer(true));
  const element = await draw(code.port);
  expect(element.textContent).toContain("Terminal didn't open the thread's terminal: no shell");
  refuse = false;
  await act(async () => button(element, "Try again")?.click());
  expect(element.querySelector("output")?.textContent).toBe("terminal:term1");
});

test("a terminal answered late for the repository before is never drawn for the one chosen since", async () => {
  const late: ((answer: Answer) => void)[] = [];
  let asked = 0;
  const code = backend((member) => {
    if (member !== "showTerminal") return { ok: true };
    asked += 1;
    if (asked === 1) return new Promise<Answer>((resolve) => late.push(resolve));
    return { ok: true, value: { gluon: ref("terminal", "term2") } };
  });
  await code.set("terminal", "connected");
  await code.set("drawers", drawer(true));
  const element = await draw(code.port);
  await code.set("chosen", { [thread.id]: "mlib00000001" });
  expect(element.querySelector("output")?.textContent).toBe("terminal:term2");
  await act(async () => late[0]?.({ ok: true, value: { gluon: ref("terminal", "term1") } }));
  expect(element.querySelector("output")?.textContent).toBe("terminal:term2");
});

test("the system's Back closes the open drawer, one step; Escape never does", async () => {
  const code = backend((member) =>
    member === "showTerminal"
      ? { ok: true, value: { gluon: ref("terminal", "term1") } }
      : { ok: true },
  );
  await code.set("drawers", drawer(false));
  await code.set("terminal", "connected");
  const frame = testFrame();
  const element = await draw(code.port, frame);
  expect(frame.back()).toBe("none");
  await code.set("drawers", drawer(true));
  for (const part of element.querySelectorAll(
    "section[aria-label='Terminal'] :is(button, output, [tabindex])",
  ))
    await act(
      async () =>
        void part.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
  const closed = () => code.calls.filter(([member]) => member === "setDrawer");
  expect(closed()).toEqual([]);
  let took: string | undefined;
  await act(async () => {
    took = frame.back();
  });
  expect(took).toBe("closed");
  expect(closed()).toEqual([["setDrawer", { threadId: thread.id, open: false }]]);
  await code.set("drawers", drawer(false));
  expect(frame.back()).toBe("none");
});
