// What an act says (the Git act's words: what it did, what refused it), in
// its own place in the thread's details card, or in Changes while that
// covers the page on a compact page (`act-link.ts`).
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { useActLink } from "./act-link.ts";

export function Said({ children }: { children: ReactNode }) {
  const over = useActLink("slot");
  return over === null ? children : createPortal(children, over);
}
