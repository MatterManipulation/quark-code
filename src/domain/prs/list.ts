// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/client-runtime/src/pullRequestQuery.ts (parsePullRequestQuery), apps/web/src/components/pullRequest/pullRequestList.logic.ts (sort, rank and match), apps/web/src/components/pullRequest/pullRequestListOptions.ts (SORT_OPTIONS), apps/server/src/pullRequest/PullRequestService.ts (matchesRowFilters, list cursors) and packages/contracts/src/pullRequest.ts (resolvePullRequestAuthorFilter).
//
// The Pull requests page's list, one shape for both hosts: what it is asked
// for (a scope), a row, and T3's rules over rows: the typed qualifiers, the
// filters a host may ignore, the sorts and the text ranking. The window and
// the declared services import this file: no Node here.
import * as Schema from "effect/Schema";
import { Account, PrRef } from "./model.ts";

export const ListState = Schema.Literals(["open", "closed", "merged", "all"]);
export type ListState = typeof ListState.Type;

/** Whose pull requests: both groups, or one. T3's "Others" doesn't come:
 * the page lists only what involves the person. */
export const Involvement = Schema.Literals(["all", "reviewing", "authored"]);
export type Involvement = typeof Involvement.Type;

export const ReviewDecision = Schema.Literals(["approved", "changes-requested", "review-required"]);
export type ReviewDecision = typeof ReviewDecision.Type;
export const ChecksState = Schema.Literals(["passing", "failing", "pending"]);
export type ChecksState = typeof ChecksState.Type;

/** T3's `MAX_QUALIFIER_VALUES` and `MAX_QUALIFIER_LENGTH`. */
const MAX_VALUES = 10;
const MAX_LENGTH = 200;
const Name = Schema.String.check(Schema.isMaxCodePoints(MAX_LENGTH));

/** T3's `PullRequestListFilters`: every label group must match, any name
 * within a group suffices. */
export const ListFilters = Schema.Struct({
  draft: Schema.optionalKey(Schema.Literals(["only", "hide"])),
  review: Schema.optionalKey(Schema.Literals([...ReviewDecision.literals, "none"])),
  checks: Schema.optionalKey(Schema.Literals(["passing", "failing"])),
  labels: Schema.optionalKey(
    Schema.Array(Schema.Array(Name).check(Schema.isMaxLength(MAX_VALUES))).check(
      Schema.isMaxLength(MAX_VALUES),
    ),
  ),
  excludedLabels: Schema.optionalKey(Schema.Array(Name).check(Schema.isMaxLength(MAX_VALUES))),
  /** A login; `me` or `@me` is the viewer. */
  author: Schema.optionalKey(Name),
});
export type ListFilters = typeof ListFilters.Type;

/** What a host's read of the list is asked for: the filters already merged
 * with the typed qualifiers, and the words left to search for. */
export interface ListAsk {
  readonly state: ListState;
  readonly involvement: Involvement;
  readonly text: string;
  readonly filters: ListFilters;
}

export const ListLabel = Schema.Struct({
  name: Schema.String,
  color: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
});

/** One row of the list, as either host's list answers it. Its diff stat
 * isn't here: GitHub's comes from its own read, Bitbucket lists none. */
