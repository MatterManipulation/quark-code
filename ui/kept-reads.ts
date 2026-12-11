// Display snapshots live for this window runtime. Reading one never opens a
// subscription. The mounted view still uses the SDK read and its usual pace.
import { type Read, useLive } from "@matter/sdk/window";
import { useLayoutEffect, useRef } from "react";
import { type PrReadCache, revisionOf } from "../src/domain/prs/read-cache.ts";
import { RECENT_LISTS } from "../src/prs/list-service.ts";
import { prService } from "../src/prs/service.ts";
import { threadsService } from "../src/threads/service.ts";

export class RecentReads {
  private readonly scopes = new Map<string, Map<string, unknown>>();
  private clearCount = 0;

  constructor(private readonly limit: number) {}

  get epoch(): number {
    return this.clearCount;
  }

  clear() {
    this.scopes.clear();
    this.clearCount += 1;
  }

  delete(scope: string) {
    this.scopes.delete(scope);
  }

  get<T>(scope: string, key: string): T | undefined {
    // A key belongs to one service answer and its exact input.
    // Refresh recency on read so eviction is true LRU rather than FIFO.
    const reads = this.scopes.get(scope);
    if (reads === undefined || !reads.has(key)) return undefined;
    const value = reads.get(key) as T;
    this.scopes.delete(scope);
    this.scopes.set(scope, reads);
    reads.delete(key);
    reads.set(key, value);
    return value;
  }

  keep<T>(scope: string, key: string, value: T) {
    const reads = this.scopes.get(scope) ?? new Map<string, unknown>();
    this.scopes.delete(scope);
    this.scopes.set(scope, reads);
    reads.delete(key);
    reads.set(key, value);
    // Bound file and page reads inside even a single long-lived scope.
    if (reads.size > 64) reads.delete(reads.keys().next().value as string);
    if (this.scopes.size > this.limit)
      this.scopes.delete(this.scopes.keys().next().value as string);
  }
}

export const prReads = new RecentReads(6);
export const threadReads = new RecentReads(6);
export const listReads = new RecentReads(RECENT_LISTS);

let prAccess = 0;
export const currentPrAccess = () => prAccess;

export function usePrReadCache() {
  const cache = useLive(prService.readCache);
  if (prAccess !== cache.scope) {
    prAccess = cache.scope;
    prReads.clear();
    listReads.clear();
  }
  return cache;
}

export const followRevision = (cache: PrReadCache, ...parts: readonly string[]) =>
  cache.scope === 0 && cache.floor === 0 && parts.every((part) => cache.writes[part] === undefined)
    ? {}
    : { readRevision: revisionOf(cache, ...parts) };

export function useForgetDeletedThreads() {
  const deleted = useLive(threadsService.deleted);
  useLayoutEffect(() => {
    for (const id of deleted) threadReads.delete(id);
  }, [deleted]);
  return deleted;
}

export const answerOf = <T>(read: Read<T, unknown>): T | undefined =>
  read.kind === "ready" ? read.value : undefined;

export const readKey = (member: string, input: object) => JSON.stringify([member, input]);

export function useKeptValue<T>(
  cache: RecentReads,
  scope: string,
  key: string,
  answer: T | undefined,
  merge?: (before: T, next: T) => T,
  enabled = true,
  /** Stable display identity decoupled from `readRevision`: while this hook
   * stays mounted for the same `(scope, stableKey)` and `cache.epoch`, a live
   * write invalidation refreshes in place instead of flashing empty/ghost UI.
   * A fresh mount after a write has no mounted fallback and still waits for
   * the invalidated revision. */
  stableKey?: string,
): T | undefined {
  const mounted = useRef<{
    cache: RecentReads;
    epoch: number;
    scope: string;
    stableKey: string;
    value: T | undefined;
  } | null>(null);
  const before = enabled ? cache.get<T>(scope, key) : undefined;
  const fallback =
    enabled &&
    stableKey !== undefined &&
    mounted.current !== null &&
    mounted.current.cache === cache &&
    mounted.current.epoch === cache.epoch &&
    mounted.current.scope === scope &&
    mounted.current.stableKey === stableKey
      ? mounted.current.value
      : undefined;
  const prior = before ?? fallback;
  const value =
    answer === undefined ? prior : prior !== undefined && merge ? merge(prior, answer) : answer;
  useLayoutEffect(() => {
    if (!enabled) {
      mounted.current = null;
      return;
    }
    if (answer !== undefined && value !== undefined) {
      cache.keep(scope, key, value);
      if (stableKey !== undefined) {
        mounted.current = { cache, epoch: cache.epoch, scope, stableKey, value };
      }
    }
  }, [cache, scope, key, answer, value, enabled, stableKey]);
  return value;
}
