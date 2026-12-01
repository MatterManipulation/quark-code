// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/threadSelectionStore.ts
// The threads the person has picked to act on together, and the row a range
// starts from: each move a press makes, worked out without a window. Kept in
// the list while it is drawn, never stored.
import type { ThreadId } from "../../src/stored/ids.ts";

export interface Selection {
  readonly picked: ReadonlySet<ThreadId>;
  /** The row the next range starts from: the last one pressed. */
  readonly anchor: ThreadId | null;
}

export const NOTHING_PICKED: Selection = { picked: new Set(), anchor: null };

/** How a press on a row picks: alone, adding or removing it (Cmd or Ctrl),
 * or a range from the last one pressed (Shift). */
export type Press = "alone" | "toggle" | "range";

export const pressOf = (event: {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
}): Press => (event.metaKey || event.ctrlKey ? "toggle" : event.shiftKey ? "range" : "alone");

/** The selection after a press on `id`, the rows drawn in `order`. A press
 * alone picks nothing, opens the thread and starts the next range there;
 * one that picks a row starts it there too, one that lets a row go leaves
 * it. With no row pressed yet, a range starts at the thread that is open. */
export const pressed = (
  selection: Selection,
  id: ThreadId,
  press: Press,
  order: readonly ThreadId[],
  open: ThreadId | undefined,
): Selection => {
  if (press === "alone") return { picked: new Set(), anchor: id };
  const picked = new Set(selection.picked);
  if (press === "toggle") {
    if (picked.has(id)) {
      picked.delete(id);
      return { picked, anchor: selection.anchor };
    }
    picked.add(id);
    return { picked, anchor: id };
  }
  const anchor = selection.anchor ?? open ?? null;
  const from = anchor === null ? -1 : order.indexOf(anchor);
  const to = order.indexOf(id);
  if (from === -1 || to === -1) {
    picked.add(id);
    return { picked, anchor: id };
  }
  for (const each of order.slice(Math.min(from, to), Math.max(from, to) + 1)) picked.add(each);
  return { picked, anchor };
};

/** The picked threads among the rows drawn now, in their order: a row that
 * went (deleted, folded away) is no longer acted on. */
export const pickedIn = <T extends { readonly id: ThreadId }>(
  selection: Selection,
  rows: readonly T[],
): readonly T[] => rows.filter((row) => selection.picked.has(row.id));
