// Where a drag, Move up or Move down puts a thread, and where it was, to put
// it back: each said as one call to `thread-list.place` (a section and a
// position in the list of every computer's threads), never as an order kept
// in the window. The position goes to the thread's own computer alone, so a
// move writes only the moved thread.
import type { Thread } from "../../src/stored/threads.ts";

/** A section a thread can be put in, and its position there (none: where
 * it is). Working and Snoozed take none: one is the agent's to say, the
 * other needs a time. */
export interface Spot {
  readonly to: "pinned" | "active" | "settled";
  readonly position: number | null;
}

/** A position between the rows `above` and `below`, whichever computers
 * they are on: halfway, one past an end, or `own`'s where there are none. */
export const between = (
  above: Thread | undefined,
  below: Thread | undefined,
  own: Thread,
): number =>
  above !== undefined && below !== undefined
    ? (above.order + below.order) / 2
    : above !== undefined
      ? above.order + 1
      : below !== undefined
        ? below.order - 1
        : own.order;

/** Where Move up and Move down put the row at `index` of a section: between
 * the two rows above it, or the two below; none at an end. */
export const stepsOf = (
  section: readonly Thread[],
  index: number,
  to: Spot["to"],
): { readonly up: Spot | null; readonly down: Spot | null } => {
  const own = section[index];
  if (own === undefined) return { up: null, down: null };
  return {
    up: index > 0 ? { to, position: between(section[index - 2], section[index - 1], own) } : null,
    down:
      index < section.length - 1
        ? { to, position: between(section[index + 1], section[index + 2], own) }
        : null,
  };
};

/** Where a drop puts `thread` at `index` of its section's other rows
 * (`others`): just before the row there, after the one above it. */
export const dropAt = (
  others: readonly Thread[],
  index: number,
  thread: Thread,
  to: Spot["to"],
): Spot =>
  to === "settled"
    ? { to, position: null }
    : { to, position: between(others[index - 1], others[index], thread) };

/** Where a thread is now, to put it back after a move: its section and its
 * position, or its snooze. */
export const spotOf = (thread: Thread): Spot | { readonly snoozed: number } => {
  const { place } = thread;
  if (place._tag === "snoozed") return { snoozed: place.until };
  if (place._tag === "settled") return { to: "settled", position: null };
  return { to: place._tag, position: thread.order };
};
