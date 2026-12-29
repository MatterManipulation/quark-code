// How a host fails Code: the one closed set every host read and write
// returns. Each carries its host, so the person reads which one.
import * as Schema from "effect/Schema";
import { CodedError } from "../coded.ts";
import { bitbucketTokenGuidance, bitbucketTokenNeeds, CODE_NEEDS } from "./connection-needs.ts";
import { Host, hostName } from "./repo.ts";

/** No sign-in reaches the host: it has no connection, the way its connection
 * names has none (`gh` signed out, no token kept), or the host refused it. */
export class SignedOut extends CodedError<SignedOut>()("SIGNED_OUT", {
  fields: { host: Host },
  message: ({ host }) => `Code isn't signed in to ${hostName(host)}.`,
  guidance: "Sign in again or replace the token in Code's Settings → Connections.",
}) {}

/** The host has no such repository or pull request, or the sign-in can't see it. */
export class NotOnHost extends CodedError<NotOnHost>()("NOT_ON_HOST", {
  fields: { host: Host },
  message: ({ host }) => `${hostName(host)} has no such thing, or Code's sign-in can't see it.`,
  guidance: "Check that your account can open it on the host, then check again.",
}) {}

/** The host asked Code to wait until `retryAt` (epoch milliseconds). */
export class RateLimited extends CodedError<RateLimited>()("RATE_LIMITED", {
  fields: {
    host: Host,
    retryAt: Schema.Finite,
    /** Said in an answer that worked as HTTP: part of what was asked may be done. */
    maybeDone: Schema.optionalKey(Schema.Literal(true)),
  },
  message: ({ host }) => `${hostName(host)} asks Code to wait before asking again.`,
  guidance: "Check again once the host's limit resets.",
}) {}

/** The host answered, and said no: `said` is its own reason, cut short.
 * `required` marks a permission refusal: GitHub names permissions in its
 * headers and Bitbucket reports a missing scope in its error. Other 403s
 * keep the host's reason, such as a branch restriction. */
export class HostRefused extends CodedError<HostRefused>()("HOST_REFUSED", {
  fields: {
    host: Host,
    status: Schema.Finite,
    said: Schema.String,
    required: Schema.optionalKey(Schema.String),
    /** When the host said to ask again (`Retry-After`), where it did. */
    retryAt: Schema.optionalKey(Schema.Finite),
  },
  message: ({ host, said, required }) =>
    host === "bitbucket.org" && required !== undefined
      ? bitbucketTokenNeeds
      : `${hostName(host)}${required ? " says Code's sign-in lacks a permission this needs" : " refused it"}.${said ? ` ${hostName(host)}: “${said}”` : ""}`,
  guidance: ({ host, status, required }) =>
    required
      ? host === "bitbucket.org"
        ? bitbucketTokenGuidance
        : `It needs ${required}.`
      : status >= 500
        ? "Check again once the host is available."
        : undefined,
}) {}

/** A head that moved since the person saw it: 409, as GitHub's own merge says. */
export const headMoved = (host: Host) =>
  new HostRefused({ host, status: 409, said: "Its head moved since you reviewed it" });

/** A merge's last read found another base than the one the person saw:
 * 412, Code's own status for it, which the merge's caller reads as
 * `PR_BASE_MOVED` (as 409 is a head that moved). */
export const baseMoved = (host: Host) =>
  new HostRefused({ host, status: 412, said: "Its base branch changed since you reviewed it" });

/** A merge's last read found its base's merge queue on where its card showed
 * none, or off where it showed one: 417, Code's own status for it, which the
 * merge's caller reads as `PR_CHANGED` naming the queue. */
export const queueChanged = (host: Host) =>
  new HostRefused({
    host,
    status: 417,
    said: "Its base's merge queue changed since you reviewed it",
  });

/** The account answer's scope header names what the sign-in may do, and
 * `repo` isn't among them: Code can't read or open pull requests of private
 * repositories, nor read their checks. Read only at connect and on Check: no
 * token kind is inferred from its text or from the token's shape. */
export class TokenPermissions extends CodedError<TokenPermissions>()("TOKEN_PERMISSIONS", {
  fields: { host: Host, via: Schema.Literals(["token", "gh"]) },
  message: ({ host, via }) =>
    `${via === "gh" ? "The GitHub CLI's sign-in" : `This ${hostName(host)} token`} lacks ${CODE_NEEDS}, which Code needs.`,
  guidance: ({ via }) =>
    via === "gh"
      ? `Run gh auth refresh -h github.com -s ${CODE_NEEDS} in a terminal, then check again.`
      : `Create a classic token with ${CODE_NEEDS} and connect with it.`,
}) {}

/** The host couldn't be reached, without an answer. */
export class HostUnreachable extends CodedError<HostUnreachable>()("HOST_UNREACHABLE", {
  fields: { host: Host, cause: Schema.Defect() },
  message: ({ host }) => `${hostName(host)} couldn't be reached.`,
  guidance: "Check your internet connection, then check again.",
}) {}

export class HostAnswerUnreadable extends CodedError<HostAnswerUnreadable>()(
  "HOST_ANSWER_UNREADABLE",
  {
    fields: { host: Host, cause: Schema.Defect() },
    message: ({ host }) => `${hostName(host)} answered, but Code couldn't read its answer.`,
    guidance: "Check again. If it still fails, report it to Code's author.",
  },
) {}

/** Matter couldn't read the token kept for the host: its secrets didn't answer. */
export class TokenUnreadable extends CodedError<TokenUnreadable>()("TOKEN_UNREADABLE", {
  fields: { host: Host, cause: Schema.Defect() },
  message: ({ host }) => `Matter couldn't read the token kept for ${hostName(host)}.`,
  guidance: "Restart Matter and check again, or replace the token.",
}) {}

export class PrReadExpired extends CodedError<PrReadExpired>()("PR_READ_EXPIRED", {
  fields: { host: Host },
  message: () => "The pull request changed while it was being read.",
  guidance: "Read the pull request again.",
}) {}

/** Every way a host fails, as a method's errors declare it. */
export const hostFailures = [
  PrReadExpired,
  SignedOut,
  NotOnHost,
  RateLimited,
  HostRefused,
  HostUnreachable,
  HostAnswerUnreadable,
  TokenUnreadable,
  TokenPermissions,
] as const;

export type HostFailure = InstanceType<(typeof hostFailures)[number]>;
