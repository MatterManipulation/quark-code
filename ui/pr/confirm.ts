// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/useInlineActionConfirm.ts
//
// An act the person confirms in place: the first click arms it ("Confirm
// merge?"), the second on the same control does it. A press elsewhere,
// Escape, the window losing focus, the control losing it, three seconds, or
// another pull request let it go.
import { type MouseEvent, useState } from "react";

/** How long an armed act waits for its second click. */
export const ARMED_MS = 3000;

interface Armed {
  readonly scopeKey: string;
  readonly action: string;
  readonly element: HTMLElement;
  readonly confirm: () => void;
  // Stable per arming, so React attaches it once. Detaching it (disarm, scope change, or the
  // armed element unmounting) removes the listeners and disarms.
  readonly ref: (node: HTMLElement | null) => (() => void) | undefined;
}

export function useInlineConfirm(scopeKey: string) {
  const [armed, setArmed] = useState<Armed | null>(null);
  if (armed !== null && armed.scopeKey !== scopeKey) setArmed(null);
  const active = armed?.scopeKey === scopeKey ? armed : null;

  const arm = (action: string, element: HTMLElement, confirm: () => void) => {
    const entry: Armed = {
      scopeKey,
      action,
      element,
      confirm,
      ref: (node) => {
        if (node === null) return undefined;
        const controller = new AbortController();
        const { signal } = controller;
        const release = () => setArmed((current) => (current === entry ? null : current));
        document.addEventListener(
          "pointerdown",
          (event) => {
            if (event.target instanceof Node && !node.contains(event.target)) release();
          },
          { capture: true, signal },
        );
        window.addEventListener(
          "keydown",
          (event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            release();
          },
          { capture: true, signal },
        );
        window.addEventListener("blur", release, { signal });
        const timeout = window.setTimeout(release, ARMED_MS);
        return () => {
          controller.abort();
          window.clearTimeout(timeout);
          release();
        };
      },
    };
    setArmed(entry);
  };

  return {
    isArmed: (action: string) => active?.action === action,
    props: (action: string, onConfirm: () => void) => ({
      ref: active?.action === action ? active.ref : undefined,
      onClick: (event: MouseEvent<HTMLElement>) => {
        if (active?.action === action && active.element === event.currentTarget) {
          setArmed(null);
          active.confirm();
        } else {
          arm(action, event.currentTarget, onConfirm);
        }
      },
      onBlur: () => setArmed(null),
    }),
  };
}
