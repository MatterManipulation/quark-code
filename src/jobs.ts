// One job a key at a time, for the run. A job goes on after the call that
// started it, until it ends or Code's run does, and a second for the same key
// is refused while it runs. It has no caller to fail to: what it does keeps
// how it went where the person reads it (a repository's sync record, a
// connection's account, a membership's setup), and what it couldn't keep, or
// a bug in it, is logged.
import { Quark } from "@matter/sdk/backend";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

/** Work nobody waits for: whatever ends it short of Code stopping is logged. */
export const logged =
  (what: string) =>
  <E>(work: Effect.Effect<void, E>): Effect.Effect<void> =>
    work.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logError(what, cause),
      ),
    );

export const makeJobs = <Key>(what: string) =>
  Effect.gen(function* () {
    const quark = yield* Quark;
    const running = yield* SubscriptionRef.make(HashSet.empty<Key>());
    /** Each started job's fiber, while it runs. */
    const fibers = yield* Ref.make(new Map<Key, Fiber.Fiber<void>>());
    return {
      /** The keys whose job runs now, and each change of them. */
      running: SubscriptionRef.changes(running),
      has: (key: Key) => Effect.map(SubscriptionRef.get(running), HashSet.has(key)),
      /** Starts `job` for `key` unless one runs for it: whether it started.
       * `first` runs before this answers, so what shows the job is there
       * from the moment it is. */
      start: <E>(key: Key, job: Effect.Effect<void, E>, first: Effect.Effect<void> = Effect.void) =>
        Effect.gen(function* () {
          const claimed = yield* SubscriptionRef.modify(running, (keys) => [
            !HashSet.has(keys, key),
            HashSet.add(keys, key),
          ]);
          if (!claimed) return false;
          yield* first;
          const fiber = yield* quark.background(
            job.pipe(
              logged(what),
              Effect.ensuring(
                Effect.andThen(
                  Ref.update(fibers, (all) => {
                    const next = new Map(all);
                    next.delete(key);
                    return next;
                  }),
                  SubscriptionRef.update(running, HashSet.remove(key)),
                ),
              ),
            ),
          );
          yield* Ref.update(fibers, (all) => new Map(all).set(key, fiber));
          return true;
        }).pipe(Effect.uninterruptible),
      /** Stops `key`'s started job, if one runs, once it has ended. */
      stop: (key: Key) =>
        Effect.flatMap(Ref.get(fibers), (all) => {
          const fiber = all.get(key);
          return fiber === undefined ? Effect.void : Fiber.interrupt(fiber);
        }),
      /** Waits until no job runs for `key`. */
      ended: (key: Key) =>
        SubscriptionRef.changes(running).pipe(
          Stream.filter((keys) => !HashSet.has(keys, key)),
          Stream.runHead,
          Effect.asVoid,
        ),
      /** Runs `work` as `key`'s job, in the caller's own fiber: none, and
       * nothing run, when a job runs for it already. */
      alone: <A, E, R>(key: Key, work: Effect.Effect<A, E, R>) =>
        Effect.uninterruptibleMask((stoppable) =>
          Effect.gen(function* () {
            const claimed = yield* SubscriptionRef.modify(running, (keys) => [
              !HashSet.has(keys, key),
              HashSet.add(keys, key),
            ]);
            if (!claimed) return Option.none<A>();
            return yield* stoppable(work).pipe(
              Effect.asSome,
              Effect.ensuring(SubscriptionRef.update(running, HashSet.remove(key))),
            );
          }),
        ),
    };
  });
