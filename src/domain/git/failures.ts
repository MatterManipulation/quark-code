// Git's failures, one code per failure the person or an agent can act on;
// anything unrecognised is GIT_FAILED. Each carries the command (its first
// two words, without a URL's userinfo) and Git's own output, which agents
// read and the person's words never quote.
import * as Schema from "effect/Schema";
import { CodedError } from "../coded.ts";

const fields = { command: Schema.String, output: Schema.String };

export class GitUnavailable extends CodedError<GitUnavailable>()("GIT_UNAVAILABLE", {
  fields: { command: Schema.String, cause: Schema.Defect() },
  message: "This needs Git, which isn't installed.",
  guidance: "Install Git, then try again.",
  agentGuidance:
    "No git on the PATH Matter runs with: install it with the person's approval (xcode-select --install, winget install --id Git.Git -e, or the distribution's git package).",
}) {}

export class GitNotStarted extends CodedError<GitNotStarted>()("GIT_NOT_STARTED", {
  fields: { command: Schema.String, reason: Schema.String },
  message: ({ reason }) => `Git didn't start: ${reason}`,
  guidance: "Try again; if it keeps failing, Matter's log has why.",
}) {}

export class GitAuth extends CodedError<GitAuth>()("GIT_AUTH", {
  fields,
  message: "Git has no sign-in for this repository.",
  guidance: "Set up Git access to it, with an SSH key or a credential helper, then try again.",
}) {}

export class GitHostKey extends CodedError<GitHostKey>()("GIT_HOST_KEY", {
  fields,
  message: "Git can't confirm the server is the right one.",
  guidance: "Check and trust the host's key, then try again.",
}) {}

export class GitRepoNotFound extends CodedError<GitRepoNotFound>()("GIT_REPO_NOT_FOUND", {
  fields,
  message: "The repository wasn't found.",
  guidance: "Check the address, and that your Git account can see it.",
}) {}

export class GitRefNotFound extends CodedError<GitRefNotFound>()("GIT_REF_NOT_FOUND", {
  fields,
  message: "That branch, tag or commit isn't there.",
}) {}

export class GitNetwork extends CodedError<GitNetwork>()("GIT_NETWORK", {
  fields,
  message: "The server can't be reached.",
  guidance: "Check the connection, then try again.",
}) {}

export class GitDiskFull extends CodedError<GitDiskFull>()("GIT_DISK_FULL", {
  fields,
  message: "The disk is full.",
  guidance: "Free some disk space, then try again.",
}) {}

export class GitLocked extends CodedError<GitLocked>()("GIT_LOCKED", {
  fields,
  message: "Another Git command is working in this repository.",
  guidance: "Wait for it to finish, then try again.",
}) {}

export class GitIdentity extends CodedError<GitIdentity>()("GIT_IDENTITY", {
  fields,
  message: "Git doesn't know who you are.",
  guidance: "Set your Git name and email, then try again.",
  agentGuidance: "Set git config --global user.name and user.email with the person, then retry.",
}) {}

export class GitTimeout extends CodedError<GitTimeout>()("GIT_TIMEOUT", {
  fields: { command: Schema.String, seconds: Schema.Finite },
  message: ({ command, seconds }) => `${command} took longer than ${seconds} s and was ended.`,
}) {}

export class GitOutputTooLarge extends CodedError<GitOutputTooLarge>()("GIT_OUTPUT_TOO_LARGE", {
  fields: { command: Schema.String, limit: Schema.Finite },
  message: "This is too large for Code to read.",
}) {}

export class GitFailed extends CodedError<GitFailed>()("GIT_FAILED", {
  fields: { ...fields, exitCode: Schema.Finite },
  message: ({ command, exitCode }) => `${command} failed (exit ${exitCode}).`,
}) {}

export class FolderMissing extends CodedError<FolderMissing>()("FOLDER_MISSING", {
  fields: { path: Schema.String },
  message: ({ path }) => `${path} isn't there.`,
  guidance: "It was moved or deleted.",
}) {}

/** The clone's own configuration holds settings beyond the plain ones,
 * which the person hasn't trusted as they are now (`git/settings.ts`). */
export class GitSettingsUntrusted extends CodedError<GitSettingsUntrusted>()(
  "GIT_SETTINGS_UNTRUSTED",
  {
    fields: { keys: Schema.Array(Schema.String) },
    message: "This repository has Git settings or hooks of its own that you haven't trusted.",
    guidance: "Read and trust them to let Code's Git work in it.",
  },
) {}

