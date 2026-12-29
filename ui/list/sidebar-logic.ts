// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/Sidebar.logic.ts,
// Sidebar.drag.ts and sidebar/SidebarThreadRow.tsx
// What the thread list draws, worked out without a window: a row's status
// slot in T3's words, whether it recedes, its times, its repository, branch
// and pull request lines, and where a drag puts a thread and how the other
// rows make room. Nothing here is stored.
import { prKey } from "../../src/domain/prs/model.ts";
import type { PrLive } from "../../src/git/service.ts";
import type { TurnLive } from "../../src/list/status.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import type { KeptPr } from "../../src/stored/prs.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { branchesOf as branchesSaid, prOf } from "../git/switcher.ts";
import type { Shown } from "./thread-list-state.ts";

/** The list's sections, top to bottom. Pinned and Active have no heading;
 * the rest are shelves anchored to the bottom. */
export type Section = "pinned" | "active" | "working" | "snoozed" | "settled";

/** The list's markers: Pinned's and Active's drag labels, the empty
 * sections' drop boxes, the shelves' headings and Settled's Show more. */
export type Marker =
  | "pinned-header"
  | "pinned-divider"
  | "active-placeholder"
  | "working-header"
  | "snoozed-header"
  | "settled-header"
  | "settled-placeholder"
  | "settled-more";

export type ListItem =
  | { readonly kind: "thread"; readonly id: ThreadId; readonly section: Section }
  | { readonly kind: "marker"; readonly marker: Marker };

export const itemKey = (item: ListItem): string =>
  item.kind === "thread" ? item.id : `marker:${item.marker}`;

/** What a row's status slot says, in T3's words. Matter's two standings T3
 * has no word for keep Matter's: Needs setup and Plan ready. */
export type TopKind =
  | "settingUp"
  | "working"
  | "waiting"
  | "approval"
  | "input"
  | "setup"
  | "plan"
  | "failed"
  | "woke"
  | "done";

export const TOP_WORDS: Readonly<Record<TopKind, string>> = {
  settingUp: "Setting up",
  working: "Working",
  waiting: "Waiting",
  approval: "Approval",
  input: "Input",
  setup: "Needs setup",
  plan: "Plan ready",
  failed: "Failed",
  woke: "Woke",
  done: "Done",
};

export interface TopStatus {
  readonly kind: TopKind;
  /** Since when, for the timer Working and Waiting carry; none when Code
   * didn't see it start. */
  readonly since: number | null;
  /** Why it failed, in Matter's words. */
  readonly why?: string;
}

/** The status slot's word for a row (T3's `topStatus`): how its agent
 * stands, then Woke, then Done for a turn ended unseen; none at rest, where
 * the slot shows the time. Matter's connecting is T3's starting: Working. */
export const topStatusOf = (
  shown: Shown | null,
  turn: TurnLive | undefined,
  woke: boolean,
): TopStatus | null => {
  const wake: TopStatus | null = woke ? { kind: "woke", since: null } : null;
  if (shown === null) return wake;
  // Where Code didn't see it begin (it was already at work when Code
  // started), its timer counts from when Code first saw it: it still moves.
  const at = turn?._tag === "at" ? (turn.since ?? turn.seen ?? null) : null;
  const since = "since" in shown ? (shown.since ?? at) : null;
  switch (shown.kind) {
    case "settingUp":
      return { kind: "settingUp", since: null };
    case "failed":
      return { kind: "failed", since: null, why: shown.why };
    case "completed":
      return wake ?? { kind: "done", since: null };
    case "working":
    case "connecting":
      return { kind: "working", since };
    case "waiting":
      return { kind: "waiting", since };
    default:
      return { kind: shown.kind, since: null };
  }
};

export const wakeKey = (id: ThreadId, until: number) => `${id}@${until}`;

/** Whether a row recedes (T3's `shouldRecedeSidebarThread`): never the open
 * or picked one, nor one that waits on the person; always one at work; one
 * at rest with nothing new. T3 dims an approval too; here it stays bright,
 * since the person is the one it waits on. */
export const recedes = (top: TopStatus | null, open: boolean, picked: boolean): boolean => {
  if (open || picked) return false;
  if (top === null) return true;
  switch (top.kind) {
    case "settingUp":
    case "working":
    case "waiting":
      return true;
    default:
      return false;
  }
};

/** What a drop says it does to the dragged row (T3's `resolveSidebarDropVerb`). */
export type DropVerb = "pin" | "unpin" | "settle" | "unsettle" | "wake";

export const DROP_WORDS: Readonly<Record<DropVerb, string>> = {
  pin: "Pin",
  unpin: "Unpin",
  settle: "Settle",
  unsettle: "Un-settle",
  wake: "Wake",
};

