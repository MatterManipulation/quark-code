// What Code shows in Matter's sheet in the hand where the desk has a card, a
// popover or a page of its own: a heading, then what is in it.
import { ModalBackdrop, ModalPanel } from "@matter/ui";
import { type ReactNode, useId } from "react";

export function HandSheet({
  title,
  close,
  held = false,
  children,
}: {
  title: string;
  close: () => void;
  /** Something in it is under way: it stays open. */
  held?: boolean;
  children: ReactNode;
}) {
  const heading = useId();
  return (
    <ModalBackdrop onClose={close} label={`Close ${title}`} dismissible={!held}>
      <ModalPanel width="medium" aria-labelledby={heading} className="code-hand-sheet">
        <h2 id={heading}>{title}</h2>
        {children}
      </ModalPanel>
    </ModalBackdrop>
  );
}
