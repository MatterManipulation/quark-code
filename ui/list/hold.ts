// A finger held on a thing opens its menu, as a right click does: by the
// context menu event the browser sends for it (Android's), else by the same
// event sent here (an iPhone's sends none).
import { type PointerEvent, useEffect, useRef } from "react";

/** A little over a browser's own, which so comes first. */
const HOLD_MS = 600;
/** A finger that moves this far scrolls or drags. */
const HOLD_SLOP = 10;

export function useHold() {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const from = useRef({ x: 0, y: 0 });
  const stop = () => clearTimeout(timer.current);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    /** The press is over, or its menu open. */
    stop,
    start: (event: PointerEvent<HTMLElement>) => {
      stop();
      if (event.pointerType !== "touch" || !event.isPrimary) return;
      const { currentTarget: thing, clientX, clientY } = event;
      from.current = { x: clientX, y: clientY };
      timer.current = setTimeout(() => {
        const at = { bubbles: true, cancelable: true, clientX, clientY };
        thing.dispatchEvent(new MouseEvent("contextmenu", at));
      }, HOLD_MS);
    },
    move: (event: PointerEvent<HTMLElement>) => {
      const { x, y } = from.current;
      if (Math.hypot(event.clientX - x, event.clientY - y) > HOLD_SLOP) stop();
    },
  };
}