export const dropVerbOf = (from: Section, to: Section | null): DropVerb | null => {
  if (to === null || to === from || to === "working" || to === "snoozed") return null;
  if (to === "pinned") return "pin";
  if (to === "settled") return "settle";
  if (from === "pinned") return "unpin";
  if (from === "settled") return "unsettle";
  return "wake";
};

/** The rows a sweep over the Settle, Un-settle or Wake buttons reaches
 * (T3's `resolveSidebarSweepKeys`): from where it began to where it is,
 * those `canApply` takes. */
export const sweepKeys = <K>(
  ordered: readonly K[],
  origin: K,
  target: K,
  canApply: (key: K) => boolean,
): K[] => {
  const from = ordered.indexOf(origin);
  const to = ordered.indexOf(target);
  if (from === -1 || to === -1) return [];
  return ordered.slice(Math.min(from, to), Math.max(from, to) + 1).filter(canApply);
};

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago, compacted as T3's row says it: "now", "3m", "2h", "1d". */
export const relativeLabel = (at: number, now: number): string => {
  const ago = Math.max(0, now - at);
  if (ago < MINUTE) return "now";
  if (ago < HOUR) return `${Math.floor(ago / MINUTE)}m`;
  if (ago < DAY) return `${Math.floor(ago / HOUR)}h`;
  if (ago < 7 * DAY) return `${Math.floor(ago / DAY)}d`;
  if (ago < 30 * DAY) return `${Math.floor(ago / (7 * DAY))}w`;
  if (ago < 365 * DAY) return `${Math.floor(ago / (30 * DAY))}mo`;
  return `${Math.floor(ago / (365 * DAY))}y`;
};

/** When a relative label next changes after `now`. */
export const relativeTick = (at: number, now: number): number => {
  const ago = Math.max(0, now - at);
  const step = ago < HOUR ? MINUTE : ago < DAY ? HOUR : DAY;
  return at + (Math.floor(ago / step) + 1) * step;
};

/** How long a turn has stood so: "51s", "4m 12s", "1h 4m". */
export const durationLabel = (ms: number): string => {
  const shown = Math.max(0, ms);
  if (shown < MINUTE) return `${Math.floor(shown / SECOND)}s`;
  if (shown < HOUR)
    return `${Math.floor(shown / MINUTE)}m ${Math.floor((shown % MINUTE) / SECOND)}s`;
  return `${Math.floor(shown / HOUR)}h ${Math.floor((shown % HOUR) / MINUTE)}m`;
};

/** A thread's branches as its header says them (`ui/git/switcher.ts`): the
 * one every repository is on, or how many, with each once; none before a
 * worktree is made. */
export const branchesOf = (thread: Thread) =>
  branchesSaid(
    thread.repositories.map((member) =>
      member.worktree._tag === "planned" ? null : member.worktree.branch,
    ),
  );

/** A pull request's state as its badge colours it; pending while the host
 * hasn't answered. */
export type PrTone = "open" | "draft" | "merged" | "closed" | "pending";

export interface PrItem {
  readonly key: string;
  readonly number: number;
  readonly title: string | null;
  readonly tone: PrTone;
}

const TONE_WORDS: Readonly<Record<Exclude<PrTone, "pending">, string>> = {
  open: "Open",
  draft: "Draft",
  merged: "Merged",
  closed: "Closed",
};

/** A thread's pull requests, one per repository that has one shown, in the
 * thread's order: as the switcher reads each (`prOf`), a kept one only
 * while its worktree is on its branch. */
export const prItemsOf = (
  thread: Thread,
  kept: Readonly<Record<string, KeptPr | undefined>>,
  live: Readonly<Record<string, PrLive | undefined>>,
): readonly PrItem[] =>
  thread.repositories.flatMap((member) => {
    const shown = prOf(member, kept, live);
    const pr = shown.kept;
    if (pr === undefined) return [];
    const key = prKey(pr.ref);
    const status = shown.live?.status ?? shown.live?.badge ?? null;
    return [
      {
        key,
        number: pr.ref.number,
        title: status?.title ?? pr.summary?.title ?? null,
        tone: pr.mergedAt !== null ? "merged" : (status?.state ?? "pending"),
      },
    ];
  });

/** The badge's state for several: the first of open, draft, waiting,
 * merged and closed that any has. */
const overall = (items: readonly PrItem[]): PrTone =>
  (["open", "draft", "pending", "merged", "closed"] as const).find((tone) =>
    items.some((item) => item.tone === tone),
  ) ?? "pending";

