// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/source-control-bitbucket/src/server/BitbucketPullRequestApi.ts (listPullRequests, listPage, searchFilter, authorFilter, filterLiteral, updatedBeforeFilter, stateParams).
//
// The Pull requests page's list on Bitbucket: one read for each repository,
// covering both groups, since Bitbucket lists no pull requests asking the
// person's review across a workspace. `q=` names the viewer as author
// or reviewer by uuid. Two departures from T3, from Bitbucket's real answers
// (atlassian/aui, 2026-11-18): it ignores `state=` once `q=` is given, so
// the state is a predicate of `q`; and its OR across reviewers can answer a
// pull request once per reviewer, so rows are taken once by id. A list
// answer carries only what `fields=` names, and nothing of review or checks.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  authorFilter,
  cursorAfter,
  FILTERED_LIST_READS,
  givenBefore,
  isInstant,
  type ListAsk,
  type ListCursor,
  type ListEntry,
  type ListViewer,
} from "../prs/list.ts";
import type { PrLight, PrRef } from "../prs/model.ts";
import { type Answer, type Credential, send } from "./api.ts";
import { stateOf } from "./bitbucket.ts";
import type { HostFailure } from "./failures.ts";
import type { Http } from "./http.ts";
import type { HostRepo } from "./repo.ts";

/** T3's `MAX_PAGE_SIZE`: Bitbucket's most a page. */
const PAGE = 50;

