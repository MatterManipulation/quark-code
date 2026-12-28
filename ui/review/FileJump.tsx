// Changes' file chooser on a desktop: the file you are at, its name on a
// button that opens the changed files' tree (each repository's
// `RepositoryFiles` draws its own into it), and arrows to the file before
// and after. The phone's dock steps by the view's top (`step`).
import { Button, Icon, Tooltip, usePopoverMenu } from "@matter/ui";
import {
  createContext,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { FileTree } from "./FileTree.tsx";
import { fileToward } from "./file-toward.ts";

/** Where the bar says how many files are viewed, or with several
 * repositories how many of them changed. */
export const ChangedCountSlot = createContext<HTMLElement | null>(null);

/** A count in the bar, in words; on a narrow panel its numbers alone, the
 * words still there for a screen reader. */
export function BarCount({ count, of, words }: { count: number; of: number; words: string }) {
  return (
    <span className="code-review-count">
      <span className="code-review-count-words">
        {count} of {of} {words}
      </span>
      <span
        className="code-review-count-short"
        aria-hidden="true"
        title={`${count} of ${of} ${words}`}
      >
        {count}/{of}
      </span>
    </span>
  );
}

/** The open chooser: where each repository draws its tree, and the file
 * it opened at, by its path and its repository's membership. */
export interface ChooserSlot {
  readonly element: HTMLElement;
  readonly path: string;
  readonly membership: string | undefined;
}

/** What the chooser hears of the person's moves elsewhere in Changes. */
interface ChooserActs {
  /** A file picked in the chooser, the view taken to it: it closes. */
  picked(file: HTMLElement): void;
  /** The view taken somewhere on the person's word (a repository, a line):
   * the file there is the one you are at, or with none the one at the top. */
  moved(file: HTMLElement | null): void;
}

/** The chooser and the panel's files, one link for a panel: what reads it
 * draws again only where it follows the open slot (`ChooserTree`), so
 * opening the chooser draws no file again. */
export const makeFileChooser = () => {
  let slot: ChooserSlot | null = null;
  let acts: ChooserActs = { picked: () => {}, moved: () => {} };
  const hearing = new Set<() => void>();
  return {
    slot: () => slot,
    subscribe: (hear: () => void) => {
      hearing.add(hear);
      return () => {
        hearing.delete(hear);
      };
    },
    open: (next: ChooserSlot | null) => {
      if (next === slot) return;
      slot = next;
      for (const hear of hearing) hear();
    },
    hear: (next: ChooserActs) => {
      acts = next;
    },
    picked: (file: HTMLElement) => acts.picked(file),
    moved: (file: HTMLElement | null) => acts.moved(file),
  };
};

export const FileChooser = createContext(makeFileChooser());

const useSlot = () => {
  const chooser = useContext(FileChooser);
  return useSyncExternalStore(chooser.subscribe, chooser.slot);
};

/** A repository's tree in the open chooser, under its name among several,
 * the file you are at marked where it is this repository's. */
export function ChooserTree({
  membership,
  name,
  paths,
  viewed,
  pick,
}: {
  membership: string;
  name: string | undefined;
  paths: readonly string[];
  viewed: ReadonlySet<string>;
  pick(path: string): void;
}) {
  const slot = useSlot();
  if (slot === null) return null;
  const here =
    slot.membership === undefined || slot.membership === membership ? slot.path : undefined;
  return createPortal(
    <div className="code-file-menu-group" data-membership={membership}>
      {name !== undefined && <h4 className="code-file-menu-name">{name}</h4>}
      <FileTree paths={paths} viewed={viewed} here={here} pick={pick} />
    </div>,
    slot.element,
  );
}

/** Each file in `body`, with its distance from the top of the view under
 * the headers held there: a repository's stays over its files, read once
 * for each repository. */
const filesIn = (body: HTMLElement) => {
  const top = body.getBoundingClientRect().top;
  const sticky = new Map<Element, number>();
  const stickyOf = (file: HTMLElement) => {
    const section = file.closest("[data-section]") ?? body;
    const known = sticky.get(section);
    if (known !== undefined) return known;
    const read =
      Number.parseFloat(getComputedStyle(section).getPropertyValue("--code-sticky-top")) || 0;
    sticky.set(section, read);
    return read;
  };
  return [...body.querySelectorAll<HTMLElement>("[data-anchor]")].map((file) => ({
    file,
    top: file.getBoundingClientRect().top - top - stickyOf(file),
  }));
};

/** Takes `body`'s view to the file before or after the one at its top, else
 * to its start or end. The focus stays on the arrow, for the next press. */
export function step(body: HTMLElement, by: 1 | -1) {
  const to = fileToward(
    filesIn(body).map((each) => each.top),
    by,
  );
  if (to !== undefined) body.scrollBy({ top: to });
  else body.scrollTo({ top: by === 1 ? body.scrollHeight : 0 });
}

/** A file this near the top is the one there: a scroll lands on whole pixels. */
const NEAR = 2;

/** Which of `files` you are at: the one picked or stepped to, held by its
 * anchor (a live edit draws it anew), else the last whose top has reached
 * the view's, else the first. A held file no longer listed lets go. */
const currentOf = (files: ReturnType<typeof filesIn>, held: { current: string | null }) => {
  const kept = files.findIndex((each) => each.file.dataset.anchor === held.current);
  if (kept >= 0) return kept;
  held.current = null;
  return Math.max(
    0,
    files.findLastIndex((each) => each.top <= NEAR),
  );
};

/** The file you are at, and whether there is one before or after it. */
interface AtTop {
  readonly path: string;
  readonly membership: string | undefined;
  readonly before: boolean;
  readonly after: boolean;
}

const same = (one: AtTop | null, other: AtTop | null) =>
  one === other ||
  (one !== null &&
    other !== null &&
    one.path === other.path &&
    one.membership === other.membership &&
    one.before === other.before &&
    one.after === other.after);

/** Keys that scroll the view, the fields where they type instead, and
 * the controls whose own key is Space alone. */
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
const FIELDS =
  'input:not([type="checkbox"]), textarea, select, [contenteditable]:not([contenteditable="false"])';
const PRESSED = 'button, input[type="checkbox"]';

/** The file you are at in `body`, as it scrolls and its files change, and
 * the way to another. A file picked or stepped to stays the one you are at
 * until you scroll yourself (wheel, touch, a scrolling key, or a press on
 * the scrollbar), so a short last file that can't reach the top is still
 * named, and files growing as they are read don't take its name away.
 * Watched only while `on`: hidden, every file measures nothing, so the name
 * and the hold stay as they were until it shows again. */
function useCurrentFile(body: RefObject<HTMLElement | null>, on: boolean) {
  const [at, setAt] = useState<AtTop | null>(null);
  const held = useRef<string | null>(null);
  const again = useRef(() => {});
  useEffect(() => {
    const scroller = body.current;
    if (!on || scroller === null) return;
    let frame = 0;
    const look = () => {
      frame = 0;
      const files = filesIn(scroller);
      const index = currentOf(files, held);
      const here = files[index];
      const now =
        here === undefined
          ? null
          : {
              path: here.file.getAttribute("aria-label") ?? "",
              membership: here.file.closest<HTMLElement>("[data-membership]")?.dataset.membership,
              // Partway into the first file, Previous goes to its start.
              before: index > 0 || (held.current === null && here.top < -NEAR),
              after: index < files.length - 1,
            };
      setAt((before) => (same(before, now) ? before : now));
    };
    const schedule = () => {
      frame ||= requestAnimationFrame(look);
    };
    again.current = schedule;
    look();
    scroller.addEventListener("scroll", schedule, { passive: true });
    // The person's own scroll: the file at the top is the one you are at again.
    const own = () => {
      if (held.current === null) return;
      held.current = null;
      schedule();
    };
    // A mostly sideways wheel (lines not wrapped) leaves the file where it is.
    const wheeled = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) own();
    };
    // Not a key typed in a field, nor Space pressing a button or a checkbox.
    const keyed = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!SCROLL_KEYS.has(event.key) || target?.closest(FIELDS)) return;
      if (event.key === " " && target?.closest(PRESSED)) return;
      own();
    };
    // A press on the scroller itself, not on what it holds, is on its scrollbar.
    const pressed = (event: PointerEvent) => {
      if (event.target === scroller) own();
    };
    scroller.addEventListener("wheel", wheeled, { passive: true });
    scroller.addEventListener("touchmove", own, { passive: true });
    scroller.addEventListener("keydown", keyed);
    scroller.addEventListener("pointerdown", pressed);
    // Files come, go and grow as they are read: looked at again, once a frame.
    const changed = new MutationObserver(schedule);
    changed.observe(scroller, { childList: true, subtree: true });
    return () => {
      scroller.removeEventListener("scroll", schedule);
      scroller.removeEventListener("wheel", wheeled);
      scroller.removeEventListener("touchmove", own);
      scroller.removeEventListener("keydown", keyed);
      scroller.removeEventListener("pointerdown", pressed);
      changed.disconnect();
      cancelAnimationFrame(frame);
      again.current = () => {};
    };
  }, [body, on]);
  /** `file` is the one you are at, until you scroll; none, the one at the top. */
  const hold = useCallback((file: HTMLElement | null) => {
    held.current = file?.dataset.anchor ?? null;
    again.current();
  }, []);
  /** To the file before or after the one you are at, by its place in the list. */
  const go = (by: 1 | -1) => {
    const scroller = body.current;
    if (scroller === null) return;
    const files = filesIn(scroller);
    const index = currentOf(files, held);
    const here = files[index];
    const partway = by === -1 && held.current === null && here !== undefined && here.top < -NEAR;
    const to = files[partway ? index : index + by];
    if (to === undefined) return;
    scroller.scrollBy({ top: to.top });
    hold(to.file);
  };
  return { at, hold, go };
}

