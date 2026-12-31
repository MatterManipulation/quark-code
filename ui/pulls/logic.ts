// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestList.logic.ts (collectPullRequestListFacets, pullRequestAuthorChoices, pullRequestLabelChoices), apps/web/src/components/pullRequest/PullRequestListFilters.tsx (the filter count) and apps/web/src/components/pullRequest/PullRequestListEmptyState.tsx (which empty state).
//
// The Pull requests page's rules, tested without a window: the list asked
// for from the page's place, the filter count, the rows in their groups and
// order, the Filters menu's choices, and which empty state shows.
import { type Host, hostRepoOf } from "../../src/domain/hosts/repo.ts";
import {
  askOf,
  compareByRecency,
  type ListEntry,
  type ListFilters,
  type ListGroups,
  type ListSort,
  rankMatches,
  sortGroups,
} from "../../src/domain/prs/list.ts";
import { prKey } from "../../src/domain/prs/model.ts";
import type { ListHost, ListScope, PrList } from "../../src/prs/list-service.ts";
import type { PullsParams } from "./place.ts";

/** The list the place asks for: its menus, and what was typed. */
export const scopeOf = (params: PullsParams): ListScope => {
  const filters: ListFilters = {
    ...(params.draft === undefined ? {} : { draft: params.draft }),
    ...(params.review === undefined ? {} : { review: params.review }),
    ...(params.checks === undefined ? {} : { checks: params.checks }),
    ...(params.author === undefined ? {} : { author: params.author }),
    ...(params.labels === undefined || params.labels.length === 0
      ? {}
      : { labels: params.labels.map((label) => [label]) }),
  };
  return {
    state: params.state ?? "open",
    involvement: params.involvement ?? "all",
    query: params.query ?? "",
    filters,
    ...(params.host === undefined ? {} : { host: params.host }),
    ...(params.repositoryId === undefined ? {} : { repositoryId: params.repositoryId }),
  };
};

/** T3's filter count: each menu set away from its default, each label one. */
export const filterCountOf = (params: PullsParams): number =>
  [
    params.state !== undefined && params.state !== "open",
    params.involvement !== undefined && params.involvement !== "all",
    params.host !== undefined,
    params.repositoryId !== undefined,
    params.draft !== undefined,
    params.review !== undefined,
    params.checks !== undefined,
    params.author !== undefined,
  ].filter(Boolean).length + (params.labels?.length ?? 0);

/** Whether a host's first read is still under way. */
export const isBeingRead = (each: ListHost) => each.list === null && each.failure === null;

/** The list as Code shows it now, with what the window last had of each host
 * still being read: a list opened again never loses a host's rows meanwhile. */
export const withLastRead = (before: PrList, now: PrList): PrList =>
  now.hosts.some(isBeingRead)
    ? {
        hosts: now.hosts.map((each) =>
          isBeingRead(each) ? (before.hosts.find(({ host }) => host === each.host) ?? each) : each,
        ),
      }
    : now;

/** Every host's rows. */
export const rowsOf = (list: PrList | undefined): readonly ListEntry[] =>
  list?.hosts.flatMap((each) => [
    ...(each.list?.authored ?? []),
    ...(each.list?.reviewRequested ?? []),
  ]) ?? [];

/** Each host's rows together, each group newest first. */
export const together = (hosts: readonly ListHost[]): ListGroups => ({
  authored: hosts.flatMap((each) => each.list?.authored ?? []).toSorted(compareByRecency),
  reviewRequested: hosts
    .flatMap((each) => each.list?.reviewRequested ?? [])
    .toSorted(compareByRecency),
});

/** Lines added and removed, by row, where GitHub's stats were read. */
export type Sizes = ReadonlyMap<string, { readonly additions: number; readonly deletions: number }>;

/** The rows as the page shows them: words searched for ranked as T3 ranks
 * them, then each group in the sort's order. */
export const shownGroups = (list: PrList, sort: ListSort, query: string, sizes: Sizes) => {
  const text = askOf({ state: "open", involvement: "all", query, filters: {} }).text;
  const merged = together(list.hosts);
  const ranked =
    text.length === 0
      ? merged
      : {
          authored: rankMatches(merged.authored, text),
          reviewRequested: rankMatches(merged.reviewRequested, text),
        };
  return sortGroups(
    ranked,
    sort,
    text,
    (entry) => sizes.get(prKey(entry.ref)) ?? { additions: 0, deletions: 0 },
  );
};

/** T3's sorts whose order needs every row's size: their rows' stats are read. */
export const sizedSort = (sort: ListSort) =>
  sort === "ready" || sort === "largest" || sort === "smallest";

/** Whether the list spans both hosts: a row then says its host. */
export const spansHosts = (list: PrList) =>
  new Set(rowsOf(list).map((entry) => entry.ref.repo.host)).size > 1;

