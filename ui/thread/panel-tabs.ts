// The panel's tabs beside a thread, as logic tested without a window: its
// Changes (with a repository) and Files, then each item the thread holds,
// then the place that adds one. What an item is stays its owner's: a tab
// names it by its key (`heldKey`) and its title.
import { type GluonRef, gluonKey } from "@matter/sdk";
import { type Held, type HeldItem, heldKey, heldTitle, isVideo } from "../../src/stored/holds.ts";
import type { Thread } from "../../src/stored/threads.ts";

/** A tab: Changes, the pull requests, Files, the place to add, or a held item by its key. */
export type PanelTab = "changes" | "pr" | "files" | "add" | `held:${string}`;

export const heldTab = (item: HeldItem): PanelTab => `held:${heldKey(item)}`;

/** The tabs before the held items: Changes only for a thread with a
 * repository, and its pull requests beside it while it has any (`prs`). */
export const fixedTabs = (thread: Thread, prs = 0): readonly PanelTab[] =>
  thread.repositories.length === 0
    ? ["files"]
    : prs > 0
      ? ["changes", "pr", "files"]
      : ["changes", "files"];

/** Every tab, in the strip's order. */
export const tabsOf = (thread: Thread, held: Held, prs = 0): readonly PanelTab[] => [
  ...fixedTabs(thread, prs),
  ...held.items.map(heldTab),
  "add",
];

/** The tab shown: the one picked while the thread has it, else its first;
 * null when the one picked is an item the thread no longer holds, which the
 * panel says rather than show another in its place. */
export const tabShown = (
  thread: Thread,
  held: Held,
  picked: PanelTab | null,
  prs = 0,
): PanelTab | null => {
  const tabs = tabsOf(thread, held, prs);
  if (picked !== null && tabs.includes(picked)) return picked;
  if (picked?.startsWith("held:")) return null;
  return tabs[0] ?? "files";
};

/** The tab shown after `tab` is let go: the one before it, so the next to its left stays in view. */
export const afterLettingGo = (thread: Thread, held: Held, tab: PanelTab, prs = 0): PanelTab => {
  const tabs = tabsOf(thread, held, prs);
  const at = tabs.indexOf(tab);
  return tabs[at - 1] ?? tabs[0] ?? "files";
};

/** The held item a tab shows, if it shows one. */
export const heldOf = (held: Held, tab: PanelTab): HeldItem | undefined =>
  held.items.find((item) => heldTab(item) === tab);

const LABELS = { changes: "Changes", files: "Files", add: "Add beside the thread" } as const;

/** The pull requests' tab: "PR #12" for one, "Pull requests" for several. */
export const prTabLabel = (numbers: readonly number[]) =>
  numbers.length === 1 ? `PR #${numbers[0]}` : "Pull requests";

/** What the panel is called: its tab shown. */
export const panelLabel = (
  thread: Thread,
  held: Held,
  picked: PanelTab | null,
  prs: readonly number[] = [],
  /** What Changes is called where it says more than its name. */
  changes: string = LABELS.changes,
) => {
  const tab = tabShown(thread, held, picked, prs.length);
  if (tab === "pr") return prTabLabel(prs);
  if (tab === "changes") return changes;
  if (tab === null) return "Gone from beside the thread";
  if (!tab.startsWith("held:")) return LABELS[tab as keyof typeof LABELS];
  const item = heldOf(held, tab);
  return item === undefined ? "Held" : heldTitle(item);
};

/** What the person changed in the list of held gluons (the kit's Gluons list
 * answers the whole list): each one added, each let go, and the order. */
export const heldChange = (before: readonly GluonRef[], after: readonly GluonRef[]) => {
  const was = new Set(before.map(gluonKey));
  const now = new Set(after.map(gluonKey));
  return {
    added: after.filter((gluon) => !was.has(gluonKey(gluon))),
    removed: before.filter((gluon) => !now.has(gluonKey(gluon))).map(gluonKey),
    order: after.map(gluonKey),
  };
};

/** The order of every item after the person ordered the gluons as `order`
 * (keys, without those let go): each video keeps its place, and the gluons
 * fill the others in their new order. */
export const withVideosInPlace = (
  items: readonly HeldItem[],
  order: readonly string[],
): string[] => {
  let next = 0;
  const placed = items.flatMap((item) => {
    if (isVideo(item)) return [heldKey(item)];
    const key = order[next];
    next += 1;
    return key === undefined ? [] : [key];
  });
  return [...placed, ...order.slice(next)];
};