/** Line 3's pull request badge (T3's `resolveThreadPullRequestBadgePresentation`):
 * one pull request's number; for several, how many merged out of all
 * ("3/13"), coloured by their overall state; and what a screen
 * reader hears. */
export const prBadgeOf = (
  items: readonly PrItem[],
): { readonly text: string; readonly tone: PrTone; readonly label: string } | null => {
  const [first] = items;
  if (first === undefined) return null;
  if (items.length === 1)
    return {
      text: String(first.number),
      tone: first.tone,
      label:
        first.tone === "pending"
          ? `PR #${first.number}, status pending`
          : `PR #${first.number} - ${TONE_WORDS[first.tone]}${first.title === null ? "" : `: ${first.title}`}`,
    };
  const tone = overall(items);
  const merged = items.filter((item) => item.tone === "merged").length;
  return {
    text: `${merged}/${items.length}`,
    tone,
    label: `${merged} of ${items.length} pull requests merged${tone === "pending" ? "" : `; overall ${tone}`}`,
  };
};

/** Where the window goes when the open thread is parked (settled or
 * snoozed), T3's `planForwardNavigation`: the next row after it that isn't
 * parked too, wrapping from the top; none when there is no other. */
export const forwardFrom = <K>(order: readonly K[], open: K, parked: ReadonlySet<K>): K | null => {
  const at = order.indexOf(open);
  if (at === -1) return null;
  for (let step = 1; step < order.length; step++) {
    const next = order[(at + step) % order.length];
    if (next !== undefined && !parked.has(next)) return next;
  }
  return null;
};

/** A row's box at the drag's start, in the list's own coordinates. */
export interface Box {
  readonly top: number;
  readonly height: number;
}

/** Where a dragged thread goes: a section and its place among that
 * section's other rows. Settled takes it on top, its own order being time. */
export interface Target {
  readonly section: Section;
  readonly index: number;
}

export const DROPPABLE: ReadonlySet<Section> = new Set(["pinned", "active", "settled"]);

/** The sizes a drag lays rows out by (T3's: an 82 px card, a 36 px slim
 * row, a 24 px label, 1 px between). */
export interface Sizes {
  readonly card: number;
  readonly slim: number;
  readonly label: number;
  readonly gap: number;
}

export const SIZES: Sizes = { card: 82, slim: 36, label: 24, gap: 1 };
/** On a compact page: a row of a card on two lines, a shelf's, none between. */
export const COMPACT_SIZES: Sizes = { card: 62, slim: 40, label: 24, gap: 0 };

const isCard = (section: Section) =>
  section === "pinned" || section === "active" || section === "working";

const isShelfHeader = (item: ListItem) =>
  item.kind === "marker" &&
  (item.marker === "working-header" ||
    item.marker === "snoozed-header" ||
    item.marker === "settled-header");

/** Where `dragged` sits now, as a target: its section and place there. */
export const ownTarget = (items: readonly ListItem[], dragged: ThreadId): Target | null => {
  const at = items.find((item) => item.kind === "thread" && item.id === dragged);
  if (at?.kind !== "thread") return null;
  const index = items
    .filter((item) => item.kind === "thread" && item.section === at.section)
    .findIndex((item) => item.kind === "thread" && item.id === dragged);
  return { section: at.section, index };
};

/** The list as a drag lays it out (T3's `createSidebarSortingStrategy`):
 * the Pinned and Active labels open, an empty section's drop box shows, and
 * `dragged` takes its place at `target`. Answers each item's top, its
 * height in that layout, and the free space that keeps the shelves at the
 * bottom. Settled shows the dragged row only while it is open. */
