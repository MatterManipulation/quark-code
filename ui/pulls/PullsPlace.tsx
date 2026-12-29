// Adapted from T3 Code (MIT, © T3 Tools Inc.):
// apps/web/src/components/pullRequest/{PullRequestsPage,PullRequestsColumn,PullRequestListGroups,PullRequestListEmptyState,PullRequestsUnavailableState,PullRequestGhosts}.tsx
// and usePullRequestListView.ts.
//
// The Pull requests page: T3's column (the search, Sort, Filters, Host and
// Refresh; the groups Authored and Review requested; the rows; Load more)
// and a strip of the pull requests opened with the one shown whole, as a
// thread's PR tab shows its own. On a desktop one opened fills the window,
// the strip starting with All pull requests, which is the list as it was
// left; or, by the person's choice, kept for the next, it lies beside the list. Everything it draws comes from
// Code's one pull request lane (`listService.list`, read every 30 s while
// shown); nothing reads per window. Its filters, sort, words and opened pull
// requests are its place, as Matter keeps it.
import {
  type PlaceProps,
  useCall,
  useComputer,
  useLive,
  useNavigate,
  useRead,
} from "@matter/sdk/window";
import {
  Button,
  ListState,
  SearchField,
  Tooltip,
  useCompact,
  useSidebar,
  useWindowKeys,
  WindowDock,
} from "@matter/ui";
import {
  type ReactNode,
  type RefObject,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { type Host, hostName } from "../../src/domain/hosts/repo.ts";
import type { ListEntry } from "../../src/domain/prs/list.ts";
import { type PrRef, prKey, prPage } from "../../src/domain/prs/model.ts";
import { listKey, listService, type PrList } from "../../src/prs/list-service.ts";
import { prOfUrl } from "../../src/prs/name.ts";
import { prService } from "../../src/prs/service.ts";
import { connectionsService, repositoriesService } from "../../src/repositories/service.ts";
import { hostOf } from "../../src/stored/repositories.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { ClientContext } from "../client.ts";
import { Frame, Framed, Waits } from "../Frame.tsx";
import {
  answerOf,
  followRevision,
  listReads,
  readKey,
  useKeptValue,
  usePrReadCache,
} from "../kept-reads.ts";
import { BitbucketScopeRecovery, isBitbucketScopeFailure } from "../pr/BitbucketScopeRecovery.tsx";
import { Glyph } from "../pr/glyphs.tsx";
import { PrDetail } from "../pr/PrDetail.tsx";
import { usePrShown } from "../pr/reading.ts";
import type { views } from "../views.ts";
import { CompactMenu, FiltersMenu, HostMenu, INVOLVEMENTS, SortMenu, STATES } from "./Filters.tsx";
import { commentDrafts, keepList, keepScroll, keptList, takeScroll } from "./kept.ts";
import {
  closing,
  codeAt,
  emptyKindOf,
  facetsOf,
  hostsOf,
  notConnected,
  opening,
  type PhoneGroups,
  phoneGroupsOf,
  placeOf,
  quoted,
  type Sizes,
  scopeOf,
  shownGroups,
  sizedSort,
  spansHosts,
  versionOf,
} from "./logic.ts";
import type { PullsParams } from "./place.ts";
import { PhoneRow, Row } from "./Row.tsx";
import "../pr/pr.css";
import "./pulls.css";

/** T3's `SEARCH_DEBOUNCE_MS`: words go to the host this long after the last. */
const SEARCH_WAIT_MS = 250;
/** T3's list ghost: seven rows, each its own key. */
const GHOST_ROWS = 7;
const GHOST_IDS = Array.from({ length: GHOST_ROWS }, (_, at) => `ghost-${at}`);
/** T3's diff stats read near the screen: rows within this of it. */
const NEAR_PX = 480;
/** T3's panel starts at half the window; Code's page starts it here. */
const BESIDE_WIDTH = 640;
/** Matches SidebarLayout's narrow end-panel threshold (360 list + 320 panel):
 * below this a desktop pane draws the pull request whole with All pull requests. */
const BESIDE_MIN_PANE = 680;
/** Where the person's choice of a pull request beside the list, over the
 * window's whole, is kept: "true" beside, else whole. */
const BESIDE_KEPT = "code:pulls:beside";

/** The window's storage, where a page has one: a choice not kept is only
 * this page's. */
const storage = (): Storage | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

/** Whether an opened pull request lies beside the list, as the person last chose. */
function useBesideKept() {
  const [beside, setBeside] = useState(() => storage()?.getItem(BESIDE_KEPT) === "true");
  const keep = useCallback((next: boolean) => {
    try {
      storage()?.setItem(BESIDE_KEPT, String(next));
    } catch {
      // Storage full or refused: the choice holds for this page alone.
    }
    setBeside(next);
  }, []);
  return [beside, keep] as const;
}

type Change = (patch: Partial<PullsParams>) => void;

/** T3's list ghost, with its caption. */
function Ghost({ caption, rows = GHOST_ROWS }: { caption?: string; rows?: number }) {
  return (
    <div
      className="code-pulls-ghost"
      role="status"
      aria-busy="true"
      aria-label={caption ?? "Loading pull requests"}
    >
      {caption !== undefined && <p className="code-pulls-ghost-caption">{caption}</p>}
      {GHOST_IDS.slice(0, rows).map((id, at) => (
        <span key={id} className="code-pulls-ghost-row">
          <span className="code-pr-ghost-dot" />
          <span className="code-pulls-ghost-lines">
            <span className="code-pr-ghost-bar" style={{ width: `${70 - ((at * 13) % 35)}%` }} />
            <span className="code-pr-ghost-bar code-pulls-ghost-short" />
          </span>
        </span>
      ))}
    </div>
  );
}

/** T3's empty and unavailable states: a mark, a title, a line, and what acts. */
function Empty({
  title,
  line,
  children,
  tone,
}: {
  title: string;
  line?: ReactNode;
  children?: ReactNode;
  tone?: "danger";
}) {
  return (
    <div className="code-pulls-empty" role={tone === "danger" ? "alert" : "status"}>
      <span className="code-pulls-empty-mark" aria-hidden="true">
        <Glyph name="pullRequest" />
      </span>
      <p className="code-pulls-empty-title">{title}</p>
      {line !== undefined && <p className="code-pulls-empty-line">{line}</p>}
      {children !== undefined && <div className="code-pulls-empty-acts">{children}</div>}
    </div>
  );
}

/** How long a row whose lines weren't read waits to be asked again. */
const STATS_RETRY_MS = 30_000;
const MAX_SIZES = 500;
const MAX_TITLES = 500;

interface IntentStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly get: () => PrRef | null;
  readonly set: (next: PrRef | null) => void;
}

