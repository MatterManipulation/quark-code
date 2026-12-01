// A thread's place belongs to its window. Navigating the same view changes
// these values without remounting the thread or losing its conversation.
import { createContext, useContext, useState } from "react";
import type { ThreadParams } from "./location-shape.ts";
export type LocationChange = (change: Partial<Omit<ThreadParams, "id">>) => void;

export const ThreadLocation = createContext<{
  readonly params: Partial<ThreadParams>;
  readonly change?: LocationChange;
}>({ params: {} });
export const useThreadLocation = () => useContext(ThreadLocation);

/** A place's value; isolated panel tests keep the same local controls. */
export function useThreadParam<K extends keyof Omit<ThreadParams, "id">>(
  key: K,
  initial: ThreadParams[K],
) {
  const { params, change } = useThreadLocation();
  const [local, setLocal] = useState(initial);
  return [
    params[key] ?? (change === undefined ? local : initial),
    (value: ThreadParams[K]) => {
      if (change === undefined) setLocal(value);
      else change({ [key]: value });
    },
  ] as const;
}
