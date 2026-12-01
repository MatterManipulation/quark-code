import * as Data from "effect/Data";

export { CodedError, isCodedFailure } from "@matter/sdk";

/** Whatever a Node call threw, carried in the failure channel until the
 * coded failure that says what it means takes it as its cause. */
export class Caught extends Data.TaggedError("Caught")<{ readonly cause: unknown }> {}
