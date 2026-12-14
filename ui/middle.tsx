// A repository's name or a branch cut in its middle, so the end where names
// differ stays: the thread list's rule (stage 3's `ui/list/marks.tsx` and
// `sidebar-logic.ts`, whose `MiddleTruncate` and `middleCut` these are), here
// for the header's switcher too. One place for the rule once they meet.
import { useLayoutEffect, useRef, useState } from "react";

/** Where a name or branch differs from its siblings, kept whole by a middle
 * truncation: the longest end of at most `TAIL_MOST` characters that starts
 * just after a `.`, `-`, `_` or `/`; with none, its last few characters. */
const TAIL_MOST = 14;

/** A name's or branch's two parts for a middle truncation: the head gives
 * way first, the tail (where they differ) stays. */
export const middleParts = (text: string): readonly [string, string] => {
  for (let at = Math.max(1, text.length - TAIL_MOST); at < text.length; at++)
    if (".-_/".includes(text.charAt(at - 1))) return [text.slice(0, at), text.slice(at)];
  const tail = Math.min(12, Math.floor(text.length / 2));
  return [text.slice(0, text.length - tail), text.slice(text.length - tail)];
};

/** `text` cut in its middle to fit `room` pixels, as `measure` says it
 * draws: the head shortened behind an ellipsis down to its first letter,
 * then the head gone and the tail cut from its start. A dot beside the
 * ellipsis would read as a fourth, so the head drops it. Whole where it
 * fits or nothing can measure it. */
export const middleCut = (
  text: string,
  room: number,
  measure: (text: string) => number | null,
): string => {
  const whole = measure(text);
  if (whole === null || whole <= room) return text;
  const [head, tail] = middleParts(text);
  // Binary search the longest fitting head prefix (width is monotonically
  // non-decreasing with `keep`, including trailing-dot stripping).
  let lo = 1;
  let hi = head.length - 1;
  let bestHead: string | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cut = `${head.slice(0, mid).replace(/\.$/, "")}…${tail}`;
    if ((measure(cut) ?? 0) <= room) {
      bestHead = cut;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (bestHead !== null) return bestHead;
  // Past a letter of the head, the end is what tells it apart: binary search
  // the smallest `drop` from the tail's start that fits.
  lo = 0;
  hi = tail.length - 1;
  let bestTail: string | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cut = `…${tail.slice(mid)}`;
    if ((measure(cut) ?? 0) <= room) {
      bestTail = cut;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return bestTail ?? "…";
};

/** One canvas and cached 2D context measure every cut. */
let canvas: HTMLCanvasElement | undefined;
let canvasContext: CanvasRenderingContext2D | null | undefined;
let lastCanvasFont = "";
const drawnWidth = (font: string, text: string): number | null => {
  if (canvasContext === undefined) {
    canvas ??= document.createElement("canvas");
    canvasContext = canvas.getContext?.("2d") ?? null;
  }
  if (canvasContext === null) return null;
  if (lastCanvasFont !== font) {
    canvasContext.font = font;
    lastCanvasFont = font;
  }
  return canvasContext.measureText(text).width;
};

/** Single shared ResizeObserver per constructor (so tests that stub
 * globalThis.ResizeObserver get their own pool without leaking). */
interface SharedResizePool {
  readonly observer: ResizeObserver;
  readonly listeners: Map<Element, Set<() => void>>;
}
const resizePools = new WeakMap<typeof ResizeObserver, SharedResizePool>();

const observeParentResize = (parent: Element, onResize: () => void): (() => void) => {
  const Ctor = ResizeObserver;
  let pool = resizePools.get(Ctor);
  if (pool === undefined) {
    const listeners = new Map<Element, Set<() => void>>();
    const observer = new Ctor((entries) => {
      if (!Array.isArray(entries) || entries.length === 0) {
        for (const callbacks of listeners.values()) for (const cb of callbacks) cb();
        return;
      }
      let matched = false;
      for (const entry of entries) {
        const target = entry?.target;
        if (target === undefined) continue;
        matched = true;
        const callbacks = listeners.get(target);
        if (callbacks !== undefined) for (const cb of callbacks) cb();
      }
      if (!matched) {
        for (const callbacks of listeners.values()) for (const cb of callbacks) cb();
      }
    });
    pool = { observer, listeners };
    resizePools.set(Ctor, pool);
  }
  let callbacks = pool.listeners.get(parent);
  if (callbacks === undefined) {
    callbacks = new Set();
    pool.listeners.set(parent, callbacks);
    pool.observer.observe(parent);
  }
  callbacks.add(onResize);
  const currentPool = pool;
  return () => {
    const set = currentPool.listeners.get(parent);
    if (set === undefined) return;
    set.delete(onResize);
    if (set.size === 0) {
      currentPool.listeners.delete(parent);
      if (typeof currentPool.observer.unobserve === "function")
        currentPool.observer.unobserve(parent);
    }
  };
};

/** The room `element` has in its parent: the parent's width less its
 * other children and the gaps between them. The parent's width must not
 * follow its content (a flex basis of 0), or a cut would shrink it again. */
const roomOf = (element: HTMLElement): number => {
  const parent = element.parentElement;
  if (parent === null) return 0;
  const style = getComputedStyle(parent);
  const gap = Number.parseFloat(style.columnGap) || 0;
  const others = [...parent.children].filter((child) => child !== element);
  return (
    parent.clientWidth -
    (Number.parseFloat(style.paddingLeft) || 0) -
    (Number.parseFloat(style.paddingRight) || 0) -
    // A glyph is an SVG, which has no offsetWidth: its box says it.
    others.reduce((sum, child) => sum + child.getBoundingClientRect().width + gap, 0)
  );
};

/** A name or branch cut in its middle to the room it has, measured, so the
 * ellipsis sits right against both parts: where names differ, at the end,
 * stays. `room` fixes the width where the parent's follows its content (a
 * hover card), or where it may take a line its siblings give way on. Whole
 * on hover, as its title. */
export function MiddleTruncate({
  text,
  className,
  room,
}: {
  text: string;
  className?: string;
  room?: number;
}) {
  const span = useRef<HTMLSpanElement>(null);
  const lastFit = useRef<{ text: string; font: string; available: number } | null>(null);
  const [shown, setShown] = useState(text);
  useLayoutEffect(() => {
    const element = span.current;
    if (element === null) return;
    const fit = (force = false) => {
      const font = getComputedStyle(element).font;
      const available = room ?? roomOf(element);
      const prev = lastFit.current;
      if (
        !force &&
        prev !== null &&
        prev.text === text &&
        prev.font === font &&
        prev.available === available
      )
        return;
      lastFit.current = { text, font, available };
      setShown(middleCut(text, available, (each) => drawnWidth(font, each)));
    };
    fit();
    // A font still loading measures as its fallback: fit again once it is in.
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) fit(true);
    });
    const parent = element.parentElement;
    if (room !== undefined || parent === null || typeof ResizeObserver === "undefined")
      return () => {
        live = false;
      };
    const stop = observeParentResize(parent, () => fit(false));
    return () => {
      live = false;
      stop();
    };
  }, [text, room]);
  return (
    <span
      ref={span}
      className={className ? `code-middle ${className}` : "code-middle"}
      title={text}
    >
      {shown}
    </span>
  );
}
