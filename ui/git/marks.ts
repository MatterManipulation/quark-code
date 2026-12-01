// Each repository's state mark as the header's switcher draws it, handed to
// the Changes overview beside it in the same window, so both mark a
// repository alike from one reading. Kept in this window only, while the
// header is drawn; nothing is stored.
import { useSyncExternalStore } from "react";
import type { ThreadId } from "../../src/stored/ids.ts";
import type { Mark } from "./switcher.ts";

type Marks = Readonly<Record<string, Mark>>;

const NONE: Marks = {};
const marks = new Map<ThreadId, Marks>();
const hearing = new Set<() => void>();
const subscribe = (hear: () => void) => {
  hearing.add(hear);
  return () => hearing.delete(hear);
};

/** The header says each repository's mark now; none once it is gone. */
export const tellMarks = (thread: ThreadId, now: Marks | undefined) => {
  const before = marks.get(thread);
  if (now === undefined) marks.delete(thread);
  else if (before !== undefined && JSON.stringify(before) === JSON.stringify(now)) return;
  else marks.set(thread, now);
  for (const hear of hearing) hear();
};

export const useMarks = (thread: ThreadId): Marks =>
  useSyncExternalStore(subscribe, () => marks.get(thread) ?? NONE);
