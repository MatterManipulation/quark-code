// How reading a pull request's template fails: the window imports this
// file, so no Node here.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CodedError } from "../coded.ts";
import { ACTION_ACCESS_REFUSALS, isPrAction, PrAct, type PrAction } from "./detail.ts";
import { isGitHub, type PrRef } from "./model.ts";

/** A place a template may be couldn't be read for a reason other than not being there. */
export class TemplateUnreadable extends CodedError<TemplateUnreadable>()("TEMPLATE_UNREADABLE", {
  fields: { path: Schema.String, cause: Schema.Defect() },
  message: ({ path }) => `Code couldn't read ${path} to look for a pull request template.`,
}) {}

export class PrRefreshWait extends CodedError<PrRefreshWait>()("PR_REFRESH_WAIT", {
  fields: { retryAt: Schema.Finite },
  message: "The next pull request read is waiting for its allowed time.",
  guidance: "Try again later.",
}) {}

/** What a host can't do, in T3's words where it has them. */
const HOST_CANNOT: Readonly<Record<Exclude<PrAct, PrAction>, string>> = {
  edit: "This host doesn't let Code change a pull request's title or description.",
  comment: "This host doesn't let Code comment on a pull request.",
  "edit-comment": "This host doesn't let Code edit comments.",
  react: "This host has no reactions.",
  resolve: "This host doesn't let Code resolve conversations.",
  "request-reviewers": "This host doesn't let Code ask for reviews.",
  labels: "This host has no labels.",
  review: "This host doesn't let Code review a pull request.",
  "line-comment": "This host cannot comment on a line of a pull request.",
  "range-comment": "This host takes a comment on one line, not on a range of lines.",
  reply: "This host doesn't let Code reply in a conversation.",
  viewed: "This host does not track which files a reader has seen.",
};

/** Why the viewer may not, in T3's words where it has them. */
const WORD_ACCESS_REFUSALS: Readonly<Record<Exclude<PrAct, PrAction>, string>> = {
  edit: "You need write access on this repository, or to have opened it, to change its title or description.",
  comment: "This account may not comment on this pull request.",
  "edit-comment": "You can edit only your own comments.",
  react: "This account may not react here.",
  resolve:
    "You need write access on this repository, or to have opened it, to resolve a conversation.",
  "request-reviewers": "Asking someone to review needs write access on this repository.",
  labels: "Changing labels needs triage access on this repository.",
  review: "You need write access on this repository to review this pull request.",
  "line-comment": "This account may not comment on this pull request.",
  "range-comment": "This account may not comment on this pull request.",
  reply: "You need write access on this repository to reply to a review conversation.",
  viewed: "This account may not mark files viewed here.",
};

export class PrHostCannot extends CodedError<PrHostCannot>()("PR_HOST_CANNOT", {
  fields: { action: PrAct },
  message: ({ action }) =>
    isPrAction(action) ? `This host cannot ${action} a change request.` : HOST_CANNOT[action],
  agentGuidance: "read_pull_request says what this host and the viewer may do.",
}) {}

export class PrNotAllowed extends CodedError<PrNotAllowed>()("PR_NOT_ALLOWED", {
  fields: { action: PrAct },
  message: ({ action }) =>
    isPrAction(action) ? ACTION_ACCESS_REFUSALS[action] : WORD_ACCESS_REFUSALS[action],
  guidance: "Ask someone with that access, or open it on the host.",
}) {}

export class PrHeadMoved extends CodedError<PrHeadMoved>()("PR_HEAD_MOVED", {
  message: "The pull request moved since you looked.",
  guidance: "Read it again before acting on it.",
  agentGuidance:
    "Read the pull request again for its head. For a line review, read its diff again.",
}) {}

export class PrBaseMoved extends CodedError<PrBaseMoved>()("PR_BASE_MOVED", {
  message: "The pull request's base branch changed since you looked. Nothing was merged.",
  guidance: "Read it again, and merge it into the base it has now if that is still right.",
  agentGuidance: "Read read_pull_request again for its base, and ask the person again.",
}) {}

/** A review of several requests (Bitbucket's) stopped by a push between them. */
export class PrReviewCut extends CodedError<PrReviewCut>()("PR_REVIEW_CUT", {
  fields: { posted: Schema.String },
  message: ({ posted }) =>
    `The pull request was pushed to while its review was being sent. ${posted}`,
  guidance: "Read the new commits before reviewing again; what was posted stays.",
  agentGuidance:
    "Read read_pull_request_diff again; what was posted stays, and review the new head anew.",
}) {}

/** A fact a card showed, other than its head or base, differs when the act
 * reads the pull request again after the yes: named, with what of it. */
export class PrChanged extends CodedError<PrChanged>()("PR_CHANGED", {
  fields: { fact: Schema.String, which: Schema.String },
  message: ({ fact, which }) =>
    `The pull request's ${fact} changed since its card${which === "" ? "" : ` (${which})`}. Nothing was sent.`,
  guidance: "Look at it again, and act again if that is still right.",
  agentGuidance: "Read read_pull_request again, and ask the person again.",
}) {}

export const githubOnly = (ref: PrRef, action: PrAct) =>
  isGitHub(ref) ? Effect.succeed(ref) : Effect.fail(new PrHostCannot({ action }));

/** The host refused the expected head during a write. */
export const checkedHead = <A, E extends { readonly _tag: string }, R>(
  work: Effect.Effect<A, E, R>,
) =>
  Effect.mapError(work, (failure) =>
    failure._tag === "HOST_REFUSED" && "status" in failure && failure.status === 409
      ? new PrHeadMoved()
      : failure,
  );

/** A merge's write, refused for a head, a base or a queue that changed
 * since the card, as the host's last read found it. */
export const checkedMerge = <A, E extends { readonly _tag: string }, R>(
  work: Effect.Effect<A, E, R>,
) =>
  Effect.mapError(checkedHead(work), (failure) =>
    failure._tag === "HOST_REFUSED" && "status" in failure && failure.status === 412
      ? new PrBaseMoved()
      : failure._tag === "HOST_REFUSED" && "status" in failure && failure.status === 417
        ? new PrChanged({ fact: "merge queue", which: "" })
        : failure,
  );
