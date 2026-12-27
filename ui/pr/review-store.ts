// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestReviewStore.ts
//
// A review or comment being written: the line comments waiting to go with a
// review, its summary, and an unsent comment draft, for each pull request, in
// the window's memory alone. They go with a reload, as T3's do, and Code keeps
// no draft (T3's answer agrees with Code's rule). One store for the window, so
// the Code tab, the composer, and Pull requests' tabs read the same drafts,
// and closing the composer or leaving the tab keeps them. Each comment keeps
// the head it was written on: one written before a push is placed again,
// never sent on lines that may have moved. Drafts stay until a review that
// sends them succeeds, as T3's do.
import { useSyncExternalStore } from "react";
import type { PrReviewComment } from "../../src/domain/prs/diff.ts";

/** Whether a review can go: T3's `canSubmit`, where approving needs no words. */
export const canSubmitReview = (
  verdict: "comment" | "approve" | "request-changes",
  summary: string,
  comments: number,
) => verdict === "approve" || summary.trim().length > 0 || comments > 0;

export type PendingComment = PrReviewComment & {
  readonly id: string;
  /** The head it was written on. */
  readonly head: string;
};

const NONE: readonly PendingComment[] = [];

/** A line comment still in its editor: kept, so a push that draws the diff
 * anew makes it a draft to place again rather than losing it. */
export type Editing = Omit<PendingComment, "id">;

interface Reviews {
  readonly drafts: Readonly<Record<string, readonly PendingComment[]>>;
  readonly summaries: Readonly<Record<string, string>>;
  /** Unsent general comments, kept while the window stays open. */
  readonly comments: Readonly<Record<string, string>>;
  /** The head a review's summary or verdict was begun on. */
  readonly started: Readonly<Record<string, string>>;
  readonly editing: Readonly<Record<string, Editing>>;
}

let reviews: Reviews = { drafts: {}, summaries: {}, comments: {}, started: {}, editing: {} };

const without = <A>(all: Readonly<Record<string, A>>, key: string) => {
  const { [key]: _gone, ...rest } = all;
  return rest;
};

const listeners = new Set<() => void>();
const publish = (next: Reviews) => {
  reviews = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

// Content-derived ids can collide across comments: a counter.
let sequence = 0;
export const nextPendingId = () => {
  sequence += 1;
  return `pending-review-comment-${sequence}`;
};

const withDrafts = (key: string, drafts: readonly PendingComment[]): Reviews => {
  if (drafts.length > 0) return { ...reviews, drafts: { ...reviews.drafts, [key]: drafts } };
  const { [key]: _gone, ...rest } = reviews.drafts;
  return { ...reviews, drafts: rest };
};

export const reviewStore = {
  add: (key: string, comment: PendingComment) =>
    publish(withDrafts(key, [...(reviews.drafts[key] ?? NONE), comment])),
  remove: (key: string, id: string) =>
    publish(
      withDrafts(
        key,
        (reviews.drafts[key] ?? NONE).filter((each) => each.id !== id),
      ),
    ),
  /** Takes away the comments a review sent: those added meanwhile stay. */
  removeSent: (key: string, ids: readonly string[]) => {
    const sent = new Set(ids);
    publish(
      withDrafts(
        key,
        (reviews.drafts[key] ?? NONE).filter((each) => !sent.has(each.id)),
      ),
    );
  },
  clear: (key: string) => publish(withDrafts(key, NONE)),
  comments: (key: string) => reviews.drafts[key] ?? NONE,
  summary: (key: string) => reviews.summaries[key] ?? "",
  setSummary: (key: string, body: string) =>
    publish({ ...reviews, summaries: { ...reviews.summaries, [key]: body } }),
  comment: (key: string) => reviews.comments[key] ?? "",
  setComment: (key: string, body: string) =>
    publish({
      ...reviews,
      comments:
        body.length === 0 ? without(reviews.comments, key) : { ...reviews.comments, [key]: body },
    }),
  /** Clears an unsent comment that just posted, unless more was typed meanwhile. */
  clearSentComment: (key: string, sent: string) => {
    if ((reviews.comments[key] ?? "").trim() !== sent) return;
    publish({ ...reviews, comments: without(reviews.comments, key) });
  },
  /** Clears the summary a review sent, unless it was written on since. */
  clearSent: (key: string, sent: string) => {
    if (reviews.summaries[key] !== sent) return;
    const { [key]: _gone, ...rest } = reviews.summaries;
    publish({ ...reviews, summaries: rest });
  },
  /** A review went: what it sent leaves the draft, what was written
   * meanwhile stays, and the review begins again from nothing. */
  landed: (key: string, ids: readonly string[], summary: string) => {
    reviewStore.removeSent(key, ids);
    reviewStore.clearSent(key, summary);
    publish({ ...reviews, started: without(reviews.started, key) });
  },
  /** The head a review is begun on, kept from its first word or verdict. */
  start: (key: string, head: string) => {
    if (reviews.started[key] === undefined)
      publish({ ...reviews, started: { ...reviews.started, [key]: head } });
  },
  /** The person keeps a review begun before a push for the head now. */
  restart: (key: string, head: string) =>
    publish({ ...reviews, started: { ...reviews.started, [key]: head } }),
  editing: (key: string): Editing | undefined => reviews.editing[key],
  setEditing: (key: string, editing: Editing | null) =>
    publish({
      ...reviews,
      editing:
        editing === null ? without(reviews.editing, key) : { ...reviews.editing, [key]: editing },
    }),
};

export const usePendingComments = (key: string): readonly PendingComment[] =>
  useSyncExternalStore(subscribe, () => reviews.drafts[key] ?? NONE);

export const useSummary = (key: string): string =>
  useSyncExternalStore(subscribe, () => reviews.summaries[key] ?? "");

export const useComment = (key: string): string =>
  useSyncExternalStore(subscribe, () => reviews.comments[key] ?? "");

export const useStarted = (key: string): string | undefined =>
  useSyncExternalStore(subscribe, () => reviews.started[key]);
