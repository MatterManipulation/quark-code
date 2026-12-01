// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/shared/src/pullRequestComposerTrigger.ts
//
// What `@login` and `#123` complete: the word being typed at the caret, the
// host's answers narrowed to it, and the text with a pick put in its place.
import type { PrMention, PrReference } from "../../src/domain/prs/diff.ts";

export type Trigger = {
  readonly query: string;
  readonly rangeStart: number;
  readonly rangeEnd: number;
} & (
  | { readonly kind: "mention"; readonly sigil: "@" }
  | { readonly kind: "reference"; readonly sigil: "#" }
);

/** What a host completes: GitHub `@` and `#`, Bitbucket nothing. */
export interface CompletionSupport {
  readonly mentions?: boolean | undefined;
  readonly referenceSigils?: readonly ("#" | "!")[] | undefined;
}

// Logins are ASCII, but the query also matches display names, which can be in any script.
// Combining marks (\p{M}) attach to the letter before them, so they cannot start a name.
const TOKEN = /^(?:@([\p{L}\p{N}_][\p{L}\p{M}\p{N}_.-]*)?|(#)([\p{L}\p{N}_-]*))$/u;

/** The `@login` or `#123` being typed at the caret, when the caret sits at
 * its end and the host completes that sigil. */
export const detectTrigger = (
  text: string,
  cursor: number,
  support: CompletionSupport,
): Trigger | null => {
  const end = Math.max(0, Math.min(text.length, cursor));
  const next = text[end];
  if (next !== undefined && !/\s/.test(next)) return null;
  let start = end;
  while (start > 0 && !/\s/.test(text[start - 1] ?? "")) start -= 1;
  const match = TOKEN.exec(text.slice(start, end));
  if (!match) return null;
  if (match[2] === "#")
    return support.referenceSigils?.includes("#")
      ? { kind: "reference", sigil: "#", query: match[3] ?? "", rangeStart: start, rangeEnd: end }
      : null;
  return support.mentions === true
    ? { kind: "mention", sigil: "@", query: match[1] ?? "", rangeStart: start, rangeEnd: end }
    : null;
};

/** Replaces the trigger with `token` and leaves the caret past the space after it. */
export const insertCompletion = (
  text: string,
  trigger: Trigger,
  token: string,
): { text: string; cursor: number } => {
  const followed = /[ \t]/.test(text[trigger.rangeEnd] ?? "");
  const inserted = followed ? token : `${token} `;
  const next = text.slice(0, trigger.rangeStart) + inserted + text.slice(trigger.rangeEnd);
  return { text: next, cursor: trigger.rangeStart + inserted.length + (followed ? 1 : 0) };
};

/** People `@` lists for what is typed, by login or name. */
export const narrowMentions = (
  users: readonly PrMention[],
  typed: string,
  limit: number,
): PrMention[] => {
  const needle = typed.toLowerCase();
  return users
    .filter(
      (user) =>
        user.login.toLowerCase().includes(needle) ||
        (user.name?.toLowerCase().includes(needle) ?? false),
    )
    .slice(0, limit);
};

/** Issues and pull requests `#` lists, by number prefix or title. */
export const narrowReferences = (
  candidates: readonly PrReference[],
  typed: string,
  limit: number,
): PrReference[] => {
  const needle = typed.toLowerCase();
  return candidates
    .filter(
      (candidate) =>
        String(candidate.number).startsWith(needle) ||
        candidate.title.toLowerCase().includes(needle),
    )
    .slice(0, limit);
};

/** Suggestions a list shows at most: T3's `COMPLETION_SUGGESTION_LIMIT`. */
export const SUGGESTIONS = 8;
/** How long typing rests before the host is searched: T3's `COMPLETION_SEARCH_DEBOUNCE_MS`. */
export const SEARCH_REST_MS = 200;
