// A thread opened from Needs you takes the person to what it waits on:
// the question's first answer, or the approval's Allow, as Matter's
// conversation draws them at its box; else the box itself.
import { type RefObject, useEffect } from "react";

/** The thread whose waiting card takes the focus as its page opens. */
let wanted: string | null = null;

/** Asks the next page of `threadId` to focus what its agent waits on. */
export const focusWaitingOnOpen = (threadId: string) => {
  wanted = threadId;
};

/** What the person answers with, in Matter's waiting card: a question's
 * first choice or an approval's Allow; once the card is long in coming, the
 * box. */
const targetIn = (root: HTMLElement, late: boolean): HTMLElement | null =>
  root.querySelector<HTMLElement>(
    ".conversation-pending .question-row, .conversation-pending .matter-button[data-variant='primary']",
  ) ?? (late ? root.querySelector<HTMLElement>(".conversation-dock textarea") : null);

/** Focuses the waiting card once Matter has drawn it, where this page was
 * asked to, and keeps it there while the card settles, for three seconds at
 * most; a focus the person moves elsewhere is left alone. */
export function useFocusWaiting(threadId: string, root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (wanted !== threadId) return;
    wanted = null;
    let tries = 0;
    let given: HTMLElement | null = null;
    const timer = setInterval(() => {
      const active = document.activeElement;
      // The person moved on: their focus stays where they put it.
      if (given !== null && active !== given && active !== null && active !== document.body)
        return clearInterval(timer);
      // Matter may draw its card again as it settles: the focus follows it.
      if (given === null || !given.isConnected || active !== given) {
        const target = root.current === null ? null : targetIn(root.current, tries >= 30);
        if (target !== null) {
          target.focus();
          given = target;
        }
      }
      if (++tries >= 60) clearInterval(timer);
    }, 50);
    return () => clearInterval(timer);
  }, [threadId, root]);
}
