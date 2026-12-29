// What a row of the thread's details card calls to have the card on screen
// before its own act (a shortcut that opens Open in's menu): the card's
// holder opens it, docked or folded, as the Thread details button does.
import { createContext, useContext } from "react";

export const DetailsReveal = createContext<() => void>(() => {});

export const useDetailsReveal = () => useContext(DetailsReveal);

/** Puts the card away while it is a sheet over the page, and so over Changes
 * there; null while it isn't. */
export const DetailsOver = createContext<(() => void) | null>(null);
