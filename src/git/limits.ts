// An agent's write and its host's limits.
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { RateLimited } from "../domain/hosts/failures.ts";

/** What one call waits by itself, all its waits together: its method's timeout is longer. */
const BUDGET_MS = 5 * 60_000;

/** A call's waits. An act the host refused for its limits sleeps until the
 * host's time where the budget reaches it, and runs once more, its reads and
 * allowed action checked again as a call made then would. An act's write is
 * the last it asks of the host, so one refused has done nothing. */
export const limitWaits = Effect.map(
  Clock.currentTimeMillis,
  (started) =>
    <A, E, R>(act: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Effect.catchIf(
        act,
        (failure): failure is E & RateLimited =>
          failure instanceof RateLimited &&
          failure.maybeDone === undefined &&
          failure.retryAt <= started + BUDGET_MS,
        ({ retryAt }) =>
          Effect.flatMap(Clock.currentTimeMillis, (now) =>
            Effect.delay(act, Math.max(0, retryAt - now)),
          ),
      ),
);
