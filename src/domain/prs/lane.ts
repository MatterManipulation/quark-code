// The one lane every pull request read goes through, on T3 Code's paces
// (`PullRequestService`'s cache times). A read is held by whatever shows it
// and repeated at its pace while held; every window and agent shares one read
// of each key, and a read in flight is joined, never sent twice.
//
// - Background status, for the thread list and Watch: one summary read a
//   minute across every held pull request, the one asked longest ago first.
//   One light request a host after it asks of the others (`PrLight`), on
//   GitHub of them all, on Bitbucket of one repository's, in turns: that is a
//   badge until a status is read, and picks one pull request that changed since
//   its last read to be read at once, too, and every one that merged or closed.
//   Each change buys one read, as does Watch turning on, and
//   ended checks Watch waits on one more a minute later. Bitbucket's doesn't
//   say that checks ended: a pull request's turn does.
// - A pull request a window shows: its summary every minute, and its checks
//   every 15 s (`CHECKS_GAP`), on a pace of their own.
// - Asked for: an agent's read inside its pace answers the held read; the
//   person's Refresh, and a write's own checks, read now.
//
// A failed read waits out T3's backoff, 30 s doubling to 15 min, reads that
// fail together counting once: a limit, an outage or a refused sign-in holds
// the whole host's background reads, a pull request the host can't find or
// refuses holds only itself. The person's own
// reads still go out. Requests run as `hosts/policy.ts` lets them: up to 8 at
// once to GitHub and 4 to Bitbucket.
//
// Matter owns the paces; Watch receives completed reads through `tell`, which
// the lane gives Matter only while some thread watches.

import { Poller } from "@matter/sdk/backend";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { BADGES_PER_REPOSITORY } from "../hosts/bitbucket-list.ts";
import { type HostFailure, HostRefused, PrReadExpired, RateLimited } from "../hosts/failures.ts";
import { BADGES_PER_REQUEST } from "../hosts/github-list.ts";
import { Hosts } from "../hosts/hosts.ts";
import { fallbackCooldownMs, Interactive, OnPace, Shares } from "../hosts/policy.ts";
import { type Host, repoSlug } from "../hosts/repo.ts";

import type { PrActivity, PrBreakdown, PrDetail } from "./detail.ts";
import { sameHead } from "./diff.ts";
import type { Check, PrBadge, PrLight, PrRef, PrStatus } from "./model.ts";
import { isGitHub, prKey } from "./model.ts";
import { emptyPrReadCache, type PrReadCache, revisionOf } from "./read-cache.ts";
import { CHECK_STABLE_MS, type Ended, endedSince } from "./watch.ts";

/** A summary's pace, T3's `DETAIL_CACHE_TTL`; and the background's, one
 * summary read a minute across every pull request. */
export const READ_GAP = Duration.minutes(1);
/** A merged pull request's held reads, T3's `MERGED_DETAIL_CACHE_TTL`. */
export const MERGED_GAP = Duration.minutes(10);
/** A shown pull request's checks, T3's `CHECKS_CACHE_TTL`. */
export const CHECKS_GAP = Duration.seconds(15);
/** How long after a head is first seen its checks may still be starting. */
const NEW_HEAD_MS = 5 * 60_000;
/** A Bitbucket detail's own pace, for when no status read comes before it. */
const AFTER_STATUS_GAP = Duration.sum(READ_GAP, Duration.times(CHECKS_GAP, 2));
/** How long a read in its turn goes on asking before it answers "not yet". */
const IN_TURN_MS = 7 * 60_000;
/** The least wait for a host still saying the head a push replaced. It is as
 * long as the push is old, so each wait doubles the last, up to a minute. */
const BEHIND_MS = 2_000;
/** The least wait between two asks of a read in its turn. */
const TURN_MS = 1_000;
/** A one-shot consumer cannot evict another PR's active cooldown. */
const RECENT_READS = 64;
/** Other reads kept for their pace (a detail, an activity, a lookup, diffs, lists). */
const KEPT_READS = 256;
/** Memory budget for unshown cached reads in `partSlots`. */
const KEPT_MAX_BYTES = 64 * 1024 * 1024;
/** Pull requests read side by side: shown ones on their pace, and those that merged or closed. */
const SHOWN_AT_ONCE = 4;
const ALL_HOSTS: readonly Host[] = ["github.com", "bitbucket.org"];

/** Cheap structural byte estimate for LRU cache budgeting (avoids JSON.stringify). */
const estimateBytes = (value: unknown, depth = 0): number => {
  if (value === null || value === undefined) return 8;
  const kind = typeof value;
  if (kind === "string") return (value as string).length * 2 + 32;
  if (kind === "number" || kind === "boolean") return 8;
  if (depth >= 12) return 64;
  if (Array.isArray(value)) {
    let total = 32;
    for (let i = 0; i < value.length; i += 1) total += estimateBytes(value[i], depth + 1);
    return total;
  }
  if (kind === "object") {
    let total = 48;
    for (const [k, v] of Object.entries(value as Record<string, unknown>))
      total += k.length * 2 + estimateBytes(v, depth + 1);
    return total;
  }
  return 16;
};

export { PrRefreshWait } from "./failures.ts";

import { PrRefreshWait } from "./failures.ts";

/** A pull request as the lane last read it. */
export interface PrRead {
  readonly ref: PrRef;
  /** What the last read that worked found; none before one has. */
  readonly status: Option.Option<PrStatus>;
  /** When `status` was read, in epoch milliseconds. */
  readonly readAt: number | null;
  /** When its checks were read on their own, after `readAt`. */
  readonly checksAt?: number;
  /** What the last light read said, dropped once a status is read, and when one last asked. */
  readonly badge?: PrBadge;
  readonly badgeAt?: number;
  /** The last light read's mark, and the one the last status read began under. */
  readonly mark?: string | undefined;
  readonly readMark?: string | undefined;
  /** Its head's ended checks as Watch hears them, and how many sets of them
   * reads have found: past `CONFIRMS_A_HEAD`, or once confirmed, none is waited for. */
  readonly confirm?:
    | { readonly head: string; readonly ended: Ended | null; readonly sets: number }
    | undefined;
  /** Why the last read failed, if it did: `status` is then an older one's. */
  readonly failure: Option.Option<HostFailure>;
  /** When the lane last asked, however it went, or null before it has: never asked goes first, then the stalest. */
  readonly askedAt: number | null;
  /** When the pull request was first held on the lane, so unasked PRs age fairly. */
  readonly heldAt?: number;
  /** Failed reads in a row, and when the lane may read it again after them. */
  readonly failures: number;
  readonly retryAt: number;
  readonly expectedHead?: string;
  readonly supersededHead?: string;
  /** Whether its last read took answers shared (`Shares`): enough for a window, not for an agent. */
  readonly shares?: boolean;
  /** The head last read, and when a read first said it. */
  readonly headSeen?: { readonly head: string; readonly at: number };
  /** When the push that expects `expectedHead` was told. */
  readonly pushedAt?: number;
}

/** One of a shown pull request's other reads as last read: what the last
 * that worked found, and why the latest failed, if it did. */
export interface Part<A> {
  readonly held: Held<A> | null;
  readonly failure: { readonly failure: HostFailure; readonly at: number } | null;
}

/** Whether two `Part` snapshots represent the exact same held read and failure. */
export const samePart = <A>(one: Part<A>, other: Part<A>): boolean =>
  one.held?.readAt === other.held?.readAt &&
  one.held?.value === other.held?.value &&
  one.failure?.at === other.failure?.at &&
  one.failure?.failure === other.failure?.failure;

/** A pull request a window shows whole (its PR tab): its detail, its
 * activity and its diff stat by kind, each as last read. */
export interface DetailRead {
  readonly ref: PrRef;
  readonly detail: Part<PrDetail>;
  readonly activity: Part<PrActivity>;
  readonly breakdown: Part<PrBreakdown>;
}

/** Which of a shown pull request's reads. */
export type DetailPart = "detail" | "activity" | "breakdown";