export const layoutOf = ({
  items,
  boxes,
  dragged,
  target,
  settledOpen,
  sizes = SIZES,
}: {
  items: readonly ListItem[];
  boxes: ReadonlyMap<string, Box>;
  dragged: ThreadId;
  target: Target;
  settledOpen: boolean;
  sizes?: Sizes;
}): { readonly tops: Map<string, number>; readonly heights: Map<string, number> } => {
  const groups: Record<Section, ListItem[]> = {
    pinned: [],
    active: [],
    working: [],
    snoozed: [],
    settled: [],
  };
  for (const item of items)
    if (item.kind === "thread" && item.id !== dragged) groups[item.section].push(item);
  const moved: ListItem = { kind: "thread", id: dragged, section: target.section };
  if (target.section !== "settled" || settledOpen)
    groups[target.section].splice(Math.min(target.index, groups[target.section].length), 0, moved);
  const has = (marker: Marker) =>
    items.some((item) => item.kind === "marker" && item.marker === marker);
  const projected: ListItem[] = [];
  const marker = (name: Marker) => projected.push({ kind: "marker", marker: name });
  marker("pinned-header");
  projected.push(...groups.pinned);
  marker("pinned-divider");
  if (groups.active.length === 0) marker("active-placeholder");
  projected.push(...groups.active);
  if (has("working-header")) {
    marker("working-header");
    projected.push(...groups.working);
  }
  if (has("snoozed-header")) {
    marker("snoozed-header");
    projected.push(...groups.snoozed);
  }
  marker("settled-header");
  if (groups.settled.length === 0) marker("settled-placeholder");
  projected.push(...groups.settled);
  if (has("settled-more")) marker("settled-more");
  const heights = new Map<string, number>();
  for (const item of projected) {
    const key = itemKey(item);
    const box = boxes.get(key);
    heights.set(
      key,
      item.kind === "marker"
        ? item.marker === "pinned-header" || item.marker === "pinned-divider"
          ? sizes.label
          : item.marker.endsWith("placeholder")
            ? sizes.slim
            : (box?.height ?? 0)
        : item.id === dragged
          ? isCard(item.section)
            ? sizes.card
            : sizes.slim
          : (box?.height ?? (isCard(item.section) ? sizes.card : sizes.slim)),
    );
  }
  const boxList = items.flatMap((item) => boxes.get(itemKey(item)) ?? []);
  const first = boxList[0];
  const last = boxList.at(-1);
  const origin = first?.top ?? 0;
  // The shelves keep hugging the bottom: the space the list had between
  // its rows and its first shelf stays there, less what the drag added.
  const firstShelf = items.findIndex(isShelfHeader);
  const shelf = items[firstShelf];
  const before = items[firstShelf - 1];
  const shelfBox = shelf === undefined ? undefined : boxes.get(itemKey(shelf));
  const beforeBox = before === undefined ? undefined : boxes.get(itemKey(before));
  const used = [...heights.values()].reduce((sum, height) => sum + height + sizes.gap, -sizes.gap);
  let shelfSpace =
    shelfBox && beforeBox && last && shelfBox.top > beforeBox.top + beforeBox.height + 1
      ? Math.max(0, last.top + last.height - origin - used)
      : 0;
  const tops = new Map<string, number>();
  let top = origin;
  for (const item of projected) {
    if (isShelfHeader(item)) {
      top += shelfSpace;
      shelfSpace = 0;
    }
    const key = itemKey(item);
    tops.set(key, top);
    top += (heights.get(key) ?? 0) + sizes.gap;
  }
  return { tops, heights };
};

/** Where a drag whose row's centre is at `y` goes, read against the layout
 * with the row still in its own place (`base`), so rows making room never
 * move what was aimed at: the nearest place a row may go, before a row
 * whose centre is below `y`, else after it; the Pinned label's line between
 * the end of Pinned and the top of Active; Settled's heading or box. None
 * where nothing may take it. */
export const targetAt = ({
  items,
  base,
  dragged,
  y,
}: {
  items: readonly ListItem[];
  base: {
    readonly tops: ReadonlyMap<string, number>;
    readonly heights: ReadonlyMap<string, number>;
  };
  dragged: ThreadId;
  y: number;
}): Target | null => {
  const counts: Record<Section, number> = {
    pinned: 0,
    active: 0,
    working: 0,
    snoozed: 0,
    settled: 0,
  };
  let best: { target: Target; distance: number } | null = null;
  const consider = (key: string, toTarget: (center: number) => Target) => {
    const top = base.tops.get(key);
    const height = base.heights.get(key);
    if (top === undefined || height === undefined) return;
    const center = top + height / 2;
    const distance = Math.abs(center - y);
    if (best === null || distance < best.distance) best = { target: toTarget(center), distance };
  };
  for (const item of items) {
    if (item.kind === "thread") {
      if (item.id === dragged) continue;
      const index = counts[item.section]++;
      if (!DROPPABLE.has(item.section)) continue;
      const { section } = item;
      consider(item.id, (center) =>
        section === "settled"
          ? { section, index: 0 }
          : { section, index: y < center ? index : index + 1 },
      );
      continue;
    }
    switch (item.marker) {
      case "pinned-header":
        consider(itemKey(item), () => ({ section: "pinned", index: 0 }));
        break;
      case "pinned-divider":
        consider(itemKey(item), (center) =>
          y < center
            ? { section: "pinned", index: counts.pinned }
            : { section: "active", index: 0 },
        );
        break;
      case "active-placeholder":
        consider(itemKey(item), () => ({ section: "active", index: 0 }));
        break;
      case "settled-header":
      case "settled-placeholder":
        consider(itemKey(item), () => ({ section: "settled", index: 0 }));
        break;
      default:
        break;
    }
  }
  return (best as { target: Target } | null)?.target ?? null;
};
