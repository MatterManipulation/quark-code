// What an act says (the Git act's words: what it did, what refused it), in
// its own place in the thread's details card, or in Changes while that
// covers the page on a compact page (`act-link.ts`) and the card isn't over it.
import { type ReactNode, useContext } from "react";
import { createPortal } from "react-dom";
import { DetailsOver } from "../details/reveal.ts";
import { useActLink } from "./act-link.ts";

export function Said({ children }: { children: ReactNode }) {
  const over = useActLink("slot");
  const sheet = useContext(DetailsOver);
  return over === null || sheet !== null ? children : createPortal(children, over);
}
