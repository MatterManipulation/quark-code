// The sync lane: one Git network operation at a time in a repository, and one
// that runs is never cut short for another. Turns come in two classes. What a
// person, a thread or an agent's call waits on (`waited`) runs beside other
// repositories' turns, a few at once. What gives way to that (`queued`: an
// agent's list of first clones, though its call waits too, and the background's
// fetches) starts only while nothing else runs. Within a class, turns go in the
// order asked.
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

export type Turn = "waited" | "queued";

/** The most that run at once: 20 clones asked for together don't all start. */
const AT_ONCE = 4;

interface Waiter {
  /** The repository the turn is for; null until it is known, when no other runs beside it. */
  readonly key: string | null;
  readonly go: Deferred.Deferred<void>;
}

interface Line {
  readonly running: readonly Waiter[];
  readonly waited: readonly Waiter[];
  readonly queued: readonly Waiter[];
}

export interface Lane {
  /** Runs `work` in a turn of its class, holding its repository until it ends. */
  readonly turn: (
    turn: Turn,
    key: string | null,
  ) => <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /** The running turn that named no repository is for `key`: others may run beside it. */
  readonly named: (key: string) => Effect.Effect<void>;
  /** Someone waits on `key`'s queued turn now: it joins the waited class, last. */
  readonly awaited: (key: string) => Effect.Effect<void>;
  /** The turns waiting, in the order they will run: each by its repository,
   * null for one that names none yet (the background's). */
  readonly waiting: Stream.Stream<readonly (string | null)[]>;
  readonly waitingNow: Effect.Effect<readonly (string | null)[]>;
}

const keysOf = (line: Line) => [...line.waited, ...line.queued].map(({ key }) => key);
const out = ({ running, waited, queued }: Line, { go }: Waiter): Line => {
  const rest = (all: readonly Waiter[]) => all.filter((each) => each.go !== go);
  return { running: rest(running), waited: rest(waited), queued: rest(queued) };
};

/** The turns that can start now, and the line once they have. */
const starting = (line: Line, started: readonly Waiter[] = []): [readonly Waiter[], Line] => {
  const { running, waited, queued } = line;
  const apart = ({ key }: Waiter) =>
    running.every((each) => each.key !== null && key !== null && each.key !== key);
  const next = running.length < AT_ONCE ? waited.find(apart) : undefined;
  const one = next ?? (running.length === 0 ? queued[0] : undefined);
  if (one === undefined) return [started, line];
  return starting({ ...out(line, one), running: [...running, one] }, [...started, one]);
};

export const makeLane = Effect.gen(function* () {
  const line = yield* SubscriptionRef.make<Line>({ running: [], waited: [], queued: [] });

  /** Changes the line, and starts every turn that then can. */
  const change = (next: (now: Line) => Line) =>
    SubscriptionRef.modify(line, (now) => starting(next(now))).pipe(
      Effect.flatMap((started) =>
        Effect.all(started.map(({ go }) => Deferred.succeed(go, void 0))),
      ),
      Effect.asVoid,
      Effect.uninterruptible,
    );

  const turn =
    (turn: Turn, key: string | null) =>
    <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const waiter: Waiter = { key, go: yield* Deferred.make<void>() };
          yield* change((now) => ({ ...now, [turn]: [...now[turn], waiter] }));
          // Ended, or stopped while it waits or as it is told to start: out of the line.
          return yield* restore(Effect.andThen(Deferred.await(waiter.go), work)).pipe(
            Effect.ensuring(change((now) => out(now, waiter))),
          );
        }),
      );

  return {
    turn,
    named: (key) =>
      change((now) => ({
        ...now,
        running: now.running.map((each) => (each.key === null ? { ...each, key } : each)),
      })),
    awaited: (key) =>
      change((now) => {
        const queued = now.queued.find((each) => each.key === key);
        return queued === undefined
          ? now
          : { ...out(now, queued), waited: [...now.waited, queued] };
      }),
    waiting: SubscriptionRef.changes(line).pipe(Stream.map(keysOf)),
    waitingNow: Effect.map(SubscriptionRef.get(line), keysOf),
  } satisfies Lane;
});