/** Another read a window shows of a pull request, kept by `kind` and `key`
 * as `kept` keeps it, so `written(ref, [kind])` makes one whose key is the
 * pull request's own older than a write. */
export interface ShownRead<A> {
  readonly kind: string;
  readonly key: string;
  readonly ref: PrRef;
  readonly read: Effect.Effect<A, HostFailure>;
  readonly pace: (value: A) => Duration.Duration;
}

/** A shown read's name: the kept read's. */
export const shownName = (shown: Pick<ShownRead<unknown>, "kind" | "key">) =>
  `${shown.kind}:${shown.key}`;

/** A host the lane leaves alone until `until`, after `failure`. */
interface Hold {
  readonly failures: number;
  readonly until: number;
  readonly failure: HostFailure;
}

/** What the lane holds: each pull request held by a window or a watch, and
 * each host it leaves alone until a time. */
interface LaneState {
  readonly reads: ReadonlyMap<string, PrRead>;
  /** How many holders each pull request has; the lane reads only held ones. */
  readonly holders: ReadonlyMap<string, number>;
  /** How many active Watch holds each pull request has, for priority over passive holds. */
  readonly watched?: ReadonlyMap<string, number>;
  /** How many of those holds are threads' Watches. */
  readonly watches: number;
  /** How many are calls waiting on what a read says (an agent's merge
   * card): someone is told, so the lane reads off screen too. */
  readonly readers: number;
  readonly hosts: ReadonlyMap<Host, Hold>;
}

/** The most confirming reads one head's checks get while they keep changing. */
export const CONFIRMS_A_HEAD = 10;

/** How long a failed light read is left. */
const BADGES_WAIT_MS = fallbackCooldownMs(Number.POSITIVE_INFINITY);

/** The wait a refusal asks for itself, whatever came before it: a scope the
 * token lacks waits the longest at once, as asking again can't help until the
 * connection is fixed. */
const leastWait = (failure: HostFailure): number =>
  failure instanceof HostRefused && failure.required !== undefined
    ? fallbackCooldownMs(Number.POSITIVE_INFINITY)
    : 0;

/** Whether a failure is the host's as a whole rather than this pull request's. */
export const hostWide = (failure: HostFailure): boolean =>
  failure._tag === "RATE_LIMITED" ||
  failure._tag === "HOST_UNREACHABLE" ||
  failure._tag === "SIGNED_OUT" ||
  failure._tag === "TOKEN_UNREADABLE";

/** These waits belong to the credential that made the request. */
const permissionFailure = (failure: HostFailure) =>
  failure._tag === "SIGNED_OUT" ||
  failure._tag === "TOKEN_UNREADABLE" ||
  (failure instanceof HostRefused && failure.required !== undefined);

/** Failures in a row, and until when, after `failure` at `now`. Reads in
 * flight together fail together: one that lands while a wait runs is the same
 * incident's, and neither counts nor lengthens it. A refused sign-in or scope
 * always counts: no wait mends it. */
export const failedAgain = (
  before: { readonly failures: number; readonly until: number } | undefined,
  failure: HostFailure,
  now: number,
): { readonly failures: number; readonly until: number } => {
  const { failures, until } = before ?? { failures: 0, until: 0 };
  return failures > 0 && until > now && !permissionFailure(failure)
    ? { failures, until }
    : { failures: failures + 1, until: now + fallbackCooldownMs(failures + 1) };
};

/** Whether the lane reads it again: a merged or closed pull request stays as last read. */
const isLive = (read: PrRead): boolean =>
  Option.match(read.status, {
    onNone: () => true,
    onSome: (status) => status.state === "open" || status.state === "draft",
  });

/** Watch-held PRs get a bounded priority boost over passive `kept` PRs so
 * newly kept or older passive PRs are never starved. */
const WATCH_BOOST_MS = Duration.toMillis(READ_GAP) * 2;
const UNASKED_BOOST_MS = Duration.toMillis(READ_GAP) * 4;

const readPriority = (read: PrRead, now: number, isWatched: boolean): number => {
  const base =
    read.askedAt === null
      ? Math.max(0, now - (read.heldAt ?? 0)) + UNASKED_BOOST_MS
      : Math.max(0, now - read.askedAt);
  return isWatched ? base + WATCH_BOOST_MS : base;
};

/** Whether the lane may read it now: live, past its own and its host's wait. */
const mayRead = (state: LaneState, read: PrRead, now: number): boolean =>
  isLive(read) && read.retryAt <= now && (state.hosts.get(read.ref.repo.host)?.until ?? 0) <= now;

/** The held pull request to read now: one it may, Watch-held prioritized,
 * asked longest ago first. */
export const nextRead = (
  state: LaneState,
  now: number,
  host?: Host,
  only: (read: PrRead) => boolean = () => true,
): Option.Option<PrRead> => {
  let next: PrRead | undefined;
  let best = Number.NEGATIVE_INFINITY;
  for (const [key, count] of state.holders) {
    const read = state.reads.get(key);
    if (count <= 0 || read === undefined || !mayRead(state, read, now)) continue;
    if ((host !== undefined && read.ref.repo.host !== host) || !only(read)) continue;
    const priority = readPriority(read, now, (state.watched?.get(key) ?? 0) > 0);
    if (next === undefined || priority > best) {
      next = read;
      best = priority;
    }
  }
  return Option.fromNullishOr(next);
};

/** Whether a light read says it changed since its status was read, whatever
 * that read then finds. One waiting for a pushed head is left to its turn:
 * merged before the push, it never gets it. */
export const hasMoved = ({ badge, mark, readMark, supersededHead }: PrRead): boolean =>
  badge !== undefined && supersededHead === undefined && mark !== readMark;

/** Whether a light read says it merged or closed since: read once more, it is
 * never read again, so however many do cost no more read at once. */
const hasEnded = (read: PrRead): boolean =>
  hasMoved(read) && read.badge !== undefined && isSettled(read.badge.state);

/** What one light request reaches: all of GitHub, or one Bitbucket repository. */
const lightReach = (ref: PrRef): string =>
  isGitHub(ref) ? ref.repo.host : repoSlug(ref.repo).toLowerCase();

/** The held pull requests one light read of `host` asks of now, those not read
 * this minute: the one asked longest ago, with what the same request reaches.
 * `waits` says until when a reach that failed is left. */
const nextBadges = (
  state: LaneState,
  now: number,
  host: Host,
  waits: ReadonlyMap<string, number>,
): readonly PrRead[] => {
  const asked = [...state.holders.keys()]
    .flatMap((key) => state.reads.get(key) ?? [])
    .filter(
      (read) =>
        read.ref.repo.host === host &&
        (waits.get(lightReach(read.ref)) ?? 0) <= now &&
        isLive(read) &&
        (read.askedAt === null || now - read.askedAt >= Duration.toMillis(READ_GAP)),
    )
    .sort((one, other) => (one.badgeAt ?? 0) - (other.badgeAt ?? 0));
  return asked
    .filter(({ ref }) => asked[0] !== undefined && lightReach(ref) === lightReach(asked[0].ref))
    .slice(0, host === "github.com" ? BADGES_PER_REQUEST : BADGES_PER_REPOSITORY);
};

/** The lane's state after a light read of `asked` said `badges` at `now`. */
export const afterBadges = (
  state: LaneState,
  asked: readonly PrRead[],
  badges: readonly (PrLight | null)[],
  now: number,
): LaneState => {
  const reads = new Map(state.reads);
  asked.forEach((read, at) => {
    const key = prKey(read.ref);
    // Read, pushed to or signed in anew meanwhile: this answer may be older.
    if (reads.get(key) !== read) return;
    const { badge: _badge, ...kept } = read;
    const said = badges[at] ?? undefined;
    if (said === undefined) {
      reads.set(key, { ...kept, badgeAt: now });
      return;
    }
    const { mark, ...badge } = said;
    // Never read, its first mark is where changes count from: its turn comes.
    // Read under none, it may have changed since, and is read once more.
    const waits = Option.isNone(read.status) && !isSettled(badge.state);
    const readMark = read.readMark ?? (waits ? mark : undefined);
    reads.set(key, { ...kept, badge, mark, readMark, badgeAt: now });
  });
  return { ...state, reads };
};

