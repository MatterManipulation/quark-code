// The page owns its current thread's Delete call: both the row and the
// sidebar can disappear before Matter returns the successful answer. A
// Delete over several computers is the list's, which tells the page its
// thread went only once every computer has answered (`gone`).
import { createContext } from "react";
import type { ThreadId } from "../../src/stored/ids.ts";

export const DeletedHere = createContext<{
  readonly busy: boolean;
  /** Deletes the page's thread, with `also` on the same card. */
  readonly run: (also?: readonly ThreadId[]) => void;
  /** The page's thread went with a Delete the list made: the page moves on. */
  readonly gone: () => void;
} | null>(null);
