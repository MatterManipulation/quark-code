// An agent that isn't the thread's own, as Code keeps it from Matter's stamp
// on the call (`caller.ts` makes and words it). Schema only: the views
// import it.
import * as Schema from "effect/Schema";

export const Caller = Schema.Union([
  Schema.TaggedStruct("matter", {}),
  /** One of a quark's agents: the quark's title and the agent's name. */
  Schema.TaggedStruct("quark", { quark: Schema.String, name: Schema.String }),
  /** An agent outside Matter, by what its client called itself, if it said. */
  Schema.TaggedStruct("outside", { name: Schema.optionalKey(Schema.String) }),
]);
export type Caller = typeof Caller.Type;
