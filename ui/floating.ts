// What floats over Code's window, as Matter's hover cards and menus do: in
// the top layer (`popover`), placed by its anchor and kept inside the window,
// so no scrolling or clipped part of the page cuts it. It stays where it is
// in the page, so Code's styles reach it and pointer and focus events reach
// its anchor as before. The thread list's card does the same (`HoverCard`).
import {
  type FocusEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/** Room between a card and its anchor, and between a card and the window's edge. */
const GAP = 6;
const EDGE = 8;

/** Shows `card` in the top layer while `open`, at its anchor's `side`
 * (the other where there is no room) and its `align` edge, inside the
 * window, and again as the page scrolls or the window resizes. */
export function useFloat(
  card: RefObject<HTMLElement | null>,
  anchor: RefObject<HTMLElement | null>,
  open: boolean,
  { side = "below", align = "start" }: { side?: "below" | "above"; align?: "start" | "end" } = {},
) {
  useLayoutEffect(() => {
    const box = card.current;
    const at = anchor.current;
    if (!open || box === null || at === null) return;
    if (box.isConnected && !box.matches(":popover-open")) box.showPopover?.();
    const place = () => {
      const from = at.getBoundingClientRect();
      const size = box.getBoundingClientRect();
      const width = document.documentElement.clientWidth || window.innerWidth;
      const height = document.documentElement.clientHeight || window.innerHeight;
      const below = from.bottom + GAP;
      const above = from.top - GAP - size.height;
      const fitsBelow = below + size.height <= height - EDGE;
      const fitsAbove = above >= EDGE;
      const top =
        side === "below"
          ? fitsBelow || !fitsAbove
            ? below
            : above
          : fitsAbove || !fitsBelow
            ? above
            : below;
      const left = align === "start" ? from.left : from.right - size.width;
      box.style.left = `${Math.max(EDGE, Math.min(left, width - size.width - EDGE))}px`;
      box.style.top = `${Math.max(EDGE, Math.min(top, height - size.height - EDGE))}px`;
    };
    place();
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
      if (box.isConnected && box.matches(":popover-open")) box.hidePopover?.();
    };
  }, [card, anchor, open, side, align]);
}

/** Open while the pointer rests on the anchor or its card (`openMs` after it
 * comes, `closeMs` after it goes, so it can cross to the card), or while the
 * focus is in either: T3's hover popover. Spread `props` on the anchor; the
 * card is drawn inside it. */
export function useHoverOpen({
  openMs = 0,
  closeMs = 120,
}: {
  openMs?: number;
  closeMs?: number;
} = {}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const props = {
    onPointerEnter: (event: { pointerType: string }) => {
      if (event.pointerType === "touch") return;
      clearTimeout(timer.current);
      if (openMs === 0) setHovered(true);
      else timer.current = setTimeout(() => setHovered(true), openMs);
    },
    onPointerLeave: () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setHovered(false), closeMs);
    },
    onFocus: () => setFocused(true),
    onBlur: (event: FocusEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
    },
  };
  return { open: hovered || focused, props };
}