function makeIntentStore(): IntentStore {
  let current: PrRef | null = null;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: () => current,
    set: (next) => {
      if (current === next) return;
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

/** A row's detail read ahead while the pointer rests on it, isolated from
 * `Column` so hovering rows never re-renders the list or menus. */
function AheadHost({ store }: { store: IntentStore }) {
  const intent = useSyncExternalStore(store.subscribe, store.get);
  if (intent === null) return null;
  return <Ahead pr={intent} />;
}

/** A row's detail read ahead while the pointer rests on it. */
function Ahead({ pr }: { pr: PrRef }) {
  usePrShown({ pr }, pr);
  return null;
}

/** GitHub's diff stats of the rows: T3's batched read, every row for the
 * sorts that need sizes and the rows near the screen otherwise. */
const useSizes = (rows: readonly ListEntry[], eager: boolean, near: ReadonlySet<string>) => {
  const stats = useCall(listService.stats);
  // Keep each PR's requested version and size together so eviction never drops a
  // size while leaving its version marked asked.
  const [entries, setEntries] = useState<
    ReadonlyMap<
      string,
      {
        readonly version: string;
        readonly stat?: { readonly additions: number; readonly deletions: number };
      }
    >
  >(new Map());
  const inFlight = useRef(new Map<string, string>());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const activeTimers = timers.current;
    return () => {
      mounted.current = false;
      for (const id of activeTimers) clearTimeout(id);
      activeTimers.clear();
    };
  }, []);
  const [retry, setRetry] = useState(0);
  const wanted = rows.filter((entry) => {
    if (entry.ref.repo.host !== "github.com") return false;
    const key = prKey(entry.ref);
    if (!eager && !near.has(key)) return false;
    const version = versionOf(entry);
    if (inFlight.current.get(key) === version) return false;
    return entries.get(key)?.version !== version;
  });
  const wantedKey = wanted.map(versionOf).join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the rows wanted are named by `wantedKey`.
  useEffect(() => {
    if (wanted.length === 0) return;
    const requested = wanted.map((entry) => [prKey(entry.ref), versionOf(entry)] as const);
    for (const [key, version] of requested) inFlight.current.set(key, version);
    void stats.run({ refs: wanted.map((entry) => entry.ref) }).then((ran) => {
      if (!mounted.current) return;
      const byKey = new Map(
        ran.ok ? ran.value.stats.map((each) => [prKey(each.ref), each] as const) : [],
      );
      const missed: (readonly [string, string])[] = [];
      for (const [key, version] of requested) {
        if (byKey.has(key)) {
          if (inFlight.current.get(key) === version) inFlight.current.delete(key);
        } else {
          missed.push([key, version]);
        }
      }
      // A batch that failed is asked again in a while, on the lane's own backoff.
      if (missed.length > 0) {
        const timer = setTimeout(() => {
          timers.current.delete(timer);
          if (!mounted.current) return;
          for (const [key, version] of missed) {
            if (inFlight.current.get(key) === version) inFlight.current.delete(key);
          }
          setRetry((n) => n + 1);
        }, STATS_RETRY_MS);
        timers.current.add(timer);
      }
      if (!ran.ok || byKey.size === 0) return;
      const requestedVersion = new Map(requested);
      setEntries((was) => {
        const next = new Map(was);
        for (const [key, stat] of byKey) {
          const version = requestedVersion.get(key);
          if (version === undefined) continue;
          next.delete(key);
          next.set(key, { version, stat });
        }
        while (next.size > MAX_SIZES) {
          next.delete(next.keys().next().value as string);
        }
        return next;
      });
    });
  }, [wantedKey, retry, stats.run]);
  return useMemo<Sizes>(() => {
    const out = new Map<string, { readonly additions: number; readonly deletions: number }>();
    for (const [key, entry] of entries) {
      if (entry.stat !== undefined) out.set(key, entry.stat);
    }
    return out;
  }, [entries]);
};

/** Which rows are near the screen, as T3's IntersectionObserver keeps it. */
const useNear = () => {
  const [near, setNear] = useState<ReadonlySet<string>>(new Set());
  const observer = useRef<IntersectionObserver | null>(null);
  const keys = useRef(new WeakMap<Element, string>());
  const nodes = useRef(new Map<string, HTMLElement>());
  useEffect(() => {
    const obs = new IntersectionObserver(
      (entries) =>
        setNear((was) => {
          let next: Set<string> | null = null;
          for (const entry of entries) {
            const key = keys.current.get(entry.target);
            if (key === undefined) continue;
            const has = (next ?? was).has(key);
            if (entry.isIntersecting && !has) {
              next ??= new Set(was);
              next.add(key);
            } else if (!entry.isIntersecting && has) {
              next ??= new Set(was);
              next.delete(key);
            }
          }
          return next ?? was;
        }),
      { rootMargin: `${NEAR_PX}px` },
    );
    observer.current = obs;
    for (const node of nodes.current.values()) obs.observe(node);
    return () => {
      obs.disconnect();
      observer.current = null;
    };
  }, []);
  const observe = useCallback((key: string, node: HTMLElement | null) => {
    const previous = nodes.current.get(key);
    if (previous === node) return;
    if (previous !== undefined) {
      if (typeof observer.current?.unobserve === "function") observer.current.unobserve(previous);
      nodes.current.delete(key);
    }
    if (node !== null) {
      keys.current.set(node, key);
      nodes.current.set(key, node);
      observer.current?.observe(node);
    }
  }, []);
  return { near, observe };
};

