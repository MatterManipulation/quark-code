// What the place in the window says to the frame around it, which stays while
// places change (`Layout.tsx`): the panel beside it, the thread it read for
// itself, and how that thread's page deletes it. One for a window.
import type { IconName } from "@matter/ui";
import {
  type ContextType,
  createContext,
  type ReactNode,
  useContext,
  useSyncExternalStore,
} from "react";
import type { Thread } from "../src/stored/threads.ts";
import type { DeletedHere } from "./thread/deleted-here.ts";

interface Said {
  /** What is beside the place: a thread's Changes, Files and the rest, or the
   * pull requests opened from their list. */
  readonly panel: ReactNode;
  readonly label: string;
  /** The glyph a phone's head has for the panel; none is Matter's own. */
  readonly icon: IconName | undefined;
  /** How wide the panel starts. */
  readonly width: number;
  /** The thread shown, as its page read it. */
  readonly thread: Thread | undefined;
  readonly deleting: ContextType<typeof DeletedHere>;
}

export const NOTHING_SAID: Said = {
  panel: null,
  label: "",
  icon: undefined,
  width: 0,
  thread: undefined,
  deleting: null,
};

export const makeFrameLink = () => {
  let said = NOTHING_SAID;
  const hearing = new Set<() => void>();
  return {
    get: () => said,
    say: (patch: Partial<Said>) => {
      said = { ...said, ...patch };
      for (const hear of hearing) hear();
    },
    subscribe: (hear: () => void) => {
      hearing.add(hear);
      return () => hearing.delete(hear);
    },
  };
};

export const FrameLink = createContext(makeFrameLink());

/** One thing of what the place says: what `read` makes of it, by value. */
export const useFrameLink = <T>(read: (said: Said) => T): T => {
  const link = useContext(FrameLink);
  return useSyncExternalStore(link.subscribe, () => read(link.get()));
};
