// A choice of the start page's with a list of its own (a search, ticks, a
// heading over it): Matter's popover under its button, and in the hand
// Matter's sheet.
import { useInHand, usePopoverMenu } from "@matter/ui";
import { type ReactNode, useState } from "react";
import { HandSheet } from "../HandSheet.tsx";

/** `usePopoverMenu`, or in the hand the sheet's own open and closed. */
export function useChoice(disabled = false) {
  const hand = useInHand();
  const popover = usePopoverMenu(disabled);
  const [open, setOpen] = useState(false);
  return hand
    ? { ...popover, hand, open: open && !disabled, setOpen, close: () => setOpen(false) }
    : { ...popover, hand };
}

export function Choice({
  hand,
  title,
  className,
  close,
  children,
}: {
  hand: boolean;
  /** What is chosen: the sheet's heading. */
  title: string;
  className: string;
  close: () => void;
  children: ReactNode;
}) {
  if (!hand) return <div className={`matter-menu ${className}`}>{children}</div>;
  return (
    <HandSheet title={title} close={close}>
      {children}
    </HandSheet>
  );
}
