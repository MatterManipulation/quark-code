// A lane a key: work for one key runs one at a time, work for others meanwhile,
// and a key's lane is there only while something holds or waits for it.
import * as Effect from "effect/Effect";
import * as RcMap from "effect/RcMap";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

export type Lanes<K> = RcMap.RcMap<K, Semaphore.Semaphore>;

/** Lanes for the scope that makes them. */
export const makeLanes = <K>() => RcMap.make({ lookup: (_: K) => Semaphore.make(1) });

/** Runs `work` in `key`'s lane, holding it from asking until `work` ends, in
 * a scope of its own: the caller's scope, if `work` needs one, is its own. */
export const inLane =
  <K>(lanes: Lanes<K>, key: K) =>
  <A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.acquireUseRelease(
      Scope.make(),
      (scope) =>
        Effect.flatMap(Scope.provide(RcMap.get(lanes, key), scope), (lane) =>
          lane.withPermits(1)(work),
        ),
      (scope, exit) => Scope.close(scope, exit),
    );
