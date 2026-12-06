// Where the thread's details card is, as T3 Code places its thread details
// card (apps/web/src/components/chat/threadDetailsCardLayout.ts and
// chatCanvasLayout.ts, MIT, © T3 Tools Inc.): docked at the conversation's
// top right while the conversation keeps at least 640 px beside it and its
// clearance, else folded behind the title row's button, floating in the
// window's middle when opened (Alex, 2026-12-06: T3 hangs it under the
// button; in a narrow window that left it at the top right corner). Pure,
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

/** The folded card floating in the middle of `bounds` (the window), under
 * its title row (`top`, the row's foot): as wide as the card, or the window
 * less its gaps, and as tall as its words (`height`) or the room it has, past
 * which it scrolls. Placed again as the window or the card changes size, it
 * stays in the middle. */
export const centredPlace = ({
  bounds,
  top = bounds.top,
  width = CARD_WIDTH,
  height,
}: {
  readonly bounds: Box;
  readonly top?: number;
  readonly width?: number;
  readonly height: number;
}) => {
  const fits = Math.max(0, Math.min(width, bounds.right - bounds.left - CARD_GAP * 2));
  const maxHeight = Math.max(0, bounds.bottom - top - CARD_GAP * 2);
  return {
    left: bounds.left + (bounds.right - bounds.left - fits) / 2,
    top: top + CARD_GAP + (maxHeight - Math.min(height, maxHeight)) / 2,
    width: fits,
    maxHeight,
  };
};
