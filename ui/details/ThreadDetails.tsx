// The thread's details card and the title row's two actions, Thread details
// and Terminal (`WindowActions`, the thread view's one). Where the card is
// goes by T3's rule (`placement.ts`): open and with room for the
// conversation beside it, it is docked at the conversation's right, in the
// middle of its height; without that room (the right panel open, a narrow window) it
// is folded, and Thread details opens it as a popover under that button,
// inside the window, scrolling past the room it has; Escape and a press
// outside close it, the focus back on the button. Folded, it is placed
// `fixed` against Matter's window glass, which is its containing block: it
// moves with the window, stays inside it, and Matter's menus and dialogs,
// drawn over the window's pages, still come over it. On a compact page it is a
// sheet from the bottom over the thread. Open or closed docked is the
// person's choice, remembered for every thread as the shelves are; a popover
// or sheet opens only when asked.
//
// One card element is drawn always, hidden while closed, and only moves
// between its places, so the Git act's dialogs and pushes run on while it is
// closed and nothing is drawn anew as the window resizes.
import type { QuarkClient } from "@matter/sdk/window";
import {
  Button,
  Icon,
  ProblemNotice,
  useCompact,
  usePopover,
  type WindowActionList,
  WindowActions,
} from "@matter/ui";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { commands } from "../../src/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { useThreadPrActs } from "../pr/thread-acts.ts";
import { useTerminalToggle } from "../thread/TerminalDrawer.tsx";
import { titleButton } from "../thread/title-button.ts";
import { DetailsCard } from "./DetailsCard.tsx";
import { type Placement, placementOf, popoverPlace } from "./placement.ts";
import { DetailsReveal } from "./reveal.ts";
import "./details.css";

/** The title row's signs, T3's: a menu in a square for the card, a panel at
 * the bottom for the terminal drawer. */
export const DETAILS_ICON = "squareMenu";
export const TERMINAL_ICON = "panelBottom";

/** The person's choice of the docked card, as the shelves keep theirs. */
const KEPT = "code:thread-details:open";

/** The window's storage, where a page has one: a choice not kept is only
 * this page's. */
const storage = (): Storage | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

function useKeptOpen() {
  const [open, setOpen] = useState(() => storage()?.getItem(KEPT) !== "false");
  const keep = useCallback((next: boolean) => {
    try {
      storage()?.setItem(KEPT, String(next));
    } catch {
      // Storage full or refused: the choice holds for this page alone.
    }
    setOpen(next);
  }, []);
  return [open, keep] as const;
}

/** The title row's Thread details button, found from the card. */
const buttonOf = (from: HTMLElement) => titleButton(from, "Thread details");

/** What had the focus as the sheet opened, outside it: on a compact page the
 * title's trigger, which Matter gives the focus back to as its own sheet
 * closes on Thread details. */
const openerOf = (sheet: HTMLElement): HTMLElement | null => {
  const focused = document.activeElement;
  return focused instanceof HTMLElement && focused !== document.body && !sheet.contains(focused)
    ? focused
    : buttonOf(sheet);
};

/** What Tab may land on in the card. */
const TAB_STOPS =
  "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

/** The sheet is modal: Tab and Shift+Tab go round inside it. */
export const keepTabIn = (event: KeyboardEvent<HTMLElement>) => {
  if (event.key !== "Tab") return;
  const stops = [...event.currentTarget.querySelectorAll<HTMLElement>(TAB_STOPS)].filter(
    (each) => each.closest("[hidden]") === null,
  );
  const first = stops[0];
  const last = stops.at(-1);
  if (first === undefined || last === undefined) return;
  const at = document.activeElement;
  const leaving = event.shiftKey
    ? at === first || at === event.currentTarget
    : at === last || !event.currentTarget.contains(at);
  if (!leaving) return;
  event.preventDefault();
  (event.shiftKey ? last : first).focus();
};

/** Where the folded card goes: under its button, inside the window. Without
 * a button to find, under the main area's top right corner. Its left and top
 * are against its containing block, the window's glass, wherever that is. */
const placePopover = (holder: HTMLElement, stage: HTMLElement, card: HTMLElement) => {
  const button = buttonOf(holder);
  const currentLeft = Number.parseFloat(holder.style.left) || 0;
  const currentTop = Number.parseFloat(holder.style.top) || 0;
  // Batch all layout reads before any style writes to avoid forced sync reflow.
  const main = stage.getBoundingClientRect();
  const rect = holder.getBoundingClientRect();
  const originLeft = rect.left - currentLeft;
  const originTop = rect.top - currentTop;
  const anchor = button?.getBoundingClientRect() ?? {
    left: main.right - 12,
    right: main.right - 12,
    top: main.top,
    bottom: main.top,
  };
  // The window is the nearest box holding both the button and the card.
  let window_: HTMLElement | null = button === null ? null : holder.parentElement;
  while (window_ !== null && button !== null && !window_.contains(button))
    window_ = window_.parentElement;
  const bounds = window_?.getBoundingClientRect() ?? {
    left: 0,
    top: 0,
    right: document.documentElement.clientWidth || globalThis.innerWidth,
    bottom: document.documentElement.clientHeight || globalThis.innerHeight,
  };
  const place = popoverPlace({ anchor, bounds });
  holder.style.left = `${place.left - originLeft}px`;
  holder.style.top = `${place.top - originTop}px`;
  holder.style.width = `${place.width}px`;
  holder.style.setProperty("--code-details-caret", `${place.caret}px`);
  card.style.maxHeight = `${place.maxHeight}px`;
  return button;
};