const fresh = (ref: PrRef, heldAt = 0): PrRead => ({
  ref,
  status: Option.none(),
  readAt: null,
  failure: Option.none(),
  askedAt: null,
  heldAt,
  failures: 0,
  retryAt: 0,
});

/** The host's hold after a host-wide failure at `now`. */
const heldAfter = (state: LaneState, host: Host, failure: HostFailure, now: number): Hold => {
  const { failures, until } = failedAgain(state.hosts.get(host), failure, now);
  return {
    failures,
    // The policy has already said when a host that limited Code takes requests again.
    until: failure instanceof RateLimited ? failure.retryAt : until,
    failure,
  };
};

/** Whether a read at `now` can say for Watch that its ended checks held still. */
const canConfirm = ({ confirm }: PrRead, now: number): boolean =>
  confirm !== undefined &&
  confirm.ended !== null &&
  confirm.sets <= CONFIRMS_A_HEAD &&
  now - confirm.ended.at >= CHECK_STABLE_MS;

/** What `status`, read at `now`, leaves to confirm. Another set of ended
 * checks starts Watch's wait over; once one was confirmed, Watch weighed the
 * head and hears no other. */
const confirmAfter = (before: PrRead, status: PrStatus, now: number): PrRead["confirm"] => {
  const { head } = status;
  const was = before.confirm?.head === head ? before.confirm : { head, ended: null, sets: 0 };
  const ended = endedSince(was.ended, status, now);
  if (ended === null || ended !== was.ended)
    return { head, ended, sets: was.sets + (ended === null ? 0 : 1) };
  return canConfirm(before, now) ? { ...was, sets: Number.POSITIVE_INFINITY } : was;
};

/** The lane's state after a read of `ref` ended at `now`; `mark` is the one it began under. */
export const afterRead = (
  state: LaneState,
  ref: PrRef,
  outcome:
    | {
        readonly status: PrStatus;
        readonly mark?: string | undefined;
        readonly shares?: boolean;
      }
    | { readonly failure: HostFailure },
  now: number,
): LaneState => {
  const key = prKey(ref);
  const before = state.reads.get(key) ?? fresh(ref);
  const host = ref.repo.host;
  const reads = new Map(state.reads);
  const hosts = new Map(state.hosts);
  if (
    "status" in outcome &&
    before.expectedHead !== undefined &&
    before.supersededHead !== undefined &&
    !sameHead(outcome.status.head, before.expectedHead) &&
    sameHead(outcome.status.head, before.supersededHead)
  ) {
    const age = Math.max(now - (before.pushedAt ?? 0), BEHIND_MS);
    const wait = Math.min(age, Duration.toMillis(READ_GAP));
    reads.set(key, { ...before, askedAt: now, retryAt: now + wait });
    return { ...state, reads };
  }
  if ("status" in outcome) {
    const {
      expectedHead: _expected,
      supersededHead: _superseded,
      pushedAt: _pushed,
      checksAt: _checks,
      badge: _badge,
      ...kept
    } = before;
    reads.set(key, {
      ...kept,
      status: Option.some(outcome.status),
      shares: outcome.shares === true,
      readMark: outcome.mark,
      confirm: confirmAfter(before, outcome.status, now),
      readAt: now,
      failure: Option.none(),
      askedAt: now,
      failures: 0,
      retryAt: 0,
      headSeen:
        before.headSeen?.head === outcome.status.head
          ? before.headSeen
          : { head: outcome.status.head, at: now },
    });
    hosts.delete(host);
    return { ...state, reads, hosts };
  }
  const { failure } = outcome;
  if (hostWide(failure)) {
    hosts.set(host, heldAfter(state, host, failure, now));
    reads.set(key, { ...before, failure: Option.some(failure), askedAt: now });
  } else {
    const { failures, until } = failedAgain(
      { failures: before.failures, until: before.retryAt },
      failure,
      now,
    );
    reads.set(key, {
      ...before,
      failure: Option.some(failure),
      askedAt: now,
      failures,
      retryAt: Math.max(until, now + leastWait(failure)),
    });
  }
  return { ...state, reads, hosts };
};

/** The lane's state after a shown pull request's checks were read at `now`
 * for `head`: they replace its status's only while that head is its head. */
export const afterChecks = (
  state: LaneState,
  ref: PrRef,
  head: string,
  checks: readonly Check[],
  now: number,
): LaneState => {
  const key = prKey(ref);
  const before = state.reads.get(key);
  if (before === undefined || Option.isNone(before.status) || before.status.value.head !== head)
    return state;
  const reads = new Map(state.reads);
  reads.set(key, {
    ...before,
    status: Option.some({ ...before.status.value, checks }),
    checksAt: now,
  });
  return { ...state, reads };
};

/** Whether a shown pull request's checks are read between its summaries. On
 * Bitbucket, where an unchanged answer costs as much as another, only while
 * one is pending or its head is new. */
const checksMove = ({ ref, headSeen }: PrRead, { checks }: PrStatus, now: number): boolean =>
  isGitHub(ref) ||
  now - (headSeen?.at ?? 0) < NEW_HEAD_MS ||
  checks.some((check) => check.state === "pending");

/** How long a read stays the answer for `paced` asks: a merged or closed pull
 * request's longer. */
const isSettled = (state: PrStatus["state"]) => state === "merged" || state === "closed";
const paceOf = (read: PrRead): number =>
  Option.isSome(read.status) && isSettled(read.status.value.state)
    ? Duration.toMillis(MERGED_GAP)
    : Duration.toMillis(READ_GAP);
const expires = (read: PrRead) => Math.max((read.askedAt ?? 0) + paceOf(read), read.retryAt);
/** Who holds a pull request on the lane's background status: a kept pull
 * request's live status, a thread's Watch, or a call waiting on a read. */
export type Holder = "kept" | "watch" | "reader";

/** How a read is asked: `paced` answers what was read within its pace (an
 * agent's read), `now` reads the host whatever was read before (the person's
 * Refresh, a write's own checks). */
export type Asked = "paced" | "now";

/** A read kept for its pace, and when it was read. One that `shares` answers
 * read before it serves the lane's own pace alone: who asks has it read. */
export interface Held<A> {
  readonly value: A;
  readonly readAt: number;
  readonly shares?: boolean;
}

const hold = (state: LaneState, ref: PrRef, holder: Holder, by: 1 | -1, at = 0): LaneState => {
  const key = prKey(ref);
  const holders = new Map(state.holders);
  const count = (holders.get(key) ?? 0) + by;
  if (count > 0) holders.set(key, count);
  else holders.delete(key);
  let watched = state.watched;
  if (holder === "watch") {
    const nextWatched = new Map(watched);
    const watchCount = (nextWatched.get(key) ?? 0) + by;
    if (watchCount > 0) nextWatched.set(key, watchCount);
    else nextWatched.delete(key);
    watched = nextWatched;
  }
  const reads = new Map(state.reads);
  const read = reads.get(key);
  if (by === 1 && read === undefined) reads.set(key, fresh(ref, at));
  // A new Watch has heard nothing yet: read once more soon, and confirmed anew.
  else if (by === 1 && read !== undefined && holder === "watch")
    reads.set(key, { ...read, readMark: undefined, confirm: undefined });
  if (count === 0) {
    const recent = [...reads.keys()].filter((key) => !holders.has(key));
    for (const key of recent.slice(0, Math.max(0, recent.length - RECENT_READS))) reads.delete(key);
  }
  return {
    ...state,
    holders,
    ...(watched === undefined ? {} : { watched }),
    reads,
    watches: state.watches + (holder === "watch" ? by : 0),
    readers: state.readers + (holder === "reader" ? by : 0),
  };
};

