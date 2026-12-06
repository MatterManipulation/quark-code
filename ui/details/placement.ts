// Where the thread's details card is, as T3 Code places its thread details
// card (apps/web/src/components/chat/threadDetailsCardLayout.ts and
// chatCanvasLayout.ts, MIT, © T3 Tools Inc.): docked at the conversation's
// right (in the middle of its height, `details.css`; T3's sits at the top)
// while the conversation keeps at least 640 px beside it and its clearance,
// else hidden, folded behind the title row's button as a popover. Pure,
// so the rule is tested at its boundary without a window.

/** The card's width: T3's `--thread-details-panel-width`, 17.5rem. */
export const CARD_WIDTH = 280;
/** Room between the card and the main area's edges. */
export const CARD_GAP = 12;
/** What T3 keeps clear between the conversation's lane and the card. */
export const DETAILS_CARD_CLEARANCE = 32;
/** T3's padding on each side of the conversation's lane. */
export const LANE_PADDING = 48;
/** The narrowest the conversation is drawn beside a docked card. */
export const MIN_CHAT_WIDTH = 640;
/** Shorter than this, a docked card would show too little: it folds. */
export const MIN_CARD_HEIGHT = 160;
/** Room between the title row's button and the popover under it. */
const POPOVER_OFFSET = 6;

export type Placement = "docked" | "folded";

/** Docked while the main area leaves the conversation its 640 px beside the
 * card with T3's clearance and padding, and the card has its least height. */
export const placementOf = (main: {
  readonly width: number;
  readonly height: number;
}): Placement =>
  main.width - CARD_WIDTH - CARD_GAP - DETAILS_CARD_CLEARANCE - LANE_PADDING >= MIN_CHAT_WIDTH &&
  main.height - CARD_GAP * 2 >= MIN_CARD_HEIGHT
    ? "docked"
    : "folded";

/** The least width of the main area that docks the card: 1012 px. */
export const DOCKS_FROM =
  CARD_WIDTH + CARD_GAP + DETAILS_CARD_CLEARANCE + LANE_PADDING + MIN_CHAT_WIDTH;

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** The folded card under its button, its right edge at the button's (T3's
 * `align="end"`), shifted left or right to stay inside `bounds` (the
 * window), as tall as the room under it allows: past that it scrolls. The
 * caret points at the button's middle. */
export const popoverPlace = ({
  anchor,
  bounds,
  width = CARD_WIDTH,
}: {
  readonly anchor: Box;
  readonly bounds: Box;
  readonly width?: number;
}) => {
  const fits = Math.min(width, bounds.right - bounds.left - CARD_GAP * 2);
  const left = Math.max(
    bounds.left + CARD_GAP,
    Math.min(anchor.right - fits, bounds.right - CARD_GAP - fits),
  );
  const top = anchor.bottom + POPOVER_OFFSET;
  const middle = (anchor.left + anchor.right) / 2;
  return {
    left,
    top,
    width: fits,
    maxHeight: Math.max(0, bounds.bottom - top - CARD_GAP),
    caret: Math.max(CARD_GAP, Math.min(middle - left, fits - CARD_GAP)),
  };
};
