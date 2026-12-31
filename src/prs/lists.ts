// The Pull requests page's list, read through the one pull request lane
// (`domain/prs/lane.ts`'s `kept`): each host's page of a list is one read
// shared by every window and agent asking for the same, kept 30 s (T3's
// `LIST_CACHE_TTL`) and read again at that pace while a page shows it.
//
// A list a window shows is dropped when its host's connection changes, and
// read again. A host's limit, outage or refused sign-in holds its reads as
// the lane holds every other;
// any other failure waits out T3's backoff, 30 s doubling to 15 min, or the
// host's `Retry-After`, for the page and an agent's call alike (a Bitbucket
// repository's own refusal for that repository alone). A push, a new pull
// request or a write on a host reads its lists again (the lane's `moved`),
// as T3's listings move with every write; a repository Code no longer has
// leaves the lists at once.
//
// Where a read goes on (its boundary instant, and the rows given at it, some
// outside Code's repositories) stays here: a window is told only that there
// is more, and an agent gets a handle to a continuation kept for it.
//
// GitHub is read with one search across the host for each group, Bitbucket,
// which has no host-wide list of them, one read per repository; rows outside Code's
// repositories are dropped. Nothing is stored: a window opened after a
// restart waits for its first read.

import { randomUUID } from "node:crypto";
import { Poller } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { type HostFailure, HostRefused } from "../domain/hosts/failures.ts";
import { STATS_PER_REQUEST } from "../domain/hosts/github-list.ts";
import { Hosts } from "../domain/hosts/hosts.ts";
import { type Host, type HostRepo, repoSlug } from "../domain/hosts/repo.ts";
import { failedAgain, failureIn, hostWide, PrLane } from "../domain/prs/lane.ts";
import {
  askOf,
  authorFilter,
  compareByRecency,
  type ListAsk,
  type ListCursor,
  type ListEntry,
  MAX_ROWS,
  matchesFilters,
  PAGE_SIZE,
} from "../domain/prs/list.ts";
import { type PrRef, prKey } from "../domain/prs/model.ts";
import { failureAt } from "../failure.ts";
import { hostRepo } from "../git/acts.ts";
import { Connections } from "../repositories/connections.ts";
import { Repositories } from "../repositories/repositories.ts";
import { RepositoryNotFound } from "../repositories/service.ts";
import { type Connection, type Failure, hostOf, type Repository } from "../stored/repositories.ts";
import {
  type HostList,
  type ListHost,
  type ListScope,
  listKey,
  type PrList,
  RECENT_LISTS,
} from "./list-service.ts";

/** A list's pace while shown, and how long a read of it answers: T3's `LIST_CACHE_TTL`. */
export const LIST_GAP = Duration.seconds(30);
/** A diff stat's: T3's `LIST_STATS_CACHE_TTL`. */
export const STATS_GAP = Duration.seconds(60);
/** Bitbucket repositories read at once: its host's slots (`policy.ts`). */
const REPOSITORIES_AT_ONCE = 4;
/** Continuations kept for agents, the least recently made going first. */
const CONTINUATIONS = 256;

/** Where each host's reads go on: GitHub's searches by group, Bitbucket's
 * reads by repository (`owner/name`, lower case). */
export type ListCursors = Partial<Record<Host, Readonly<Record<string, ListCursor>>>>;

/** One read of a host's page: its rows and, kept here, where it goes on. */
export interface HostRead {
  readonly authored: readonly ListEntry[];
  readonly reviewRequested: readonly ListEntry[];
  readonly failures: readonly { readonly repo: string; readonly failure: Failure }[];
  readonly next: Readonly<Record<string, ListCursor>>;
}

/** A host's page as an agent's read answers it. */
export interface HostPage {
  readonly host: Host;
  readonly read: HostRead | null;
  readonly readAt: number | null;
  readonly failure: Failure | null;
}

/** Where an agent's list goes on, kept by Code behind a handle. */
export interface Continuation {
  /** The list asked for: its filters and sort, as a digest. */
  readonly of: string;
  /** The hosts' reads the next page comes from; none for the first. */
  readonly cursors: ListCursors | null;
  /** Rows of those reads already given. */
  readonly skip: number;
}