/** The column's search: words go to the host 250 ms after the last; Enter
 * and a paste send them at once. */
function Search({
  query,
  change,
  autoFocus,
  busy,
  phone = false,
}: {
  query: string;
  change: Change;
  autoFocus?: boolean;
  busy: boolean;
  /** In a phone's dock: quiet, its words short. */
  phone?: boolean;
}) {
  const [typed, setTyped] = useState(query);
  const sent = useRef(query);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The place moved on (Clear search, another window): the box follows it.
  useEffect(() => {
    if (query !== sent.current) setTyped(query);
    sent.current = query;
  }, [query]);
  const send = useEffectEvent((words: string) => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (words === sent.current) return;
    sent.current = words;
    change({ query: words.length === 0 ? undefined : words });
  });
  useEffect(() => {
    if (typed === sent.current) return;
    const timer = setTimeout(() => {
      timerRef.current = null;
      send(typed);
    }, SEARCH_WAIT_MS);
    timerRef.current = timer;
    return () => {
      clearTimeout(timer);
      if (timerRef.current === timer) timerRef.current = null;
    };
  }, [typed]);
  return (
    <SearchField
      className="code-pulls-search"
      variant={phone ? "quiet" : undefined}
      label="Search pull requests"
      placeholder={phone ? "Search pull requests" : "Search pull requests, or label:bug"}
      value={typed}
      autoFocus={autoFocus}
      aria-busy={busy || typed !== sent.current || undefined}
      onValue={setTyped}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) send(typed);
      }}
      onPaste={(event) => {
        const pasted = event.clipboardData.getData("text");
        const field = event.currentTarget;
        const next =
          field.value.slice(0, field.selectionStart ?? field.value.length) +
          pasted +
          field.value.slice(field.selectionEnd ?? field.value.length);
        event.preventDefault();
        setTyped(next);
        send(next);
      }}
    />
  );
}

