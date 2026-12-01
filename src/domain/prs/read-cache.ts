import * as Schema from "effect/Schema";

export const PrReadCache = Schema.Struct({
  scope: Schema.Int,
  floor: Schema.Int,
  writes: Schema.Record(Schema.String, Schema.Int),
});
export type PrReadCache = typeof PrReadCache.Type;
export const emptyPrReadCache: PrReadCache = { scope: 0, floor: 0, writes: {} };
export const readRevision = { readRevision: Schema.optionalKey(Schema.String) };

export const revisionOf = (cache: PrReadCache, ...names: readonly string[]) =>
  `${cache.scope}:${Math.max(cache.floor, ...names.map((name) => cache.writes[name] ?? 0))}`;
