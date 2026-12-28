// An agent's review marks. Viewed and reviewed-up-to say what the person has
// seen, so an agent sets them only by the person's yes on Matter's card,
// which names the files or the point: their yes makes the marks theirs, and
// what the card showed is what is kept.
import { type Confirmation, Person } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import type { Guard } from "../allowed.ts";
import { CARD_ITEMS, CARD_ROWS, CARD_TEXT, codePoints, packedBodies } from "../card-text.ts";
import { GitInputInvalid } from "../domain/thread.ts";
import { pathsNamed } from "../paths-named.ts";
import type { ViewedMark } from "../stored/review.ts";
import type { Thread } from "../stored/threads.ts";
import { pointWords } from "./restoring.ts";
import { MarksTooLarge } from "./service.ts";
import { markReviewed, pointThere } from "./since.ts";
import { markViewed } from "./viewed.ts";

/** Files a card's row names before it says how many more. */
const NAMED = 4;

/** What an agent asks to mark: files Viewed or not, or the thread reviewed
 * up to a point (none takes the mark away). */
export type MarkAsked =
  | { readonly _tag: "files"; readonly files: readonly ViewedMark[]; readonly viewed: boolean }
  | { readonly _tag: "thread"; readonly point: number | null };

const files = (n: number) => (n === 1 ? "1 file" : `${n} files`);

/** Whether Matter shows `card` as it is: every text whole within its limits. */
const fits = (card: Confirmation) =>
  (card.rows ?? []).length <= CARD_ROWS &&
  (card.rows ?? []).every(
    (row) => codePoints(row.label) <= CARD_TEXT && codePoints(row.value) <= CARD_TEXT,
  ) &&
  (card.details?.items ?? []).length <= CARD_ITEMS &&
  (card.details?.items ?? []).every((item) => codePoints(item.body) <= CARD_TEXT);

/** The card for files: each repository's, by its folder in the thread, every
 * path whole and, for a tick, the pair of sides it is kept for. None when a
 * card can't hold it all. */
const filesCard = (
  thread: Thread,
  marks: readonly ViewedMark[],
  viewed: boolean,
): Confirmation | null => {
  const groups = thread.repositories.flatMap((membership) => {
    const own = marks.filter((mark) => mark.repositoryId === membership.repositoryId);
    return own.length === 0
      ? []
      : [
          {
            repository: membership.folder,
            paths: own.map((mark) => mark.path),
            // An untick takes the mark away whatever its pair.
            // Quoted as in the row: neither can hold a line break that reads as another file.
            lines: own.map(({ pair, path }) =>
              (viewed ? [pair, path] : [path]).map((each) => JSON.stringify(each)).join("  "),
            ),
          },
        ];
  });
  const card: Confirmation = {
    title: viewed
      ? `Mark ${files(marks.length)} viewed as yours?`
      : `Mark ${files(marks.length)} not viewed?`,
    rows: groups.map(({ repository, paths }) => ({
      label: repository,
      value: pathsNamed(paths, NAMED),
    })),
    ...(viewed || marks.length > NAMED
      ? {
          details: {
            label: viewed ? "Every file, by the pair of sides it is marked for" : "Every file",
            items: groups.flatMap(({ repository, lines }) =>
              packedBodies(lines).map((body) => ({ title: repository, body, code: true })),
            ),
          },
        }
      : {}),
    confirmLabel: viewed ? "Mark viewed" : "Mark not viewed",
  };
  return fits(card) ? card : null;
};

/** Asks the person, then keeps exactly the marks the card named. */
export const marksAsked = Effect.fn("marksAsked")(function* (
  thread: Thread,
  asked: MarkAsked,
  /** The agent's allowed action, read last before the mark is kept. */
  guard: Guard,
) {
  if (asked._tag === "files") {
    const known = new Set(thread.repositories.map((each) => each.repositoryId as string));
    if (!asked.files.every((mark) => known.has(mark.repositoryId)))
      return yield* new GitInputInvalid();
    // The card shows every path whole, or nothing is marked.
    const card = filesCard(thread, asked.files, asked.viewed);
    if (card === null) return yield* new MarksTooLarge();
    yield* Person.confirm(card);
    return yield* markViewed(thread, asked.files, asked.viewed, guard);
  }
  if (asked.point === null)
    yield* Person.confirm({
      title: "Clear your review mark on this thread?",
      summary: "Since your review then shows everything the thread changed.",
      confirmLabel: "Clear",
    });
  else {
    yield* pointThere(thread, asked.point);
    const point = yield* pointWords(thread, asked.point);
    yield* Person.confirm({
      title: `Mark this thread reviewed up to ${point.name} as yours?`,
      summary: "Since your review then shows only what changed after it.",
      rows: point.rows,
      confirmLabel: "Mark reviewed",
    });
  }
  // Points never change once taken: the one the card named is still there.
  return yield* markReviewed(thread, asked.point, guard);
});
