// On a phone, the Pull requests list as the person left it, for as long as
// this window lives: an opened pull request is a page of its own there
// (`PullPlace.tsx`), and the list it came back to has no place of its own.
// In memory, as each window's runtime keeps it; nothing is stored.
import type { PullsParams } from "./place.ts";

/** What of the list's place is the list's: not what it had open. */
const listOf = ({
  opened: _opened,
  active: _active,
  tab: _tab,
  commit: _commit,
  maximised: _maximised,
  ...list
}: PullsParams): PullsParams => list;

let place: PullsParams | undefined;
let scroll = 0;

/** Keeps the list's place (filters, sort, words) as it is now. */
export const keepList = (params: PullsParams) => {
  place = listOf(params);
};

/** The list's place as it was left, none before it was shown. */
export const keptList = (): PullsParams | undefined => place;

/** Keeps how far the list was scrolled, as a pull request opens from it. */
export const keepScroll = (top: number) => {
  scroll = top;
};

/** How far the list was scrolled, once: then it starts at its top again. */
export const takeScroll = (): number => {
  const top = scroll;
  scroll = 0;
  return top;
};

/** Comments written and not sent, by computer and pull request. */
export const commentDrafts = new Map<string, string>();
