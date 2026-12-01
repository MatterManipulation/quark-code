// Why Code doesn't open a file in the person's editor or an app: Open in's
// failures. The window imports this file, so no Node here.
import { CodedError } from "@matter/sdk";
import * as Schema from "effect/Schema";

export class AppUnavailable extends CodedError<AppUnavailable>()("APP_UNAVAILABLE", {
  fields: { app: Schema.String },
  message: ({ app }) => `${app} isn't on this computer now.`,
  guidance: "Choose another in Open in, or in Settings → Code → Editor.",
}) {}

export class OpenUnavailable extends CodedError<OpenUnavailable>()("OPEN_UNAVAILABLE", {
  fields: { why: Schema.String },
  message: "Code can't open apps on this computer.",
  agentGuidance: "`why` says what Code launches apps through and what was missing.",
}) {}

export class OpenFailed extends CodedError<OpenFailed>()("OPEN_FAILED", {
  fields: { app: Schema.String, said: Schema.String },
  message: ({ app }) => `${app} didn't open.`,
  guidance: "Try again, or choose another in Open in.",
  agentGuidance: "`said` is what the launcher printed.",
}) {}

/** The person chose no editor in Code's settings: the caller opens the file
 * its own way. */
export class EditorNotChosen extends CodedError<EditorNotChosen>()("EDITOR_NOT_CHOSEN", {
  message: "No editor is chosen in Code's settings.",
  guidance: "Choose one in Settings → Code → Editor.",
}) {}
