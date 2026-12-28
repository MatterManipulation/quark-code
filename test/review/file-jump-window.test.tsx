// @vitest-environment jsdom
// Changes' file chooser on a desktop: it names the file at the top of the
// view, its arrows step a file and are off at the first and the last, and it
// opens the files' tree on that file. Escape closes only it, giving the focus
// back to its button; picking a file closes it. Here three files stand in for
// a repository's, each 100 px high in a view 100 px high.
import { testWindowPort } from "@matter/testing";
import { act, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FileChooser, FileJump } from "../../ui/review/FileJump.tsx";
import { FileTree } from "../../ui/review/FileTree.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const PATHS = ["src/a.ts", "src/b.ts", "src/c.ts"];
const HEIGHT = 100;
const run = testWindowPort();

/** The view: what scrolls, and where it is scrolled to. */
let body: HTMLDivElement | null = null;
const realRect = HTMLElement.prototype.getBoundingClientRect;
beforeEach(() => {
  // jsdom lays nothing out: each file is where its place in the list puts it.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const at = PATHS.indexOf(this.dataset.anchor ?? "");
    const top = at < 0 ? 0 : at * HEIGHT - (body?.scrollTop ?? 0);
    return { top, bottom: top + HEIGHT, left: 0, right: 0, width: 0, height: HEIGHT } as DOMRect;
  };
  vi.stubGlobal("requestAnimationFrame", (look: FrameRequestCallback) =>
    setTimeout(() => look(0), 0),
  );
  vi.stubGlobal("cancelAnimationFrame", (frame: number) => clearTimeout(frame));
});
let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  body = null;
  HTMLElement.prototype.getBoundingClientRect = realRect;
  vi.unstubAllGlobals();
});

/** Lets the chooser look again, as a frame passes. */
const frame = () => act(async () => new Promise((done) => setTimeout(done, 0)));

async function draw() {
  const picked: string[] = [];
  function Page() {
    const scroller = useRef<HTMLDivElement>(null);
    const [slot, setSlot] = useState<HTMLElement | null>(null);
    const closer = useRef(() => {});
    return (
      <FileChooser.Provider value={{ slot, picked: () => closer.current() }}>
        <FileJump body={scroller} on slot={slot} setSlot={setSlot} closer={closer} />
        <div
          ref={(element) => {
            scroller.current = element;
            body = element;
          }}
        >
          {PATHS.map((path) => (
            <section key={path} data-anchor={path} aria-label={path} tabIndex={-1} />
          ))}
        </div>
        {/* As a repository's files draw their tree into the open chooser. */}
        {slot !== null &&
          createPortal(
            <FileTree
              paths={PATHS}
              viewed={new Set()}
              pick={(path) => {
                picked.push(path);
                closer.current();
              }}
            />,
            slot,
          )}
      </FileChooser.Provider>
    );
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(run.window(<Page />).element));
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  const view = body as HTMLDivElement | null;
  if (view === null) throw new Error("No view drawn");
  Object.defineProperty(view, "clientHeight", { value: HEIGHT });
  Object.defineProperty(view, "scrollHeight", { value: PATHS.length * HEIGHT });
  view.scrollBy = ((options: ScrollToOptions) => {
    view.scrollTop += options.top ?? 0;
    view.dispatchEvent(new Event("scroll"));
  }) as typeof view.scrollBy;
  view.dispatchEvent(new Event("scroll"));
  await frame();
  return { host, picked };
}

const chooser = (host: HTMLElement) =>
  host.querySelector<HTMLButtonElement>(".code-file-chooser > button");
const arrow = (host: HTMLElement, label: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const press = async (element: HTMLElement | null, what: string) => {
  if (element === null) throw new Error(`No ${what}`);
  await act(async () => element.click());
  await frame();
};
const focusedPath = () => (document.activeElement as HTMLElement | null)?.dataset.path;

test("the chooser names the file at the top and the arrows step one file, off at the ends", async () => {
  const { host } = await draw();
  expect(chooser(host)?.textContent).toBe("a.ts");
  expect(arrow(host, "Previous file")?.disabled).toBe(true);
  expect(arrow(host, "Next file")?.disabled).toBe(false);
  await press(arrow(host, "Next file"), "Next file");
  expect(chooser(host)?.textContent).toBe("b.ts");
  expect(arrow(host, "Previous file")?.disabled).toBe(false);
  await press(arrow(host, "Next file"), "Next file");
  expect(chooser(host)?.textContent).toBe("c.ts");
  expect(arrow(host, "Next file")?.disabled).toBe(true);
});

test("the chooser opens the tree on the file at the top; Escape closes only it; a pick goes and closes", async () => {
  const { host, picked } = await draw();
  await press(arrow(host, "Next file"), "Next file");
  await press(chooser(host), "chooser");
  expect(host.querySelector('[role="tree"]') !== null, "the tree is open").toBe(true);
  expect(focusedPath()).toBe("src/b.ts");
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  expect(host.querySelector('[role="tree"]') === null, "the tree closed").toBe(true);
  expect(document.activeElement === chooser(host), "the focus is on the chooser").toBe(true);
  await press(chooser(host), "chooser");
  await press(host.querySelector<HTMLElement>('[data-path="src/c.ts"]'), "c.ts's row");
  expect(picked).toEqual(["src/c.ts"]);
  expect(host.querySelector('[role="tree"]') === null, "the tree closed").toBe(true);
});