export class PrLane extends Context.Service<
  PrLane,
  {
    readonly cache: Stream.Stream<PrReadCache>;
    readonly access: () => number;
    readonly accessChanges: Stream.Stream<{ readonly host?: Host }>;
    readonly accessChanged: (host?: Host) => Effect.Effect<void>;
    /** Keeps `ref`'s status read on the background pace while the caller's
     * scope lasts. */
    readonly hold: (ref: PrRef, holder: Holder) => Effect.Effect<void, never, Scope.Scope>;
    /** Shows `ref` while the caller's scope lasts: its summary and checks are
     * read at a shown pull request's paces. */
    readonly show: (ref: PrRef) => Effect.Effect<void, never, Scope.Scope>;
    /** Reads `ref` again soon, in the background, refusing a read that still
     * says `expectedHead`'s parent. */
    readonly invalidate: (
      ref: PrRef,
      expectedHead?: string,
      parts?: readonly string[],
    ) => Effect.Effect<void>;
    /** `ref`'s status, as `asked` says; a read the host answered with the
     * head a push replaced answers PR_REFRESH_WAIT with when to ask again. */
    readonly refresh: (
      ref: PrRef,
      asked: Asked,
    ) => Effect.Effect<PrStatus, HostFailure | PrRefreshWait>;
    /** `ref`'s status read now, or when the lane next asks for a pushed head,
     * and again at each "not yet"'s time, for a few minutes at most; for a
     * write's own check, whose deadline covers it. */
    readonly refreshInTurn: (ref: PrRef) => Effect.Effect<PrStatus, HostFailure | PrRefreshWait>;
    /** Another read of a pull request (`kind` names it, `key` which one),
     * kept for `pace` after it was read; shared while in flight. */
    readonly kept: <A>(
      kind: string,
      key: string,
      host: Host,
      read: Effect.Effect<A, HostFailure>,
      asked: Asked,
      pace: (value: A) => Duration.Duration,
    ) => Effect.Effect<Held<A>, HostFailure>;
    /** `ref`'s detail kept for its pace: a minute, ten once it is merged or closed. */
    readonly detail: (ref: PrRef, asked: Asked) => Effect.Effect<Held<PrDetail>, HostFailure>;
    /** Every held pull request as last read, now and as it changes. */
    readonly reads: Stream.Stream<ReadonlyMap<string, PrRead>>;
    /** Shows `ref` whole while the caller's scope lasts: its detail,
     * activity and diff stat by kind are read at T3's detail pace (a minute,
     * ten once merged; the activity again as soon as the detail says it was
     * updated), into `details`. */
    readonly showDetail: (ref: PrRef) => Effect.Effect<void, never, Scope.Scope>;
    /** Reads `ref`'s shown parts now (the person's Refresh, a write's own
     * look after it), whatever was read before; each failure is kept as its
     * part's. */
    readonly refreshDetail: (ref: PrRef, parts?: readonly DetailPart[]) => Effect.Effect<void>;
    /** After a write to `ref`: its `parts` (kept reads by kind) as kept are
     * older than it, so the next read of them asks the host. */
    readonly written: (ref: PrRef, parts: readonly string[]) => Effect.Effect<void>;
    readonly lastFailure: (
      kind: string,
      key: string,
    ) => Effect.Effect<Part<unknown>["failure"] | undefined>;
    /** What a kept read last held, however old, without asking the host. */
    readonly lastKept: <A>(kind: string, key: string) => Effect.Effect<Held<A> | undefined>;
    /** Each shown pull request's detail, activity and diff stat, now and as they change. */
    readonly details: Stream.Stream<ReadonlyMap<string, DetailRead>>;
    /** Each host as a pull request of it is invalidated (a push, a new one,
     * a merge) or written to: what lists its pull requests reads again, as
     * T3's `listingsEpoch` moves with every write. */
    readonly moved: Stream.Stream<Host>;
    /** Shows another read of a pull request while the caller's scope lasts
     * (a page of its diff, its viewed marks): read now, then again on the
     * pace of what a window shows whole once its own pace has passed, a
     * failure waiting out T3's backoff, into `shownReads` by its name. */
    readonly showRead: <A>(shown: ShownRead<A>) => Effect.Effect<void, never, Scope.Scope>;
    /** Reads every shown read of `ref` now, or those of one `kind`: the
     * person's Refresh, a write's own look after it. */
    readonly refreshShown: (ref: PrRef, kind?: string) => Effect.Effect<void>;
    /** Each shown read as last read, by its name (`shownName`). */
    readonly shownReads: Stream.Stream<ReadonlyMap<string, Part<unknown>>>;
  }