export function ThreadDetails({ thread, client }: { thread: Thread; client: QuarkClient }) {
  const compact = useCompact();
  const [kept, keep] = useKeptOpen();
  const [floating, setFloating] = useState(false);
  // None until the main area is measured: nothing shows, or reads, before.
  const [placement, setPlacement] = useState<Placement | null>(null);
  const holder = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLElement | null>(null);
  const mode = compact ? "sheet" : placement === "docked" ? "docked" : "popover";
  const shown = placement === null && !compact ? false : mode === "docked" ? kept : floating;
  const terminal = useTerminalToggle(thread, () => holder.current);

  const onRoomResize = useEffectEvent((room: HTMLElement) => {
    setPlacement(placementOf({ width: room.clientWidth, height: room.clientHeight }));
    const box = holder.current;
    const inside = card.current;
    if (box && inside && mode === "popover" && floating)
      button.current = placePopover(box, room, inside);
  });

  // The conversation's box, as wide as the main area, decides docked or
  // folded, and keeps an open popover aligned under its button using a single
  // ResizeObserver instead of two.
  useLayoutEffect(() => {
    const room = holder.current?.parentElement;
    if (!room) return;
    setPlacement(placementOf({ width: room.clientWidth, height: room.clientHeight }));
    const observer = new ResizeObserver(() => onRoomResize(room));
    observer.observe(room);
    return () => observer.disconnect();
  }, []);
  // Docked again, a popover that was open has nothing to be.
  useEffect(() => {
    if (mode === "docked") setFloating(false);
  }, [mode]);

  const close = useCallback(() => {
    setFloating(false);
    button.current?.focus();
  }, []);
  // A popover or sheet closes on Escape and on a press outside the card or
  // its button; the focus goes back to the button.
  usePopover([card, button], mode !== "docked" && floating, close, close);

  // Folded and open: under its button, kept there as the window resizes;
  // the focus goes to it.
  useLayoutEffect(() => {
    const box = holder.current;
    const inside = card.current;
    const stage = box?.parentElement;
    if (!box || !inside || !stage || mode === "docked" || !floating) return;
    if (mode === "sheet") button.current = openerOf(box);
    const place = () => {
      if (mode === "popover") button.current = placePopover(box, stage, inside);
    };
    place();
    inside.focus({ preventScroll: true });
    let frame = 0;
    const onWindowResize = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };
    if (mode === "popover") globalThis.addEventListener("resize", onWindowResize);
    return () => {
      if (mode === "popover") globalThis.removeEventListener("resize", onWindowResize);
      cancelAnimationFrame(frame);
      for (const key of ["left", "top", "width"] as const) box.style[key] = "";
      inside.style.maxHeight = "";
    };
  }, [mode, floating]);

  const toggle = () => {
    if (mode === "docked") keep(!kept);
    else {
      button.current = holder.current === null ? null : buttonOf(holder.current);
      setFloating(!floating);
    }
  };
  const reveal = () => {
    if (mode === "docked") keep(true);
    else setFloating(true);
  };
  const details = {
    label: "Thread details",
    icon: DETAILS_ICON,
    pressed: shown,
    onSelect: toggle,
  } as const;
  const actions: WindowActionList = terminal.offered
    ? [
        details,
        {
          label: "Terminal",
          icon: TERMINAL_ICON,
          pressed: terminal.open,
          disabled: terminal.off,
          keys: commands.toggleTerminal,
          onSelect: terminal.toggle,
        },
      ]
    : [details];
  const asDialog = mode !== "docked";
  const prActs = useThreadPrActs();
  return (
    <DetailsReveal.Provider value={reveal}>
      {/* On a phone, the pull request in the panel's front adds its acts after these. */}
      <WindowActions actions={actions} more={prActs} />
      <ProblemNotice problem={terminal.problem} />
      <div
        ref={holder}
        className="code-details"
        data-mode={mode}
        hidden={!shown}
        onPointerDown={(event) => {
          // The sheet's shade, around the card: a press there closes it.
          if (event.target === event.currentTarget) close();
        }}
      >
        <div
          ref={card}
          className="code-details-card"
          // A dialog while it floats, a region of the page while docked: the
          // same element, so nothing in it is drawn anew as it moves.
          // Modal as a sheet, Tab goes round inside it.
          {...(asDialog
            ? {
                role: "dialog",
                "aria-label": "Thread details",
                "aria-modal": mode === "sheet",
                onKeyDown: mode === "sheet" ? keepTabIn : undefined,
              }
            : { role: "complementary", "aria-label": "Thread details" })}
          tabIndex={-1}
        >
          {mode === "sheet" && <div className="code-details-grab" aria-hidden="true" />}
          <div className="code-details-head">
            <h2 className="code-details-title">Thread details</h2>
            {mode === "sheet" && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Icon name="close" />}
                aria-label="Close thread details"
                onClick={close}
              />
            )}
          </div>
          <DetailsCard
            thread={thread}
            client={client}
            shown={shown}
            done={() => {
              if (asDialog) setFloating(false);
            }}
          />
        </div>
      </div>
    </DetailsReveal.Provider>
  );
}