/** The column: its head, the groups of rows, and what it says around them. */
function Column({
  params,
  change,
  list,
  failure,
  pending,
  refresh,
  refreshing,
  more,
  loadingMore,
  connected,
  open,
  connect,
}: {
  params: PullsParams;
  change: Change;
  list: PrList | undefined;
  /** The read failed before it said anything (a repository Code no longer has). */
  failure: string | null;
  pending: boolean;
  refresh: () => void;
  refreshing: boolean;
  more: () => void;
  loadingMore: boolean;
  connected: ReadonlySet<Host>;
  open: (entry: ListEntry, keyboard: boolean) => void;
  connect: () => void;
}) {
  const compact = useCompact();
  const sort = params.sort ?? "ready";
  const query = params.query ?? "";
  const rows = useMemo(
    () =>
      list?.hosts.flatMap((each) => [
        ...(each.list?.authored ?? []),
        ...(each.list?.reviewRequested ?? []),
      ]) ?? [],
    [list],
  );
  const { near, observe } = useNear();
  const sizes = useSizes(rows, sizedSort(sort), near);
  const groups = useMemo(
    () => (list === undefined ? undefined : shownGroups(list, sort, query, sizes)),
    [list, sort, query, sizes],
  );
  const facets = useMemo(() => facetsOf(rows), [rows]);
  const spans = list !== undefined && spansHosts(list);
  // The hosts of Code's repositories, whichever one the list is narrowed to.
  const repositories = useLive(repositoriesService.repositories);
  const hosts = useMemo(() => hostsOf(repositories), [repositories]);
  const missing = list === undefined ? [] : notConnected(list.hosts, connected);
  const [intentStore] = useState(makeIntentStore);
  const onIntent = useCallback(
    (entry: ListEntry, resting: boolean) => intentStore.set(resting ? entry.ref : null),
    [intentStore],
  );
  const openEvent = useEffectEvent((entry: ListEntry, keyboard: boolean) => {
    if (compact) keepScroll(params, scroller.current?.scrollTop ?? 0);
    open(entry, keyboard);
  });
  const onOpen = useCallback(
    (entry: ListEntry, keyboard: boolean) => openEvent(entry, keyboard),
    [],
  );
  const [condensed, setCondensed] = useState(false);
  const [searching, setSearching] = useState(false);
  const marker = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  // Back from a pull request on a phone: the list where it was, once the
  // rows of the list it was taken from are drawn, not another's.
  const drawnAt = groups === undefined ? null : JSON.stringify(params);
  const restoreScroll = useEffectEvent(() => {
    if (!compact || scroller.current === null) return;
    const top = takeScroll(params);
    if (top > 0) scroller.current.scrollTop = top;
  });
  useLayoutEffect(() => {
    if (drawnAt !== null) restoreScroll();
  }, [drawnAt]);
  // The head condenses once the controls have scrolled away, as T3's does.
  // It sits above the list's scroller, as T3's top bar does: nothing passes under it.
  useEffect(() => {
    const node = marker.current;
    if (node === null || scroller.current === null) return;
    const observer = new IntersectionObserver(
      ([entry]) =>
        setCondensed(
          entry !== undefined &&
            !entry.isIntersecting &&
            entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0),
        ),
      { root: scroller.current },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const activeKey = params.active === undefined ? null : prOfUrl(params.active);
  const rowsShown = (groups?.authored.length ?? 0) + (groups?.reviewRequested.length ?? 0);
  const readHosts = list?.hosts.filter((each) => each.list !== null) ?? [];
  const failedHosts =
    list?.hosts.filter((each) => each.failure !== null && connected.has(each.host)) ?? [];
  const bitbucket = list?.hosts.find(({ host }) => host === "bitbucket.org");
  const bitbucketScopeRefused =
    isBitbucketScopeFailure("bitbucket.org", bitbucket?.failure) ||
    bitbucket?.list?.failures.some(({ failure }) =>
      isBitbucketScopeFailure("bitbucket.org", failure),
    ) === true;
  const retryableHosts = failedHosts.filter(
    ({ host, failure }) => !isBitbucketScopeFailure(host, failure),
  );
  const nothingRead = list !== undefined && readHosts.length === 0;
  // None of Code's repositories is on GitHub or Bitbucket: no list comes.
  const hostless = hosts.length === 0;
  const waiting =
    list === undefined ||
    (list.hosts.length === 0 && !hostless) ||
    (nothingRead && failedHosts.length === 0 && missing.length < list.hosts.length);
  const hasMore = list?.hosts.some((each) => each.list?.more === true) ?? false;
  const capped = list?.hosts.some((each) => each.list?.capped === true) ?? false;
  const repoFailures =
    list?.hosts.flatMap(
      ({ host, list }) =>
        list?.failures.filter(({ failure }) => !isBitbucketScopeFailure(host, failure)) ?? [],
    ) ?? [];
  const refreshButton = (size: "xs" | undefined) => (
    <Tooltip label="Refresh pull requests">
      <Button
        size={size}
        variant={size === "xs" ? "ghost" : undefined}
        icon={<ChromeIcon name="refresh" />}
        aria-label="Refresh pull requests"
        busy={refreshing}
        onClick={refresh}
      />
    </Tooltip>
  );
  const groupOf = (key: "authored" | "reviewRequested", entries: readonly ListEntry[]) => {
    const headed = (params.involvement ?? "all") === "all";
    if (entries.length === 0) return null;
    return (
      <section
        key={key}
        className="code-pulls-group"
        aria-label={headed ? undefined : "Pull requests"}
      >
        {headed && (
          <h2 className="code-pulls-group-head">
            <Glyph name={key === "authored" ? "penLine" : "eye"} />
            <span>{key === "authored" ? "Authored" : "Review requested"}</span>
            <span className="code-pulls-group-count">{entries.length}</span>
            <span className="code-pulls-group-rule" aria-hidden="true" />
          </h2>
        )}
        <ul
          className="code-pulls-rows"
          aria-label={key === "authored" ? "Authored" : "Review requested"}
        >
          {entries.map((entry) => {
            const entryKey = prKey(entry.ref);
            return (
              <li key={entryKey}>
                <Row
                  entry={entry}
                  entryKey={entryKey}
                  selected={activeKey !== null && prKey(activeKey) === entryKey}
                  spans={spans}
                  size={sizes.get(entryKey)}
                  onOpen={onOpen}
                  onIntent={onIntent}
                  onObserve={observe}
                />
              </li>
            );
          })}
        </ul>
      </section>
    );
  };
  // On a phone: what waits for you, yours, then what else the filters bring.
  const phoneGroupOf = (key: keyof PhoneGroups, title: string, entries: readonly ListEntry[]) =>
    entries.length === 0 ? null : (
      <section key={key} className="code-pulls-group" aria-label={title}>
        <h2 className="code-pulls-group-head">{title}</h2>
        <ul className="code-pulls-rows code-pulls-phone-rows" aria-label={title}>
          {entries.map((entry) => {
            const entryKey = prKey(entry.ref);
            return (
              <li key={entryKey}>
                <PhoneRow
                  entry={entry}
                  entryKey={entryKey}
                  asked={key !== "yours" && askedOf.has(entry)}
                  onOpen={onOpen}
                  onObserve={observe}
                />
              </li>
            );
          })}
        </ul>
      </section>
    );
  const phoneGroups = compact && groups !== undefined ? phoneGroupsOf(groups) : undefined;
  const askedOf = new Set(groups?.reviewRequested);
  const kind = emptyKindOf(params);
  const body = (() => {
    if (failure !== null)
      return (
        <Empty title="Could not load pull requests" line={failure} tone="danger">
          <Button size="sm" busy={refreshing} onClick={refresh}>
            Try again
          </Button>
        </Empty>
      );
    if (list !== undefined && list.hosts.length === 0 && hostless)
      return (
        <Empty
          title="No pull requests"
          line="Pull requests that involve you in Code's repositories appear here."
        />
      );
    if (list !== undefined && list.hosts.length > 0 && missing.length === list.hosts.length)
      return (
        <Empty
          title={`${missing.map(hostName).join(" and ")} isn't connected`}
          line="Connect it to see the pull requests that involve you."
        >
          <Button size="sm" onClick={connect}>
            Connect in Settings
          </Button>
        </Empty>
      );
    if (waiting && pending && query.length > 0)
      return <Ghost rows={5} caption={`Searching every host for “${quoted(query)}”`} />;
    if (waiting) return <Ghost caption="Loading pull requests…" />;
    if (rowsShown === 0 && bitbucketScopeRefused && retryableHosts.length === 0) return null;
    if (nothingRead)
      return (
        <Empty
          title="Could not load pull requests"
          line={retryableHosts
            .map((each) => `${hostName(each.host)}: ${each.failure?.reason ?? ""}`)
            .join(" ")}
          tone="danger"
        >
          <Button size="sm" busy={refreshing} onClick={refresh}>
            Try again
          </Button>
        </Empty>
      );
    if (rowsShown === 0)
      return kind === "search" ? (
        <Empty
          title={`Nothing matches “${quoted(query)}”`}
          line="The hosts were searched for it. Try fewer words, or search by number, author or branch."
        >
          <Button
            size="sm"
            icon={<Glyph name="search" />}
            onClick={() => change({ query: undefined })}
          >
            Clear search
          </Button>
          <Button size="sm" variant="ghost" busy={refreshing} onClick={refresh}>
            {refreshing ? "Checking…" : "Check again"}
          </Button>
        </Empty>
      ) : (
        <Empty
          title={kind === "filtered" ? "Nothing under these filters" : "No pull requests"}
          line={
            kind === "filtered"
              ? "Widen the state, involvement or repository filter to see more."
              : "Pull requests that involve you in Code's repositories appear here."
          }
        >
          {hasMore && (
            <Button size="sm" variant="ghost" busy={loadingMore} disabled={pending} onClick={more}>
              {loadingMore ? "Loading…" : "Load more pull requests"}
            </Button>
          )}
          <Button size="sm" variant="ghost" busy={refreshing} onClick={refresh}>
            {refreshing ? "Checking…" : "Check again"}
          </Button>
        </Empty>
      );
    return (
      <>
        {phoneGroups !== undefined ? (
          <>
            {phoneGroupOf("waiting", "Waiting for you", phoneGroups.waiting)}
            {phoneGroupOf("yours", "Yours", phoneGroups.yours)}
            {phoneGroupOf("asked", "Review requested", phoneGroups.asked)}
          </>
        ) : (
          groups !== undefined && (
            <>
              {groupOf("authored", groups.authored)}
              {groupOf("reviewRequested", groups.reviewRequested)}
            </>
          )
        )}
        <footer className="code-pulls-foot">
          {loadingMore || (refreshing && hasMore) ? (
            <ListState tone="loading">
              {loadingMore ? "Loading more" : "Updating pull requests"}
            </ListState>
          ) : hasMore ? (
            <Button size="sm" variant="ghost" disabled={pending} onClick={more}>
              Load more pull requests
            </Button>
          ) : capped ? (
            <p className="code-pr-muted">Narrow your search to find more pull requests.</p>
          ) : null}
        </footer>
      </>
    );
  })();
  return (
    <div className="code-pulls-column" data-phone={compact || undefined}>
      <AheadHost store={intentStore} />
      {compact && (
        // On a phone: the search and one button for the filters, the sort
        // and Refresh, at the thumb; no title, no row of buttons.
        <WindowDock label="Search pull requests">
          <Search query={query} change={change} busy={pending && query.length > 0} phone />
          <FiltersMenu
            params={params}
            change={change}
            hosts={hosts}
            authors={facets.authors}
            labels={facets.labels}
            phone={{ sort, refresh }}
          />
        </WindowDock>
      )}
      {!compact && (
        <header className="code-pulls-top">
          {condensed ? (
            <div className="code-pulls-crumbs">
              {!searching && <h1 className="code-pulls-title">Pull requests</h1>}
              {!searching && (
                <span aria-hidden="true" className="code-pr-muted">
                  ›
                </span>
              )}
              <CompactMenu
                label="Filter by state"
                options={STATES}
                value={params.state ?? "open"}
                pick={(value) => change({ state: value })}
              />
              <CompactMenu
                label="Filter by involvement"
                options={INVOLVEMENTS}
                value={params.involvement ?? "all"}
                pick={(value) => change({ involvement: value })}
              />
              <HostMenu host={params.host} hosts={hosts} change={change} compact />
              <span className="code-pulls-crumbs-end">
                {searching ? (
                  <Search query={query} change={change} autoFocus busy={pending} />
                ) : (
                  <Tooltip label="Search pull requests">
                    <Button
                      size="xs"
                      variant="ghost"
                      icon={<Glyph name="search" />}
                      aria-label="Search pull requests"
                      onClick={() => setSearching(true)}
                    />
                  </Tooltip>
                )}
                {refreshButton("xs")}
              </span>
            </div>
          ) : (
            <h1 className="code-pulls-title">Pull requests</h1>
          )}
        </header>
      )}
      <div ref={scroller} className="code-pulls-scroll">
        {!compact && (
          <div className="code-pulls-controls">
            <Search query={query} change={change} busy={pending && query.length > 0} />
            <SortMenu sort={sort} change={change} />
            <FiltersMenu
              params={params}
              change={change}
              hosts={hosts}
              authors={facets.authors}
              labels={facets.labels}
            />
            <HostMenu host={params.host} hosts={hosts} change={change} />
            {refreshButton(undefined)}
          </div>
        )}
        <div ref={marker} className="code-pulls-marker" aria-hidden="true" />
        {list !== undefined && missing.length > 0 && missing.length < list.hosts.length && (
          <div className="code-pulls-banner" role="status">
            <span>{missing.map(hostName).join(" and ")} isn't connected.</span>
            <Button size="xs" variant="ghost" onClick={connect}>
              Connect in Settings
            </Button>
          </div>
        )}
        {!nothingRead &&
          retryableHosts.map((each) => (
            <div key={each.host} className="code-pulls-banner" role="alert">
              <span>
                {hostName(each.host)}: {each.failure?.reason} Showing the pull requests last read.
              </span>
              <Button size="xs" variant="ghost" busy={refreshing} onClick={refresh}>
                Try again
              </Button>
            </div>
          ))}
        {bitbucketScopeRefused && (
          <div className="code-pulls-banner" role="alert">
            <BitbucketScopeRecovery compact />
          </div>
        )}
        {repoFailures.map((each) => (
          <div key={each.repo} className="code-pulls-banner" role="alert">
            <span>
              {each.repo} could not be read. {each.failure.reason}
            </span>
          </div>
        ))}
        <div className="code-pulls-body">{body}</div>
      </div>
    </div>
  );
}

/** Known scrollable containers inside `PrDetail`: avoids walking every node
 * of a large diff when reparenting `detailHost`. */
const DETAIL_SCROLLERS =
  ".code-pr-scroll, .code-pr-code-scroll, .code-pr-code-tree, .code-tree, .code-guide, .code-guide-empty";

interface SavedDetail {
  readonly scrolls: readonly (readonly [HTMLElement, number, number])[];
  readonly focus: HTMLElement | null;
}

const captureDetail = (host: HTMLDivElement): SavedDetail => ({
  focus: host.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null,
  scrolls: [...host.querySelectorAll<HTMLElement>(DETAIL_SCROLLERS)]
    .filter((el) => el.scrollTop !== 0 || el.scrollLeft !== 0)
    .map((el) => [el, el.scrollTop, el.scrollLeft] as const),
});

/** Places the one steady detail host div inside whichever layout slot is
 * shown, restoring scroll positions and focus if DOM reparenting drops them. */
function DetailSlot({
  host,
  saved,
}: {
  host: HTMLDivElement;
  saved: RefObject<SavedDetail | null>;
}) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const parent = slot.current;
    if (parent === null) return;
    const prior = saved.current ?? (host.isConnected ? captureDetail(host) : null);
    saved.current = null;
    if (host.parentElement !== parent) {
      parent.append(host);
      if (prior !== null) {
        for (const [el, top, left] of prior.scrolls) {
          el.scrollTop = top;
          el.scrollLeft = left;
        }
        if (prior.focus !== null && host.contains(prior.focus)) {
          prior.focus.focus({ preventScroll: true });
        }
      }
    }
    return () => {
      if (host.parentElement === parent) {
        saved.current = captureDetail(host);
      }
    };
  }, [host, saved]);
  return <div ref={slot} className="code-pulls-detail-slot" />;
}

