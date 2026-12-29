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
import { type PrBrief, type PrRef, ReadHead } from "../prs/model.ts";
import { type Answer, type Credential, refusedIn, send } from "./api.ts";
import type { HostFailure } from "./failures.ts";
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
const checksOf = (row: Pick<Row, "commits">): ChecksState | null => {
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

/** T3's `searchPhrase`: the words searched for, as one quoted phrase. */
const searchPhrase = (query: string) =>
  `"${query.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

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
      if (body.data == null)
        return yield* refusedIn(
          credential,
          body.errors?.map((each) => each.message).join("; ") ?? "GitHub answered nothing",
        );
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

/** Asks `fields` of each pull request in one request, each under an alias of
 * its own (`p0`, `p1`…), its names as variables. Answers each at its place in
 * `refs`, undecoded: null for one GitHub can't find, which answers so beside
 * an error; only a request that answers nothing fails. */
const aliased = (
  credential: Credential,
  name: string,
  refs: readonly PrRef[],
  fields: string,
  where = "",
): Effect.Effect<readonly unknown[], HostFailure, Http> =>
  Effect.gen(function* () {
    const params = refs.map((_, at) => `$o${at}:String!,$n${at}:String!,$k${at}:Int!`).join(",");
    const pulls = refs
      .map(
        (_, at) =>
          `p${at}:repository(owner:$o${at},name:$n${at}${where}){pullRequest(number:$k${at}){${fields}}}`,
      )
      .join(" ");
    const variables = Object.fromEntries(
      refs.flatMap((ref, at) => [
        [`o${at}`, ref.repo.owner],
        [`n${at}`, ref.repo.name],
        [`k${at}`, ref.number],
      ]),
    );
    const { body } = yield* send(credential, "POST", "/graphql", Aliased, {
      query: `query ${name}(${params}){${pulls}}`,
      variables,
    });
    const { data, errors } = body;
    if (data == null)
      return yield* refusedIn(
        credential,
        errors?.map((each) => each.message).join("; ") ?? "GitHub answered nothing",
      );
    return refs.map((_, at) => data[`p${at}`]?.pullRequest);
  });
const Aliased = Schema.Struct({
  data: Schema.optionalKey(
    Schema.NullOr(
      Schema.Record(Schema.String, Schema.NullOr(Schema.Struct({ pullRequest: Schema.Unknown }))),
    ),
  ),
  errors: Schema.optionalKey(Schema.Array(Schema.Struct({ message: Schema.String }))),
});

/** T3's `STAT_ALIASES_PER_REQUEST`: so many pull requests' stats in one request. */
export const STATS_PER_REQUEST = 25;
const decodeStat = Schema.decodeUnknownExit(
  Schema.Struct({ additions: Schema.Int, deletions: Schema.Int }),
);

/** A pull request's lines added and removed. */
export interface ListStat {
  readonly ref: PrRef;
  readonly additions: number;
  readonly deletions: number;
}

/** The diff stats of up to `STATS_PER_REQUEST` pull requests in one
 * request, T3's aliased `PullRequestStats`; one GitHub can't find is left
 * out. */
export const statsOf = (
  credential: Credential,
  refs: readonly PrRef[],
): Effect.Effect<readonly ListStat[], HostFailure, Http> =>
  Effect.gen(function* () {
    if (refs.length === 0) return [];
    const pulls = yield* aliased(credential, "PullRequestStats", refs, "additions deletions");
    return refs.flatMap((ref, at) => {
      const stat = decodeStat(pulls[at]);
      return Exit.isSuccess(stat) ? [{ ref, ...stat.value }] : [];
    });
  }).pipe(Effect.withSpan("GitHub.statsOf"));

/** So many pull requests' briefs in one request: a search page's rows. */
export const BRIEFS_PER_REQUEST = SEARCH_MAX_ROWS;
const BRIEF =
  "title state isDraft headRefOid baseRefName mergeable mergeStateStatus latestOpinionatedReviews(first:50){nodes{state}} commits(last:1){nodes{commit{statusCheckRollup{state}}}}";
const decodeBrief = Schema.decodeUnknownExit(
  Schema.Struct({
    title: Schema.String,
    state: Schema.Literals(["OPEN", "CLOSED", "MERGED"]),
    isDraft: Schema.Boolean,
    headRefOid: ReadHead,
    baseRefName: Schema.String,
    mergeable: Schema.String,
    mergeStateStatus: Schema.String,
    latestOpinionatedReviews: Nodes(Schema.Struct({ state: Schema.String })),
    commits: Row.fields.commits,
  }),
);
const STATES = { OPEN: "open", CLOSED: "closed", MERGED: "merged" } as const;

/** What GitHub says of up to `BRIEFS_PER_REQUEST` pull requests in one
 * request, each at its place in `refs`: undefined for one it doesn't answer
 * for (gone, private, or its repository renamed, which REST refuses too). */
export const briefsOf = (
  credential: Credential,
  refs: readonly PrRef[],
): Effect.Effect<readonly (PrBrief | undefined)[], HostFailure, Http> =>
  aliased(credential, "PullRequestBriefs", refs, BRIEF, ",followRenames:false").pipe(
    Effect.map((pulls) =>
      pulls.map((each): PrBrief | undefined => {
        const decoded = decodeBrief(each);
        if (!Exit.isSuccess(decoded)) return undefined;
        const pull = decoded.value;
        const said = nodesOf(pull.latestOpinionatedReviews).map((review) => review.state);
        const approved = said.includes("APPROVED") ? "approved" : null;
        const state = pull.state === "OPEN" && pull.isDraft ? "draft" : STATES[pull.state];
        return {
          title: pull.title,
          state,
          head: pull.headRefOid,
          base: pull.baseRefName,
          checks: checksOf(pull),
          verdict: said.includes("CHANGES_REQUESTED") ? "changes_requested" : approved,
          // As `mergeOf` (`github.ts`) reads the same words from REST.
          canMerge:
            state === "open" &&
            pull.mergeable === "MERGEABLE" &&
            ["CLEAN", "HAS_HOOKS", "UNSTABLE"].includes(pull.mergeStateStatus),
        };
      }),
    ),
    Effect.withSpan("GitHub.briefsOf"),
  );