export const ListEntry = Schema.Struct({
  ref: PrRef,
  title: Schema.String,
  author: Schema.NullOr(Account),
  headBranch: Schema.String,
  baseBranch: Schema.String,
  state: Schema.Literals(["open", "closed", "merged"]),
  draft: Schema.Boolean,
  mergeability: Schema.Literals(["mergeable", "conflicting", "unknown"]),
  reviewDecision: Schema.optionalKey(ReviewDecision),
  checks: Schema.optionalKey(ChecksState),
  labels: Schema.Array(ListLabel),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type ListEntry = typeof ListEntry.Type;

/** Who the viewer is to a host's list: GitHub's login, Bitbucket's uuid
 * with its display name. */
export interface ListViewer {
  readonly id: string;
  readonly name: string;
}

/** T3's `resolvePullRequestAuthorFilter`: `me` and `@me` name the viewer. */
export const authorFilter = (author: string, viewer: string | null | undefined): string => {
  const trimmed = author.trim();
  if (!/^@?me$/i.test(trimmed)) return trimmed;
  return viewer === null || viewer === undefined || viewer.trim().length === 0 ? trimmed : viewer;
};

// T3's `parsePullRequestQuery`, line by line.

const REVIEW_VALUES: Record<string, ListFilters["review"]> = {
  approved: "approved",
  changes_requested: "changes-requested",
  "changes-requested": "changes-requested",
  required: "review-required",
  "review-required": "review-required",
  none: "none",
};
const CHECKS_VALUES: Record<string, ListFilters["checks"]> = {
  success: "passing",
  passing: "passing",
  failure: "failing",
  failing: "failing",
};

const QUERY_TOKEN = /(?:[^\s"]|"[^"]*")+/g;
const MAX_TEXT_LENGTH = 200;

const qualifierValue = (raw: string): string => raw.replaceAll('"', "").trim();

const splitQualifierList = (raw: string): string[] =>
  (raw.match(/(?:[^,"]|"[^"]*")+/g) ?? [])
    .map((part) => qualifierValue(part))
    .filter((part) => part.length > 0);

/** `me` and `@me` both name the viewer; logins are case-insensitive. */
const authorKey = (login: string): string => login.toLowerCase().replace(/^@me$/, "me");

const boundedNames = (names: ReadonlyArray<string>): string[] =>
  names
    .slice(0, MAX_VALUES)
    .map((name) => name.slice(0, MAX_LENGTH).trim())
    .filter((name) => name.length > 0);

/** What the person typed in the search box: its qualifiers (`label:`,
 * `-label:`, `author:`, `draft:`, `review:`, `checks:`) as filters, and the
 * words left to search for. */
export const parseQuery = (
  raw: string,
): { readonly text: string; readonly filters: ListFilters } => {
  const text: string[] = [];
  const labels: string[][] = [];
  const excludedLabels: string[] = [];
  // `null` once two different logins are named: GitHub ORs them, the filter carries one.
  let author: string | null | undefined;
  let draft: ListFilters["draft"];
  let review: ListFilters["review"];
  let checks: ListFilters["checks"];
  for (const [token] of raw.matchAll(QUERY_TOKEN)) {
    const qualifier = /^(-?)([A-Za-z][A-Za-z0-9_-]*):(.*)$/.exec(token);
    const value = qualifier === null ? "" : qualifierValue(qualifier[3] ?? "");
    const negated = qualifier?.[1] === "-";
    switch (value.length === 0 ? "" : (qualifier?.[2]?.toLowerCase() ?? "")) {
      case "label": {
        const names = boundedNames(splitQualifierList(qualifier?.[3] ?? ""));
        if (names.length === 0) break;
        if (negated) excludedLabels.push(...names);
        else labels.push(names);
        continue;
      }
      case "author": {
        if (negated) break;
        const login = value.slice(0, MAX_LENGTH).trim();
        if (author === undefined) author = login;
        else if (author === null || authorKey(author) !== authorKey(login)) author = null;
        continue;
      }
      case "draft":
        if (value.toLowerCase() !== "true" && value.toLowerCase() !== "false") break;
        draft = (value.toLowerCase() === "true") !== negated ? "only" : "hide";
        continue;
      case "review": {
        const key = value.toLowerCase();
        const decision =
          !negated && Object.hasOwn(REVIEW_VALUES, key) ? REVIEW_VALUES[key] : undefined;
        if (decision === undefined) break;
        review = decision;
        continue;
      }
      case "status":
      case "checks": {
        const key = value.toLowerCase();
        const state =
          !negated && Object.hasOwn(CHECKS_VALUES, key) ? CHECKS_VALUES[key] : undefined;
        if (state === undefined) break;
        checks = state;
        continue;
      }
      // GitHub's own search qualifiers, not labels: the list sets scope and order itself.
      case "is":
      case "archived":
      case "state":
      case "repo":
      case "org":
      case "user":
      case "sort":
        continue;
      case "":
        break;
      default:
        if (!value.startsWith("/")) {
          const names = boundedNames(
            splitQualifierList(qualifier?.[3] ?? "").map((name) =>
              name.includes(":") ? name : `${qualifier?.[2] ?? ""}:${name}`,
            ),
          );
          if (names.length === 0) break;
          if (negated) excludedLabels.push(...names);
          else labels.push(names);
          continue;
        }
    }
    text.push(token);
  }
  return {
    text: text.join(" ").slice(0, MAX_TEXT_LENGTH).trim(),
    filters: {
      ...(labels.length === 0 ? {} : { labels: labels.slice(0, MAX_VALUES) }),
      ...(excludedLabels.length === 0
        ? {}
        : { excludedLabels: excludedLabels.slice(0, MAX_VALUES) }),
      ...(typeof author === "string" ? { author } : {}),
      ...(draft === undefined ? {} : { draft }),
      ...(review === undefined ? {} : { review }),
      ...(checks === undefined ? {} : { checks }),
    },
  };
};

/** The menus' filters with what was typed over them, as T3's list read sends them. */
export const askOf = (input: {
  readonly state: ListState;
  readonly involvement: Involvement;
  readonly query: string;
  readonly filters: ListFilters;
}): ListAsk => {
  const typed = parseQuery(input.query);
  return {
    state: input.state,
    involvement: input.involvement,
    text: typed.text,
    filters: { ...input.filters, ...typed.filters },
  };
};

/** T3's `matchesRowFilters`: what a host may have ignored, applied to its
 * rows again. A row the host says nothing of (Bitbucket's review and checks)
 * passes. */
export const matchesFilters = (
  entry: ListEntry,
  filters: ListFilters,
  viewer: string | null,
): boolean => {
  const labels = new Set(entry.labels.map((label) => label.name.trim().toLowerCase()));
  const holds = (label: string) => labels.has(label.trim().toLowerCase());
  // Bitbucket's list says nothing of review or checks.
  const silent = entry.ref.repo.host === "bitbucket.org";
  return (
    (filters.draft === undefined || entry.draft === (filters.draft === "only")) &&
    (filters.review === undefined ||
      silent ||
      (filters.review === "none"
        ? entry.reviewDecision === undefined
        : entry.reviewDecision === filters.review)) &&
    (filters.checks === undefined || silent || entry.checks === filters.checks) &&
    (filters.labels === undefined || filters.labels.every((group) => group.some(holds))) &&
    (filters.excludedLabels === undefined || !filters.excludedLabels.some(holds)) &&
    (filters.author === undefined ||
      entry.author?.name.toLowerCase() === authorFilter(filters.author, viewer).toLowerCase())
  );
};

// The sorts: T3's `SORT_OPTIONS` and `sortPullRequestGroups`, line by line.

export const ListSort = Schema.Literals([
  "ready",
  "blocked",
  "updated",
  "newest",
  "oldest",
  "largest",
  "smallest",
]);
export type ListSort = typeof ListSort.Type;

export const SORT_LABELS: Readonly<Record<ListSort, string>> = {
  ready: "Merge readiness",
  blocked: "Blocked on me",
  updated: "Recently updated",
  newest: "Newest shown",
  oldest: "Oldest shown",
  largest: "Largest shown",
  smallest: "Smallest shown",
};

/** A row's lines added and removed, once its stat was read. */
export type Sized = (entry: ListEntry) => {
  readonly additions: number;
  readonly deletions: number;
};

const sortable = (at: string | undefined): number | null => {
  if (at === undefined) return null;
  const time = Date.parse(at);
  return Number.isNaN(time) ? null : time;
};

export const compareByRecency = (left: ListEntry, right: ListEntry): number => {
  const leftUpdated = sortable(left.updatedAt);
  const rightUpdated = sortable(right.updatedAt);
  const measured = Number(leftUpdated === null) - Number(rightUpdated === null);
  if (measured !== 0) return measured;
  if (leftUpdated === null || rightUpdated === null) return 0;
  return rightUpdated - leftUpdated;
};

const total = (sized: Sized, entry: ListEntry) => {
  const { additions, deletions } = sized(entry);
  return additions + deletions;
};

const rankByMergeReadiness = (entries: readonly ListEntry[], sized: Sized) => {
  const tier = (entry: ListEntry) => {
    if (entry.mergeability === "conflicting") return 4;
    if (entry.state !== "open") return 3;
    if (entry.draft) return 2;
    if (entry.checks === "passing" && entry.reviewDecision === "approved") return 0;
    if (entry.checks === "passing") return 1;
    return 2;
  };
  return entries.toSorted((left, right) => {
    const byTier = tier(left) - tier(right);
    if (byTier !== 0) return byTier;
    const measured = Number(total(sized, right) > 0) - Number(total(sized, left) > 0);
    const size = total(sized, left) - total(sized, right);
    return measured || size || compareByRecency(left, right);
  });
};

const rankByTierThenRecency = (entries: readonly ListEntry[], tier: (entry: ListEntry) => number) =>
  entries.toSorted((left, right) => {
    const byTier = tier(left) - tier(right);
    return byTier !== 0 ? byTier : compareByRecency(left, right);
  });

const rankBlockedOnAuthor = (entries: readonly ListEntry[]) =>
  rankByTierThenRecency(entries, (entry) => {
    if (entry.state !== "open") return 6;
    if (entry.mergeability === "conflicting") return 0;
    if (entry.reviewDecision === "changes-requested") return 1;
    if (entry.checks === "failing") return 2;
    if (entry.draft) return 3;
    if (entry.checks === "passing" && entry.reviewDecision === "approved") return 5;
    return 4;
  });

const rankBlockedOnReviewer = (entries: readonly ListEntry[]) =>
  rankByTierThenRecency(entries, (entry) => (entry.state === "open" ? 0 : 1));

/** The list's two groups: the person's own, and those asking their review. */
export interface ListGroups {
  readonly authored: readonly ListEntry[];
  readonly reviewRequested: readonly ListEntry[];
}

/** Each group in `sort`'s order: the groups' own order never changes. The
 * readiness and blocked sorts keep the host's ranking while words are
 * searched for. */
export const sortGroups = (
  groups: ListGroups,
  sort: ListSort,
  searchText: string,
  sized: Sized = () => ({ additions: 0, deletions: 0 }),
): ListGroups => {
  const within = (rank: (entries: readonly ListEntry[]) => readonly ListEntry[]) => ({
    authored: rank(groups.authored),
    reviewRequested: rank(groups.reviewRequested),
  });
  const searching = searchText.trim().length > 0;
  if (sort === "ready")
    return searching ? groups : within((entries) => rankByMergeReadiness(entries, sized));
  if (sort === "blocked")
    return searching
      ? groups
      : {
          authored: rankBlockedOnAuthor(groups.authored),
          reviewRequested: rankBlockedOnReviewer(groups.reviewRequested),
        };
  if (sort === "updated") return groups;
  const timestamp = (entry: ListEntry) =>
    sortable(entry.updatedAt) ?? sortable(entry.createdAt) ?? 0;
  return within((entries) =>
    entries.toSorted((left, right) => {
      if (sort === "newest" || sort === "oldest") {
        const leftCreated = sortable(left.createdAt);
        const rightCreated = sortable(right.createdAt);
        const measured = Number(rightCreated !== null) - Number(leftCreated !== null);
        const dated = (leftCreated ?? 0) - (rightCreated ?? 0);
        return (
          measured || (sort === "newest" ? -dated : dated) || timestamp(right) - timestamp(left)
        );
      }
      const measured = Number(total(sized, right) > 0) - Number(total(sized, left) > 0);
      const size = total(sized, left) - total(sized, right);
      return measured || (sort === "largest" ? -size : size) || timestamp(right) - timestamp(left);
    }),
  );
};

/** T3's `scorePullRequestMatch`: how well a row the host found matches the
 * words searched for. Host search also matches bodies and commits absent
 * from a row. */
export const scoreMatch = (entry: ListEntry, query: string): number => {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return 0;
  const number = needle.replace(/^#/u, "");
  if (String(entry.ref.number) === number) return 100;
  const title = entry.title.toLowerCase();
  const terms = needle.split(/\s+/u).filter((term) => term.length > 0);
  if (title === needle) return 90;
  if (title.includes(needle)) return 80;
  if (terms.length > 1 && terms.every((term) => title.includes(term))) return 70;
  if (entry.headBranch.toLowerCase().includes(needle)) return 60;
  if ((entry.author?.name ?? "").toLowerCase().includes(needle)) return 50;
  if (`${entry.ref.repo.owner}/${entry.ref.repo.name}`.toLowerCase().includes(needle)) return 40;
  if (terms.some((term) => title.includes(term))) return 30;
  return 10;
};

/** T3's `rankPullRequestMatches`: the best match first, ties the most recently updated. */
export const rankMatches = (entries: readonly ListEntry[], query: string) =>
  query.trim().length === 0
    ? entries
    : entries.toSorted((left, right) => {
        const byScore = scoreMatch(right, query) - scoreMatch(left, query);
        return byScore !== 0 ? byScore : compareByRecency(left, right);
      });

// Paging: T3's list cursors. A read asks for its boundary instant
// inclusively and drops the rows it already gave at that instant, so rows
// sharing it are neither skipped nor given twice.

/** Where one read of a host's list goes on: the boundary instant, and the
 * rows at it already given (`owner/name#n`). */
export const ListCursor = Schema.Struct({
  updatedBefore: Schema.String.check(Schema.isMaxLength(64)),
  seen: Schema.Array(Schema.String.check(Schema.isMaxLength(512))).check(Schema.isMaxLength(500)),
});
export type ListCursor = typeof ListCursor.Type;

/** A row's key in a cursor's `seen`. */
export const seenKey = (ref: PrRef): string =>
  `${ref.repo.owner}/${ref.repo.name}#${ref.number}`.toLowerCase();

/** An instant as both hosts write one (T3's `LIST_CURSOR_PATTERN`): the
 * only text a cursor carries into a host's query. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
export const isInstant = (text: string): boolean => INSTANT.test(text);

/** The cursor after `consumed`, newest first, the last of which a read
 * took: T3's `listCursorAt`. None where the host's time for it isn't an
 * instant, which no query takes: the read ends there. */
export const cursorAfter = (
  previous: ListCursor | undefined,
  consumed: readonly { readonly ref: PrRef; readonly updatedAt: string }[],
): ListCursor | null => {
  const last = consumed.at(-1);
  if (last === undefined) return previous ?? null;
  const boundary = last.updatedAt;
  if (!isInstant(boundary)) return null;
  const seen = new Set([
    ...(previous?.updatedBefore === boundary ? previous.seen : []),
    ...consumed.filter((row) => row.updatedAt === boundary).map((row) => seenKey(row.ref)),
  ]);
  return { updatedBefore: boundary, seen: [...seen] };
};

/** Whether a row read from `cursor` was given before. */
export const givenBefore = (
  cursor: ListCursor | undefined,
  row: { readonly ref: PrRef; readonly updatedAt: string },
): boolean =>
  cursor !== undefined &&
  row.updatedAt === cursor.updatedBefore &&
  cursor.seen.includes(seenKey(row.ref));

/** T3's `PAGE_SIZE`: GitHub serves a hundred a request, so ninety-nine and
 * the one that says there are more cost one round trip. */
export const PAGE_SIZE = 99;
/** T3's `MAX_PAGE_SIZE`: past it, the person narrows the search. */
export const MAX_ROWS = 500;
/** T3's `FILTERED_LIST_READS`: a filter the host can't apply (and rows
 * outside Code's repositories) thin a read, so it reads on, this many more
 * at most, rather than walk a whole history in one go. */
export const FILTERED_LIST_READS = 5;
