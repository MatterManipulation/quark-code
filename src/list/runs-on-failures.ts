// Why an agent can't change what a thread runs on as it asked. No Node here:
// the window imports the service that names them.
import { CodedError } from "@matter/sdk";
import * as Schema from "effect/Schema";

export class NothingToChange extends CodedError<NothingToChange>()("NOTHING_TO_CHANGE", {
  message: "Nothing to change: name an engine, a model or an effort.",
  agentGuidance: "Pass engine, or choices by ID as matter_engines lists them.",
}) {}

/** An option the person keeps: Fast mode, charged to their usage, and any
 * other than the model and effort. */
export class OptionIsThePersons extends CodedError<OptionIsThePersons>()("OPTION_IS_THE_PERSONS", {
  fields: { option: Schema.String, ids: Schema.String },
  message: ({ option, ids }) =>
    `${option.charAt(0).toUpperCase()}${option.slice(1)} is the person's to change: an agent changes only the model and effort (${ids}).`,
}) {}

/** Its engine doesn't offer that value, as Matter's own refusal is coded. */
export class OptionNotOffered extends CodedError<OptionNotOffered>()("AGENT_OPTION_UNAVAILABLE", {
  fields: { engine: Schema.String, option: Schema.String, offered: Schema.String },
  message: ({ engine, option, offered }) =>
    offered === ""
      ? `${engine} has no ${option} to choose now.`
      : `${engine} doesn't offer that ${option}. It offers ${offered}.`,
}) {}

export class EffortAfterMove extends CodedError<EffortAfterMove>()("EFFORT_AFTER_MOVE", {
  message: "Its turn is running, so the move waits for the turn's end.",
  agentGuidance: "Move it with its model now, and set its effort once it has moved.",
}) {}
