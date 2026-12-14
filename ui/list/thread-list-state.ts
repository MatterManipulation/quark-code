// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/client-runtime/src/state/threadInbox.ts
// What the thread list shows, worked out without a window: its sections at a
// moment, the snooze choices, a working row's time, and when the list must
// be drawn again for what it shows to stay true. Nothing here is stored.

import { SETTLE_UNDO_MS, titlesWords } from "../../src/list/service.ts";

export { titlesWords };

import { asleep, atWork, begunAt, raisedHand, type Status } from "../../src/list/status.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { relativeTick, wakeKey } from "./sidebar-logic.ts";

export const isMerged = (thread: Thread): boolean =>
  thread.place._tag === "settled" && thread.place.reason === "merged";

/** How many settled threads the open shelf draws first (T3's
 * `SETTLED_TAIL_INITIAL_COUNT`), and how many more each Show more adds
 * (`SETTLED_TAIL_PAGE_COUNT`). */
export const SETTLED_FIRST = 10;
export const SETTLED_PAGE = 25;

/** What a row shows: its status, or its worktree being set up, which
 * Matter's agent knows nothing of yet. */
export type Shown = Status | { readonly kind: "settingUp" };

/** A row's status: a setup under way shows until its agent says more than
 * that it is at rest. */
export const shownOf = (status: Status | null, settingUp: boolean): Shown | null =>
  settingUp && (status === null || status.kind === "completed") ? { kind: "settingUp" } : status;

/** Whether Mark unread changes what a row says: it shows nothing new (at
 * rest, read, its agent open this run or not), and it isn't the thread open,
 * which is read as it shows. */
export const marksUnread = (shown: Shown | null, current: boolean): boolean =>
  shown === null && !current;

export interface Sections {
  readonly pinned: readonly Thread[];
  /** The rest of the unsettled, snoozed ones awake included, in the stored order. */
  readonly active: readonly Thread[];
  /** Unpinned threads whose agent is at work, the last started first: each
   * goes back to Active as it finishes, fails or waits for the person. */
  readonly working: readonly Thread[];
  /** Snoozed and still asleep, the soonest to wake first. */
  readonly snoozed: readonly Thread[];
  /** The last settled first. */
  readonly settled: readonly Thread[];
}

/** When a snoozed thread woke, for its Woke mark (T3's `threadWokeAt`): the
 * fresh failure or question that raised its hand, the later of the two
 * failing first; else since when it stands so, or when it was snoozed; else
 * its time, once that has come. None while it sleeps. */
export const wokeAt = (thread: Thread, status: Shown | null, now: number): number | null => {
  if (thread.place._tag !== "snoozed") return null;
  if (raisedHand(thread, status)) {
    const snoozedAt = thread.place.at;
    const failedAt = begunAt(status, "failed");
    const askedAt = begunAt(status, "input");
    const freshFailure = failedAt !== null && failedAt > snoozedAt;
    const freshQuestion = askedAt !== null && askedAt > snoozedAt;
    if (freshFailure && (!freshQuestion || failedAt >= askedAt)) return failedAt;
    if (freshQuestion) return askedAt;
    const since = status !== null && "since" in status ? (status.since ?? null) : null;
    return since ?? snoozedAt;
  }
  return thread.place.until <= now ? thread.place.until : null;
};

/** Whether a snoozed thread shows Woke: it woke, and the person hasn't
 * looked at it since (`seen`, by `wakeKey`). */
export const wokeOf = (
  thread: Thread,
  status: Shown | null,
  now: number,
  seen: ReadonlySet<string>,
): boolean => {
  const at = wokeAt(thread, status, now);
  return at !== null && !seen.has(wakeKey(thread.id, at));
};

const at = (thread: Thread) =>
  thread.place._tag === "settled"
    ? thread.place.at
    : thread.place._tag === "snoozed"
      ? thread.place.until
      : 0;

/** The list's sections at `now`, given each thread's status. */
export const sectionsOf = (
  threads: readonly Thread[],
  statusOf: (thread: Thread) => Shown | null,
  now: number,
): Sections => {
  const sleeping = (thread: Thread) => asleep(thread, statusOf(thread), now);
  const awake = threads.filter(
    (thread) =>
      thread.place._tag === "active" || (thread.place._tag === "snoozed" && !sleeping(thread)),
  );
  const since = (thread: Thread) => {
    const status = statusOf(thread);
    // At work, waiting on its own work included, as T3 Code's list keeps it.
    return status?.kind === "settingUp"
      ? Number.NEGATIVE_INFINITY
      : status !== null && atWork(status)
        ? (status.since ?? Number.NEGATIVE_INFINITY)
        : null;
  };
  return {
    pinned: threads.filter((thread) => thread.place._tag === "pinned"),
    active: awake.filter((thread) => since(thread) === null),
    working: awake
      .filter((thread) => since(thread) !== null)
      .toSorted((a, b) => (since(b) ?? 0) - (since(a) ?? 0)),
    snoozed: threads.filter(sleeping).toSorted((a, b) => at(a) - at(b)),
    settled: threads
      .filter((thread) => thread.place._tag === "settled")
      .toSorted((a, b) => at(b) - at(a)),
  };
};

