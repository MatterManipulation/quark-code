// A read refused until the person trusts a repository's own Git settings
// (GIT_SETTINGS_UNTRUSTED) is said once, by the thread's setup banner, never
// by the part that read it. The part says so here; the banner shows while
// the refusal is the latest word for the thread: a yes moves what Code
// checked for the thread (`review.checked`), every part reads again, and
// one still refused says so again.
import { useLive } from "@matter/sdk/window";
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import { reviewService } from "../../src/review/service.ts";
import type { RepositoryId, ThreadId } from "../../src/stored/ids.ts";
import { waitsForTrust } from "../trust.ts";

const MAX_REFUSED = 200;

/** Each thread's repository a read was refused for, by `<thread>:<repository>`,
 * at the thread's `checked` count then. */
const refused = new Map<string, number>();
const hearing = new Set<() => void>();
const subscribe = (hear: () => void) => {
  hearing.add(hear);
  return () => hearing.delete(hear);
};
const keyOf = (thread: ThreadId, repository: RepositoryId) => `${thread}:${repository}`;

const useChecked = (thread: ThreadId) => useLive(reviewService.checked, (all) => all[thread] ?? 0);

/** A part's read of the thread's repository failed with `failure`: kept
 * for the banner when only trust ends it. Once per failure, so a failure
 * still shown after a yes doesn't count again. */
export function useRefusedForTrust(
  thread: ThreadId,
  repository: RepositoryId,
  failure: { readonly code?: string; readonly _tag?: string } | undefined,
) {
  const checked = useChecked(thread);
  const code = failure?.code ?? failure?._tag;
  const keep = useEffectEvent(() => {
    const key = keyOf(thread, repository);
    refused.delete(key);
    refused.set(key, checked);
    if (refused.size > MAX_REFUSED) refused.delete(refused.keys().next().value as string);
    for (const hear of hearing) hear();
  });
  useEffect(() => {
    if (failure !== undefined && code !== undefined && waitsForTrust(code)) keep();
  }, [failure, code]);
  return code !== undefined && waitsForTrust(code);
}

/** Whether a read of the thread's repository is refused for trust now. */
export function useWaitsForTrust(thread: ThreadId, repository: RepositoryId) {
  const checked = useChecked(thread);
  const at = useSyncExternalStore(subscribe, () => refused.get(keyOf(thread, repository)));
  return at === checked;
}
