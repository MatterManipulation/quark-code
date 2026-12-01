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
  for (let keep = head.length - 1; keep >= 1; keep--) {
    const cut = `${head.slice(0, keep).replace(/\.$/, "")}…${tail}`;
    if ((measure(cut) ?? 0) <= room) return cut;
  }
  // Past a letter of the head, the end is what tells it apart: the head
  // goes, then the end's start.
  for (let drop = 0; drop < tail.length; drop++) {
    const cut = `…${tail.slice(drop)}`;
    if ((measure(cut) ?? 0) <= room) return cut;
  }
  return "…";
};

/** One canvas measures every cut. */
let canvas: HTMLCanvasElement | undefined;
const drawnWidth = (font: string, text: string): number | null => {
  canvas ??= document.createElement("canvas");
  const context = canvas.getContext?.("2d") ?? null;
  if (context === null) return null;
  context.font = font;
  return context.measureText(text).width;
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
  const [shown, setShown] = useState(text);
  useLayoutEffect(() => {
    const element = span.current;
    if (element === null) return;
    const fit = () => {
      const font = getComputedStyle(element).font;
      setShown(middleCut(text, room ?? roomOf(element), (each) => drawnWidth(font, each)));
    };
    fit();
    // A font still loading measures as its fallback: fit again once it is in.
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) fit();
    });
    const parent = element.parentElement;
    if (room !== undefined || parent === null || typeof ResizeObserver === "undefined")
      return () => {
        live = false;
      };
    const watch = new ResizeObserver(fit);
    watch.observe(parent);
    return () => {
      live = false;
      watch.disconnect();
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