/** When a thread's settle stops being undoable: its worktrees are settled
 * then. A settle by hand or after seven quiet days can be undone; one on a
 * merge is the host's word. */
export const undoEnds = (thread: Thread): number =>
  thread.place._tag === "settled" && thread.place.reason !== "merged"
    ? thread.place.at + SETTLE_UNDO_MS
    : Number.NEGATIVE_INFINITY;

/** Threads settled by hand whose settle can still be undone at `now`. */
export const undoable = (threads: readonly Thread[], now: number): readonly Thread[] =>
  threads.filter((thread) => now < undoEnds(thread));

/** The Undo lines the list shows at `now`: the threads settled together
 * (`together`, the last set settled at once) as one line, when two or more
 * can still be taken back, the first settled first, as they were listed;
 * and each other one alone. */
export const undoLines = (
  threads: readonly Thread[],
  together: readonly ThreadId[],
  now: number,
): readonly (readonly Thread[])[] => {
  const shown = undoable(threads, now);
  const set = shown
    .filter((thread) => together.includes(thread.id))
    .toSorted((a, b) => at(a) - at(b));
  if (set.length < 2) return shown.map((thread) => [thread]);
  return [set, ...shown.filter((thread) => !set.includes(thread)).map((thread) => [thread])];
};

/** What the list says when an act on several threads failed for some: which
 * ones, and the first one's reason in its own words. The rest were done. */
export const setFailure = (
  verb: string,
  failed: readonly { readonly title: string; readonly reason: string | undefined }[],
): { readonly message: string; readonly guidance?: string } | undefined => {
  const [first] = failed;
  if (first === undefined) return undefined;
  const message = `Couldn't ${verb} ${titlesWords(failed.map((each) => each.title))}`;
  return first.reason === undefined
    ? { message: `${message}.` }
    : { message, guidance: first.reason };
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The time a row at rest shows how long ago: its settle on Settled, else
 * when something last happened in it. */
export const restingAt = (thread: Thread): number =>
  thread.place._tag === "settled" ? thread.place.at : thread.activeAt;

/** The soonest moment after `now` at which what the list shows changes by
 * time alone: a resting row's time, a snoozed thread waking, an Undo ending.
 * Infinity when nothing does. A working row's timer ticks on its own. */
export const nextChange = (threads: readonly Thread[], now: number): number =>
  Math.min(
    ...threads.flatMap((thread) => [
      relativeTick(restingAt(thread), now),
      thread.place._tag === "snoozed" && thread.place.until > now ? thread.place.until : Infinity,
      undoEnds(thread) > now ? undoEnds(thread) : Infinity,
    ]),
  );

/** The soonest moment after `now` at which the list's structure or Undo
 * changes by time alone (a snoozed thread waking or an Undo ending).
 * Resting rows' relative ages tick inside their own leaf spans. */
export const nextListTick = (threads: readonly Thread[], now: number): number => {
  let soonest = Infinity;
  for (const thread of threads) {
    if (thread.place._tag === "snoozed" && thread.place.until > now && thread.place.until < soonest)
      soonest = thread.place.until;
    const ends = undoEnds(thread);
    if (ends > now && ends < soonest) soonest = ends;
  }
  return soonest;
};

/** The snooze choices, each a time from `now` in the person's own day:
 * an hour, three, tomorrow at nine, next Monday at nine. */
export const snoozeChoices = (now: number): readonly { label: string; until: number }[] => {
  const day = new Date(now);
  const nineOn = (daysAhead: number) =>
    new Date(day.getFullYear(), day.getMonth(), day.getDate() + daysAhead, 9).getTime();
  // Monday after today: from a Monday, the one a week on.
  const toMonday = (8 - day.getDay()) % 7 || 7;
  return [
    { label: "For an hour", until: now + HOUR },
    { label: "For three hours", until: now + 3 * HOUR },
    { label: "Until tomorrow", until: nineOn(1) },
    { label: "Until next week", until: nineOn(toMonday) },
  ];
};

/** When a snoozed thread wakes, as its row says it: the time today, else the
 * day and time. */
export const wakeWords = (until: number, now: number, locale?: string): string => {
  const sameDay = new Date(until).toDateString() === new Date(now).toDateString();
  return new Intl.DateTimeFormat(locale, {
    ...(sameDay ? {} : { weekday: "short" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(until);
};

/** What Undo from the keyboard takes back: the latest of the last move
 * and the settles, each while its Undo is offered. */
export const latestUndo = (
  moved: { readonly at: number; readonly until: number } | null,
  threads: readonly Thread[],
  now: number,
): { readonly kind: "move" } | { readonly kind: "settle"; readonly threadId: ThreadId } | null => {
  const settle = undoable(threads, now)
    .map((thread) => ({ thread, at: thread.place._tag === "settled" ? thread.place.at : 0 }))
    .sort((a, b) => b.at - a.at)[0];
  const move = moved !== null && moved.until > now ? moved : null;
  if (move !== null && (settle === undefined || move.at >= settle.at)) return { kind: "move" };
  return settle === undefined ? null : { kind: "settle", threadId: settle.thread.id };
};