/** Which of T3's empty states: words searched for, filters, or none. */
export const emptyKindOf = (params: PullsParams): "search" | "filtered" | "none" =>
  (params.query ?? "").trim().length > 0
    ? "search"
    : filterCountOf(params) > 0
      ? "filtered"
      : "none";

/** T3 cuts the words in "Nothing matches" at 48 characters. */
export const quoted = (query: string) => (query.length > 48 ? `${query.slice(0, 48)}…` : query);

export interface AuthorFacet {
  readonly login: string;
  readonly name: string | null;
  readonly count: number;
}
export interface LabelFacet {
  readonly name: string;
  readonly color: string | null;
  readonly count: number;
}

const normal = (value: string | null | undefined) => {
  const trimmed = value?.trim().toLowerCase() ?? "";
  return trimmed.length > 0 ? trimmed : null;
};

/** T3's `collectPullRequestListFacets`: the authors and labels of the rows
 * read, the most frequent first. */
export const facetsOf = (rows: readonly ListEntry[]) => {
  const authors = new Map<string, AuthorFacet>();
  const labels = new Map<string, LabelFacet>();
  const once = new Map(rows.map((entry) => [prKey(entry.ref), entry]));
  for (const entry of once.values()) {
    const login = normal(entry.author?.name);
    if (entry.author !== null && login !== null) {
      const held = authors.get(login);
      authors.set(login, {
        login: held?.login ?? entry.author.name,
        name: null,
        count: (held?.count ?? 0) + 1,
      });
    }
    for (const label of entry.labels) {
      const key = normal(label.name);
      if (key === null) continue;
      const held = labels.get(key);
      labels.set(key, {
        name: held?.name ?? label.name,
        color: held?.color ?? label.color,
        count: (held?.count ?? 0) + 1,
      });
    }
  }
  return {
    authors: [...authors.values()].toSorted(
      (one, other) => other.count - one.count || one.login.localeCompare(other.login),
    ),
    labels: [...labels.values()].toSorted(
      (one, other) => other.count - one.count || one.name.localeCompare(other.name),
    ),
  };
};

/** How many of the rows read come before the host's answers. */
const HOSTED_CHOICE_ROOM = 15;
/** T3's author menu holds thirty. */
const AUTHOR_CHOICES = 30;

/** T3's `pullRequestAuthorChoices`: the rows' authors that match lead, then
 * whom the host found that no row has, then the rest of the rows'. */
export const authorChoices = (
  facets: readonly AuthorFacet[],
  hosted: readonly { readonly login: string; readonly name: string | null }[],
  query: string,
): readonly AuthorFacet[] => {
  const needle = normal(query);
  const loaded = facets.filter(
    (facet) =>
      needle === null ||
      facet.login.toLowerCase().includes(needle) ||
      (facet.name?.toLowerCase().includes(needle) ?? false),
  );
  const seen = new Set(loaded.map((facet) => normal(facet.login)));
  const added: AuthorFacet[] = [];
  for (const actor of hosted) {
    const key = normal(actor.login);
    if (seen.has(key)) continue;
    seen.add(key);
    added.push({ login: actor.login, name: actor.name, count: 0 });
  }
  return [
    ...loaded.slice(0, HOSTED_CHOICE_ROOM),
    ...added,
    ...loaded.slice(HOSTED_CHOICE_ROOM),
  ].slice(0, AUTHOR_CHOICES);
};

/** T3's `pullRequestLabelChoices`: the rows' labels that match, then the host's others. */
export const labelChoices = (
  facets: readonly LabelFacet[],
  hosted: readonly { readonly name: string; readonly color: string | null }[],
  query: string,
): readonly LabelFacet[] => {
  const needle = normal(query);
  const loaded = facets.filter(
    (facet) => needle === null || facet.name.toLowerCase().includes(needle),
  );
  const seen = new Set(loaded.map((facet) => normal(facet.name)));
  const added: LabelFacet[] = [];
  for (const label of hosted) {
    const key = normal(label.name);
    if (seen.has(key)) continue;
    seen.add(key);
    added.push({ name: label.name, color: label.color, count: 0 });
  }
  return [...loaded, ...added];
};

/** The place with `url` opened beside the list and shown. */
export const opening = (params: PullsParams, url: string): PullsParams => {
  const opened = params.opened ?? [];
  const { tab: _tab, commit: _commit, ...rest } = params;
  return {
    ...rest,
    opened: opened.includes(url) ? opened : [...opened, url].slice(-20),
    active: url,
  };
};