/** One host's part of a list: what it reads, from where. */
interface HostPart {
  readonly host: Host;
  readonly ask: ListAsk;
  /** Code's repositories on the host, once each. */
  readonly repos: readonly HostRepo[];
  /** The one repository the person picked, else none. */
  readonly picked: HostRepo | null;
  /** A read that goes on: only the reads named here. */
  readonly cursors: Readonly<Record<string, ListCursor>> | null;
}

/** A failed read, and when it failed. */
interface Failed {
  readonly failure: HostFailure;
  readonly at: number;
}

const repoKey = (repo: HostRepo) => repoSlug(repo).toLowerCase();

const byRecency = (entries: readonly ListEntry[]) => entries.toSorted(compareByRecency);

/** Which read of a host a part is, under which of its connections: the
 * same for everyone asking for it. */
const partKey = (part: HostPart, epoch: number, connection: string) =>
  JSON.stringify([
    part.host,
    connection,
    epoch,
    part.ask,
    part.repos.map(repoKey),
    part.picked === null ? null : repoKey(part.picked),
    part.cursors,
  ]);

/** When a failure may be asked again: the host's word, else T3's backoff. */
const waitUntil = (failure: HostFailure, backoff: number) =>
  Math.max(
    backoff,
    failure instanceof HostRefused && failure.retryAt !== undefined ? failure.retryAt : 0,
  );