/** Runs inside `Frame` so it sees `SidebarLayout`'s end-panel state: reveals
 * a collapsed right panel on explicit beside choices/opens, and moves keyboard
 * focus once the target pane is unhidden. */
function DesktopEffects({
  revealEnd,
  showBeside,
  active,
  openedCount,
  whole,
  stripRef,
  listBox,
  detailBox,
  openedFrom,
  focusDetail,
  focusBack,
  focusStrip,
}: {
  revealEnd: number;
  showBeside: boolean;
  active: string | undefined;
  openedCount: number;
  whole: boolean;
  stripRef: RefObject<HTMLDivElement | null>;
  listBox: RefObject<HTMLDivElement | null>;
  detailBox: RefObject<HTMLElement | null>;
  openedFrom: RefObject<string | null>;
  focusDetail: RefObject<boolean>;
  focusBack: RefObject<string | null>;
  focusStrip: RefObject<"toggle" | "active" | null>;
}) {
  const { endPanelCollapsed, showEndPanel } = useSidebar();
  const revealed = useRef(0);
  useLayoutEffect(() => {
    if (!showBeside || revealEnd === 0 || revealEnd === revealed.current) return;
    revealed.current = revealEnd;
    showEndPanel();
  }, [revealEnd, showBeside, showEndPanel]);
  useEffect(() => {
    if (showBeside && endPanelCollapsed) return;
    if (focusStrip.current !== null) {
      const kind = focusStrip.current;
      focusStrip.current = null;
      stripRef.current
        ?.querySelector<HTMLButtonElement>(
          kind === "toggle" ? ".code-pulls-maximise" : '[role="tab"][aria-selected="true"]',
        )
        ?.focus({ preventScroll: true });
      return;
    }
    if (active !== undefined) {
      if (focusDetail.current) {
        focusDetail.current = false;
        detailBox.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (focusBack.current !== null) {
      const target = focusBack.current;
      focusBack.current = null;
      const rowButton = (key: string | null) =>
        key === null
          ? null
          : ([
              ...(listBox.current?.querySelectorAll<HTMLButtonElement>(".code-pulls-row-button") ??
                []),
            ].find((each) => each.dataset.pr === key) ?? null);
      (rowButton(target) ?? rowButton(openedFrom.current) ?? listBox.current)?.focus({
        preventScroll: true,
      });
    }
  }, [
    active,
    openedCount,
    whole,
    showBeside,
    endPanelCollapsed,
    revealEnd,
    stripRef,
    listBox,
    detailBox,
    openedFrom,
    focusDetail,
    focusBack,
    focusStrip,
  ]);
  return null;
}

/** The strip of opened pull requests: All pull requests (when filling a desktop
 * window), each opened pull request with its Close button, and the layout
 * button while a pull request is active. */
function PullsStrip({
  stripRef,
  opened,
  active,
  activeRef,
  titles,
  showAllTab,
  showToggle,
  toggleLabel,
  maximised,
  toList,
  pickTab,
  closeTab,
  toggle,
}: {
  stripRef?: RefObject<HTMLDivElement | null>;
  opened: readonly string[];
  active: string | undefined;
  activeRef: PrRef | null;
  titles: ReadonlyMap<string, string>;
  showAllTab: boolean;
  showToggle: boolean;
  toggleLabel: string;
  maximised: boolean;
  toList: (keyboard: boolean) => void;
  pickTab: (url: string) => void;
  closeTab: (url: string, keyboard: boolean) => void;
  toggle: (keyboard: boolean) => void;
}) {
  return (
    <div
      ref={stripRef}
      className="code-pulls-strip"
      role="tablist"
      aria-label="Pull requests opened"
    >
      {showAllTab && (
        <span className="code-pulls-tab" data-active={activeRef === null || undefined}>
          <button
            type="button"
            role="tab"
            aria-selected={activeRef === null}
            className="code-pulls-tab-name"
            onClick={(event) => toList(event.detail === 0)}
          >
            All pull requests
          </button>
        </span>
      )}
      {opened.map((url) => {
        const each = prOfUrl(url);
        if (each === null) return null;
        const known = titles.get(prKey(each));
        const label = `#${each.number}${known === undefined ? "" : ` ${known}`}`;
        return (
          <span key={url} className="code-pulls-tab" data-active={url === active || undefined}>
            <button
              type="button"
              role="tab"
              aria-selected={url === active}
              className="code-pulls-tab-name code-truncate"
              title={label}
              onClick={() => pickTab(url)}
            >
              {label}
            </button>
            <Tooltip label={`Close #${each.number}`}>
              <button
                type="button"
                className="code-pulls-tab-close"
                aria-label={`Close #${each.number}`}
                onClick={(event) => closeTab(url, event.detail === 0)}
              >
                <Glyph name="close" />
              </button>
            </Tooltip>
          </span>
        );
      })}
      {showToggle && (
        <Tooltip label={toggleLabel}>
          <Button
            size="xs"
            variant="ghost"
            className="code-pulls-maximise"
            aria-label={toggleLabel}
            aria-pressed={maximised}
            icon={<Glyph name={maximised ? "minimise" : "maximise"} />}
            onClick={(event) => toggle(event.detail === 0)}
          />
        </Tooltip>
      )}
    </div>
  );
}

export function PullsPlace(props: PlaceProps<typeof views, "pulls">) {
  const navigate = useNavigate<typeof views>();
  return (
    <Framed
      at={{ place: "pulls" }}
      navigate={navigate}
      asks={[
        connectionsService.connections,
        ...(props.params.active === undefined ? [] : [prService.handedOff]),
      ]}
    >
      <PullsPage {...props} />
    </Framed>
  );
}

function PullsPage({ params, client }: PlaceProps<typeof views, "pulls">) {
  const navigate = useNavigate<typeof views>();
  const change: Change = (patch) => navigate("pulls", placeOf({ ...params, ...patch }));
  const replace = (next: PullsParams) => navigate("pulls", placeOf(next));
  const scope = scopeOf(params);
  const revision = followRevision(usePrReadCache());
  // Before the list's own read, which a draw that then waits lets go and begins again.
  const connections = useLive(connectionsService.connections);
  const repositories = useLive(repositoriesService.repositories);
  const read = useRead(listService.list, { ...scope, ...revision });
  const live = answerOf(read) ?? undefined;
  const failure = read.kind === "failed" ? read.problem.message : null;
  const refresh = useCall(listService.refresh);
  const more = useCall(listService.more);
  const list = useKeptValue(
    listReads,
    listKey(scope),
    readKey(listService.list.member, revision),
    live,
    undefined,
    true,
    listService.list.member,
  );
  const connected = new Set(connections.map((each) => hostOf(each)));
  const rows =
    list?.hosts.flatMap((each) => [
      ...(each.list?.authored ?? []),
      ...(each.list?.reviewRequested ?? []),
    ]) ?? [];
  // Each title the list has shown, so a tab keeps its own when filters hide its row.
  const titles = useRef(new Map<string, string>());
  for (const entry of rows) {
    const k = prKey(entry.ref);
    titles.current.delete(k);
    titles.current.set(k, entry.title);
  }
  while (titles.current.size > MAX_TITLES) {
    titles.current.delete(titles.current.keys().next().value as string);
  }
  const opened = params.opened ?? [];
  const active = params.active;
  const activeRef = active === undefined ? null : prOfUrl(active);
  const hasActive = activeRef !== null;
  const compact = useCompact();
  const computer = useComputer();
  // On a phone an opened pull request is a page of its own, and the list
  // comes back as it was left: opened with no place of its own, it takes the
  // one kept; a place that has one open (kept from before, or from a wider
  // window) opens it there.
  const arrived = useRef(Object.keys(params).length === 0 ? keptList() : undefined);
  const settle = useEffectEvent((place: PullsParams, phone: boolean) => {
    // Only once the page knows it is a phone, and only as the list arrives:
    // a list cleared to its defaults later stays so.
    if (!phone) return;
    const back = arrived.current;
    arrived.current = undefined;
    if (back !== undefined && Object.keys(place).length === 0 && Object.keys(back).length > 0)
      return void navigate("pulls", back);
    keepList(place);
    // An address that is no pull request stays in the list: nothing to open.
    if (place.active !== undefined && prOfUrl(place.active) !== null)
      navigate("pull", {
        page: place.active,
        ...(place.tab === undefined ? {} : { tab: place.tab }),
        ...(place.commit === undefined ? {} : { commit: place.commit }),
      });
  });
  useLayoutEffect(() => settle(params, compact), [params, compact]);
  const [besideKept, keepBeside] = useBesideKept();
  // Unsent general comment drafts stay local to this window and computer
  // (`kept.ts`), the phone's page and this one alike.
  const [revealEnd, setRevealEnd] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const [narrowPane, setNarrowPane] = useState(false);
  // Measure the outer SidebarLayout pane (not the stage inside main, which
  // shrinks when beside opens) so narrow desktop panes fall back to full-window
  // with All pull requests and return to beside when widened again.
  useLayoutEffect(() => {
    if (compact) return;
    const el = stageRef.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    const pane = el.closest(".matter-sidebar-layout") ?? el;
    const measure = (width: number) => {
      if (width > 0) setNarrowPane(width < BESIDE_MIN_PANE);
    };
    measure(pane.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      measure(entries[0]?.contentRect.width ?? pane.getBoundingClientRect().width);
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, [compact]);
  // A desktop fills the window unless a pull request is active, the person
  // chose beside, and the pane has room. A phone opens one as a page of its own.
  const whole = !compact && (!hasActive || !besideKept || params.maximised === true || narrowPane);
  const showBeside = !compact && !whole;
  const showStrip = whole ? opened.length > 0 : hasActive;
  // `maximised` is only while Guide shows over a beside choice.
  const unmax = { maximised: undefined };
  // One steady DOM host for desktop PrDetail, portalled once inside Frame and
  // moved between the full-window slot and Frame's review panel so nothing in
  // PrDetail unmounts when the layout changes or the pane crosses 680 px.
  const [detailHost] = useState(() => {
    const el = document.createElement("div");
    el.className = "code-pulls-detail-host";
    return el;
  });
  const savedDetail = useRef<SavedDetail | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const listBox = useRef<HTMLDivElement>(null);
  const detailBox = useRef<HTMLElement>(null);
  const openedFrom = useRef<string | null>(null);
  const focusDetail = useRef(false);
  const focusBack = useRef<string | null>(null);
  const focusStrip = useRef<"toggle" | "active" | null>(null);
  const toList = (keyboard: boolean) => {
    if (keyboard && activeRef !== null) focusBack.current = prKey(activeRef);
    change({ active: undefined, tab: undefined, commit: undefined, ...unmax });
  };
  useWindowKeys((event) => {
    if (
      !whole ||
      activeRef === null ||
      event.key !== "Escape" ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    )
      return;
    event.preventDefault();
    toList(true);
  });
  const toggle = (keyboard: boolean) => {
    if (keyboard) focusStrip.current = "toggle";
    if (whole) setRevealEnd((n) => n + 1);
    keepBeside(whole);
    if (params.maximised === true) change({ maximised: undefined });
  };
  const closeTab = (url: string, keyboard: boolean) => {
    const next = closing(params, url);
    if (keyboard) {
      if (next.active !== undefined && url === active) {
        focusDetail.current = true;
      } else if (next.active === undefined && (activeRef !== null || next.opened === undefined)) {
        const closed = prOfUrl(url);
        focusBack.current =
          activeRef !== null
            ? prKey(activeRef)
            : closed !== null
              ? prKey(closed)
              : openedFrom.current;
      } else if (url !== active && next.opened !== undefined) {
        focusStrip.current = "active";
      }
    }
    replace(url === active ? { ...next, ...unmax } : next);
  };
  const activeKey = activeRef === null ? null : prKey(activeRef);
  const draftKey = activeKey === null ? null : `${computer?.on ?? ""}\0${activeKey}`;
  const activeRow =
    activeKey === null ? undefined : rows.find((entry) => prKey(entry.ref) === activeKey);
  const repository =
    activeRef === null
      ? ""
      : (repositories.find((each) => each.title.toLowerCase() === activeRef.repo.name.toLowerCase())
          ?.title ?? activeRef.repo.name);
  const toggleLabel = whole ? "Show beside the list" : "Fill the window";
  const strip = (
    <PullsStrip
      stripRef={stripRef}
      opened={opened}
      active={active}
      activeRef={activeRef}
      titles={titles.current}
      showAllTab={whole}
      showToggle={hasActive && !narrowPane}
      toggleLabel={toggleLabel}
      maximised={whole}
      toList={toList}
      pickTab={(url) => {
        if (!compact && besideKept && !narrowPane) setRevealEnd((n) => n + 1);
        change({ active: url, tab: undefined, commit: undefined, ...unmax });
      }}
      closeTab={closeTab}
      toggle={toggle}
    />
  );
  const detail =
    activeRef !== null && active !== undefined && draftKey !== null ? (
      <PrDetail
        key={active}
        page={{
          pr: activeRef,
          tab: params.tab,
          // Maximise turns on while Guide shows; leaving Guide on a desktop restores beside.
          setTab: (tab) =>
            change({
              tab: tab === "summary" ? undefined : tab,
              ...(tab === "guide" ? { maximised: true } : unmax),
            }),
          commit: params.commit,
          setCommit: (commit) => change({ commit }),
          openCode: (commit) => change({ ...codeAt(commit), ...unmax }),
          openThread: (id) => navigate("thread", { id }),
          whole,
          commentDraft: {
            initial: commentDrafts.get(draftKey) ?? "",
            keep: (body) => {
              if (body.length === 0) commentDrafts.delete(draftKey);
              else commentDrafts.set(draftKey, body);
            },
          },
        }}
        kept={{
          ref: activeRef,
          branch: activeRow?.headBranch ?? "",
          mergedAt: null,
          ...(activeRow === undefined
            ? {}
            : {
                summary: {
                  title: activeRow.title,
                  base: activeRow.baseBranch,
                  head: activeRow.headBranch,
                },
              }),
        }}
        repository={repository}
      />
    ) : null;
  const column = (
    <Column
      params={params}
      change={change}
      list={list}
      failure={failure}
      pending={live === undefined}
      refresh={() => void refresh.run(scope)}
      refreshing={refresh.busy}
      more={() => void more.run(scope)}
      loadingMore={more.busy}
      connected={connected}
      open={(entry, keyboard) => {
        const key = prKey(entry.ref);
        const url = prPage(entry.ref);
        if (compact) return navigate("pull", { page: url });
        openedFrom.current = key;
        if (!compact && besideKept && !narrowPane) setRevealEnd((n) => n + 1);
        if (keyboard) {
          if (active === url && !showBeside) detailBox.current?.focus({ preventScroll: true });
          else focusDetail.current = true;
        }
        replace({ ...opening(params, url), ...unmax });
      }}
      connect={() => navigate("repositories", { connections: true })}
    />
  );
  const desktopBeside = !showBeside ? undefined : (
    <section ref={detailBox} className="code-pulls-beside" aria-label="Pull request" tabIndex={-1}>
      {strip}
      <DetailSlot host={detailHost} saved={savedDetail} />
    </section>
  );
  // On a desktop, the list stays in one steady stage and PrDetail renders once
  // through a portal inside Frame into detailHost, moved between full-window
  // and Frame's resizable review panel so nothing in either unmounts (and
  // switching computer remounts both with SidebarLayout's installation key).
  // On a phone, the list alone: a pull request opens as a page of its own.
  return (
    <ClientContext value={client}>
      {!compact ? (
        <Frame
          at={{ place: "pulls" }}
          navigate={navigate}
          stage
          {...(desktopBeside === undefined
            ? {}
            : { review: desktopBeside, reviewLabel: "Pull request", reviewWidth: BESIDE_WIDTH })}
        >
          <DesktopEffects
            revealEnd={revealEnd}
            showBeside={showBeside}
            active={active}
            openedCount={opened.length}
            whole={whole}
            stripRef={stripRef}
            listBox={listBox}
            detailBox={detailBox}
            openedFrom={openedFrom}
            focusDetail={focusDetail}
            focusBack={focusBack}
            focusStrip={focusStrip}
          />
          <div ref={stageRef} className="code-pulls-stage">
            {whole && showStrip && strip}
            <div
              ref={listBox}
              className="code-pulls-stage-list"
              tabIndex={-1}
              inert={whole && hasActive ? true : undefined}
            >
              {column}
            </div>
            {whole && (
              <section
                ref={detailBox}
                className="code-pulls-stage-detail"
                aria-label="Pull request"
                tabIndex={-1}
                hidden={!hasActive}
              >
                <DetailSlot host={detailHost} saved={savedDetail} />
              </section>
            )}
          </div>
          {createPortal(<Suspense fallback={<Waits />}>{detail}</Suspense>, detailHost)}
        </Frame>
      ) : (
        <Frame at={{ place: "pulls" }} navigate={navigate} stage>
          {column}
        </Frame>
      )}
    </ClientContext>
  );
}