/** The chooser and its arrows, while `body` shows files and `on`, in front. */
export function FileJump({
  body,
  on,
}: {
  /** What scrolls, holding the files. */
  body: RefObject<HTMLElement | null>;
  on: boolean;
}) {
  const chooser = useContext(FileChooser);
  const slot = useSlot();
  const { at, hold, go } = useCurrentFile(body, on);
  const { open, setOpen, wrap, trigger, close } = usePopoverMenu(at === null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    chooser.hear({
      picked: (file) => {
        hold(file);
        setOpen(false);
      },
      moved: hold,
    });
  }, [chooser, hold, setOpen]);
  // Opened, the trees are drawn in it, the file you are at marked.
  const opened = useEffectEvent(() => {
    const element = menu.current;
    if (element === null || at === null) return;
    chooser.open({ element, path: at.path, membership: at.membership });
  });
  useEffect(() => {
    if (!open) return;
    opened();
    return () => chooser.open(null);
  }, [open, chooser]);
  // Once they are in, that file's row has the focus, in view.
  useEffect(() => {
    const element = slot?.element;
    if (element === undefined) return;
    const row =
      element.querySelector<HTMLElement>('[aria-current="true"]') ??
      element.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]');
    row?.focus({ preventScroll: true });
    // Once Matter has placed the menu.
    const frame = requestAnimationFrame(() => {
      if (row == null) return;
      const box = element.getBoundingClientRect();
      const place = row.getBoundingClientRect();
      if (place.top < box.top || place.bottom > box.bottom)
        element.scrollTop += place.top - box.top - (box.height - place.height) / 2;
    });
    return () => cancelAnimationFrame(frame);
  }, [slot]);
  // Its keys, heard on the menu itself: the trees are drawn into it from
  // their repositories, so React's key events pass through those instead.
  // Tab leaves it, as it leaves Matter's menus; Down on a tree's last row
  // goes to the next tree's first, Up on its first to the last before.
  const tabbed = useEffectEvent(() => close());
  useEffect(() => {
    const element = slot?.element;
    if (element === undefined) return;
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Tab") {
        event.preventDefault();
        tabbed();
        return;
      }
      const down = event.key === "ArrowDown";
      if (!down && event.key !== "ArrowUp") return;
      const rowsOf = (tree: Element | undefined) => [
        ...(tree?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []),
      ];
      const trees = [...element.querySelectorAll('[role="tree"]')];
      const tree = (event.target as Element).closest('[role="tree"]');
      const at = tree === null ? -1 : trees.indexOf(tree);
      const rows = rowsOf(trees[at]);
      if (at < 0 || event.target !== (down ? rows.at(-1) : rows[0])) return;
      const beside = rowsOf(trees[at + (down ? 1 : -1)]);
      const to = down ? beside[0] : beside.at(-1);
      if (to === undefined) return;
      event.preventDefault();
      to.focus();
    };
    element.addEventListener("keydown", keys);
    return () => element.removeEventListener("keydown", keys);
  }, [slot]);
  if (at === null) return null;
  const name = at.path.slice(at.path.lastIndexOf("/") + 1);
  const arrow = (label: string, icon: "up" | "down", by: 1 | -1, can: boolean) => (
    <Tooltip label={label}>
      <Button
        size="sm"
        variant="ghost"
        aria-label={label}
        icon={<ChromeIcon name={icon} />}
        disabled={!can}
        onClick={() => go(by)}
      />
    </Tooltip>
  );
  return (
    <span className="code-file-jump">
      <span ref={wrap} className="matter-menu-field code-file-chooser">
        <button
          ref={trigger}
          type="button"
          className="matter-field matter-menu-button"
          data-size="sm"
          aria-label={`Go to a file: ${at.path}`}
          aria-haspopup="tree"
          aria-expanded={open}
          title={at.path}
          onClick={() => setOpen(!open)}
        >
          <span className="matter-menu-value">{name}</span>
          <Icon name="chevronDown" className="matter-menu-chevron" />
        </button>
        {open && (
          <div
            ref={menu}
            role="dialog"
            aria-label="Changed files"
            className="matter-menu code-file-menu"
          />
        )}
      </span>
      {arrow("Previous file", "up", -1, at.before)}
      {arrow("Next file", "down", 1, at.after)}
    </span>
  );
}
