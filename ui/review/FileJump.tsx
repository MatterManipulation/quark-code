// Changes' file chooser on a desktop: the file at the top of the view, its
// name on a button that opens the changed files' tree (each repository's
// `RepositoryFiles` draws its own into it), and arrows to the file before
// and after. The phone's dock steps the same way (`ChangesDock.tsx`).
import { Button, Icon, Tooltip, usePopoverMenu } from "@matter/ui";
import { createContext, type RefObject, useEffect, useEffectEvent, useState } from "react";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { fileToward } from "./file-toward.ts";

/** Where the bar says how many files are viewed, or with several
 * repositories how many of them changed. */
export const ChangedCountSlot = createContext<HTMLElement | null>(null);

/** Where each repository draws its tree while the chooser is open, and
 * what closes it once a file is picked. */
export const FileChooser = createContext<{
  readonly slot: HTMLElement | null;
  readonly picked: () => void;
}>({ slot: null, picked: () => {} });

/** Each file in `body`, with its distance from the top of the view under
 * the headers held there. */
const filesIn = (body: HTMLElement) => {
  const top = body.getBoundingClientRect().top;
  return [...body.querySelectorAll<HTMLElement>("[data-anchor]")].map((file) => ({
    file,
    top:
      file.getBoundingClientRect().top -
      top -
      // A repository's header stays over its files.
      (Number.parseFloat(getComputedStyle(file).getPropertyValue("--code-sticky-top")) || 0),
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

/** The file at the top of the view, and whether there is one before or after. */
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

/** The file at the top of `body` as it scrolls and its files change:
 * the last whose top has reached it, else the first; none without files. */
function useFileAtTop(body: RefObject<HTMLElement | null>, on: boolean): AtTop | null {
  const [at, setAt] = useState<AtTop | null>(null);
  useEffect(() => {
    const scroller = body.current;
    if (!on || scroller === null) return;
    let frame = 0;
    const look = () => {
      frame = 0;
      const files = filesIn(scroller);
      const here = files.findLast((each) => each.top <= NEAR) ?? files[0];
      const tops = files.map((each) => each.top);
      const end = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - NEAR;
      const now =
        here === undefined
          ? null
          : {
              path: here.file.getAttribute("aria-label") ?? "",
              membership: here.file.closest<HTMLElement>("[data-membership]")?.dataset.membership,
              before: fileToward(tops, -1) !== undefined,
              after: !end && fileToward(tops, 1) !== undefined,
            };
      setAt((before) => (same(before, now) ? before : now));
    };
    const again = () => {
      frame ||= requestAnimationFrame(look);
    };
    look();
    scroller.addEventListener("scroll", again, { passive: true });
    // Files come, go and grow as they are read: looked at again, once a frame.
    const changed = new MutationObserver(again);
    changed.observe(scroller, { childList: true, subtree: true });
    return () => {
      scroller.removeEventListener("scroll", again);
      changed.disconnect();
      cancelAnimationFrame(frame);
      setAt(null);
    };
  }, [body, on]);
  return at;
}

/** The chooser and its arrows, while `body` shows files. */
export function FileJump({
  body,
  on,
  slot,
  setSlot,
  closer,
}: {
  /** What scrolls, holding the files. */
  body: RefObject<HTMLElement | null>;
  on: boolean;
  slot: HTMLElement | null;
  setSlot(slot: HTMLElement | null): void;
  /** Holds what closes the chooser, for a file picked in it. */
  closer: { current: () => void };
}) {
  const at = useFileAtTop(body, on);
  const { open, setOpen, wrap, trigger, close } = usePopoverMenu(at === null);
  useEffect(() => {
    closer.current = () => setOpen(false);
  }, [closer, setOpen]);
  // Opened, the file at the top is the tree's row in focus, once the trees are in.
  const focusAt = useEffectEvent((menu: HTMLElement) => {
    const group =
      at?.membership === undefined
        ? menu
        : (menu.querySelector(`[data-membership="${CSS.escape(at.membership)}"]`) ?? menu);
    const row =
      group.querySelector<HTMLElement>(`[data-path="${CSS.escape(at?.path ?? "")}"]`) ??
      menu.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]');
    row?.focus({ preventScroll: true });
  });
  useEffect(() => {
    if (open && slot !== null) focusAt(slot);
  }, [open, slot]);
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
        onClick={() => body.current && step(body.current, by)}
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
            ref={setSlot}
            role="dialog"
            aria-label="Changed files"
            className="matter-menu code-file-menu"
            // Tab leaves it, as it leaves Matter's menus.
            onKeyDown={(event) => {
              if (event.key !== "Tab") return;
              event.preventDefault();
              close();
            }}
          />
        )}
      </span>
      {arrow("Previous file", "up", -1, at.before)}
      {arrow("Next file", "down", 1, at.after)}
    </span>
  );
}
