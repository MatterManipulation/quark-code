// Why an open is refused: the failures of Terminal's contract, which its own
// open tool shares.

import { CodedError, QUARK_LIMITS } from "@matter/sdk";
import * as Schema from "effect/Schema";

export class FolderNotFound extends CodedError<FolderNotFound>()("FOLDER_NOT_FOUND", {
  fields: { cwd: Schema.String },
  message: ({ cwd }) => `There's no folder at ${cwd}.`,
  guidance: "Give the absolute path of a folder that exists.",
}) {}

/** An agent is behind the call while the person doesn't let agents open
 * terminals or suggest commands. */
export class PermissionOff extends CodedError<PermissionOff>()("PERMISSION_OFF", {
  message: "Agents aren't allowed to open terminals or suggest commands now.",
  guidance: "Turn it on in Settings → Allowed actions.",
  agentGuidance:
    "Only the person can allow it, in Settings → Allowed actions. Don't retry; tell them what you wanted to do.",
}) {}

export class ShellNotFound extends CodedError<ShellNotFound>()("SHELL_NOT_FOUND", {
  fields: { shell: Schema.String },
  message: ({ shell }) => `The shell chosen in Terminal's settings isn't at ${shell}.`,
  guidance: "Choose another shell in Terminal's settings.",
}) {}

export class TooManyTerminals extends CodedError<TooManyTerminals>()("TOO_MANY_TERMINALS", {
  message: `You have ${QUARK_LIMITS.ptys} terminals running, as many as Terminal can run at once.`,
  guidance: "Close one you no longer need, then open another.",
}) {}

export class TooManyTabs extends CodedError<TooManyTabs>()("TOO_MANY_TABS", {
  message: "Terminal has as many tabs as it shows at once.",
  guidance: "Hide a tab you don't need, then open this one.",
}) {}

/** The person confirmed an agent's open with the card naming one shell, and
 * Terminal's settings named another by the opening's turn: nothing opens on
 * a shell they weren't shown. */
export class ShellChanged extends CodedError<ShellChanged>()("SHELL_CHANGED", {
  message: "Terminal's shell changed while you were asked, so nothing was opened.",
  guidance: "Ask again.",
}) {}

export const openErrors = [
  FolderNotFound,
  PermissionOff,
  ShellChanged,
  ShellNotFound,
  TooManyTabs,
  TooManyTerminals,
] as const;
