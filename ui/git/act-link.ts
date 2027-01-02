// A thread's Git act on a compact page, where Changes covers the page: it
// draws the act in its dock, shows what the act says, and says which
// repository is in view, which is the one the Git act acts on. One for a page.
import type { WindowLead } from "@matter/ui";
import { createContext, useContext, useSyncExternalStore } from "react";
import type { MembershipId } from "../../src/stored/ids.ts";

interface Said {
  /** The act as it stands, none where there is none. */
  readonly lead: WindowLead | null;
  /** Where Changes shows what the acts say; none while it isn't in front. */
  readonly slot: HTMLElement | null;
  /** The repository in view there, of several. */
  readonly inView: MembershipId | null;
  /** How many files the whole thread changed, once Changes has listed them. */
  readonly files: number | null;
}

export const makeActLink = () => {
  let said: Said = { lead: null, slot: null, inView: null, files: null };
  const hearing = new Set<() => void>();
  return {
    get: () => said,
    say: (patch: Partial<Said>) => {
      let changed = false;
      for (const key of Object.keys(patch) as (keyof Said)[]) {
        if (!Object.is(said[key], patch[key])) {
          changed = true;
          break;
        }
      }
      if (!changed) return;
      said = { ...said, ...patch };
      for (const hear of hearing) hear();
    },
    subscribe: (hear: () => void) => {
      hearing.add(hear);
      return () => hearing.delete(hear);
    },
  };
};

/** The act for the hand, which shows it only while there is something to do. */
export const actNow = (lead: WindowLead | null): WindowLead | undefined =>
  lead === null || (!lead.busy && lead.disabled !== false) ? undefined : lead;

export const ActLink = createContext(makeActLink());

export const useActLink = <K extends keyof Said>(key: K): Said[K] => {
  const link = useContext(ActLink);
  return useSyncExternalStore(link.subscribe, () => link.get()[key]);
};
