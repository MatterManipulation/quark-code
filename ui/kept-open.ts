// Whether a part of the window is open, as the person left it: kept in the
// window's storage under a key of its own.
import { useCallback, useState } from "react";

/** The window's storage, where a page has one: a choice not kept is only
 * this page's. */
const storage = (): Storage | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

export function useKeptOpen(key: string, byDefault: boolean) {
  const [open, setOpen] = useState(() => (storage()?.getItem(key) ?? String(byDefault)) === "true");
  const keep = useCallback(
    (next: boolean) => {
      try {
        storage()?.setItem(key, String(next));
      } catch {
        // Storage full or refused: the choice holds for this page alone.
      }
      setOpen(next);
    },
    [key],
  );
  return [open, keep] as const;
}
