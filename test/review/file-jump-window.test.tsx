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
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ChooserTree, FileChooser, FileJump, makeFileChooser } from "../../ui/review/FileJump.tsx";
import { jumpTo } from "../../ui/review/Overview.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const PATHS = ["src/a.ts", "src/b.ts", "src/c.ts"];
const HEIGHT = 100;
const VIEW = 150;
const run = testWindowPort();

/** The view: what scrolls, and where it is scrolled to. */
let body: HTMLDivElement | null = null;
/** Hidden behind another tab, every file measures nothing. */
let hidden = false;
/** The panel in front or not, and each file drawn anew, as a live edit does. */
let page: { front(on: boolean): void; redraw(): void } | undefined;
const realRect = HTMLElement.prototype.getBoundingClientRect;
const realIntoView = Element.prototype.scrollIntoView;
beforeEach(() => {
  // Taken to a file, or to a repository's section: its first file at the top.
  Element.prototype.scrollIntoView = function (this: Element) {
    const file = this.closest("[data-anchor]") ?? this.querySelector("[data-anchor]");
    if (body !== null)
      scrollTo(body, PATHS.indexOf(file?.getAttribute("data-anchor") ?? "") * HEIGHT);
  };
  // jsdom lays nothing out: each file is where its place in the list puts it.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (hidden) return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 } as DOMRect;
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
  hidden = false;
  page = undefined;
  HTMLElement.prototype.getBoundingClientRect = realRect;
  Element.prototype.scrollIntoView = realIntoView;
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

/** Draws the chooser over the files, each of `repositories` a section of
 * the view, and drawing its own tree into the chooser from outside the menu,
 * as the page's repositories do. Under the files, a comment's box and button. */
async function draw(repositories: readonly (readonly string[])[] = [PATHS]) {
  function Page() {
    const scroller = useRef<HTMLDivElement>(null);
    const [chooser] = useState(makeFileChooser);
    const [front, setFront] = useState(true);
    const [drawn, setDrawn] = useState(0);
    page = { front: setFront, redraw: () => setDrawn((times) => times + 1) };
    return (
      <FileChooser.Provider value={chooser}>
        <FileJump body={scroller} on={front} />
        {/* As the overview's rows go to a repository. */}
        {repositories.map((paths, at) => (
          <button
            key={paths.join()}
            type="button"
            onClick={() => chooser.moved(jumpTo(scroller.current, `m${at}`, false))}
          >
            {`Go to repository ${at}`}
          </button>
        ))}
        {/* As the scope, turn and commit pickers do: other files, drawn anew. */}
        <button
          type="button"
          onClick={() => {
            chooser.moved(null);
            setDrawn((times) => times + 1);
          }}
        >
          Show another scope
        </button>
        <div
          ref={(element) => {
            scroller.current = element;
            body = element;
          }}
        >
          {repositories.map((paths, at) => (
            <section
              key={paths.join()}
              data-section={`code-section-m${at}`}
              data-membership={`m${at}`}
            >
              {paths.map((path) => (
                <section
                  key={`${path}:${drawn}`}
                  data-anchor={path}
                  aria-label={path}
                  tabIndex={-1}
                />
              ))}
            </section>
          ))}
          <textarea aria-label="Comment" />
          <button type="button">Comment</button>
        </div>
        {/* As each repository's files draw their tree into the open chooser. */}
        {repositories.map((paths, at) => (
          <ChooserTree
            key={paths.join()}
            membership={`m${at}`}
            name={undefined}
            paths={paths}
            viewed={new Set()}
            pick={(path) => {
              const target = scroller.current?.querySelector<HTMLElement>(
                `[data-anchor="${path}"]`,
              );
              if (scroller.current === null || target == null) return;
              scrollTo(scroller.current, PATHS.indexOf(path) * HEIGHT);
              chooser.picked(target);
            }}
          />
        ))}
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
  // A sideways wheel, along a long line, leaves it too.
  await act(async () => {
    view.dispatchEvent(new WheelEvent("wheel", { deltaX: 40, deltaY: 2 }));
  });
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

test("a jump to a repository names its first file, whatever was held", async () => {
  const { host } = await draw([["src/a.ts", "src/b.ts"], ["src/c.ts"]]);
  const named = () => chooser(host)?.textContent;
  await press(arrow(host, "Next file"), "Next file");
  expect(named()).toBe("b.ts");
  const go = (words: string) =>
    [...host.querySelectorAll("button")].find((each) => each.textContent === words) ?? null;
  // The second repository's file can't reach the top: it is named all the same.
  await press(go("Go to repository 1"), "Go to repository 1");
  expect(named()).toBe("c.ts");
  await press(go("Go to repository 0"), "Go to repository 0");
  expect(named()).toBe("a.ts");
});

test("a scrolling key ends the held file, but not one typed in a field, nor Space on a button", async () => {
  const { host, view } = await draw();
  const named = () => chooser(host)?.textContent;
  await press(arrow(host, "Next file"), "Next file");
  await press(arrow(host, "Next file"), "Next file");
  expect(named()).toBe("c.ts");
  const keyOn = async (target: Element | null, name: string) => {
    await act(async () => {
      target?.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
    });
    await frame();
  };
  await keyOn(view.querySelector("textarea"), "ArrowUp");
  expect(named()).toBe("c.ts");
  await keyOn(view.querySelector("button"), " ");
  expect(named()).toBe("c.ts");
  // Page Up on that button still scrolls the view.
  await keyOn(view.querySelector("button"), "PageUp");
  // The view is where c.ts left it: b.ts is the file at the top.
  expect(named()).toBe("b.ts");
});

test("a held file drawn anew, as a live edit draws it, is still the one named", async () => {
  const { host } = await draw();
  const named = () => chooser(host)?.textContent;
  await press(arrow(host, "Next file"), "Next file");
  await press(arrow(host, "Next file"), "Next file");
  expect(named()).toBe("c.ts");
  const before = host.querySelector('[data-anchor="src/c.ts"]');
  await act(async () => page?.redraw());
  await frame();
  expect(host.querySelector('[data-anchor="src/c.ts"]') !== before, "drawn anew").toBe(true);
  expect(named()).toBe("c.ts");
  expect(arrow(host, "Next file")?.disabled).toBe(true);
});

test("hidden behind another tab and shown again, the name is the one it was", async () => {
  const { host, view } = await draw();
  const named = () => chooser(host)?.textContent;
  await press(arrow(host, "Next file"), "Next file");
  expect(named()).toBe("b.ts");
  // Hidden, every file measures nothing, and the files are drawn anew.
  hidden = true;
  await act(async () => page?.front(false));
  await act(async () => {
    page?.redraw();
    view.dispatchEvent(new Event("scroll"));
  });
  await frame();
  expect(named()).toBe("b.ts");
  hidden = false;
  await act(async () => page?.front(true));
  await frame();
  expect(named()).toBe("b.ts");
  expect(arrow(host, "Previous file")?.disabled).toBe(false);
});

test("another scope ends the held file, though it lists the same file far down", async () => {
  const { host, view } = await draw();
  const named = () => chooser(host)?.textContent;
  await press(arrow(host, "Next file"), "Next file");
  await press(arrow(host, "Next file"), "Next file");
  expect(named()).toBe("c.ts");
  // The other scope's list shows from its top, c.ts well under it.
  view.scrollTop = 0;
  const other = [...host.querySelectorAll("button")].find(
    (each) => each.textContent === "Show another scope",
  );
  await act(async () => other?.click());
  await frame();
  expect(named()).toBe("a.ts");
});