>()("@matter/code/PrLane") {
  static layerWithTell(tell: (read: PrRead) => Effect.Effect<void>) {
    return Layer.effect(
      PrLane,
      Effect.gen(function* () {
        const hosts = yield* Hosts;
        const pace = yield* Poller;
        const layerScope = yield* Effect.scope;
        const state = yield* SubscriptionRef.make<LaneState>({
          reads: new Map(),
          holders: new Map(),
          watched: new Map(),
          watches: 0,
          readers: 0,
          hosts: new Map(),
        });
        const now = Effect.clockWith((clock) => clock.currentTimeMillis);
        const cache = yield* SubscriptionRef.make(emptyPrReadCache);
        let revisions = emptyPrReadCache;
        let serial = 0;
        const access = () => revisions.scope;
        const versionOf = (name: string) => revisionOf(revisions, name);
        const bump = (names: readonly string[]) => {
          const next = ++serial;
          const writes = { ...revisions.writes };
          for (const name of names) writes[name] = next;
          revisions =
            Object.keys(writes).length > 256
              ? { ...revisions, floor: next, writes: {} }
              : { ...revisions, writes };
        };
        const accessChanges = yield* PubSub.sliding<{ readonly host?: Host }>(1);
        const movedHosts = yield* PubSub.sliding<Host>(64);
        /** Reads in flight, by key: a second asker joins the first. */
        const flights = yield* Ref.make<ReadonlyMap<string, Deferred.Deferred<unknown, unknown>>>(
          new Map(),
        );
        const onPace = Effect.provideService(OnPace, true);
        const watching = Effect.map(
          SubscriptionRef.get(state),
          (current) => current.watches + current.readers > 0,
        );

        /** `work` run once for every asker of `key` at the same time, in the
         * lane's own scope: an asker that goes leaves it running for the rest. */
        const shared = <A, E>(key: string, work: Effect.Effect<A, E>): Effect.Effect<A, E> =>
          Effect.gen(function* () {
            const mine = yield* Deferred.make<A, E>();
            const flight = yield* Ref.modify(flights, (all) => {
              const running = all.get(key);
              return running !== undefined
                ? [running as Deferred.Deferred<A, E>, all]
                : [mine, new Map(all).set(key, mine as Deferred.Deferred<unknown, unknown>)];
            });
            if (flight === mine)
              yield* work.pipe(
                Effect.exit,
                Effect.flatMap((exit) =>
                  Ref.update(flights, (all) => {
                    const next = new Map(all);
                    next.delete(key);
                    return next;
                  }).pipe(Effect.andThen(Deferred.done(mine, exit))),
                ),
                Effect.forkIn(layerScope),
              );
            return yield* Deferred.await(flight);
          });

        /** One read of `ref`'s status, into the lane's state. */
        const read = (ref: PrRef) =>
          Effect.gen(function* () {
            const key = prKey(ref);
            const version = versionOf(`status:${key}`);
            const startedAt = yield* now;
            const capacity = yield* SubscriptionRef.modify(state, (current) => {
              const unheld = [...current.reads].filter(([key]) => !current.holders.has(key));
              if (current.reads.has(key)) return [0, current] as const;
              const reads = new Map(current.reads);
              if (unheld.length >= RECENT_READS) {
                const available = unheld.find(([, read]) => expires(read) <= startedAt);
                if (available === undefined)
                  return [Math.min(...unheld.map(([, read]) => expires(read))), current] as const;
                reads.delete(available[0]);
              }
              reads.set(key, { ...fresh(ref), askedAt: startedAt });
              return [0, { ...current, reads }] as const;
            });
            if (capacity > 0) return yield* new PrRefreshWait({ retryAt: capacity });
            const begun = yield* SubscriptionRef.get(state);
            const isWatched = (begun.watched?.get(key) ?? 0) > 0;
            const mark = begun.reads.get(key)?.mark;
            const shares = yield* Ref.make(false);
            const exit = yield* Effect.exit(
              hosts.read(ref, { standing: isWatched }).pipe(Effect.provideService(Shares, shares)),
            );
            const outcome =
              exit._tag === "Success"
                ? { status: exit.value, mark, shares: yield* Ref.get(shares) }
                : { failure: yield* failureIn(exit.cause) };
            const at = yield* now;
            const result = yield* SubscriptionRef.modify(state, (current) => {
              if (version !== versionOf(`status:${key}`)) return [undefined, current] as const;
              const next = afterRead(current, ref, outcome, at);
              return [next.reads.get(key), next] as const;
            });
            if (result === undefined || version !== versionOf(`status:${key}`))
              return yield* new PrReadExpired({ host: ref.repo.host });
            return result;
          });

        /** A status read shared by everyone asking now; told to Watch while
         * one watches, unless the background pace tells it. */
        const statusRead = (ref: PrRef, interactive: boolean, told: boolean) =>
          // The person's read never joins a background one, which a pause refuses.
          // Nor does one asked for join the pace's, which may share answers.
          Effect.flatMap(OnPace, (paced) =>
            shared(
              `status:${interactive ? "asked" : paced && !isGitHub(ref) ? "paced" : "background"}:${versionOf(`status:${prKey(ref)}`)}:${prKey(ref)}`,
              read(ref).pipe(Effect.provideService(Interactive, interactive)),
            ),
          ).pipe(
            Effect.tap((result) =>
              Effect.gen(function* () {
                if (!told && (yield* watching) && learned(result)) yield* tell(result);
              }),
            ),
          );

        /** The light read after `host`'s background read, and the summary of one
         * whose ended checks Watch waits to hear again, else of one that changed,
         * beside every one that merged or closed. It never fails the turn: failed,
         * it changes nothing and is left for a while. */
        const badgesUntil = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
        const lightRead = Effect.fnUntraced(function* (host: Host) {
          const waits = yield* Ref.get(badgesUntil);
          const asked = nextBadges(yield* SubscriptionRef.get(state), yield* now, host, waits);
          if (asked[0] === undefined) return [];
          const reach = lightReach(asked[0].ref);
          const said = yield* Effect.exit(hosts.prBadges(asked.map((read) => read.ref)));
          const ended = yield* now;
          if (Exit.isFailure(said)) {
            yield* Effect.logInfo(`The light read of ${reach} waits`, said.cause);
            yield* Ref.update(badgesUntil, (all) =>
              new Map(all).set(reach, ended + BADGES_WAIT_MS),
            );
            return [];
          }
          const after = yield* SubscriptionRef.updateAndGet(state, (current) =>
            afterBadges(current, asked, said.value, ended),
          );
          const confirms = (read: PrRead) =>
            canConfirm(read, ended) && (after.watched?.get(prKey(read.ref)) ?? 0) > 0;
          const one = (only: (read: PrRead) => boolean) =>
            nextRead(after, ended, host, (read) => !hasEnded(read) && only(read));
          const moved = Option.orElse(one(confirms), () => one(hasMoved));
          const gone = [...after.holders.keys()]
            .flatMap((key) => after.reads.get(key) ?? [])
            .filter((read) => read.ref.repo.host === host && hasEnded(read));
          const read = yield* Effect.forEach(
            [...Option.toArray(moved), ...gone],
            ({ ref }) =>
              Effect.gen(function* () {
                // The first the host limits holds back the rest.
                const current = yield* SubscriptionRef.get(state);
                const last = current.reads.get(prKey(ref));
                return last !== undefined && mayRead(current, last, yield* now)
                  ? yield* Effect.option(statusRead(ref, false, true))
                  : Option.none();
              }),
            { concurrency: SHOWN_AT_ONCE },
          );
          return read.flatMap(Option.toArray);
        });

        /** One background read per due host: GitHub and Bitbucket poll independently. */
        const lastReadByHost = yield* Ref.make<ReadonlyMap<Host, number>>(new Map());
        const check = Effect.gen(function* () {
          const at = yield* now;
          const [lastReads, currentState] = yield* Effect.all([
            Ref.get(lastReadByHost),
            SubscriptionRef.get(state),
          ]);
          const due: PrRead[] = [];
          for (const host of ALL_HOSTS) {
            if (
              at - (lastReads.get(host) ?? Number.NEGATIVE_INFINITY) <
              Duration.toMillis(READ_GAP)
            )
              continue;
            const picked = nextRead(currentState, at, host);
            if (Option.isSome(picked)) due.push(picked.value);
          }
          if (due.length === 0) return [] as readonly PrRead[];
          const read = yield* Effect.forEach(
            due,
            (picked) =>
              statusRead(picked.ref, false, true).pipe(
                Effect.ensuring(
                  Effect.flatMap(now, (ended) =>
                    Ref.update(lastReadByHost, (all) =>
                      new Map(all).set(picked.ref.repo.host, ended),
                    ),
                  ),
                ),
              ),
            { concurrency: due.length },
          );
          // Only after a read that worked: where a host fails, nothing more is asked.
          const works = read.filter((each) => Option.isNone(each.failure));
          const light = yield* Effect.forEach(works, (each) => lightRead(each.ref.repo.host), {
            concurrency: "unbounded",
          });
          return [...read, ...light.flat()];
        });

        // The background runs on one pace at a time. While a thread watches,
        // each read is told to Watch, which tells the person, so Matter keeps
        // the pace going with no window showing; with no Watch on, it tells
        // no one and pauses with the windows, as Matter's rule for upstream
        // reads asks.
        const turn = yield* Semaphore.make(1);
        const paced = yield* Ref.make<
          { readonly watching: boolean; readonly scope: Scope.Closeable } | undefined
        >(undefined);
        const repace = Effect.gen(function* () {
          const on = yield* watching;
          const before = yield* Ref.get(paced);
          if (before?.watching === on) return;
          const scope = yield* Scope.fork(layerScope);
          yield* pace
            .every(
              READ_GAP,
              onPace(check),
              on
                ? (result) =>
                    // Only reads that learned something.
                    result._tag === "Success"
                      ? Effect.forEach(
                          result.value,
                          (each) => (learned(each) ? tell(each) : Effect.void),
                          { discard: true },
                        )
                      : Effect.void
                : undefined,
            )
            .pipe(Scope.provide(scope), Effect.asVoid);
          yield* Ref.set(paced, { watching: on, scope });
          if (before !== undefined) yield* Scope.close(before.scope, Exit.void);
        }).pipe(turn.withPermit);
        yield* repace;

        // What windows show, on its own pace: each shown pull request's
        // summary once a minute and its checks every 15 s. It tells no one,
        // so it pauses while no window is on screen.
        const shown = yield* Ref.make<ReadonlyMap<string, { ref: PrRef; count: number }>>(
          new Map(),
        );
        const checksRead = (ref: PrRef, head: string) =>
          Effect.gen(function* () {
            const name = `status:${prKey(ref)}`;
            const version = versionOf(name);
            const exit = yield* shared(
              `checks:${version}:${prKey(ref)}`,
              Effect.exit(hosts.checks(ref, head)),
            );
            const at = yield* now;
            if (version !== versionOf(name)) return;
            if (exit._tag === "Success")
              return yield* SubscriptionRef.update(state, (current) =>
                version === versionOf(name)
                  ? afterChecks(current, ref, head, exit.value, at)
                  : current,
              );
            const failure = yield* failureIn(exit.cause);
            yield* SubscriptionRef.update(state, (current) =>
              version === versionOf(name) && current.reads.has(prKey(ref))
                ? afterRead(current, ref, { failure }, at)
                : current,
            );
          });
        const showCheck = Effect.gen(function* () {
          const at = yield* now;
          const current = yield* SubscriptionRef.get(state);
          const due = [...(yield* Ref.get(shown)).values()].flatMap(({ ref }) => {
            const read = current.reads.get(prKey(ref));
            if (read === undefined || !isLive(read) || read.retryAt > at) return [];
            if ((current.hosts.get(ref.repo.host)?.until ?? 0) > at) return [];
            if (at - (read.askedAt ?? Number.NEGATIVE_INFINITY) >= Duration.toMillis(READ_GAP))
              return [statusRead(ref, false, false).pipe(Effect.ignore)];
            const checkedAt = Math.max(read.readAt ?? 0, read.checksAt ?? 0);
            if (
              Option.isSome(read.status) &&
              at - checkedAt >= Duration.toMillis(CHECKS_GAP) &&
              checksMove(read, read.status.value, at)
            )
              return [checksRead(ref, read.status.value.head)];
            return [];
          });
          yield* Effect.all(due, { concurrency: SHOWN_AT_ONCE, discard: true });
        });
        const showNow = yield* pace.every(CHECKS_GAP, onPace(showCheck), undefined);

        const refresh = (ref: PrRef, asked: Asked) =>
          Effect.gen(function* () {
            const key = prKey(ref);
            const at = yield* now;
            const current = yield* SubscriptionRef.get(state);
            const last = current.reads.get(key);
            if (asked === "paced") {
              const waiting = current.hosts.get(ref.repo.host);
              if (waiting !== undefined && waiting.until > at) return yield* waiting.failure;
              if (last?.askedAt != null && at - last.askedAt < paceOf(last)) {
                if (Option.isSome(last.failure)) return yield* last.failure.value;
                if (Option.isSome(last.status) && last.shares !== true) return last.status.value;
              }
              if (last !== undefined && Option.isSome(last.failure) && last.retryAt > at)
                return yield* last.failure.value;
            }
            const result = yield* statusRead(ref, asked === "now", false);
            if (Option.isSome(result.failure)) return yield* result.failure.value;
            if (Option.isNone(result.status))
              return yield* new PrRefreshWait({ retryAt: result.retryAt });
            return result.status.value;
          }).pipe(Effect.withSpan("PrLane.refresh"));

        /** `refreshInTurn`; one `pushed` asks for nobody but who holds `ref`, so
         * it ends with the last of them. */
        const inTurn = (
          ref: PrRef,
          pushed: boolean,
        ): Effect.Effect<PrStatus, HostFailure | PrRefreshWait> =>
          Effect.gen(function* () {
            const key = prKey(ref);
            const until = (yield* now) + IN_TURN_MS;
            for (;;) {
              // All who ask for a pushed head keep to its one next time.
              const read = (yield* SubscriptionRef.get(state)).reads.get(key);
              const at = yield* now;
              if (
                read?.expectedHead !== undefined &&
                Option.isNone(read.failure) &&
                read.retryAt > at &&
                at < until
              ) {
                yield* Effect.sleep(Duration.millis(read.retryAt - at));
                continue;
              }
              const asked = yield* Effect.exit(refresh(ref, "now"));
              const wait = Exit.isFailure(asked) ? Cause.findErrorOption(asked.cause) : undefined;
              const ended = yield* now;
              if (
                ended >= until ||
                wait === undefined ||
                Option.isNone(wait) ||
                wait.value._tag !== "PR_REFRESH_WAIT" ||
                (pushed && !(yield* SubscriptionRef.get(state)).holders.has(key))
              )
                return yield* asked;
              yield* Effect.sleep(Duration.millis(Math.max(wait.value.retryAt - ended, TURN_MS)));
            }
          });
        /** Each pushed pull request's asking: a later push takes over an earlier one's. */
        const turns = yield* FiberMap.make<string>();

        // One entry owns the answer, retry, and any windows holding a read.
        // A write makes the answer ineligible until a read at its revision succeeds.
        interface ReadSlot extends Part<unknown> {
          readonly version?: string;
          readonly bytes?: number;
          readonly failures?: number;
          readonly retryAt?: number;
          readonly shown?: { readonly read: ShownRead<unknown>; readonly count: number };
        }
        const partSlots = yield* SubscriptionRef.make<ReadonlyMap<string, ReadSlot>>(new Map());
        let unshownCount = 0;
        let unshownBytes = 0;
        const empty: ReadSlot = { held: null, failure: null };
        const updatePart = (name: string, update: (slot: ReadSlot) => ReadSlot) =>
          SubscriptionRef.update(partSlots, (all) => {
            const before = all.get(name);
            const updated = update(before ?? empty);
            if (updated === before) return all;
            const bytes =
              updated.held === before?.held
                ? (before?.bytes ?? 0)
                : updated.held === null
                  ? 0
                  : estimateBytes(updated.held.value);
            const nextSlot: ReadSlot = { ...updated, bytes };
            const next = new Map(all);
            if (before !== undefined && before.shown === undefined) {
              unshownCount -= 1;
              unshownBytes -= before.bytes ?? 0;
            }
            next.delete(name);
            // Skip retaining an unshown entry that exceeds the entire byte budget on its own.
            if (nextSlot.shown !== undefined || bytes <= KEPT_MAX_BYTES) {
              next.set(name, nextSlot);
              if (nextSlot.shown === undefined) {
                unshownCount += 1;
                unshownBytes += bytes;
              }
            }
            if (unshownCount > KEPT_READS || unshownBytes > KEPT_MAX_BYTES) {
              for (const [key, slot] of next) {
                if (unshownCount <= KEPT_READS && unshownBytes <= KEPT_MAX_BYTES) break;
                if (slot.shown !== undefined || key === name) continue;
                next.delete(key);
                unshownCount -= 1;
                unshownBytes -= slot.bytes ?? 0;
              }
            }
            return next;
          });
        const touchSlot = (name: string) =>
          SubscriptionRef.update(partSlots, (all) => {
            const existing = all.get(name);
            if (existing === undefined) return all;
            const next = new Map(all);
            next.delete(name);
            next.set(name, existing);
            return next;
          });
        const visible = (name: string, slot: ReadSlot | undefined): Part<unknown> => ({
          held: slot?.version === versionOf(name) ? (slot?.held ?? null) : null,
          failure: slot?.failure ?? null,
        });

        const kept = <A>(
          kind: string,
          key: string,
          host: Host,
          work: Effect.Effect<A, HostFailure>,
          asked: Asked,
          paceFor: (value: A) => Duration.Duration,
        ): Effect.Effect<Held<A>, HostFailure> =>
          Effect.gen(function* () {
            const name = `${kind}:${key}`;
            const version = versionOf(name);
            const at = yield* now;
            const paced = host !== "github.com" && (yield* OnPace);
            if (asked === "paced") {
              const waiting = (yield* SubscriptionRef.get(state)).hosts.get(host);
              if (waiting !== undefined && waiting.until > at) return yield* waiting.failure;
              const slot = (yield* SubscriptionRef.get(partSlots)).get(name);
              if (slot?.failure != null && (slot.retryAt ?? 0) > at)
                return yield* slot.failure.failure;
              const held = visible(name, slot).held as Held<A> | null;
              if (
                held !== null &&
                slot?.failure == null &&
                (paced || held.shares !== true) &&
                at - held.readAt < Duration.toMillis(paceFor(held.value))
              ) {
                yield* touchSlot(name);
                return held;
              }
            }
            const result = yield* shared(
              `${asked}:${paced}:${version}:${name}`,
              Effect.gen(function* () {
                const shares = yield* Ref.make(false);
                const exit = yield* Effect.exit(
                  work.pipe(
                    Effect.provideService(Interactive, asked === "now"),
                    Effect.provideService(Shares, shares),
                  ),
                );
                const ended = yield* now;
                if (version !== versionOf(name)) return yield* new PrReadExpired({ host });
                if (exit._tag === "Success") {
                  const held = {
                    value: exit.value,
                    readAt: ended,
                    shares: yield* Ref.get(shares),
                  };
                  yield* updatePart(name, (slot) =>
                    version === versionOf(name)
                      ? { shown: slot.shown, held, failure: null, version }
                      : slot,
                  );
                  yield* SubscriptionRef.update(state, (current) => {
                    if (version !== versionOf(name) || !current.hosts.has(host)) return current;
                    const hosts = new Map(current.hosts);
                    hosts.delete(host);
                    return { ...current, hosts };
                  });
                  return held;
                }
                const failure = yield* failureIn(exit.cause);
                yield* updatePart(name, (slot) => {
                  if (version !== versionOf(name) || (slot.shown === undefined && kind !== "list"))
                    return slot;
                  const failed = { failure, at: ended };
                  // The host's hold is the wait for them all, and goes with it.
                  if (hostWide(failure)) return { ...slot, failure: failed };
                  const { failures, until } = failedAgain(
                    { failures: slot.failures ?? 0, until: slot.retryAt ?? 0 },
                    failure,
                    ended,
                  );
                  return {
                    ...slot,
                    failures,
                    retryAt: Math.max(
                      until,
                      ended + leastWait(failure),
                      failure instanceof HostRefused ? (failure.retryAt ?? 0) : 0,
                    ),
                    failure: failed,
                  };
                });
                if (hostWide(failure))
                  yield* SubscriptionRef.update(state, (current) =>
                    version === versionOf(name)
                      ? {
                          ...current,
                          hosts: new Map(current.hosts).set(
                            host,
                            heldAfter(current, host, failure, ended),
                          ),
                        }
                      : current,
                  );
                return yield* failure;
              }),
            );
            if (version !== versionOf(name)) return yield* new PrReadExpired({ host });
            return result;
          });

        const holdRead = (ref: PrRef, holder: Holder) =>
          Effect.acquireRelease(
            now.pipe(
              Effect.flatMap((at) =>
                SubscriptionRef.update(state, (s) => hold(s, ref, holder, 1, at)),
              ),
              Effect.andThen(repace),
            ),
            () =>
              SubscriptionRef.update(state, (s) => hold(s, ref, holder, -1)).pipe(
                Effect.andThen(repace),
              ),
          ).pipe(Effect.asVoid);

        const show = (ref: PrRef) =>
          Effect.gen(function* () {
            const key = prKey(ref);
            // Shown, it is held as the background holds it, so it is read.
            yield* holdRead(ref, "kept");
            yield* Effect.acquireRelease(
              Ref.update(shown, (all) =>
                new Map(all).set(key, { ref, count: (all.get(key)?.count ?? 0) + 1 }),
              ),
              () =>
                Ref.update(shown, (all) => {
                  const next = new Map(all);
                  const count = (all.get(key)?.count ?? 1) - 1;
                  if (count > 0) next.set(key, { ref, count });
                  else next.delete(key);
                  return next;
                }),
            );
            // Newly shown: its pace looks at once.
            yield* showNow.pipe(Effect.ignore, Effect.forkIn(layerScope));
          });

        const detailParts = ["detail", "activity", "breakdown"] as const;
        const detailOf = (all: ReadonlyMap<string, ReadSlot>, ref: PrRef): DetailRead => {
          const part = <A>(kind: DetailPart) => {
            const name = `${kind}:${prKey(ref)}`;
            return visible(name, all.get(name)) as Part<A>;
          };
          return {
            ref,
            detail: part("detail"),
            activity: part("activity"),
            breakdown: part("breakdown"),
          };
        };

        const readShown = (shown: ShownRead<unknown>, asked: Asked) =>
          Effect.gen(function* () {
            const { kind, key, ref, read, pace } = shown;
            const name = shownName(shown);
            const version = versionOf(name);
            yield* kept(kind, key, ref.repo.host, read, asked, pace).pipe(
              Effect.catch((failure) =>
                // A host pause can refuse a request before it is sent.
                Effect.flatMap(now, (at) =>
                  version !== versionOf(name)
                    ? Effect.void
                    : updatePart(name, (slot) =>
                        slot.held !== null || slot.failure !== null
                          ? slot
                          : { ...slot, failure: { failure, at } },
                      ),
                ),
              ),
            );
          });
        const detailRead = (ref: PrRef, kind: DetailPart): ShownRead<unknown> => ({
          kind,
          ref,
          key: prKey(ref),
          read:
            kind === "detail"
              ? hosts.detail(ref)
              : kind === "activity"
                ? hosts.activity(ref)
                : hosts.breakdown(ref),
          pace: () => READ_GAP,
        });

        const detailCheck = (ref: PrRef) =>
          Effect.gen(function* () {
            const key = prKey(ref);
            const slotsBefore = yield* SubscriptionRef.get(partSlots);
            const before = detailOf(slotsBefore, ref).detail.held;
            if (before === null) {
              // Cold open: fetch detail, activity, and breakdown concurrently.
              yield* Effect.all(
                [
                  readShown(detailRead(ref, "detail"), "paced"),
                  readShown(detailRead(ref, "activity"), "paced"),
                  readShown(detailRead(ref, "breakdown"), "paced"),
                ],
                { concurrency: 3, discard: true },
              );
              return;
            }
            const read = (yield* SubscriptionRef.get(state)).reads.get(key);
            const status = read === undefined ? undefined : Option.getOrUndefined(read.status);
            const moved =
              status !== undefined &&
              (read?.readAt ?? 0) >= before.readAt &&
              (status.state !== before.value.state || !sameHead(before.value.head, status.head));
            // On Bitbucket right after the status, whose answers it shares.
            const pace = () =>
              isSettled(before.value.state)
                ? MERGED_GAP
                : isGitHub(ref)
                  ? READ_GAP
                  : (read?.readAt ?? 0) > before.readAt
                    ? Duration.zero
                    : AFTER_STATUS_GAP;
            yield* readShown({ ...detailRead(ref, "detail"), pace }, moved ? "now" : "paced");
            const slotsAfter = yield* SubscriptionRef.get(partSlots);
            const afterDetail = detailOf(slotsAfter, ref);
            const after = afterDetail.detail.held;
            const updated = after?.value.updatedAt !== before.value.updatedAt;
            const headChanged = after !== null && !sameHead(before.value.head, after.value.head);
            yield* Effect.all(
              [
                readShown({ ...detailRead(ref, "activity"), pace }, updated ? "now" : "paced"),
                readShown({ ...detailRead(ref, "breakdown"), pace }, headChanged ? "now" : "paced"),
              ],
              { concurrency: 2, discard: true },
            );
          });
        const shownCheck = Effect.gen(function* () {
          const all = yield* SubscriptionRef.get(partSlots);
          yield* Effect.forEach(
            [...all],
            ([, slot]) => {
              const shown = slot.shown?.read;
              if (shown === undefined || shown.kind === "activity" || shown.kind === "breakdown")
                return Effect.void;
              if (shown.kind === "detail") return detailCheck(shown.ref);
              return readShown(shown, "paced");
            },
            { concurrency: SHOWN_AT_ONCE, discard: true },
          );
        });
        const detailNow = yield* pace.every(CHECKS_GAP, onPace(shownCheck), undefined);

        const holdPart = (read: ShownRead<unknown>) => {
          const name = shownName(read);
          return Effect.acquireRelease(
            updatePart(name, (slot) => ({
              ...slot,
              shown: { read, count: (slot.shown?.count ?? 0) + 1 },
            })),
            () =>
              updatePart(name, (slot) => {
                const count = (slot.shown?.count ?? 1) - 1;
                return { ...slot, shown: count > 0 ? { read, count } : undefined };
              }),
          );
        };
        // A running poll has already picked its PRs. Read this one when it opens.
        const showDetail = (ref: PrRef) =>
          Effect.forEach(detailParts, (part) => holdPart(detailRead(ref, part)), {
            discard: true,
          }).pipe(Effect.andThen(Effect.forkIn(detailCheck(ref), layerScope)), Effect.asVoid);
        const refreshDetail = (ref: PrRef, selected: readonly DetailPart[] = detailParts) =>
          Effect.forEach(selected, (part) => readShown(detailRead(ref, part), "now"), {
            concurrency: selected.length,
            discard: true,
          });
        const showRead = <A>(shown: ShownRead<A>) => {
          const entry = shown as ShownRead<unknown>;
          return holdPart(entry).pipe(
            Effect.andThen(Effect.forkIn(readShown(entry, "paced"), layerScope)),
            Effect.asVoid,
          );
        };
        const refreshShown = (ref: PrRef, kind?: string) =>
          Effect.gen(function* () {
            const all = [...(yield* SubscriptionRef.get(partSlots)).values()].flatMap(
              ({ shown }) =>
                shown !== undefined &&
                prKey(shown.read.ref) === prKey(ref) &&
                (kind === undefined
                  ? !detailParts.some((part) => part === shown.read.kind)
                  : shown.read.kind === kind)
                  ? [shown.read]
                  : [],
            );
            yield* Effect.forEach(all, (shown) => readShown(shown, "now"), {
              concurrency: SHOWN_AT_ONCE,
              discard: true,
            });
          });

        const accessChanged = (host?: Host) =>
          Effect.gen(function* () {
            yield* hosts.clearAccess?.(host) ?? Effect.void;
            revisions = { ...emptyPrReadCache, scope: access() + 1 };
            yield* Ref.set(badgesUntil, new Map());
            const expired = (failure: HostFailure) =>
              failure.host === host && permissionFailure(failure);
            const forget = (read: PrRead) => ({
              ...fresh(read.ref),
              ...(Option.isSome(read.failure) && !expired(read.failure.value)
                ? { askedAt: read.askedAt, failures: read.failures, retryAt: read.retryAt }
                : {}),
            });
            yield* SubscriptionRef.update(partSlots, (all) => {
              unshownCount = 0;
              unshownBytes = 0;
              return new Map(
                [...all].flatMap(([name, slot]) =>
                  slot.shown === undefined ? [] : [[name, { ...empty, shown: slot.shown }]],
                ),
              );
            });
            yield* SubscriptionRef.update(state, (current) => ({
              ...current,
              hosts: new Map([...current.hosts].filter(([, hold]) => !expired(hold.failure))),
              reads: new Map([...current.reads].map(([key, read]) => [key, forget(read)])),
            }));
            yield* SubscriptionRef.set(cache, revisions);
            yield* PubSub.publish(accessChanges, { host });
            yield* detailNow.pipe(Effect.ignore, Effect.forkIn(layerScope));
            yield* showNow.pipe(Effect.ignore, Effect.forkIn(layerScope));
          });

        const staleParts = (ref: PrRef, kinds: readonly string[]) => {
          if (kinds.length === 0) return Effect.void;
          const names = kinds.map((kind) => `${kind}:${prKey(ref)}`);
          bump(names);
          return SubscriptionRef.update(partSlots, (all) => {
            let next: Map<string, ReadSlot> | undefined;
            for (const name of names) {
              const slot = all.get(name);
              if (slot === undefined) continue;
              next ??= new Map(all);
              next.set(name, { ...slot, failure: null, failures: 0, retryAt: 0 });
            }
            return next ?? all;
          });
        };

        return PrLane.of({
          cache: SubscriptionRef.changes(cache),
          access,
          accessChanged,
          accessChanges: Stream.fromPubSub(accessChanges),
          showRead,
          refreshShown,
          shownReads: SubscriptionRef.changes(partSlots).pipe(
            Stream.map(
              (all) =>
                new Map(
                  [...all].flatMap(([name, slot]) =>
                    slot.shown === undefined ? [] : [[name, visible(name, slot)]],
                  ),
                ),
            ),
          ),
          showDetail,
          refreshDetail,
          lastFailure: (kind, key) =>
            Effect.map(SubscriptionRef.get(partSlots), (all) => all.get(`${kind}:${key}`)?.failure),
          lastKept: <A>(kind: string, key: string) =>
            Effect.map(
              SubscriptionRef.get(partSlots),
              (all) =>
                (visible(`${kind}:${key}`, all.get(`${kind}:${key}`)).held ?? undefined) as
                  | Held<A>
                  | undefined,
            ),
          written: (ref, parts) =>
            Effect.gen(function* () {
              yield* staleParts(ref, parts);
              yield* SubscriptionRef.set(cache, revisions);
              yield* PubSub.publish(movedHosts, ref.repo.host);
            }),
          moved: Stream.fromPubSub(movedHosts),
          details: SubscriptionRef.changes(partSlots).pipe(
            Stream.map(
              (all) =>
                new Map(
                  [...all.values()].flatMap(({ shown }) =>
                    shown?.read.kind === "detail"
                      ? [[shown.read.key, detailOf(all, shown.read.ref)]]
                      : [],
                  ),
                ),
            ),
          ),
          invalidate: (ref, expectedHead, parts) =>
            Effect.gen(function* () {
              const key = prKey(ref);
              // A write names what it touched. A push can change every part.
              const kinds =
                parts ??
                [...(yield* SubscriptionRef.get(partSlots)).keys()].flatMap((name) =>
                  name.endsWith(`:${key}`) ? [name.slice(0, -key.length - 1)] : [],
                );
              yield* staleParts(ref, kinds);
              bump([`status:${key}`]);
              const at = yield* now;
              const clear = (read: PrRead): PrRead => {
                const supersededHead =
                  read.expectedHead ??
                  Option.getOrUndefined(read.status)?.head ??
                  read.supersededHead;
                const {
                  expectedHead: _expected,
                  supersededHead: _superseded,
                  pushedAt: _pushed,
                  badge: _badge,
                  confirm: _confirm,
                  ...kept
                } = read;
                return {
                  ...kept,
                  status: Option.none(),
                  readAt: null,
                  ...(expectedHead === undefined ? {} : { expectedHead, pushedAt: at }),
                  ...(expectedHead !== undefined && supersededHead !== undefined
                    ? { supersededHead }
                    : {}),
                  retryAt: 0,
                };
              };
              yield* SubscriptionRef.update(state, (s) => {
                const reads = new Map(s.reads);
                const read = reads.get(key);
                if (read !== undefined) reads.set(key, clear(read));
                return { ...s, reads };
              });
              yield* SubscriptionRef.set(cache, revisions);
              yield* PubSub.publish(movedHosts, ref.repo.host);
              // Read again in its turn, in the background: the caller waits for no read.
              yield* FiberMap.run(
                turns,
                key,
                inTurn(ref, true).pipe(
                  Effect.catch((failure) =>
                    Effect.logInfo("PR status waits for its next read", failure),
                  ),
                ),
              );
            }),
          hold: holdRead,
          show,
          refresh,
          refreshInTurn: (ref) => inTurn(ref, false),
          kept,
          detail: (ref, asked) =>
            kept("detail", prKey(ref), ref.repo.host, hosts.detail(ref), asked, ({ state }) =>
              isSettled(state) ? MERGED_GAP : READ_GAP,
            ),
          reads: SubscriptionRef.changes(state).pipe(
            Stream.map((s) => {
              const out = new Map<string, PrRead>();
              for (const [key, read] of s.reads) {
                if (!s.holders.has(key)) continue;
                const hostUntil = s.hosts.get(read.ref.repo.host)?.until ?? 0;
                out.set(key, hostUntil > read.retryAt ? { ...read, retryAt: hostUntil } : read);
              }
              return out;
            }),
          ),
        });
      }),
    );
  }
  static readonly layer = PrLane.layerWithTell(() => Effect.void);
}

/** Whether a read learned something: a status, or why it failed. */
const learned = (read: PrRead) => Option.isSome(read.status) || Option.isSome(read.failure);

/** The host failure in a read's cause; one that holds a defect, or no failure, dies with it. */
export const failureIn = <E>(cause: Cause.Cause<E>): Effect.Effect<E> =>
  Option.match(Cause.hasDies(cause) ? Option.none<E>() : Cause.findErrorOption(cause), {
    onNone: () => Effect.orDie(Effect.failCause(cause)),
    onSome: Effect.succeed,
  });