/** The hooks folder holds more files than Code reads to trust: refused,
 * never trusted as a whole, since a hook added among them would run. */
export class GitHooksTooMany extends CodedError<GitHooksTooMany>()("GIT_HOOKS_TOO_MANY", {
  fields: { folder: Schema.String, most: Schema.Int },
  message: ({ most }) =>
    `This repository has more hook files than Code can check (over ${most}), so Code's Git won't commit or push in it.`,
  guidance: ({ folder }) => `Remove the hook files you don't use from ${folder}, then try again.`,
}) {}

export class GitHooksPathUnusable extends CodedError<GitHooksPathUnusable>()(
  "GIT_HOOKS_PATH_UNUSABLE",
  {
    fields: { folder: Schema.String },
    message: () =>
      "Code can't read the hooks folder Git names for this repository, so Code's Git won't commit or push in it.",
    guidance: ({ folder }) =>
      `Set core.hooksPath to a folder whose name is plain text instead of ${folder}, then try again.`,
  },
) {}

export class GitHooksUnreadable extends CodedError<GitHooksUnreadable>()("GIT_HOOKS_UNREADABLE", {
  fields: { folder: Schema.String },
  message: ({ folder }) =>
    `Code couldn't check the hook files in ${folder}, so Code's Git won't commit or push in this repository.`,
  guidance: () => "Let your account list that folder and read every file in it, then try again.",
}) {}

const GIT_FAILURES = [
  GitUnavailable,
  GitNotStarted,
  GitAuth,
  GitHostKey,
  GitRepoNotFound,
  GitRefNotFound,
  GitNetwork,
  GitDiskFull,
  GitLocked,
  GitIdentity,
  GitTimeout,
  GitOutputTooLarge,
  GitFailed,
  FolderMissing,
  GitSettingsUntrusted,
  GitHooksTooMany,
  GitHooksPathUnusable,
  GitHooksUnreadable,
] as const;

/** Every failure a Git command can end in. */
export type GitFailure = InstanceType<(typeof GIT_FAILURES)[number]>;

export const isGitFailure = (error: unknown): error is GitFailure =>
  GIT_FAILURES.some((failure) => error instanceof failure);

/** Git's own words in a failure, or the failure's when Git said nothing. */
export const gitWords = (failure: GitFailure): string =>
  "output" in failure && failure.output !== "" ? failure.output : failure.message;

type Classified = typeof GitAuth | typeof GitHostKey | typeof GitRepoNotFound;

// Git prints no code of its own, so its message is read, in the C locale every
// command runs in. Order matters: Git often prints a generic line under the
// specific one. git.test.ts holds a real message for each.
const PATTERNS: ReadonlyArray<{
  readonly failure: Classified | typeof GitRefNotFound | typeof GitNetwork | typeof GitDiskFull;
  readonly rx: RegExp;
}> = [
  { failure: GitHostKey, rx: /host key verification failed/i },
  {
    failure: GitAuth,
    rx: /permission denied \(publickey|terminal prompts disabled|could not read (?:username|password)|authentication failed|invalid username or password|repository access denied|returned error: 40[13]/i,
  },
  { failure: GitDiskFull, rx: /no space left on device/i },
  {
    failure: GitRepoNotFound,
    rx: /repository not found|repository '[^']*' does not exist|conq: repository does not exist|does not appear to be a git repository|not a git repository|returned error: 404/i,
  },
  {
    failure: GitRefNotFound,
    rx: /couldn't find remote ref|remote branch .* not found|unknown revision|invalid reference|not a valid object name|no such ref was fetched/i,
  },
  {
    failure: GitNetwork,
    rx: /could not resolve (?:host|proxy)|connection (?:timed out|refused|reset)|temporary failure in name resolution|network is unreachable|failed to connect|couldn't connect to server/i,
  },
];

const LOCKED = /unable to create '[^']*\.lock': file exists/i;
const IDENTITY = /please tell me who you are|unable to auto-detect email address|empty ident name/i;

/** The failure Git's output names, for a command that exited with `exitCode`. */
export function classify(command: string, output: string, exitCode: number): GitFailure {
  if (LOCKED.test(output)) return new GitLocked({ command, output });
  if (IDENTITY.test(output)) return new GitIdentity({ command, output });
  for (const { failure, rx } of PATTERNS)
    if (rx.test(output)) return new failure({ command, output });
  return new GitFailed({ command, output, exitCode });
}
