// A thread in the hand has no strip of tabs and no buttons over it: what the
// panel beside it holds, its Git act and what is done to the thread itself are
// rows of a page's "…". The thread's page has them all; the page over it has
// its tab's own acts, then the other tabs.
import { useCall, useLive } from "@matter/sdk/window";
import {
  type IconName,
  type MenuAction,
  type MenuGroups,
  ProblemNotice,
  useSidebar,
  WindowActions,
} from "@matter/ui";
import { createContext, useContext, useState } from "react";
import { threadListService } from "../../src/list/service.ts";
import { canSnooze, statusOf } from "../../src/list/status.ts";
import { type Held, heldTitle } from "../../src/stored/holds.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { isWorking, offsOf, VERBS } from "../acts/place.ts";
import { usePlaceCalls } from "../acts/use-place-calls.ts";
import { actNow, useActLink } from "../git/act-link.ts";
import { RenameDialog } from "../list/RenameDialog.tsx";
import { placeEntries } from "../list/row-actions.tsx";
import { SnoozeDialog } from "../list/SnoozeDialog.tsx";
import { usePullRequests } from "../pr/PrPanel.tsx";
import { DeletedHere } from "./deleted-here.ts";
import { fixedTabs, heldTab, type PanelTab, prTabLabel } from "./panel-tabs.ts";
import type { useTerminalToggle } from "./TerminalDrawer.tsx";

/** The panel's tabs as a menu's rows, but the one in front. */
export const tabRows = (
  thread: Thread,
  held: Held,
  prs: readonly number[],
  front: PanelTab | null,
  open: (tab: PanelTab) => void,
) =>
  [
    ...fixedTabs(thread, prs.length).map((tab) => ({
      tab,
      label: tab === "pr" ? prTabLabel(prs) : tab === "files" ? "Files" : "Changes",
      icon:
        tab === "pr"
          ? ("share" as const)
          : tab === "changes"
            ? ("fileDiff" as const)
            : ("folder" as const),
    })),
    ...held.items.map((item) => ({
      tab: heldTab(item),
      label: heldTitle(item),
      icon: "gluon" as const,
    })),
  ]
    .filter(({ tab }) => tab !== front)
    .map(({ tab, label, icon }) => ({ id: tab, label, icon, onSelect: () => open(tab) }));

/** A row of the panel's "…": an act by its name and sign. */
interface PanelRow {
  readonly id?: string;
  readonly label: string;
  readonly icon: IconName;
  readonly onSelect: () => void;
}

/** The rows of the panel's "…" that every tab ends with. */
export const PanelRows = createContext<readonly (readonly PanelRow[])[]>([]);

/** They in words alone, after a tab's choices, which have ticks for signs. */
export const usePlainRows = (): readonly (readonly MenuAction[])[] =>
  useContext(PanelRows).map((group) => group.map(({ icon: _, ...row }) => row));

export function ThreadMenu({
  thread,
  held,
  open,
  details,
  terminal,
}: {
  thread: Thread;
  held: Held;
  /** Brings a tab of the panel in front. */
  open: (tab: PanelTab) => void;
  /** Shows the thread's details. */
  details: () => void;
  terminal: ReturnType<typeof useTerminalToggle>;
}) {
  const { showEndPanel, showList } = useSidebar();
  const lead = actNow(useActLink("lead"));
  const prs = usePullRequests(thread).map(({ kept }) => kept.ref.number);
  const agent = useLive(threadsService.agents, (all) => all[thread.agentKey]);
  const turn = useLive(threadListService.turns, (all) => all[thread.agentKey]);
  const deleting = useContext(DeletedHere);
  const rename = useCall(threadListService.rename);
  // Put away, it leaves the person at the list.
  const { callsOf, problem } = usePlaceCalls({ forward: () => showList });
  const [asking, setAsking] = useState<"name" | "snooze" | null>(null);
  const acts = callsOf(thread);
  const offs = offsOf({
    working: isWorking(agent),
    snoozable: canSnooze(statusOf(thread, agent, turn)),
  });
  const more: MenuGroups = [
    [
      // The first tab is the head's own glyph, which Matter lists too.
      ...tabRows(thread, held, prs, fixedTabs(thread)[0] ?? null, (tab) => {
        open(tab);
        showEndPanel();
      }),
      ...(terminal.offered
        ? [
            {
              label: "Terminal",
              icon: "execute" as const,
              pressed: terminal.open,
              disabled: terminal.off,
              onSelect: terminal.toggle,
            },
          ]
        : []),
      { label: "Details", icon: "squareMenu", onSelect: details },
    ],
    [
      { label: "Rename", icon: "pencil", onSelect: () => setAsking("name") },
      ...placeEntries({
        thread,
        offs,
        now: Date.now(),
        acts: { ...acts, snoozeCustom: () => setAsking("snooze") },
        hand: true,
      }),
    ],
    [
      {
        label: `${VERBS.delete.verb}…`,
        icon: VERBS.delete.icon,
        danger: true,
        disabled: offs.delete ?? deleting?.busy,
        onSelect: () => deleting?.run(),
      },
    ],
  ];
  return (
    <>
      <WindowActions more={more} {...(lead === undefined ? {} : { lead })} />
      <ProblemNotice problem={problem ?? rename.problem} />
      {asking === "name" && (
        <RenameDialog
          title={thread.title}
          onClose={() => setAsking(null)}
          onRename={(title) => void rename.run({ threadId: thread.id, title })}
        />
      )}
      {asking === "snooze" && (
        <SnoozeDialog what={thread.title} onClose={() => setAsking(null)} onSnooze={acts.snooze} />
      )}
    </>
  );
}
