// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/source-control-github/src/server/GitHubPullRequestApi.ts (searchQuery, filterQualifiers, searchPullRequests, collect, the stats batch), packages/source-control-github/src/server/gitHubPullRequestJson.ts (the row) and packages/source-control-github/src/server/pullRequestListings.graphql (PullRequestRow).
//
// The Pull requests page's list on GitHub: one search across the whole host
// for each group (`author:` and `review-requested:` the viewer): a host is
// read with one host-wide query, where T3 searches `repo:` lists of a hundred. GitHub's GraphQL
// search, T3's row fragment, read into `prs/list.ts`'s row here and nowhere
// else. And the diff stats a list leaves out, 25 pull requests a request.
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import {
  authorFilter,
  type ChecksState,
  cursorAfter,
  FILTERED_LIST_READS,
  givenBefore,
  isInstant,
  type ListAsk,
  type ListCursor,
  type ListEntry,
  type ListFilters,
  type ReviewDecision,
} from "../prs/list.ts";
import type { PrLight, PrRef } from "../prs/model.ts";
import { type Answer, type Credential, graphqlRefused, send } from "./api.ts";
import type { HostFailure } from "./failures.ts";
import { searchPhrase } from "./github.ts";
import type { Http } from "./http.ts";
import type { HostRepo } from "./repo.ts";

/** Search refuses `first` past a hundred (`EXCESSIVE_PAGINATION`). */
const SEARCH_MAX_ROWS = 100;
const pageRows = (rows: number) => Math.min(Math.max(Math.trunc(rows), 1), SEARCH_MAX_ROWS);

/** T3's `PullRequestRow`, without the stack and the diff stat (read apart:
 * measured by T3, asking them nearly doubles a search's time). */
const SEARCH = `query PullRequestSearch($q:String!,$first:Int!,$after:String){search(query:$q,type:ISSUE,first:$first,after:$after){pageInfo{hasNextPage endCursor} nodes{... on PullRequest{number title url author{__typename login ... on User{databaseId} ... on Bot{databaseId}} headRefName baseRefName state isDraft mergeable reviewDecision latestReviews(first:20){nodes{state isMinimized}} createdAt updatedAt mergedAt repository{nameWithOwner} labels(first:20){nodes{name color description}} commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}}}`;

const Nodes = <A, I>(item: Schema.Codec<A, I>) =>
  Schema.NullOr(Schema.Struct({ nodes: Schema.NullOr(Schema.Array(Schema.NullOr(item))) }));

const Row = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  author: Schema.NullOr(
    Schema.Struct({
      __typename: Schema.optionalKey(Schema.String),
      login: Schema.String,
      databaseId: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    }),
  ),
  headRefName: Schema.String,
  baseRefName: Schema.String,
  state: Schema.String,
  isDraft: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  mergeable: Schema.optionalKey(Schema.NullOr(Schema.String)),
  reviewDecision: Schema.optionalKey(Schema.NullOr(Schema.String)),
  latestReviews: Schema.optionalKey(
    Nodes(
      Schema.Struct({
        state: Schema.optionalKey(Schema.NullOr(Schema.String)),
        isMinimized: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
      }),
    ),
  ),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  mergedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  repository: Schema.Struct({ nameWithOwner: Schema.String }),
  labels: Schema.optionalKey(
    Nodes(
      Schema.Struct({
        name: Schema.String,
        color: Schema.optionalKey(Schema.NullOr(Schema.String)),
        description: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
  commits: Schema.optionalKey(
    Nodes(
      Schema.Struct({
        commit: Schema.Struct({
          statusCheckRollup: Schema.NullOr(Schema.Struct({ state: Schema.String })),
        }),
      }),
    ),
  ),
});
type Row = typeof Row.Type;

/** Rows are decoded one by one, so one GitHub can't describe doesn't blank
 * the list: T3's `LenientRows`. */
const Search = Schema.Struct({
  data: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        search: Schema.Struct({
          pageInfo: Schema.Struct({
            hasNextPage: Schema.Boolean,
            endCursor: Schema.NullOr(Schema.String),
          }),
          nodes: Schema.NullOr(Schema.Array(Schema.Unknown)),
        }),
      }),
    ),
  ),
  errors: Schema.optionalKey(Schema.Array(Schema.Struct({ message: Schema.String }))),
});
const decodeRow = Schema.decodeUnknownExit(Row);

