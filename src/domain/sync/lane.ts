// The sync lane: one Git network operation at a time, and the one that runs
// is never cut short for another. Turns come in two classes. What a person,
// a thread or an agent's call waits on (`waited`) goes ahead of what nobody
// waits on (`queued`: an agent's list of first clones, the background's
// fetches); within a class, turns go in the order asked.
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

export type Turn = "waited" | "queued";

interface Waiter {
  /** The repository the turn is for, when it is for one. */
  readonly key: string | null;
  readonly go: Deferred.Deferred<void>;
}

/** The turns waiting while one runs; null while the lane is free, when none can wait. */
type Line = {
  readonly waited: readonly Waiter[];
  readonly queued: readonly Waiter[];
} | null;

export interface Lane {
  /** Runs `work` in a turn of its class, holding the lane until it ends. */
  readonly turn: (
    turn: Turn,
    key: string | null,
  ) => <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /** Someone waits on `key`'s queued turn now: it joins the waited class, last. */
  readonly awaited: (key: string) => Effect.Effect<void>;
  /** The turns waiting, in the order they will run: each by its repository,
   * null for one that names none (the background's, a removal's). */
  readonly waiting: Stream.Stream<readonly (string | null)[]>;
  readonly waitingNow: Effect.Effect<readonly (string | null)[]>;
}

const without = (all: readonly Waiter[], one: Waiter) => all.filter((each) => each !== one);
const keysOf = (line: Line) =>
  line === null ? [] : [...line.waited, ...line.queued].map(({ key }) => key);
const out = (line: NonNullable<Line>, one: Waiter) => ({
  waited: without(line.waited, one),
  queued: without(line.queued, one),
});

export const makeLane = Effect.gen(function* () {
  const line = yield* SubscriptionRef.make<Line>(null);

  /** Hands the lane to the next waiter, waited first, or leaves it free. */
  const release = SubscriptionRef.modify(line, (now): [Waiter | undefined, Line] => {
    const next = now?.waited[0] ?? now?.queued[0];
    return now === null || next === undefined ? [undefined, null] : [next, out(now, next)];
  }).pipe(
    Effect.flatMap((next) =>
      next === undefined ? Effect.void : Effect.asVoid(Deferred.succeed(next.go, void 0)),
    ),
  );

  /** A waiter that stops waiting: out of the line, or, when the lane was
   * handed to it meanwhile, handed on. */
  const leave = (waiter: Waiter) =>
    SubscriptionRef.modify(line, (now): [boolean, Line] =>
      now !== null && (now.waited.includes(waiter) || now.queued.includes(waiter))
        ? [false, out(now, waiter)]
        : [true, now],
    ).pipe(Effect.flatMap((handed) => (handed ? release : Effect.void)));

  const turn =
    (turn: Turn, key: string | null) =>
    <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const waiter: Waiter = { key, go: yield* Deferred.make<void>() };
          const free = yield* SubscriptionRef.modify(line, (now): [boolean, Line] =>
            now === null
              ? [true, { waited: [], queued: [] }]
              : [false, { ...now, [turn]: [...now[turn], waiter] }],
          );
          if (!free)
            yield* restore(Deferred.await(waiter.go)).pipe(Effect.onInterrupt(() => leave(waiter)));
          return yield* restore(work).pipe(Effect.ensuring(release));
        }),
      );

  return {
    turn,
    awaited: (key) =>
      SubscriptionRef.update(line, (now) => {
        const queued = now?.queued.find((each) => each.key === key);
        return now === null || queued === undefined
          ? now
          : { waited: [...now.waited, queued], queued: without(now.queued, queued) };
      }),
    waiting: SubscriptionRef.changes(line).pipe(Stream.map(keysOf)),
    waitingNow: Effect.map(SubscriptionRef.get(line), keysOf),
  } satisfies Lane;
});
