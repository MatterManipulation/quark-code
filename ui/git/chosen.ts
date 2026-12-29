// The repository a thread's details card acts on, where the thread has
// several: the one chosen there, as the person left it (kept by Code, so it
// stays across windows and restarts), else the first whose worktree is
// there. The Git act, Open in, the scripts and the terminal read it here, so
// all act on the same one. A choice
// just made is drawn at once, before Code's copy comes back, and takes
// Changes to that repository.
import { useLive } from "@matter/sdk/window";
import { useEffect, useSyncExternalStore } from "react";
import { gitService } from "../../src/git/service.ts";
import type { MembershipId, ThreadId } from "../../src/stored/ids.ts";
import type { Thread } from "../../src/stored/threads.ts";

/** Each thread's pick, and the choice Code held as it was made: the pick is
 * the thread's until Code's copy moves, by this pick or one made elsewhere. */
const chosen = new Map<
  ThreadId,
  { readonly membership: MembershipId; readonly over: MembershipId | undefined }
>();
/** A pick in the details card: its repository, and an identity of its own, so
 * picking the same repository again is a pick again. */
export interface Pick {
  readonly membership: MembershipId;
}
/** Each thread's latest pick, until Changes has gone to it (`takePick`):
 * a pick made while Changes is behind another tab or put away waits for it. */
const picks = new Map<ThreadId, Pick>();
const hearing = new Set<() => void>();
const subscribe = (hear: () => void) => {
  hearing.add(hear);
  return () => hearing.delete(hear);
};

const MAX_THREADS = 200;
const setBounded = <K, V>(map: Map<K, V>, key: K, value: V) => {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_THREADS) map.delete(map.keys().next().value as K);
};

/** The person chose `membership` in the thread's details card, `over` the
 * choice Code holds: drawn at once, while the caller keeps it with Code
 * (`gitService.choose`). */
export const choose = (
  thread: ThreadId,
  membership: MembershipId,
  over: MembershipId | undefined,
) => {
  setBounded(chosen, thread, { membership, over });
  setBounded(picks, thread, { membership });
  for (const hear of hearing) hear();
};

/** The memberships whose worktree is there, and the one the details card acts on. */
export const chosenOf = <
  M extends { readonly id: string; readonly worktree: { readonly _tag: string } },
>(
  repositories: readonly M[],
  id: string | undefined,
): { readonly present: readonly M[]; readonly membership: M | undefined } => {
  const present = repositories.filter((each) => each.worktree._tag === "present");
  return { present, membership: present.find((each) => each.id === id) ?? present[0] };
};

export const useChosen = (thread: Thread) => {
  const kept = useLive(gitService.chosen, (all) => all[thread.id]);
  const justNow = useSyncExternalStore(subscribe, () => chosen.get(thread.id));
  const moved = justNow !== undefined && justNow.over !== kept;
  // Let go for good: Code's copy may come back to what the pick was made over.
  useEffect(() => {
    if (moved && chosen.get(thread.id) === justNow) chosen.delete(thread.id);
  }, [moved, justNow, thread.id]);
  return chosenOf(thread.repositories, moved ? kept : (justNow?.membership ?? kept));
};

/** The person's latest pick for the thread in this window that Changes
 * hasn't gone to yet, if any. */
export const usePicked = (thread: ThreadId) =>
  useSyncExternalStore(subscribe, () => picks.get(thread));

/** Changes went to the pick, or has no section for it: the pick is done. A
 * later pick, of the same repository too, is a new one. */
export const takePick = (thread: ThreadId, pick: Pick) => {
  if (picks.get(thread) === pick) picks.delete(thread);
};