const trimmed = (value: string | null | undefined) => {
  const text = value?.trim() ?? "";
  return text.length > 0 ? text : null;
};
const nodesOf = <A>(
  connection: { readonly nodes: readonly (A | null)[] | null } | null | undefined,
) => (connection?.nodes ?? []).flatMap((node) => (node === null ? [] : [node]));

const stateOf = (row: Row): ListEntry["state"] => {
  if (trimmed(row.mergedAt) !== null) return "merged";
  const state = row.state.trim().toUpperCase();
  if (state === "MERGED") return "merged";
  if (state === "CLOSED") return "closed";
  return "open";
};

const mergeabilityOf = (value: string | null | undefined): ListEntry["mergeability"] => {
  switch (value?.trim().toUpperCase()) {
    case "MERGEABLE":
      return "mergeable";
    case "CONFLICTING":
      return "conflicting";
    default:
      return "unknown";
  }
};

const decisionOf = (value: string | null | undefined): ReviewDecision | null => {
  switch (value?.trim().toUpperCase()) {
    case "APPROVED":
      return "approved";
    case "CHANGES_REQUESTED":
      return "changes-requested";
    case "REVIEW_REQUIRED":
      return "review-required";
    default:
      return null;
  }
};

/** T3's `toReviewDecisionWithReviews`: GitHub's decision, the latest
 * reviews only where it gives none (a bot's approval). A review a
 * maintainer hid casts no verdict. */
const reviewOf = (row: Row): ReviewDecision | null => {
  const summarized = decisionOf(row.reviewDecision);
  if (summarized === "approved" || summarized === "changes-requested") return summarized;
  const states = new Set(
    nodesOf(row.latestReviews)
      .filter((review) => review.isMinimized !== true)
      .map((review) => review.state?.trim().toUpperCase() ?? ""),
  );
  if (states.has("CHANGES_REQUESTED")) return "changes-requested";
  if (summarized === null && states.has("APPROVED")) return "approved";
  return summarized;
};

/** T3's rollup of the head's `statusCheckRollup` (`toCheckStatus`,
 * `rollupCheckStatuses`). */
const checksOf = (row: Row): ChecksState | null => {
  const statuses = nodesOf(row.commits).flatMap((node) => {
    const state = node.commit.statusCheckRollup?.state.trim().toUpperCase();
    if (state === undefined) return [];
    switch (state) {
      case "SUCCESS":
        return ["success"];
      case "FAILURE":
      case "ERROR":
        return ["failure"];
      case "PENDING":
      case "EXPECTED":
        return ["pending"];
      default:
        return ["neutral"];
    }
  });
  if (statuses.length === 0) return null;
  if (statuses.includes("failure")) return "failing";
  if (statuses.includes("pending")) return "pending";
  return statuses.includes("success") ? "passing" : null;
};

/** A row in the list's shape, in the repository it names; none for a
 * repository whose name isn't `owner/name`. */