/** A held list's pages together: the rows of each once, in order. */
const together = (pages: readonly HostRead[]): HostRead => {
  const seen = new Set<string>();
  const once = (entries: readonly ListEntry[]) =>
    entries.filter((entry) => {
      const key = prKey(entry.ref);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const failures = new Map<string, { readonly repo: string; readonly failure: Failure }>();
  for (const page of pages) for (const each of page.failures) failures.set(each.repo, each);
  return {
    authored: once(pages.flatMap((page) => page.authored)),
    reviewRequested: once(pages.flatMap((page) => page.reviewRequested)),
    failures: [...failures.values()],
    next: pages.at(-1)?.next ?? {},
  };
};

/** A host's list as read now, with the rows last read of each repository
 * that got no answer this time. */
const withUnanswered = (list: HostList, was: HostList | undefined | null): HostList => {
  if (list.failures.length === 0) return list;
  const silent = list.failures.filter(({ failure }) => failure.code === "HOST_UNREACHABLE");
  const theirs = new Set(silent.map(({ repo }) => repo.toLowerCase()));
  const kept = (group: "authored" | "reviewRequested") => {
    const now = new Set(list[group].map((entry) => prKey(entry.ref)));
    const last = (was?.[group] ?? []).filter(
      ({ ref }) => theirs.has(repoKey(ref.repo)) && !now.has(prKey(ref)),
    );
    return byRecency([...list[group], ...last]);
  };
  return { ...list, authored: kept("authored"), reviewRequested: kept("reviewRequested") };
};

/** The hosts' lists together within the 500 rows a list holds (T3's
 * `MAX_PAGE_SIZE`): the newest kept, and past them each host capped. */
export const cappedAll = (read: readonly ListHost[]): readonly ListHost[] => {
  const all = read.flatMap((each) =>
    each.list === null ? [] : [...each.list.authored, ...each.list.reviewRequested],
  );
  if (all.length < MAX_ROWS) return read;
  const kept = new Set(
    all
      .toSorted(compareByRecency)
      .slice(0, MAX_ROWS)
      .map((entry) => prKey(entry.ref)),
  );
  const ours = (entry: ListEntry) => kept.has(prKey(entry.ref));
  return read.map((each) => {
    if (each.list === null) return each;
    const authored = each.list.authored.filter(ours);
    const reviewRequested = each.list.reviewRequested.filter(ours);
    const cut =
      authored.length + reviewRequested.length <
      each.list.authored.length + each.list.reviewRequested.length;
    return {
      ...each,
      list: {
        ...each.list,
        authored,
        reviewRequested,
        more: false,
        capped: each.list.more || each.list.capped || cut,
      },
    };
  });
};

/** T3's `FILTER_OPTIONS_LIMIT`. */
const OPTIONS = 100;
/** The Filters menu's choices the host found. */
export interface FilterOptions {
  readonly authors: readonly { readonly login: string; readonly name: string | null }[];
  readonly labels: readonly ListEntry["labels"][number][];
  readonly failure: Failure | null;
}

/** T3's ranking of a filter's choices: exact, then prefix, then the rest, by name. */
export const rankOptions = <A>(items: readonly A[], nameOf: (item: A) => string, query: string) => {
  const needle = query.trim().toLowerCase();
  const rank = (item: A) => {
    const name = nameOf(item).toLowerCase();
    return name === needle ? 0 : name.startsWith(needle) ? 1 : 2;
  };
  return items
    .toSorted((one, other) => rank(one) - rank(other) || nameOf(one).localeCompare(nameOf(other)))
    .slice(0, OPTIONS);
};

/** A host's connection, by its id: a list read under another isn't its answer. */
const signInOf = (all: readonly Connection[], host: Host) =>
  all.find((each) => hostOf(each) === host)?.id ?? "";

/** Code's repositories on each host, from its rows. */
const reposOf = (all: readonly Repository[]) => {
  const byHost = new Map<Host, Map<string, HostRepo>>();
  for (const each of all) {
    const repo = hostRepo(each);
    if (repo === null) continue;
    const once = byHost.get(repo.host) ?? new Map<string, HostRepo>();
    if (!once.has(repoKey(repo))) once.set(repoKey(repo), repo);
    byHost.set(repo.host, once);
  }
  return byHost;
};

export class PrLists extends Context.Service<
  PrLists,
  {
    /** Keeps `scope` read at the list's pace while the caller's scope
     * lasts, into `shown`: its first page, and each Load more read since. */
    readonly show: (scope: ListScope) => Effect.Effect<void, RepositoryNotFound, Scope.Scope>;
    /** A shown list as last read. */
    readonly shown: (scope: ListScope) => Stream.Stream<PrList | null>;
    /** Reads on from where a shown list ends, a page more of each host. */
    readonly more: (scope: ListScope) => Effect.Effect<void, RepositoryNotFound>;
    /** Reads a shown list again now, whatever was read before: the person's Refresh. */
    readonly refresh: (scope: ListScope) => Effect.Effect<void, RepositoryNotFound>;
    /** A page of `scope` from `cursors` on (from the start without), a
     * read within its pace answering as held: an agent's read. */
    readonly read: (
      scope: ListScope,
      cursors: ListCursors | null,
    ) => Effect.Effect<readonly HostPage[], RepositoryNotFound>;
    /** Keeps where an agent's list goes on, answering its handle. */
    readonly keep: (continuation: Continuation) => Effect.Effect<string>;
    /** The continuation a handle names, if it is still kept. */
    readonly take: (handle: string) => Effect.Effect<Continuation | undefined>;
    /** Authors or labels of Code's GitHub repositories in the scope, as the
     * host finds them for `query`: T3's `filterOptions`. */
    readonly options: (
      kind: "authors" | "labels",
      query: string,
      scope: Pick<ListScope, "host" | "repositoryId">,
    ) => Effect.Effect<FilterOptions, RepositoryNotFound>;
    /** Code's GitHub pull requests' diff stats, each batch kept for its pace. */
    readonly stats: (refs: readonly PrRef[]) => Effect.Effect<{
      readonly stats: readonly { ref: PrRef; additions: number; deletions: number }[];
      readonly failure: Failure | null;
    }>;
  }
>()("@matter/code/PrLists") {
  static readonly layer = Layer.effect(
    PrLists,
    Effect.gen(function* () {
      const hosts = yield* Hosts;
      const lane = yield* PrLane;
      const repositories = yield* Repositories;
      const connections = yield* Connections;
      const layerScope = yield* Effect.scope;
      const now = Effect.clockWith((clock) => clock.currentTimeMillis);

      /** Each host's listings' epoch: a write moves it, and a read kept
       * under an older one is never the answer again (T3's `listingsEpoch`). */
      const epochs = new Map<Host, number>();
      /** Each read that failed: how often in a row, why, when, and when
       * anyone may ask again. One wait for every caller. */
      const waits = new Map<
        string,
        { readonly failures: number; readonly until: number } & Failed
      >();
      const waited = (key: string, failed: Failed) => {
        const { failures, until } = failedAgain(waits.get(key), failed.failure, failed.at);
        for (const [name, each] of waits) if (each.until <= failed.at) waits.delete(name);
        waits.set(key, {
          ...failed,
          failures,
          until: waitUntil(failed.failure, until),
        });
      };

      /** What each host of `scope` reads, from Code's repositories now. */
      const partsOf = Effect.fn("PrLists.partsOf")(function* (
        scope: ListScope,
        cursors: ListCursors | null,
      ) {
        const ask = askOf(scope);
        const allRepos = yield* repositories.state.get;
        let picked: HostRepo | null = null;
        if (scope.repositoryId !== undefined) {
          const found = allRepos.find((each) => each.id === scope.repositoryId);
          if (found === undefined) return yield* new RepositoryNotFound();
          picked = hostRepo(found);
        }
        const byHost =
          scope.repositoryId === undefined
            ? reposOf(allRepos)
            : new Map(picked === null ? [] : [[picked.host, new Map([[repoKey(picked), picked]])]]);
        return (["github.com", "bitbucket.org"] as const).flatMap((host): HostPart[] => {
          const repos = byHost.get(host);
          if (repos === undefined || (scope.host !== undefined && host !== scope.host)) return [];
          const going = cursors === null ? null : (cursors[host] ?? null);
          // A read that goes on reads only the hosts that have more.
          if (cursors !== null && going === null) return [];
          return [{ host, ask, repos: [...repos.values()], picked, cursors: going }];
        });
      });

      const github = (part: HostPart): Effect.Effect<HostRead, HostFailure> =>
        Effect.gen(function* () {
          const viewer = (yield* hosts.viewer("github.com")).name;
          const me = viewer.toLowerCase();
          const ours = new Set(part.repos.map(repoKey));
          const author = part.ask.filters.author;
          // Authored are the viewer's own: another author picked leaves it empty.
          const someoneElse =
            author !== undefined && authorFilter(author, viewer).toLowerCase() !== me;
          const groups = (
            part.ask.involvement === "all"
              ? (["authored", "reviewing"] as const)
              : part.ask.involvement === "authored"
                ? (["authored"] as const)
                : (["reviewing"] as const)
          ).filter(
            (group) =>
              (part.cursors === null || part.cursors[group] !== undefined) &&
              !(group === "authored" && someoneElse),
          );
          const reads = yield* Effect.forEach(
            groups,
            (group) =>
              Effect.map(
                hosts.searchPrs({
                  group,
                  viewer,
                  ask: part.ask,
                  repo: part.picked,
                  cursor: part.cursors?.[group],
                  limit: PAGE_SIZE,
                  keep: (entry) =>
                    ours.has(repoKey(entry.ref.repo)) &&
                    matchesFilters(entry, part.ask.filters, viewer) &&
                    (group !== "authored" || entry.author?.name.toLowerCase() === me),
                }),
                (read) => [group, read] as const,
              ),
            { concurrency: Math.max(groups.length, 1) },
          );
          const of = new Map(reads);
          const authored = of.get("authored")?.entries ?? [];
          // The person's own goes in Authored, never twice.
          const own = new Set(authored.map((entry) => prKey(entry.ref)));
          const next: Record<string, ListCursor> = {};
          for (const [group, read] of reads) if (read.next !== null) next[group] = read.next;
          return {
            authored,
            reviewRequested: (of.get("reviewing")?.entries ?? []).filter(
              (entry) => !own.has(prKey(entry.ref)),
            ),
            failures: [],
            next,
          };
        });

      const bitbucket = (
        part: HostPart,
        connection: string,
        asked: "paced" | "now",
      ): Effect.Effect<HostRead, HostFailure> =>
        Effect.gen(function* () {
          const account = yield* hosts.viewer("bitbucket.org");
          const viewer = { id: account.id, name: account.name };
          const repos = part.repos.filter(
            (repo) => part.cursors === null || part.cursors[repoKey(repo)] !== undefined,
          );
          // Bitbucket matched the author by nickname or display name: the read keeps that.
          const filters = { ...part.ask.filters, author: undefined };
          let silent = 0;
          const reads = yield* Effect.forEach(
            repos,
            (repo) =>
              Effect.gen(function* () {
                // A repository's refusal waits only under the connection that got it.
                const key = `${part.host}\n${connection}\n${repoKey(repo)}`;
                const wait = waits.get(key);
                // One that gave no answer may be back: Refresh asks it again.
                const again = asked === "now" && wait?.failure._tag === "HOST_UNREACHABLE";
                if (!again && wait !== undefined && wait.until > (yield* now))
                  return { repo, read: null, failure: failureAt(wait.failure, wait.at) };
                const exit = yield* Effect.exit(
                  hosts.listRepoPrs({
                    repo,
                    viewer,
                    ask: part.ask,
                    cursor: part.cursors?.[repoKey(repo)],
                    limit: PAGE_SIZE,
                    keep: (entry) => matchesFilters(entry, filters, viewer.name),
                  }),
                );
                if (exit._tag === "Success") {
                  silent = 0;
                  waits.delete(key);
                  return { repo, read: exit.value, failure: null };
                }
                const failure = yield* failureIn(exit.cause);
                silent = failure._tag === "HOST_UNREACHABLE" ? silent + 1 : 0;
                // The host's as a whole holds them all, as no answer for several
                // in a row is.
                if (hostWide(failure) && (silent === 0 || silent === REPOSITORIES_AT_ONCE))
                  return yield* failure;
                const at = yield* now;
                const failed = { key, failure, at };
                return { repo, read: null, failure: failureAt(failure, at), failed };
              }),
            { concurrency: REPOSITORIES_AT_ONCE },
          );
          // No answer is a repository's own only where the host answered another.
          const failed = reads.flatMap((each) => each.failed ?? []);
          const answered =
            reads.some(({ read }) => read !== null) ||
            failed.some(({ failure }) => !hostWide(failure));
          for (const { key, ...each } of failed) {
            if (!answered) return yield* each.failure;
            waited(key, each);
          }
          const next: Record<string, ListCursor> = {};
          for (const { repo, read } of reads)
            if (read?.next != null) next[repoKey(repo)] = read.next;
          return {
            authored: byRecency(reads.flatMap(({ read }) => read?.authored ?? [])),
            reviewRequested: byRecency(reads.flatMap(({ read }) => read?.reviewRequested ?? [])),
            failures: reads.flatMap(({ repo, failure }) =>
              failure === null ? [] : [{ repo: repoSlug(repo), failure }],
            ),
            next,
          };
        });

      /** One host's page, through the lane: shared while in flight, and
       * answered as held within its pace unless asked now. A page that
       * failed answers its failure, and when, until its wait has passed,
       * unless asked now; a host's limit, outage or refused sign-in the lane
       * holds itself. A failure counts once, inside the one request its
       * askers share. */
      const readPart = (part: HostPart, asked: "paced" | "now") =>
        Effect.gen(function* () {
          const connection = signInOf(yield* connections.state.get, part.host);
          const key = partKey(part, epochs.get(part.host) ?? 0, connection);
          const work =
            part.host === "github.com" ? github(part) : bitbucket(part, connection, asked);
          const exit = yield* Effect.exit(
            lane.kept("list", key, part.host, work, asked, () => LIST_GAP),
          );
          if (exit._tag === "Success") return { read: exit.value.value, readAt: exit.value.readAt };
          const failure = yield* failureIn(exit.cause);
          const last = yield* lane.lastFailure("list", key);
          const at = last?.failure === failure ? last.at : yield* now;
          return yield* Effect.fail<Failed>({ failure, at });
        });

      const held = yield* Ref.make<
        ReadonlyMap<
          string,
          { readonly scope: ListScope; readonly count: number; readonly pages: number }
        >
      >(new Map());
      /** Each shown list as read, its hosts' rows uncut. */
      const lists = yield* SubscriptionRef.make<
        ReadonlyMap<string, { access: number; value: PrList } | null>
      >(new Map());
      const liveList = (entry: { access: number; value: PrList } | null | undefined) =>
        entry?.access === lane.access() ? entry.value : null;
      // A reopened list resumes through the pages the person loaded.
      const recentPages = new Map<string, number>();
      let turns = 0;
      /** Which read (its turn) each shown list's hosts are shown from. */
      const shownFrom = new Map<string, ReadonlyMap<Host, number>>();
      /** Shows `key`'s list with `now` read of one host, the others as they are
       * shown: a host that failed keeps the rows it read last. A read that a
       * later one has overtaken shows nothing. */
      const publish = (key: string, access: number, turn: number, now: ListHost | null) =>
        Effect.gen(function* () {
          const entry = (yield* Ref.get(held)).get(key);
          if (entry === undefined) return;
          const parts = yield* partsOf(entry.scope, null);
          if (access !== lane.access()) return;
          if (now !== null) {
            const from = shownFrom.get(key);
            if ((from?.get(now.host) ?? 0) > turn) return;
            shownFrom.set(key, new Map(from).set(now.host, turn));
          }
          yield* SubscriptionRef.update(lists, (all) => {
            if (!all.has(key)) return all;
            const shown = liveList(all.get(key))?.hosts;
            const hosts = parts.map(({ host }): ListHost => {
              const was = shown?.find((each) => each.host === host);
              if (now?.host !== host)
                return was ?? { host, list: null, readAt: null, failure: null };
              return now.list === null
                ? { ...now, ...was, failure: now.failure }
                : { ...now, list: withUnanswered(now.list, was?.list) };
            });
            return new Map(all).set(key, { access, value: { hosts } });
          });
        });

      /** A host's held pages, each from where the one before ended. */
      const readPages = (part: HostPart, pages: number, asked: "paced" | "now") =>
        Effect.gen(function* () {
          const read: HostRead[] = [];
          let readAt = Number.POSITIVE_INFINITY;
          let cursors: Readonly<Record<string, ListCursor>> | null = null;
          for (let page = 0; page < pages; page += 1) {
            const one: { read: HostRead; readAt: number } = yield* readPart(
              { ...part, cursors },
              asked,
            );
            read.push(one.read);
            readAt = Math.min(readAt, one.readAt);
            cursors = one.read.next;
            const rows = read.reduce(
              (sum, each) => sum + each.authored.length + each.reviewRequested.length,
              0,
            );
            if (Object.keys(cursors).length === 0 || rows >= MAX_ROWS) break;
          }
          const all = together(read);
          const rows = all.authored.length + all.reviewRequested.length;
          const more = Object.keys(all.next).length > 0;
          return {
            list: {
              authored: all.authored,
              reviewRequested: all.reviewRequested,
              failures: all.failures,
              more: more && rows < MAX_ROWS,
              capped: more && rows >= MAX_ROWS,
            } satisfies HostList,
            readAt,
          };
        });

      /** Reads `key`'s list into `lists`, each host as `asked` says, shown
       * once it answers. */
      const readList = (key: string, asked: "paced" | "now") =>
        Effect.gen(function* () {
          const access = lane.access();
          const turn = ++turns;
          const entry = (yield* Ref.get(held)).get(key);
          if (entry === undefined) return;
          const parts = yield* partsOf(entry.scope, null);
          if (parts.length === 0) return yield* publish(key, access, turn, null);
          yield* Effect.forEach(
            parts,
            (part) =>
              readPages(part, entry.pages, asked).pipe(
                Effect.match({
                  onSuccess: (read) => ({ ...read, failure: null }),
                  onFailure: ({ failure, at }) => ({
                    list: null,
                    readAt: null,
                    failure: failureAt(failure, at),
                  }),
                }),
                Effect.flatMap((now) => publish(key, access, turn, { host: part.host, ...now })),
              ),
            { concurrency: parts.length, discard: true },
          );
        });

      let changed = false;
      /** One look at every shown list, each host at its pace. */
      const look = Effect.gen(function* () {
        changed = false;
        const shown = [...(yield* Ref.get(held)).keys()];
        yield* Effect.forEach(
          shown,
          (key) =>
            readList(key, "paced").pipe(
              Effect.catch((failure) => Effect.logInfo("A pull request list waits", failure)),
            ),
          { concurrency: 4, discard: true },
        );
      });
      // What changes during a look, which a slow host can hold for long, is
      // looked at once after it.
      const check = Effect.repeat(look, { while: () => changed });
      // The one owner of the lists' pace. It tells no one, so it pauses
      // while no window is on screen, as Matter's rule for upstream reads asks.
      const checkNow = yield* Poller.every(LIST_GAP, check);
      const lookNow = Effect.sync(() => {
        changed = true;
      }).pipe(Effect.andThen(checkNow), Effect.ignore, Effect.forkIn(layerScope));

      // A write or a push moves its host's listings; a shown list reads again now.
      yield* lane.moved.pipe(
        Stream.runForEach((host) =>
          Effect.sync(() => epochs.set(host, (epochs.get(host) ?? 0) + 1)).pipe(
            Effect.andThen(lookNow),
          ),
        ),
        Effect.forkIn(layerScope),
      );

      const continuations = yield* Ref.make<ReadonlyMap<string, Continuation>>(new Map());
      const reset = (host?: Host) =>
        Effect.gen(function* () {
          recentPages.clear();
          for (const [key, wait] of waits) if (wait.failure.host === host) waits.delete(key);
          yield* Ref.set(continuations, new Map());
          yield* Ref.update(
            held,
            (all) => new Map([...all].map(([key, entry]) => [key, { ...entry, pages: 1 }])),
          );
          yield* SubscriptionRef.update(
            lists,
            (all) => new Map([...all.keys()].map((key) => [key, null])),
          );
          yield* lookNow;
        });

      yield* lane.accessChanges.pipe(
        Stream.runForEach(({ host }) => reset(host)),
        Effect.forkIn(layerScope),
      );
      yield* repositories.state.changes.pipe(
        Stream.runForEach(() => lookNow),
        Effect.forkIn(layerScope),
      );

      const show = (scope: ListScope) =>
        Effect.gen(function* () {
          const key = listKey(scope);
          // Refused before it is held: a repository that isn't Code's.
          if (
            scope.repositoryId !== undefined &&
            !(yield* repositories.state.get).some((each) => each.id === scope.repositoryId)
          )
            return yield* new RepositoryNotFound();
          yield* Effect.acquireRelease(
            Effect.all([
              Ref.update(held, (all) => {
                const was = all.get(key);
                return new Map(all).set(key, {
                  scope,
                  count: (was?.count ?? 0) + 1,
                  pages: was?.pages ?? recentPages.get(key) ?? 1,
                });
              }),
              SubscriptionRef.update(lists, (all) =>
                all.has(key) ? all : new Map(all).set(key, null),
              ),
            ]),
            () =>
              Effect.gen(function* () {
                const left = yield* Ref.modify(held, (all) => {
                  const next = new Map(all);
                  const was = all.get(key);
                  const count = (was?.count ?? 1) - 1;
                  if (count > 0 && was !== undefined) next.set(key, { ...was, count });
                  else {
                    next.delete(key);
                    recentPages.delete(key);
                    recentPages.set(key, was?.pages ?? 1);
                    if (recentPages.size > RECENT_LISTS)
                      recentPages.delete(recentPages.keys().next().value as string);
                  }
                  return [count, next] as const;
                });
                if (left > 0) return;
                shownFrom.delete(key);
                yield* SubscriptionRef.update(lists, (all) => {
                  const next = new Map(all);
                  next.delete(key);
                  return next;
                });
              }),
          );
          // Newly shown: read at once, by itself too, as a look under way began without it.
          for (const read of [checkNow, readList(key, "paced")])
            yield* read.pipe(Effect.ignore, Effect.forkIn(layerScope));
        });

      return PrLists.of({
        show,
        shown: (scope) =>
          SubscriptionRef.changes(lists).pipe(
            Stream.map((all) => liveList(all.get(listKey(scope)))),
            Stream.changes,
            Stream.map((list) => list && { hosts: cappedAll(list.hosts) }),
          ),
        more: (scope) =>
          Effect.gen(function* () {
            const key = listKey(scope);
            const list = liveList((yield* SubscriptionRef.get(lists)).get(key));
            // Only a list shown, and only where a host has more.
            if (!cappedAll(list?.hosts ?? []).some((each) => each.list?.more === true)) return;
            yield* Ref.update(held, (all) => {
              const was = all.get(key);
              return was === undefined
                ? all
                : new Map(all).set(key, { ...was, pages: was.pages + 1 });
            });
            yield* readList(key, "paced");
          }),
        // Then as held: a page Load more read meanwhile goes on from what this read.
        refresh: (scope) =>
          Effect.andThen(readList(listKey(scope), "now"), readList(listKey(scope), "paced")),
        read: (scope, cursors) =>
          Effect.gen(function* () {
            const parts = yield* partsOf(scope, cursors);
            return yield* Effect.forEach(
              parts,
              (part) =>
                readPart(part, "paced").pipe(
                  Effect.map(
                    ({ read, readAt }): HostPage => ({
                      host: part.host,
                      read,
                      readAt,
                      failure: null,
                    }),
                  ),
                  Effect.catch(({ failure, at }) =>
                    Effect.succeed<HostPage>({
                      host: part.host,
                      read: null,
                      readAt: null,
                      failure: failureAt(failure, at),
                    }),
                  ),
                ),
              { concurrency: Math.max(parts.length, 1) },
            );
          }),
        keep: (continuation) =>
          Effect.gen(function* () {
            const handle = randomUUID();
            yield* Ref.update(continuations, (all) => {
              const next = new Map(all).set(handle, continuation);
              while (next.size > CONTINUATIONS) next.delete(next.keys().next().value as string);
              return next;
            });
            return handle;
          }),
        take: (handle) => Effect.map(Ref.get(continuations), (all) => all.get(handle)),
        options: (kind, query, scope) =>
          Effect.gen(function* () {
            const parts = yield* partsOf(
              {
                state: "open",
                involvement: "all",
                query: "",
                filters: {},
                ...(scope.host === undefined ? {} : { host: scope.host }),
                ...(scope.repositoryId === undefined ? {} : { repositoryId: scope.repositoryId }),
              },
              null,
            );
            const repos = parts.flatMap((part) => (part.host === "github.com" ? part.repos : []));
            const connection = signInOf(yield* connections.state.get, "github.com");
            const needle = query.toLowerCase();
            const read = yield* Effect.forEach(
              repos,
              (repo) => {
                const ref = { repo: { ...repo, host: "github.com" as const }, number: 1 };
                const work: Effect.Effect<FilterOptions, HostFailure> =
                  kind === "authors"
                    ? Effect.map(
                        hosts.mentions(ref, query.length === 0 ? null : query),
                        (found) => ({
                          authors: found.map(({ login, name }) => ({ login, name })),
                          labels: [],
                          failure: null,
                        }),
                      )
                    : Effect.map(hosts.labelCandidates(ref, new Set()), ({ candidates }) => ({
                        authors: [],
                        labels: candidates.map(({ name, color, description }) => ({
                          name,
                          color,
                          description,
                        })),
                        failure: null,
                      }));
                // Label candidates are repository-wide and filtered locally: omit `query` from their cache key.
                const cacheKey =
                  kind === "labels"
                    ? JSON.stringify([connection, kind, repoKey(repo)])
                    : JSON.stringify([connection, kind, query, repoKey(repo)]);
                return lane
                  .kept("options", cacheKey, "github.com", work, "paced", () => STATS_GAP)
                  .pipe(
                    Effect.map(({ value }) =>
                      kind === "labels" && needle.length > 0
                        ? {
                            ...value,
                            labels: value.labels.filter((label) =>
                              label.name.toLowerCase().includes(needle),
                            ),
                          }
                        : value,
                    ),
                    Effect.catch((failure) =>
                      Effect.map(
                        now,
                        (at): FilterOptions => ({
                          authors: [],
                          labels: [],
                          failure: failureAt(failure, at),
                        }),
                      ),
                    ),
                  );
              },
              { concurrency: REPOSITORIES_AT_ONCE },
            );
            const authors = new Map(
              read
                .flatMap((each) => each.authors)
                .map((author) => [author.login.toLowerCase(), author]),
            );
            const labels = new Map(
              read.flatMap((each) => each.labels).map((label) => [label.name.toLowerCase(), label]),
            );
            return {
              authors: rankOptions([...authors.values()], (author) => author.login, query),
              labels: rankOptions([...labels.values()], (label) => label.name, query),
              failure: read.find((each) => each.failure !== null)?.failure ?? null,
            };
          }),
        stats: (refs) =>
          Effect.gen(function* () {
            const ours = reposOf(yield* repositories.state.get);
            const seen = new Set<string>();
            const github: PrRef[] = [];
            for (const ref of refs) {
              if (
                ref.repo.host !== "github.com" ||
                ours.get("github.com")?.has(repoKey(ref.repo)) !== true
              )
                continue;
              const key = prKey(ref);
              if (seen.has(key)) continue;
              seen.add(key);
              github.push(ref);
            }
            if (github.length === 0) return { stats: [], failure: null };
            const connection = signInOf(yield* connections.state.get, "github.com");
            const epoch = epochs.get("github.com") ?? 0;
            const batches: PrRef[][] = [];
            for (let from = 0; from < github.length; from += STATS_PER_REQUEST)
              batches.push(github.slice(from, from + STATS_PER_REQUEST));
            const read = yield* Effect.forEach(
              batches,
              (batch) =>
                lane
                  .kept(
                    "stats",
                    JSON.stringify([connection, epoch, batch.map(prKey)]),
                    "github.com",
                    hosts.prStats(batch),
                    "paced",
                    () => STATS_GAP,
                  )
                  .pipe(
                    Effect.map(({ value }) => ({ stats: value, failure: null })),
                    Effect.catch((failure) =>
                      Effect.map(now, (when) => ({
                        stats: [],
                        failure: failureAt(failure, when),
                      })),
                    ),
                  ),
              { concurrency: 4 },
            );
            return {
              stats: read.flatMap((each) => each.stats),
              failure: read.find((each) => each.failure !== null)?.failure ?? null,
            };
          }),
      });
    }),
  );
}
