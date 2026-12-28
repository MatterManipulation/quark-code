// @vitest-environment jsdom
// Changes' file chooser on a desktop: it names the file you are at, its
// arrows step one file by its place in the list and are off only at the first
// and the last, and a file stepped or picked to stays named while the view
// can't move to it, until the person scrolls. The chooser opens the files'
// tree with that file marked; Escape closes only it, giving the focus back to
// its button; picking a file closes it. Here three files stand in for a
// repository's, each 100 px high in a view 150 px high, so the last never
// reaches the top.
import { testWindowPort } from "@matter/testing";
import { act, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type ChooserSlot, FileChooser, FileJump } from "../../ui/review/FileJump.tsx";
import { FileTree } from "../../ui/review/FileTree.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const PATHS = ["src/a.ts", "src/b.ts", "src/c.ts"];
const HEIGHT = 100;
const VIEW = 150;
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

/** Moves the view as a browser does: no further than its end, and a scroll
 * event only when it moved. */
const scrollTo = (view: HTMLElement, top: number) => {
  const to = Math.min(Math.max(0, top), PATHS.length * HEIGHT - VIEW);
  if (to === view.scrollTop) return;
  view.scrollTop = to;
  view.dispatchEvent(new Event("scroll"));
};

/** Draws the chooser over the files, each of `repositories` drawing its own
 * tree into it from outside the menu, as the page's repositories do. */
async function draw(repositories: readonly (readonly string[])[] = [PATHS]) {
  function Page() {
    const scroller = useRef<HTMLDivElement>(null);
    const [slot, setSlot] = useState<ChooserSlot | null>(null);
    const picked = useRef((_file: HTMLElement) => {});
    return (
      <FileChooser.Provider value={{ slot, picked: (file) => picked.current(file) }}>
        <FileJump body={scroller} on slot={slot} setSlot={setSlot} picked={picked} />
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
        {/* As each repository's files draw their tree into the open chooser. */}
        {slot !== null &&
          repositories.map((paths, at) =>
            createPortal(
              <FileTree
                paths={paths}
                viewed={new Set()}
                here={slot.path}
                pick={(path) => {
                  const target = scroller.current?.querySelector<HTMLElement>(
                    `[data-anchor="${path}"]`,
                  );
                  if (scroller.current === null || target == null) return;
                  scrollTo(scroller.current, PATHS.indexOf(path) * HEIGHT);
                  picked.current(target);
                }}
              />,
              slot.element,
              String(at),
            ),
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
  Object.defineProperty(view, "clientHeight", { value: VIEW });
  Object.defineProperty(view, "scrollHeight", { value: PATHS.length * HEIGHT });
  view.scrollBy = ((options: ScrollToOptions) =>
    scrollTo(view, view.scrollTop + (options.top ?? 0))) as typeof view.scrollBy;
  view.dispatchEvent(new Event("scroll"));
  await frame();
  return { host, view };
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

test("the arrows step one file by its place, naming a last file that can't reach the top, until the person scrolls", async () => {
  const { host, view } = await draw();
  const named = () => chooser(host)?.textContent;
  expect(named()).toBe("a.ts");
  expect(arrow(host, "Previous file")?.disabled).toBe(true);
  expect(arrow(host, "Next file")?.disabled).toBe(false);
  await press(arrow(host, "Next file"), "Next file");
  expect(named()).toBe("b.ts");
  expect(arrow(host, "Previous file")?.disabled).toBe(false);
  // The view stops 50 px short of c.ts's top: it is named all the same.
  await press(arrow(host, "Next file"), "Next file");
  expect(view.scrollTop).toBe(PATHS.length * HEIGHT - VIEW);
  expect(named()).toBe("c.ts");
  expect(arrow(host, "Next file")?.disabled).toBe(true);
  await press(arrow(host, "Previous file"), "Previous file");
  expect(named()).toBe("b.ts");
  expect(arrow(host, "Next file")?.disabled).toBe(false);
  await press(arrow(host, "Next file"), "Next file");
  expect(named()).toBe("c.ts");
  // The view moves without the person, as files above grow once read: the name stays.
  await act(async () => scrollTo(view, 120));
  await frame();
  expect(named()).toBe("c.ts");
  // The person's own wheel: the file at the top is named again.
  await act(async () => {
    view.dispatchEvent(new WheelEvent("wheel", { deltaY: -30 }));
  });
  await frame();
  expect(named()).toBe("b.ts");
});

test("the chooser opens on the file you are at; Escape closes only it; a pick is named though it can't reach the top", async () => {
  const { host } = await draw();
  await press(arrow(host, "Next file"), "Next file");
  await press(chooser(host), "chooser");
  expect(host.querySelector('[role="tree"]') !== null, "the tree is open").toBe(true);
  expect(host.querySelector('[aria-current="true"]')?.getAttribute("data-path")).toBe("src/b.ts");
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
  expect(host.querySelector('[role="tree"]') === null, "the tree closed").toBe(true);
  expect(chooser(host)?.textContent).toBe("c.ts");
  expect(arrow(host, "Next file")?.disabled).toBe(true);
});

const key = (name: string) =>
  act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
    );
  });

test("Tab closes the chooser and gives the focus back to its button", async () => {
  const { host } = await draw();
  await press(chooser(host), "chooser");
  expect(focusedPath()).toBe("src/a.ts");
  await key("Tab");
  expect(host.querySelector('[role="tree"]') === null, "the tree closed").toBe(true);
  expect(document.activeElement === chooser(host), "the focus is on the chooser").toBe(true);
});

test("with several repositories the arrow keys go on from one tree to the next and back", async () => {
  const { host } = await draw([["src/a.ts", "src/b.ts"], ["src/c.ts"]]);
  await press(chooser(host), "chooser");
  expect(host.querySelectorAll('[role="tree"]')).toHaveLength(2);
  // It opens on a.ts; b.ts is the first tree's last row.
  expect(focusedPath()).toBe("src/a.ts");
  await key("ArrowDown");
  expect(focusedPath()).toBe("src/b.ts");
  await key("ArrowDown");
  expect(focusedPath()).toBe("src/");
  expect(
    document.activeElement?.closest('[role="tree"]') === host.querySelectorAll('[role="tree"]')[1],
    "the focus is in the second tree",
  ).toBe(true);
  await key("ArrowUp");
  expect(focusedPath()).toBe("src/b.ts");
});