export const entryOf = (row: Row): ListEntry | null => {
  const [owner, name, ...rest] = row.repository.nameWithOwner.split("/");
  if (owner === undefined || name === undefined || rest.length > 0) return null;
  const review = reviewOf(row);
  const checks = checksOf(row);
  return {
    ref: { repo: { host: "github.com", owner, name }, number: row.number },
    title: row.title,
    author:
      row.author === null
        ? null
        : {
            id: row.author.databaseId == null ? row.author.login : String(row.author.databaseId),
            name: row.author.login,
            ...(row.author.__typename === "Bot" ? { bot: true } : {}),
          },
    headBranch: row.headRefName,
    baseBranch: row.baseRefName,
    state: stateOf(row),
    draft: row.isDraft ?? false,
    mergeability: mergeabilityOf(row.mergeable),
    ...(review === null ? {} : { reviewDecision: review }),
    ...(checks === null ? {} : { checks }),
    labels: nodesOf(row.labels).flatMap((label) => {
      const named = trimmed(label.name);
      return named === null
        ? []
        : [{ name: named, color: trimmed(label.color), description: trimmed(label.description) }];
    }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

const REVIEW_QUALIFIERS = {
  approved: "approved",
  "changes-requested": "changes_requested",
  "review-required": "required",
  none: "none",
} as const;

/** Labels and logins can't hold quotes: they are stripped, so no value
 * adds a qualifier of its own. */
const qualifierValue = (value: string) => `"${value.replaceAll('"', "").trim()}"`;

const filterQualifiers = (filters: ListFilters, viewer: string): readonly string[] => [
  // Commas within a qualifier mean OR to GitHub.
  ...(filters.labels ?? []).flatMap((group) =>
    group.length === 0 ? [] : [`label:${group.map(qualifierValue).join(",")}`],
  ),
  ...(filters.excludedLabels ?? []).map((label) => `-label:${qualifierValue(label)}`),
  ...(filters.author === undefined
    ? []
    : [`author:${qualifierValue(authorFilter(filters.author, viewer))}`]),
  ...(filters.draft === undefined ? [] : [`draft:${filters.draft === "only"}`]),
  ...(filters.review === undefined ? [] : [`review:${REVIEW_QUALIFIERS[filters.review]}`]),
  ...(filters.checks === undefined
    ? []
    : [`status:${filters.checks === "passing" ? "success" : "failure"}`]),
];

/** Logins and repository names that can't carry a qualifier of their own. */
const SEARCH_NAME = /^[A-Za-z0-9._-]+$/;

/** Which of the two groups a search reads. */
export type SearchGroup = "authored" | "reviewing";

/** T3's `searchQuery`, across the whole host, or one repository when the
 * person picked it; none for a name GitHub's search can't take as it is. */
export const searchQuery = (input: {
  readonly group: SearchGroup;
  readonly viewer: string;
  readonly ask: ListAsk;
  readonly repo: HostRepo | null;
  readonly cursor: ListCursor | undefined;
}): string | null => {
  const { ask, viewer, repo } = input;
  if (!SEARCH_NAME.test(viewer)) return null;
  if (input.cursor !== undefined && !isInstant(input.cursor.updatedBefore)) return null;
  if (repo !== null && !(SEARCH_NAME.test(repo.owner) && SEARCH_NAME.test(repo.name))) return null;
  const text = ask.text.trim();
  return [
    "is:pr",
    ...(ask.state === "open" ? ["is:open"] : []),
    ...(ask.state === "closed" ? ["is:closed", "is:unmerged"] : []),
    ...(ask.state === "merged" ? ["is:merged"] : []),
    input.group === "authored" ? `author:${viewer}` : `review-requested:${viewer}`,
    ...(text.length === 0 ? [] : [searchPhrase(text)]),
    ...(input.cursor === undefined ? [] : [`updated:<=${input.cursor.updatedBefore}`]),
    // Beside `author:` the viewer, GitHub would OR another author in.
    ...filterQualifiers(
      input.group === "authored" ? { ...ask.filters, author: undefined } : ask.filters,
      viewer,
    ),
    "sort:updated-desc",
    ...(repo === null ? [] : [`repo:${repo.owner}/${repo.name}`]),
  ].join(" ");
};

/** One read of a group: the rows it gave, and where the next read starts,
 * if the host has more. */
export interface SearchRead {
  readonly entries: readonly ListEntry[];
  readonly next: ListCursor | null;
  /** Requests it took. */
  readonly requests: number;
}

/**
 * Up to `limit` rows of one group, newest first, that `keep` keeps (rows
 * in Code's repositories, under the filters GitHub may ignore), read from
 * `cursor` on. A read that `keep` thins reads on, at most
 * `FILTERED_LIST_READS` pages past the ones its limit needs.
 */
export const searchPrs = (
  credential: Credential,
  input: {
    readonly group: SearchGroup;
    readonly viewer: string;
    readonly ask: ListAsk;
    readonly repo: HostRepo | null;
    readonly cursor: ListCursor | undefined;
    readonly limit: number;
    readonly keep: (entry: ListEntry) => boolean;
  },
): Effect.Effect<SearchRead, HostFailure, Http> =>
  Effect.gen(function* () {
    const q = searchQuery(input);
    if (q === null) return { entries: [], next: null, requests: 0 };
    const pages = Math.ceil((input.limit + 1) / SEARCH_MAX_ROWS) + FILTERED_LIST_READS - 1;
    const entries: ListEntry[] = [];
    const consumed: ListEntry[] = [];
    let after: string | null = null;
    let more = true;
    let cut = false;
    let requests = 0;
    while (more && !cut && entries.length < input.limit && requests < pages) {
      const asked = input.limit - entries.length + 1 + (input.cursor?.seen.length ?? 0);
      const answer: Answer<typeof Search.Type> = yield* send(
        credential,
        "POST",
        "/graphql",
        Search,
        {
          query: SEARCH,
          variables: { q, first: pageRows(asked), after },
        },
      );
      const { body } = answer;
      requests += 1;
      if (body.data == null) return yield* graphqlRefused(credential, body.errors);
      const { pageInfo, nodes } = body.data.search;
      for (const node of nodes ?? []) {
        if (entries.length >= input.limit) {
          cut = true;
          break;
        }
        const decoded = decodeRow(node);
        // Not a pull request GitHub describes as one: past it.
        const entry = Exit.isSuccess(decoded) ? entryOf(decoded.value) : null;
        if (entry === null) continue;
        if (givenBefore(input.cursor, entry)) continue;
        consumed.push(entry);
        if (input.keep(entry)) entries.push(entry);
      }
      more = pageInfo.hasNextPage && pageInfo.endCursor !== null;
      after = pageInfo.endCursor;
    }
    // Left mid-page, or the host has more: the next read starts after the last row taken.
    return {
      entries,
      next: more || cut ? cursorAfter(input.cursor, consumed) : null,
      requests,
    };
  }).pipe(Effect.withSpan("GitHub.searchPrs"));

/** T3's `STAT_ALIASES_PER_REQUEST`: so many pull requests' stats in one request. */
export const STATS_PER_REQUEST = 25;

/** A pull request's lines added and removed. */
export interface ListStat {
  readonly ref: PrRef;
  readonly additions: number;
  readonly deletions: number;
}

/** Asks `fields` of each pull request in one request, T3's aliased
 * `PullRequestStats`. Answers each at its place in `refs`: null for one GitHub
 * can't find, which answers so beside an error. */
const aliased = <A>(
  credential: Credential,
  name: string,
  refs: readonly PrRef[],
  fields: string,
  pull: Schema.Codec<A, unknown>,
): Effect.Effect<readonly (A | null)[], HostFailure, Http> =>
  Effect.gen(function* () {
    if (refs.length === 0) return [];
    const params = refs.map((_, at) => `$o${at}:String!,$n${at}:String!,$k${at}:Int!`).join(",");
    const pulls = refs
      .map(
        (_, at) =>
          `p${at}:repository(owner:$o${at},name:$n${at}){pullRequest(number:$k${at}){${fields}}}`,
      )
      .join(" ");
    const variables = Object.fromEntries(
      refs.flatMap((ref, at) => [
        [`o${at}`, ref.repo.owner],
        [`n${at}`, ref.repo.name],
        [`k${at}`, ref.number],
      ]),
    );
    const Pulls = Schema.Record(
      Schema.String,
      Schema.NullOr(Schema.Struct({ pullRequest: Schema.NullOr(pull) })),
    );
    const answer = Schema.Struct({
      data: Schema.optionalKey(Schema.NullOr(Pulls)),
      errors: Schema.optionalKey(Schema.Array(Schema.Struct({ message: Schema.String }))),
    });
    const { body } = yield* send(credential, "POST", "/graphql", answer, {
      query: `query ${name}(${params}){${pulls}}`,
      variables,
    });
    if (body.data == null) return yield* graphqlRefused(credential, body.errors);
    const data = body.data;
    return refs.map((_, at) => data[`p${at}`]?.pullRequest ?? null);
  });

/** The diff stats of up to `STATS_PER_REQUEST` pull requests in one
 * request; one GitHub can't find is left out. */
export const statsOf = (
  credential: Credential,
  refs: readonly PrRef[],
): Effect.Effect<readonly ListStat[], HostFailure, Http> =>
  aliased(
    credential,
    "PullRequestStats",
    refs,
    "additions deletions",
    Schema.Struct({ additions: Schema.Int, deletions: Schema.Int }),
  ).pipe(
    Effect.map((pulls) =>
      refs.flatMap((ref, at) => {
        const pull = pulls[at];
        return pull == null ? [] : [{ ref, ...pull }];
      }),
    ),
    Effect.withSpan("GitHub.statsOf"),
  );

/** So many pull requests' badges in one request: a search page's rows. */
export const BADGES_PER_REQUEST = SEARCH_MAX_ROWS;

/** How many of a head's checks are in each state. */
const StateCounts = Schema.NullOr(
  Schema.Array(Schema.Struct({ state: Schema.String, count: Schema.Int })),
);
const HeadChecks = Nodes(
  Schema.Struct({
    commit: Schema.Struct({
      oid: Schema.String,
      statusCheckRollup: Schema.NullOr(
        Schema.Struct({
          state: Schema.String,
          contexts: Schema.Struct({
            checkRunCountsByState: StateCounts,
            statusContextCountsByState: StateCounts,
          }),
        }),
      ),
    }),
  }),
);
const RUNNING = new Set(["EXPECTED", "IN_PROGRESS", "PENDING", "QUEUED", "WAITING"]);

/** The head and how its checks stand. GitHub may call them failed at the first
 * failure, so whether any still runs is asked of the counts, as its CLI does. */
const checksMark = (commits: typeof HeadChecks.Type) =>
  nodesOf(commits).map(({ commit: { oid, statusCheckRollup: rollup } }) => [
    oid,
    rollup?.state,
    [
      ...(rollup?.contexts.checkRunCountsByState ?? []),
      ...(rollup?.contexts.statusContextCountsByState ?? []),
    ].some(({ state, count }) => count > 0 && RUNNING.has(state)),
  ]);

/** The badges of up to `BADGES_PER_REQUEST` pull requests in one request,
 * each with its mark at its place in `refs`; null for one GitHub can't find. */
export const badgesOf = (
  credential: Credential,
  refs: readonly PrRef[],
): Effect.Effect<readonly (PrLight | null)[], HostFailure, Http> =>
  aliased(
    credential,
    "PullRequestBadges",
    refs,
    "title state isDraft updatedAt commits(last:1){nodes{commit{oid statusCheckRollup{state contexts{checkRunCountsByState{state count} statusContextCountsByState{state count}}}}}}",
    Schema.Struct({
      title: Schema.String,
      state: Schema.Literals(["OPEN", "CLOSED", "MERGED"]),
      isDraft: Schema.Boolean,
      updatedAt: Schema.String,
      commits: HeadChecks,
    }),
  ).pipe(
    Effect.map((pulls) =>
      pulls.map((pull): PrLight | null => {
        if (pull === null) return null;
        const state = ({ OPEN: "open", CLOSED: "closed", MERGED: "merged" } as const)[pull.state];
        return {
          title: pull.title,
          state: state === "open" && pull.isDraft ? "draft" : state,
          mark: JSON.stringify([
            pull.state,
            pull.isDraft,
            pull.updatedAt,
            ...checksMark(pull.commits),
          ]),
        };
      }),
    ),
    Effect.withSpan("GitHub.badgesOf"),
  );
