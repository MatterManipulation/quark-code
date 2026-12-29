// A thread's place belongs to its window. Navigating the same view changes
// these values without remounting the thread or losing its conversation.
import { createContext, useContext } from "react";
import type { ThreadParams } from "./location-shape.ts";
export type LocationChange = (change: Partial<Omit<ThreadParams, "id">>) => void;

export const ThreadLocation = createContext<{
  readonly params: Partial<ThreadParams>;
  readonly change?: LocationChange;
}>({ params: {} });
export const useThreadLocation = () => useContext(ThreadLocation);

/** One value of the thread's place, and its change: none to change outside a thread's page. */
export function useThreadParam<K extends keyof Omit<ThreadParams, "id">>(
  key: K,
  initial: ThreadParams[K],
) {
  const { params, change } = useThreadLocation();
  return [params[key] ?? initial, (value: ThreadParams[K]) => change?.({ [key]: value })] as const;
}
