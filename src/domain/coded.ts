import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

export { CodedError, isCodedFailure } from "@matter/sdk";

/** Whatever a Node call threw, carried in the failure channel until the
 * coded failure that says what it means takes it as its cause. */
export class Caught extends Data.TaggedError("Caught")<{ readonly cause: unknown }> {}

/** Runs one Node call: what it rejects with is carried as `Caught`. */
export const tried = <A>(run: () => Promise<A>): Effect.Effect<A, Caught> =>
  Effect.tryPromise({ try: run, catch: (cause) => new Caught({ cause }) });
