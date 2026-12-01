// What opening a page can fail with: the failures `@matter/browser`'s `open`
// declares, which Browser's own tools share. Each class owns its words; a
// call site gives only what it knows. `site` is a site as the person reads
// it (`siteName`), never its exact origin.
import { CodedError } from "@matter/sdk";
import * as Schema from "effect/Schema";

export class AddressRefused extends CodedError<AddressRefused>()("ADDRESS_REFUSED", {
  message: "Browser opens only web addresses.",
  agentGuidance: "Give a whole http:// or https:// address.",
}) {}

export class ProfileNotFound extends CodedError<ProfileNotFound>()("PROFILE_NOT_FOUND", {
  message: "That profile isn't one of Browser's.",
  agentGuidance: "Use a profile id status lists.",
}) {}

export class ProfileClearing extends CodedError<ProfileClearing>()("PROFILE_CLEARING", {
  message: "That profile's browsing data is being cleared.",
  guidance: "Open it once that's done.",
}) {}

/** Clearing a profile failed: no tab opens there until it is cleared again. */
export class ClearFailed extends CodedError<ClearFailed>()("CLEAR_FAILED", {
  message: "Browsing data wasn't cleared.",
  guidance: "Clear it again. Its tabs stay closed until it is.",
  agentGuidance: "Only the person can clear it again, in Browser's settings: tell them.",
}) {}

export class TooManyTabs extends CodedError<TooManyTabs>()("TOO_MANY_TABS", {
  fields: { most: Schema.Int },
  message: ({ most }) => `${most} tabs are open, as many as Browser holds.`,
  guidance: "Close tabs you no longer need.",
}) {}

export class NoSite extends CodedError<NoSite>()("WEB_NO_SITE", {
  message: "That address has no web site.",
}) {}

/** The person blocked agents on a site: asked for outright, or met on the way
 * (`stopped`: the page went on there by itself and Browser stopped it). */
export class SiteDenied extends CodedError<SiteDenied>()("WEB_SITE_DENIED", {
  fields: {
    site: Schema.String,
    stopped: Schema.optionalKey(Schema.Literal(true)),
    tab: Schema.optionalKey(Schema.String),
  },
  message: ({ site, stopped, tab }) =>
    stopped
      ? `${tab ? `In tab ${tab}, the page` : "The page"} tried to go on to ${site}, which the person doesn't let agents work on, so it stopped.`
      : `The person doesn't let agents work on ${site}.`,
  agentGuidance: "Ask the person; they can change it in Browser's Sites.",
}) {}

/** A page went on by itself to a site the agent has no consent for (a
 * redirect, or a window it opened): Browser follows neither. */
export class SiteNeedsConsent extends CodedError<SiteNeedsConsent>()("WEB_SITE_NEEDS_CONSENT", {
  fields: { url: Schema.String, site: Schema.String, tab: Schema.optionalKey(Schema.String) },
  message: ({ url, site, tab }) =>
    `${tab ? `In tab ${tab}, the page` : "The page"} tried to go on to ${site} (a redirect, or a window it opened), where you need the person's consent, so it stopped. To go there, open ${url} yourself: the person is asked as your mode says.`,
}) {}

/** The person said no to an agent's card. */
export class ConsentDeclined extends CodedError<ConsentDeclined>()("DECLINED", {
  fields: { agent: Schema.String, what: Schema.String, site: Schema.String },
  message: ({ agent, what, site }) =>
    `The person said not now to letting ${agent} ${what} on ${site}.`,
  agentGuidance:
    "Don't ask for it again in this task unless the person tells you to; say what you wanted to do.",
}) {}

export class AgentGone extends CodedError<AgentGone>()("AGENT_GONE", {
  message: "This agent's session ended.",
}) {}

/** What the call stood on moved while it waited or worked: the page's
 * document, who drives it, or the person's answers. */
export class PageChanged extends CodedError<PageChanged>()("WEB_PAGE_CHANGED", {
  message: "The page changed meanwhile.",
  agentGuidance: "Take a snapshot of the page as it is now.",
}) {}

/** The tab closed, as a tab closed while its page was made does. */
export class TabNotFound extends CodedError<TabNotFound>()("TAB_NOT_FOUND", {
  message: "That tab is closed.",
  agentGuidance: "Status lists the open tabs.",
}) {}

/** What an agent's or another quark's open can fail with, beyond Matter's own. */
export const openErrors = [
  AddressRefused,
  ProfileNotFound,
  ProfileClearing,
  ClearFailed,
  TooManyTabs,
  NoSite,
  SiteDenied,
  SiteNeedsConsent,
  ConsentDeclined,
  AgentGone,
  PageChanged,
  TabNotFound,
] as const;
export type OpenFailure = InstanceType<(typeof openErrors)[number]>;
