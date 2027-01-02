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
// sheet from the bottom over the window's body, the panel beside the thread
// too, as Matter's dialogs are: that panel covers the thread, and Matter makes
// what it covers inert. Open or closed docked is the person's choice,
// remembered for every thread as the shelves are; a popover or sheet opens
// only when asked.
//
// One card element is drawn always, hidden while closed, and only moves
// between its places, so the Git act's dialogs and pushes run on while it is
// closed and nothing is drawn anew as the window resizes: React draws it into
// one steady element (`host`), which the slot of its place takes in.
import type { QuarkClient } from "@matter/sdk/window";
import {
  ModalBackdrop,
  ProblemNotice,
  useCompact,
  useInHand,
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
import { createPortal } from "react-dom";
import { commands } from "../../src/service.ts";
import type { Held } from "../../src/stored/holds.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { HandSheet } from "../HandSheet.tsx";
import { useKeptOpen } from "../kept-open.ts";
import { useThreadPrActs } from "../pr/thread-acts.ts";
import { ThreadMenu } from "../thread/HandMenu.tsx";
import type { PanelTab } from "../thread/panel-tabs.ts";
import { useTerminalToggle } from "../thread/TerminalDrawer.tsx";
import { titleButton } from "../thread/title-button.ts";
import { DetailsCard } from "./DetailsCard.tsx";
import { type Placement, placementOf, popoverPlace } from "./placement.ts";
import { DetailsOver, DetailsReveal } from "./reveal.ts";
import "./details.css";

/** The title row's signs, T3's: a menu in a square for the card, a panel at
 * the bottom for the terminal drawer. */
export const DETAILS_ICON = "squareMenu";
export const TERMINAL_ICON = "panelBottom";

/** The person's choice of the docked card, as the shelves keep theirs. */
const KEPT = "code:thread-details:open";

/** The title row's Thread details button, found from the card. */
const buttonOf = (from: HTMLElement) => titleButton(from, "Thread details");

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

/** Matter's main area under the panel beside it. A dialog open in the window
 * makes the page inert too, but covers no card. */
const COVERED = ".matter-sidebar-main[inert]";

/** Where the card's steady element is: in the conversation, or in the sheet. */
function Slot({ host }: { host: HTMLElement }) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => slot.current?.append(host), [host]);
  return <div ref={slot} className="code-details-slot" />;
}

export function ThreadDetails({
  thread,
  client,
  held,
  pick,
}: {
  thread: Thread;
  client: QuarkClient;
  /** What the thread holds, and what brings a tab of its panel in front: in
   * the hand, the rows of its "…". */
  held: Held;
  pick: (tab: PanelTab) => void;
}) {
  const compact = useCompact();
  const hand = useInHand();
  const [kept, keep] = useKeptOpen(KEPT, true);
  const [floating, setFloating] = useState(false);
  // None until the main area is measured: nothing shows, or reads, before.
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.className = "code-details-slot";
    return element;
  });
  const holder = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLElement | null>(null);
  // Opened while the panel beside the thread covers it, as in a narrow window.
  const [covered, setCovered] = useState(false);
  const mode =
    compact || (floating && covered) ? "sheet" : placement === "docked" ? "docked" : "popover";
  const shown = placement === null && !compact ? false : mode === "docked" ? kept : floating;
  const over = mode === "sheet" && floating;
  const terminal = useTerminalToggle(thread, () => holder.current);

  const onRoomResize = useEffectEvent((room: HTMLElement) => {
    setPlacement(placementOf({ width: room.clientWidth, height: room.clientHeight }));
    const box = holder.current;
    const inside = card.current;
    if (box && inside && mode === "popover" && floating)
      button.current = placePopover(box, room, inside);
  });

  // The conversation's box, as wide as the main area, decides docked or
  // folded, and keeps an open popover aligned under its button.
  useLayoutEffect(() => {
    const room = holder.current?.closest<HTMLElement>(".code-chat");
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

  // The page turned compact or wide: what was open there closes, rather than
  // come up again over a dialog opened from it.
  useLayoutEffect(() => {
    void compact;
    setFloating(false);
  }, [compact]);

  const close = useCallback(() => {
    setFloating(false);
    button.current?.focus();
  }, []);
  // A popover closes on Escape and on a press outside the card or its button;
  // the focus goes back to the button. A sheet's scrim does the same.
  usePopover([card, button], mode === "popover" && floating, close, close);

  // Folded and open: under its button, kept there as the window resizes;
  // the focus goes to it.
  useLayoutEffect(() => {
    const box = holder.current;
    const inside = card.current;
    const stage = box?.closest<HTMLElement>(".code-chat");
    if (over) {
      // The scrim gives the focus back to what had it.
      button.current = null;
      inside?.focus({ preventScroll: true });
      return;
    }
    if (!box || !inside || !stage || mode !== "popover" || !floating) return;
    const place = () => {
      button.current = placePopover(box, stage, inside);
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
    globalThis.addEventListener("resize", onWindowResize);
    return () => {
      globalThis.removeEventListener("resize", onWindowResize);
      cancelAnimationFrame(frame);
      for (const key of ["left", "top", "width"] as const) box.style[key] = "";
      inside.style.maxHeight = "";
    };
  }, [mode, floating, over]);

  const reveal = () => {
    if (mode === "docked") return keep(true);
    // Open already, it stays where it is.
    if (!floating) setCovered(holder.current?.closest(COVERED) != null);
    setFloating(true);
  };
  const toggle = () => {
    if (mode === "docked") return keep(!kept);
    button.current = holder.current === null ? null : buttonOf(holder.current);
    if (floating) setFloating(false);
    else reveal();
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
      {hand ? (
        <ThreadMenu thread={thread} held={held} open={pick} details={reveal} terminal={terminal} />
      ) : (
        <WindowActions actions={actions} more={prActs} />
      )}
      <ProblemNotice problem={terminal.problem} />
      {over ? (
        hand ? (
          <HandSheet title="Details" close={close}>
            <Slot host={host} />
          </HandSheet>
        ) : (
          <ModalBackdrop onClose={close} label="Close thread details">
            <Slot host={host} />
          </ModalBackdrop>
        )
      ) : (
        <Slot host={host} />
      )}
      {createPortal(
        <div
          ref={holder}
          className="code-details"
          data-mode={hand ? "hand" : mode}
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
            // Modal as a sheet, whose scrim keeps Tab in it.
            {...(hand
              ? {}
              : asDialog
                ? {
                    role: "dialog",
                    "aria-label": "Thread details",
                    "aria-modal": mode === "sheet",
                  }
                : { role: "complementary", "aria-label": "Thread details" })}
            tabIndex={-1}
          >
            {/* A phone's sheet has no title row: the grab, then the repository.
                Its name stays the dialog's; a press outside, Back and Escape close it. */}
            {hand ? null : mode === "sheet" ? (
              <div className="code-details-grab" aria-hidden="true" />
            ) : (
              <div className="code-details-head">
                <h2 className="code-details-title">Thread details</h2>
              </div>
            )}
            <DetailsOver.Provider value={over ? close : null}>
              <DetailsCard
                thread={thread}
                client={client}
                shown={shown}
                repositoryFirst={mode === "sheet"}
                done={() => {
                  if (asDialog) setFloating(false);
                }}
              />
            </DetailsOver.Provider>
          </div>
        </div>,
        host,
      )}
    </DetailsReveal.Provider>
  );
}