/** The place with `url`'s tab closed: the one beside it shown, or none. */
export const closing = (params: PullsParams, url: string): PullsParams => {
  const opened = params.opened ?? [];
  const at = opened.indexOf(url);
  const left = opened.filter((each) => each !== url);
  const { opened: _opened, active, tab, commit, maximised, ...rest } = params;
  const same = active === url;
  const next = same ? (left[Math.min(at, left.length - 1)] ?? undefined) : active;
  return {
    ...rest,
    ...(left.length === 0 ? {} : { opened: left }),
    ...(next === undefined ? {} : { active: next }),
    ...(!same && next !== undefined && tab !== undefined ? { tab } : {}),
    ...(!same && next !== undefined && commit !== undefined ? { commit } : {}),
    ...(next !== undefined && maximised === true ? { maximised: true } : {}),
  };
};

/** A place's value left out where it is its default, so nothing pins it. */
export const placeOf = (params: PullsParams): PullsParams =>
  Object.fromEntries(
    Object.entries(params).filter(
      ([key, value]) =>
        value !== undefined &&
        !(key === "state" && value === "open") &&
        !(key === "involvement" && value === "all") &&
        !(key === "sort" && value === "ready") &&
        !(key === "query" && value === "") &&
        !(Array.isArray(value) && value.length === 0),
    ),
  ) as PullsParams;

/** The hosts Code has repositories on and no connection to: the page says
 * so and offers Settings → Connections, as Code's connections tell it. */
export const notConnected = (
  hosts: readonly ListHost[],
  connected: ReadonlySet<Host>,
): readonly Host[] => hosts.flatMap((each) => (connected.has(each.host) ? [] : [each.host]));

/** The hosts Code's repositories are on, whichever one the list is narrowed to. */
export const hostsOf = (
  repositories: readonly {
    readonly source:
      | { readonly _tag: "remote"; readonly url: string }
      | { readonly _tag: "created" };
  }[],
): readonly Host[] =>
  [
    ...new Set(
      repositories.flatMap((each) => {
        if (each.source._tag !== "remote") return [];
        const repo = hostRepoOf(each.source.url);
        return repo._tag === "Some" ? [repo.value.host] : [];
      }),
    ),
  ].toSorted();

/** A row as it is now, for its lines: a push moves its update, and they are read again. */
export const versionOf = (entry: ListEntry) => `${prKey(entry.ref)}@${entry.updatedAt}`;

/** What opens the Code tab on `commit` (none: all of them), as one change of the place. */
export const codeAt = (commit: string | undefined) => ({ tab: "code" as const, commit });

/** T3's rule for a row's checks: finished ones fold away only while others remain shown. */
export const checksShown = <C extends { readonly state: string }>(
  ordered: readonly C[],
  all: boolean,
): readonly C[] => {
  const settled = (check: C) => check.state === "passed" || check.state === "unknown";
  const unsettled = ordered.filter((check) => !settled(check));
  return all || unsettled.length === 0 ? ordered : unsettled;
};

/** On a phone, the rows by what waits on the person: what waits for them
 * (their own held up by failed checks, conflicts or changes asked for, then
 * the reviews asked of them), the rest of their own, and the reviews asked
 * of them that no longer wait (closed or merged, as the filters bring). */
export interface PhoneGroups {
  readonly waiting: readonly ListEntry[];
  readonly yours: readonly ListEntry[];
  readonly asked: readonly ListEntry[];
}

/** Whether their own pull request waits on its author. */
const heldUp = (entry: ListEntry) =>
  entry.state === "open" &&
  (entry.checks === "failing" ||
    entry.mergeability === "conflicting" ||
    entry.reviewDecision === "changes-requested");

export const phoneGroupsOf = (groups: ListGroups): PhoneGroups => ({
  waiting: [
    ...groups.authored.filter(heldUp),
    ...groups.reviewRequested.filter((entry) => entry.state === "open"),
  ],
  yours: groups.authored.filter((entry) => !heldUp(entry)),
  asked: groups.reviewRequested.filter((entry) => entry.state !== "open"),
});

/** A row's one state in words on a phone, the most pressing, and its colour;
 * none where all is well. `asked`: a review is asked of the person. */
export const pressingOf = (
  entry: ListEntry,
  asked: boolean,
): {
  readonly words: string;
  readonly tone: "danger" | "warn" | "accent" | "ok" | "quiet";
} | null => {
  if (entry.state === "merged") return { words: "Merged", tone: "quiet" };
  if (entry.state === "closed") return { words: "Closed", tone: "quiet" };
  if (asked) return { words: "Review", tone: "accent" };
  if (entry.checks === "failing") return { words: "Checks failed", tone: "danger" };
  if (entry.mergeability === "conflicting") return { words: "Conflicts", tone: "danger" };
  if (entry.reviewDecision === "changes-requested")
    return { words: "Changes requested", tone: "warn" };
  if (entry.draft) return { words: "Draft", tone: "quiet" };
  if (
    entry.reviewDecision === "approved" &&
    entry.checks !== "pending" &&
    entry.mergeability === "mergeable"
  )
    return { words: "Ready to merge", tone: "ok" };
  return null;
};
