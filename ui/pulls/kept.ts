// On a phone, the Pull requests list as the person left it, for as long as
// this window lives: an opened pull request is a page of its own there
// (`PullPlace.tsx`), and the list it came back to has no place of its own.
// In memory, as each window's runtime keeps it; nothing is stored. The
// unsent comments are the phone's page's, the desktop's and a thread's alike.
import type { CommentDraft } from "../pr/Composer.tsx";
import type { PullsParams } from "./place.ts";

/** What of the list's place is the list's: its filters, sort, words and the
 * pull requests opened beside it, not which is shown. */
const listOf = ({
  active: _active,
  tab: _tab,
  commit: _commit,
  maximised: _maximised,
  ...list
}: PullsParams): PullsParams => list;

/** The list's place, as a key. */
const keyOf = (params: PullsParams) => JSON.stringify(listOf(params));

let place: PullsParams | undefined;
let scroll: { readonly key: string; readonly top: number } | null = null;

/** Keeps the list's place (filters, sort, words, opened) as it is now. */
export const keepList = (params: PullsParams) => {
  place = listOf(params);
};

/** The list's place as it was left, none before it was shown. */
export const keptList = (): PullsParams | undefined => place;

/** Keeps how far the list at `params` was scrolled, as a pull request opens from it. */
export const keepScroll = (params: PullsParams, top: number) => {
  scroll = { key: keyOf(params), top };
};

/** How far the list at `params` was scrolled, once, and only that list's:
 * then it starts at its top again. */
export const takeScroll = (params: PullsParams): number => {
  if (scroll === null || scroll.key !== keyOf(params)) return 0;
  const { top } = scroll;
  scroll = null;
  return top;
};

/** Comments written and not sent, by computer and pull request. */
export const commentDrafts = new Map<string, string>();

/** The comment not sent on pull request `key` (`prKey`) of the computer `on`. */
export const commentDraftOf = (on: string | undefined, key: string): CommentDraft => {
  const draftKey = `${on ?? ""}\0${key}`;
  return {
    initial: commentDrafts.get(draftKey) ?? "",
    keep: (body) => {
      if (body.length === 0) commentDrafts.delete(draftKey);
      else commentDrafts.set(draftKey, body);
    },
  };
};

/** Forgets all of it: each test starts from a window just opened. */
export const forgetKept = () => {
  place = undefined;
  scroll = null;
  commentDrafts.clear();
};
