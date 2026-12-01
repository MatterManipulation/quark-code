// Quiet repositories cost less over time; use and changed refs reset the pace.
import type { SyncRecord, SyncRecords } from "./records.ts";

export const SYNC_MS = 30 * 60_000;
export const MAX_UNCHANGED = 3;
export const MAX_SYNC_MS = SYNC_MS * 2 ** MAX_UNCHANGED;
export const SYNC_TICK_MS = 10_000;

export const intervalOf = (record: SyncRecord | undefined): number =>
  record?.failure != null
    ? SYNC_MS
    : SYNC_MS * 2 ** Math.min(MAX_UNCHANGED, Math.max(0, record?.unchanged ?? 0));

export const afterBackground = (record: SyncRecord | undefined, changed: boolean): number =>
  changed ? 0 : Math.min(MAX_UNCHANGED, (record?.unchanged ?? 0) + 1);

/** Spread the repositories' individual rates across the one lane. */
export const spacingFor = (
  repositories: readonly { readonly id: string }[],
  records: SyncRecords,
): number => {
  const rate = repositories.reduce(
    (sum, repository) => sum + 1 / intervalOf(records[repository.id]),
    0,
  );
  return rate === 0 ? SYNC_TICK_MS : Math.max(SYNC_TICK_MS, Math.round(1 / rate));
};
