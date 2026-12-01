// A thread's acts on a compact page: its header's are rows of the window's
// sheet, said together with the one Git act (`GitButton.tsx`), and Changes
// covers the header: it draws the Git act in its dock, shows what the acts
// say, and says which repository is in view, which is the one the Git act
// acts on. One for a page.
import type { IconName, MenuEntry, WindowLead } from "@matter/ui";
import { createContext, useContext, useLayoutEffect, useSyncExternalStore } from "react";
import type { MembershipId } from "../../src/stored/ids.ts";

export type SheetRow = MenuEntry<{ readonly icon: IconName }>;
const NONE: readonly SheetRow[] = [];

interface Said {
  /** The act as it stands, none where there is none. */
  readonly lead: WindowLead | null;
  /** The sheet's rows beside it, each said by what they are of. */
  readonly scripts: readonly SheetRow[];
  readonly openIn: readonly SheetRow[];
  /** Where Changes shows what the acts say; none while it isn't in front. */
  readonly slot: HTMLElement | null;
  /** The repository in view there, of several. */
  readonly inView: MembershipId | null;
}

export const makeActLink = () => {
  let said: Said = { lead: null, scripts: NONE, openIn: NONE, slot: null, inView: null };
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

export const ActLink = createContext(makeActLink());

export const useActLink = <K extends keyof Said>(key: K): Said[K] => {
  const link = useContext(ActLink);
  return useSyncExternalStore(link.subscribe, () => link.get()[key]);
};

/** Says what `of` has in the sheet now, as long as its view is drawn. */
export function useSheetRows(of: "scripts" | "openIn", rows: readonly SheetRow[] = NONE) {
  const link = useContext(ActLink);
  useLayoutEffect(() => {
    if (link.get()[of] !== rows) link.say({ [of]: rows });
  });
  useLayoutEffect(() => () => link.say({ [of]: NONE }), [link, of]);
}
