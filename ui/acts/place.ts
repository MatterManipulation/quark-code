// Adapted from T3 Code (MIT, © T3 Tools Inc.): components/threadActionMenu.logic.ts
// A thread's acts on where it is: which it offers, why one waits, and its
// verb and sign. The row's menu and quick controls, the menu of several
// picked threads and the shortcuts each ask these.
import type { IconName, MenuGroups } from "@matter/ui";
import type { Thread } from "../../src/stored/threads.ts";
import type { AgentLive } from "../../src/threads/service.ts";
import { snoozeChoices } from "../list/thread-list-state.ts";

/** Its agent's turn runs: it can't be settled or deleted meanwhile. */
export const isWorking = (agent: AgentLive | undefined): boolean =>
  agent?._tag === "open" && agent.running;

/** There is a folder for it, which opens and has a terminal. */
export const hasPlace = ({ repositories }: Pick<Thread, "repositories">): boolean =>
  repositories.length === 0 || repositories.some(({ worktree }) => worktree._tag === "present");

/** What a thread offers where it is. */
export const offersOf = ({ place }: Pick<Thread, "place">) =>
  place._tag === "settled"
    ? ({ pin: null, settle: "unsettle", snooze: null } as const)
    : ({
        pin: place._tag === "pinned" ? "unpin" : "pin",
        settle: "settle",
        snooze: place._tag === "snoozed" ? "wake" : "snooze",
      } as const);

const WORKING = "Its agent is working: stop it first";
const WAITS_ON_YOU = "Its agent waits on you: answer it first";

/** Why each act that waits does: Settle and Delete while its agent works,
 * Snooze while it waits on the person (T3's `canSnooze`). */
export const offsOf = ({
  working,
  snoozable,
}: {
  readonly working: boolean;
  readonly snoozable: boolean;
}): { readonly settle?: string; readonly delete?: string; readonly snooze?: string } => ({
  ...(working ? { settle: WORKING, delete: WORKING } : {}),
  ...(snoozable ? {} : { snooze: WAITS_ON_YOU }),
});

/** Each act's verb and sign, for one thread or several. */
export const VERBS = {
  pin: { verb: "Pin", icon: "pin" },
  unpin: { verb: "Unpin", icon: "unpin" },
  settle: { verb: "Settle", icon: "check" },
  unsettle: { verb: "Un-settle", icon: "undo" },
  snooze: { verb: "Snooze", icon: "clock" },
  wake: { verb: "Wake", icon: "clock" },
  delete: { verb: "Delete", icon: "delete" },
} as const satisfies Record<string, { verb: string; icon: IconName }>;

/** Snooze's choices, as every menu of them lists them. */
export const snoozeGroups = (
  now: number,
  acts: { readonly snooze: (until: number) => void; readonly snoozeCustom: () => void },
): MenuGroups => [
  snoozeChoices(now).map(({ label }, index) => ({
    label,
    // The time is taken as it is chosen, not as the menu was drawn.
    onSelect: () => {
      const until = snoozeChoices(Date.now())[index]?.until;
      if (until !== undefined) acts.snooze(until);
    },
  })),
  [{ label: "Custom…", onSelect: acts.snoozeCustom }],
];