const User = Schema.Struct({
  uuid: Schema.String,
  display_name: Schema.String,
  nickname: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

/** What a list answer's item carries, as `FIELDS` names it. */
const Item = Schema.Struct({
  id: Schema.Int,
  title: Schema.String,
  state: Schema.Literals(["OPEN", "MERGED", "DECLINED", "SUPERSEDED"]),
  draft: Schema.optionalKey(Schema.Boolean),
  author: Schema.NullOr(User),
  source: Schema.Struct({ branch: Schema.Struct({ name: Schema.String }) }),
  destination: Schema.Struct({ branch: Schema.Struct({ name: Schema.String }) }),
  created_on: Schema.String,
  updated_on: Schema.String,
  reviewers: Schema.Array(User),
});
type Item = typeof Item.Type;

/** What is read of an answer: its items whole are six times as much. People are
 * asked for whole, so one who is gone still comes as `null`. */
export const FIELDS =
  "next,values.id,values.title,values.state,values.draft,values.author,values.reviewers," +
  "values.source.branch.name,values.destination.branch.name,values.created_on,values.updated_on";

const Page = Schema.Struct({
  values: Schema.Array(Item),
  next: Schema.optionalKey(Schema.String),
});

/** The backslash is escaped first, or escaping the quote would only make a
 * literal backslash before a live quote. */
const literal = (value: string) => value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');

/** Bitbucket keeps microseconds: the boundary's whole millisecond is asked
 * for, and the rows already given at it are left out by id. */
const updatedBefore = (boundary: string) =>
  `updated_on < ${new Date(Date.parse(boundary) + 1).toISOString()}`;

const STATES: Readonly<Record<ListAsk["state"], string | null>> = {
  open: 'state="OPEN"',
  merged: 'state="MERGED"',
  closed: '(state="DECLINED" OR state="SUPERSEDED")',
  all: null,
};

/** The `q=` predicates of one repository's read. */
export const predicatesOf = (
  repo: HostRepo,
  viewer: ListViewer,
  ask: ListAsk,
  cursor: ListCursor | undefined,
): readonly string[] => {
  const me = `"${literal(viewer.id)}"`;
  const text = ask.text.trim();
  const author =
    ask.filters.author === undefined ? undefined : authorFilter(ask.filters.author, viewer.name);
  const prefix = `${repo.owner}/${repo.name}#`.toLowerCase();
  return [
    ask.involvement === "authored"
      ? `author.uuid=${me}`
      : ask.involvement === "reviewing"
        ? `reviewers.uuid=${me}`
        : `(author.uuid=${me} OR reviewers.uuid=${me})`,
    ...(STATES[ask.state] === null ? [] : [STATES[ask.state] as string]),
    ...(text.length === 0
      ? []
      : [`(title ~ "${literal(text)}" OR description ~ "${literal(text)}")`]),
    ...(author === undefined
      ? []
      : [`(author.nickname = "${literal(author)}" OR author.display_name = "${literal(author)}")`]),
    ...(ask.filters.draft === undefined ? [] : [`draft = ${ask.filters.draft === "only"}`]),
    // Only an instant reaches the query (`cursorAfter` makes no other).
    ...(cursor === undefined || !isInstant(cursor.updatedBefore)
      ? []
      : [updatedBefore(cursor.updatedBefore)]),
    ...(cursor?.seen ?? [])
      .filter((key) => key.startsWith(prefix))
      .map((key) => `id != ${Number(key.slice(prefix.length))}`),
  ];
};

/** Whether `author` (lower case) names the item's author, as Bitbucket's `q=` matched it. */
const namedBy = (item: Item, author: string) =>
  item.author !== null &&
  [item.author.nickname, item.author.display_name].some(
    (name) => name != null && name.toLowerCase() === author,
  );

const entryOf = (repo: HostRepo, item: Item): ListEntry => ({
  ref: { repo, number: item.id },
  title: item.title,
  author: item.author === null ? null : { id: item.author.uuid, name: item.author.display_name },
  headBranch: item.source.branch.name,
  baseBranch: item.destination.branch.name,
  state: item.state === "OPEN" ? "open" : item.state === "MERGED" ? "merged" : "closed",
  draft: item.draft ?? false,
  mergeability: "unknown",
  labels: [],
  createdAt: item.created_on,
  updatedAt: item.updated_on,
});

const pullsPath = (repo: HostRepo) =>
  `/repositories/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/pullrequests`;

/** So many pull requests' badges in one request: a page's rows. */
export const BADGES_PER_REPOSITORY = PAGE;

const Light = Schema.Struct({
  values: Schema.Array(
    Schema.Struct({
      id: Schema.Int,
      title: Schema.String,
      state: Item.fields.state,
      draft: Item.fields.draft,
      updated_on: Schema.String,
    }),
  ),
});
const LIGHT_FIELDS = "values.id,values.title,values.state,values.draft,values.updated_on";

/** The badges of up to `BADGES_PER_REPOSITORY` pull requests of one repository
 * in one request, null for one it doesn't have. With `q=` it answers merged and
 * declined ones too. The mark is the time it was updated, which a comment, a
 * push or a merge moves; no check is in the answer, so ended ones aren't in it. */
export const badgesOf = (
  credential: Credential,
  refs: readonly PrRef[],
): Effect.Effect<readonly (PrLight | null)[], HostFailure, Http> =>
  Effect.gen(function* () {
    const [first] = refs;
    if (first === undefined) return [];
    const q = encodeURIComponent(refs.map(({ number }) => `id=${number}`).join(" OR "));
    const path = `${pullsPath(first.repo)}?pagelen=${PAGE}&fields=${LIGHT_FIELDS}&q=${q}`;
    const { body } = yield* send(credential, "GET", path, Light);
    const found = new Map(body.values.map((item) => [item.id, item]));
    return refs.map(({ number }) => {
      const item = found.get(number);
      if (item === undefined) return null;
      const { title, updated_on } = item;
      return { title, state: stateOf(item), mark: `${item.state} ${updated_on}` };
    });
  }).pipe(Effect.withSpan("Bitbucket.badgesOf"));

/** One repository's read: its rows in each group, and where the next read
 * starts, if Bitbucket has more. */
export interface RepoRead {
  readonly authored: readonly ListEntry[];
  readonly reviewRequested: readonly ListEntry[];
  readonly next: ListCursor | null;
  readonly requests: number;
}

/**
 * Up to `limit` of `repo`'s pull requests that involve the viewer, newest
 * first, by the author asked for, that `keep` keeps, read from `cursor` on: the viewer's own are
 * Authored, those naming them a reviewer Review requested.
 */
export const listPrs = (
  credential: Credential,
  input: {
    readonly repo: HostRepo;
    readonly viewer: ListViewer;
    readonly ask: ListAsk;
    readonly cursor: ListCursor | undefined;
    readonly limit: number;
    readonly keep: (entry: ListEntry) => boolean;
  },
): Effect.Effect<RepoRead, HostFailure, Http> =>
  Effect.gen(function* () {
    const { repo, viewer, cursor, limit } = input;
    // A boundary that isn't an instant reads nothing, never the list from its start.
    if (cursor !== undefined && !isInstant(cursor.updatedBefore))
      return { authored: [], reviewRequested: [], next: null, requests: 0 };
    const author =
      input.ask.filters.author === undefined
        ? undefined
        : authorFilter(input.ask.filters.author, viewer.name).toLowerCase();
    const q = encodeURIComponent(predicatesOf(repo, viewer, input.ask, cursor).join(" AND "));
    const pages = Math.ceil(limit / PAGE) + FILTERED_LIST_READS - 1;
    const path = pullsPath(repo);
    let address: string | undefined =
      `${path}?pagelen=${PAGE}&sort=-updated_on&fields=${FIELDS}&q=${q}`;
    const authored: ListEntry[] = [];
    const reviewRequested: ListEntry[] = [];
    const consumed: ListEntry[] = [];
    const taken = new Set<number>();
    let cut = false;
    let requests = 0;
    while (address !== undefined && !cut && authored.length + reviewRequested.length < limit) {
      if (requests >= pages) break;
      const answer: Answer<typeof Page.Type> = yield* send(credential, "GET", address, Page);
      const { body } = answer;
      requests += 1;
      for (const item of body.values) {
        if (authored.length + reviewRequested.length >= limit) {
          cut = true;
          break;
        }
        if (taken.has(item.id)) continue;
        taken.add(item.id);
        const entry = entryOf(repo, item);
        if (givenBefore(cursor, entry)) continue;
        consumed.push(entry);
        // The author as Bitbucket matched it, by nickname or display name.
        if (author !== undefined && !namedBy(item, author)) continue;
        if (!input.keep(entry)) continue;
        if (item.author?.uuid === viewer.id) {
          if (input.ask.involvement !== "reviewing") authored.push(entry);
        } else if (item.reviewers.some((each) => each.uuid === viewer.id)) {
          if (input.ask.involvement !== "authored") reviewRequested.push(entry);
        }
      }
      address = body.next;
    }
    return {
      authored,
      reviewRequested,
      next: address !== undefined || cut ? cursorAfter(cursor, consumed) : null,
      requests,
    };
  }).pipe(Effect.withSpan("Bitbucket.listPrs"));
