// On a phone, the acts of the thread's pull request in front, which the
// thread's title menu shows after its own (`ThreadDetails.tsx`). This
// window's, while the pull request's tab shows them.
import type { MenuGroups } from "@matter/ui";
import { useSyncExternalStore } from "react";

let threadActs: MenuGroups = [];
const heard = new Set<() => void>();
export const setThreadActs = (groups: MenuGroups) => {
  threadActs = groups;
  for (const listener of heard) listener();
};
export const useThreadPrActs = () =>
  useSyncExternalStore(
    (listener) => {
      heard.add(listener);
      return () => heard.delete(listener);
    },
    () => threadActs,
  );
