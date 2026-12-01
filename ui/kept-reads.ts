// Display snapshots live for this window runtime. Reading one never opens a
// subscription. The mounted view still uses the SDK read and its usual pace.
import { type Read, useLive } from "@matter/sdk/window";
import { useLayoutEffect } from "react";
import { type PrReadCache, revisionOf } from "../src/domain/prs/read-cache.ts";
import { RECENT_LISTS } from "../src/prs/list-service.ts";
import { prService } from "../src/prs/service.ts";
import { threadsService } from "../src/threads/service.ts";

export class RecentReads {
  private readonly scopes = new Map<string, Map<string, unknown>>();

  constructor(private readonly limit: number) {}

  clear() {
    this.scopes.clear();
  }

  delete(scope: string) {
    this.scopes.delete(scope);
  }

  get<T>(scope: string, key: string): T | undefined {
    // A key belongs to one service answer and its exact input.
    return this.scopes.get(scope)?.get(key) as T | undefined;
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
): T | undefined {
  const before = enabled ? cache.get<T>(scope, key) : undefined;
  const value =
    answer === undefined ? before : before !== undefined && merge ? merge(before, answer) : answer;
  useLayoutEffect(() => {
    if (value !== undefined) cache.keep(scope, key, value);
  }, [cache, scope, key, value]);
  return value;
}
