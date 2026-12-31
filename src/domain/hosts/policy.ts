// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/source-control-core/src/server/SourceControlRateLimit.ts, packages/source-control-github/src/server/GitHubQuota.ts, packages/source-control-github/src/server/GitHubRequestPolicy.ts (CONCURRENCY), packages/source-control-bitbucket/src/server/BitbucketApi.ts (CONCURRENCY) and packages/source-control-github/src/server/GitHubRest.ts (revalidated reads).
//
// What every request to a host keeps to, per host and account (`scope`, the
// credential's fingerprint): at most 8 requests at once to GitHub and 4 to
// Bitbucket; after a refusal for its limits, background requests pause until
// the time the host named, else 30 s doubling to 15 min; GitHub's last 10% of
// each quota stays for the person's own acts and reads (`Interactive`); and a
// GitHub read sends the ETag of its last answer, so an unchanged one comes
// back as a 304, which GitHub doesn't charge. Bitbucket charges every answer
// (1,000 an hour), so its background reads share answers for a while instead.
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import { type HostFailure, RateLimited } from "./failures.ts";
import type { Host } from "./repo.ts";

/** The person's own act or read, or a write's own check: it may spend the
 * quota's reserve and goes out while background reads are paused. */
export const Interactive = Context.Reference<boolean>("@matter/code/Interactive", {
  defaultValue: () => false,
});

/** Requests in flight at once: GitHub's secondary limits penalize bursts, and
 * a sweep over many branches would reach Bitbucket as one burst of lookups. */
export const CONCURRENCY: Readonly<Record<Host, number>> = {
  "github.com": 8,
  "bitbucket.org": 4,
};

const FALLBACK_COOLDOWN_MS = 30_000;
const MAX_FALLBACK_COOLDOWN_MS = 15 * 60_000;
/** The pause after `attempt` refusals in a row when the host named no time. */
export const fallbackCooldownMs = (attempt: number): number =>
  Math.min(FALLBACK_COOLDOWN_MS * 2 ** Math.max(0, attempt - 1), MAX_FALLBACK_COOLDOWN_MS);

/** The share of each GitHub quota background reads leave to the person. */
export const RESERVE_RATIO = 0.1;
/** ETags kept, their byte budget, and for how long: a read polled less often pays for itself again. */
const VALIDATORS = 512;
const VALIDATOR_MAX_BYTES = 32 * 1024 * 1024;
const VALIDATOR_MS = 60 * 60_000;

/** When a host's `Retry-After` says to ask again: seconds, or an HTTP date. */
export const retryAtFromHeader = (value: string | undefined, now: number): number | undefined => {
  if (value === undefined) return undefined;
  const normalized = value.trim();
  if (/^\d+$/u.test(normalized)) {
    const retryAt = now + Number(normalized) * 1_000;
    return Number.isSafeInteger(retryAt) ? retryAt : undefined;
  }
  const retryAt = Date.parse(normalized);
  return Number.isFinite(retryAt) && retryAt > now ? retryAt : undefined;
};

/** Whether the lane repeats this read on its own pace: such reads alone may
 * share an answer. What anyone asks for is asked of the host, for the rest too. */
export const OnPace = Context.Reference<boolean>("@matter/code/OnPace", {
  defaultValue: () => false,
});

/** How a read on its pace may share an answer: one asked less than `lasts`
 * ago under the same `mark`, what it depends on (unsaid, it is asked). A
 * `fresh` one always asks. */
export interface Share {
  readonly lasts: number;
  readonly mark?: string | undefined;
  readonly fresh?: boolean;
}

/** How a request's answer is shared; by default it isn't. */
export const Sharing = Context.Reference<Share | undefined>("@matter/code/Sharing", {
  defaultValue: () => undefined,
});

/** Set once a read took an answer shared, so what it read is older than itself. */
export const Shares = Context.Reference<Ref.Ref<boolean> | undefined>("@matter/code/Shares", {
  defaultValue: () => undefined,
});

/** An answer shared, on its way or here. */
interface Shared {
  readonly until: number;
  readonly mark: string | undefined;
  readonly answer: Deferred.Deferred<unknown, HostFailure>;
}

interface Pause {
  readonly attempt: number;
  readonly retryAt: number;
}

interface Quota {
  readonly limit: number;
  readonly remaining: number;
  readonly resetAtMs: number;
}

/** A read's last answer: sent back to the host as `If-None-Match`. */
export interface Validator {
  readonly etag: string;
  readonly text: string;
  /** Its next page's link: a 304 need not repeat it. */
  readonly link: string | undefined;
  readonly at: number;
  readonly bytes: number;
  readonly json?: unknown;
}

const quotaOf = (headers: Readonly<Record<string, string | undefined>>) => {
  const resource = headers["x-ratelimit-resource"]?.trim();
  const limit = Number(headers["x-ratelimit-limit"]);
  const remaining = Number(headers["x-ratelimit-remaining"]);
  const reset = Number(headers["x-ratelimit-reset"]);
  if (
    !resource ||
    !Number.isFinite(limit) ||
    limit <= 0 ||
    !Number.isFinite(remaining) ||
    remaining < 0 ||
    !Number.isFinite(reset)
  )
    return null;
  return { resource, limit, remaining, resetAtMs: reset * 1_000 };
};

export class HostPolicy extends Context.Service<
  HostPolicy,
  {
    /** Refuses a request before it is sent: a background one while its host
     * and account are paused, or while the quota it spends is in its reserve;
     * the person's own only once the quota is spent. */
    readonly admit: (
      scope: string,
      host: Host,
      resource: string,
    ) => Effect.Effect<void, RateLimited>;
    /** Runs one request in one of the host's slots. */
    readonly slot: (
      host: Host,
    ) => <A, E, R>(self: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    /** The host refused for its limits: pauses background requests until
     * `said`, or the doubling fallback, and answers the failure. */
    readonly limited: (
      scope: string,
      host: Host,
      said: number | undefined,
    ) => Effect.Effect<RateLimited>;
    /** An answer that worked: the next refusal starts the fallback again. */
    readonly answered: (scope: string) => Effect.Effect<void>;
    /** GitHub's quota as an answer's headers say it. */
    readonly observe: (
      scope: string,
      headers: Readonly<Record<string, string | undefined>>,
    ) => Effect.Effect<void>;
    readonly validator: (scope: string, url: string) => Effect.Effect<Validator | undefined>;
    readonly touch: (scope: string, url: string) => Effect.Effect<void>;
    readonly keep: (
      scope: string,
      url: string,
      answer: {
        readonly etag: string;
        readonly text: string;
        readonly link: string | undefined;
        readonly json?: unknown;
      },
    ) => Effect.Effect<void>;
    /** `read`, or the answer the last one shared as `name`. */
    readonly shared: <A, R>(
      name: string,
      share: Share,
      read: Effect.Effect<A, HostFailure, R>,
    ) => Effect.Effect<A, HostFailure, R>;
    /** Whether a read now would be answered as `name` at once. */
    readonly shares: (name: string) => Effect.Effect<boolean>;
    /** Shares nothing read before now: something was written. */
    readonly unshare: Effect.Effect<void>;
  }
>()("@matter/code/HostPolicy") {
  static readonly layer = Layer.effect(
    HostPolicy,
    Effect.gen(function* () {
      const slots = {
        "github.com": yield* Semaphore.make(CONCURRENCY["github.com"]),
        "bitbucket.org": yield* Semaphore.make(CONCURRENCY["bitbucket.org"]),
      } satisfies Record<Host, Semaphore.Semaphore>;
      const pauses = yield* Ref.make<ReadonlyMap<string, Pause>>(new Map());
      const quotas = yield* Ref.make<ReadonlyMap<string, Quota>>(new Map());
      const validators = yield* Ref.make<{
        readonly map: ReadonlyMap<string, Validator>;
        readonly bytes: number;
      }>({ map: new Map(), bytes: 0 });
      const answers = new Map<string, Shared>();
      const mayShare = Effect.zipWith(OnPace, Interactive, (paced, asked) => paced && !asked);
      const quotaKey = (scope: string, resource: string) => `${scope}\0${resource}`;
      const validatorKey = (scope: string, url: string) => `${scope}\0${url}`;

      return HostPolicy.of({
        shared: (name, { lasts, mark, fresh }, read) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            for (const [key, { until }] of answers) if (until <= now) answers.delete(key);
            const last = answers.get(name);
            const asks = fresh === true || mark === undefined || !(yield* mayShare);
            if (!asks && last !== undefined && last.mark === mark) {
              const shares = yield* Shares;
              if (shares !== undefined) yield* Ref.set(shares, true);
              return (yield* Deferred.await(last.answer)) as never;
            }
            const answer = yield* Deferred.make<unknown, HostFailure>();
            const mine: Shared = { until: now + lasts, mark, answer };
            answers.set(name, mine);
            return yield* read.pipe(
              Effect.onExit((exit) => {
                if (exit._tag === "Failure" && answers.get(name) === mine) answers.delete(name);
                return Deferred.done(answer, exit);
              }),
            );
          }),
        shares: (name) =>
          Effect.gen(function* () {
            const last = answers.get(name);
            if (last === undefined || !(yield* mayShare)) return false;
            return (
              last.until > (yield* Clock.currentTimeMillis) && Deferred.isDoneUnsafe(last.answer)
            );
          }),
        unshare: Effect.sync(() => answers.clear()),
        admit: (scope, host, resource) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const interactive = yield* Interactive;
            const pause = (yield* Ref.get(pauses)).get(scope);
            if (!interactive && pause !== undefined && pause.retryAt > now)
              return yield* new RateLimited({ host, retryAt: pause.retryAt });
            const quota = (yield* Ref.get(quotas)).get(quotaKey(scope, resource));
            if (quota === undefined || quota.resetAtMs <= now) return;
            const floor = interactive ? 1 : quota.limit * RESERVE_RATIO;
            if (quota.remaining >= floor) return;
            return yield* new RateLimited({ host, retryAt: quota.resetAtMs });
          }),
        slot: (host) => slots[host].withPermits(1),
        limited: (scope, host, said) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const pause = yield* Ref.modify(pauses, (current) => {
              const previous = current.get(scope);
              const attempt = (previous?.attempt ?? 0) + 1;
              const proposed =
                said !== undefined && said > now ? said : now + fallbackCooldownMs(attempt);
              const retryAt =
                previous !== undefined && previous.retryAt > now
                  ? Math.max(previous.retryAt, proposed)
                  : proposed;
              const next = { attempt, retryAt };
              return [next, new Map(current).set(scope, next)] as const;
            });
            return new RateLimited({ host, retryAt: pause.retryAt });
          }),
        answered: (scope) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            // A pause still running stays: an answer that started before it
            // says nothing of the host now.
            yield* Ref.update(pauses, (current) => {
              const previous = current.get(scope);
              if (previous === undefined || previous.retryAt > now) return current;
              const next = new Map(current);
              next.delete(scope);
              return next;
            });
          }),
        observe: (scope, headers) =>
          Ref.update(quotas, (current) => {
            const quota = quotaOf(headers);
            if (quota === null) return current;
            const key = quotaKey(scope, quota.resource);
            const previous = current.get(key);
            // Regional answers can raise the balance within a window; an
            // older window never replaces a newer one.
            if (previous !== undefined && quota.resetAtMs < previous.resetAtMs) return current;
            return new Map(current).set(key, {
              limit: quota.limit,
              remaining: quota.remaining,
              resetAtMs: quota.resetAtMs,
            });
          }),
        validator: (scope, url) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const kept = (yield* Ref.get(validators)).map.get(validatorKey(scope, url));
            return kept !== undefined && now - kept.at < VALIDATOR_MS ? kept : undefined;
          }),
        touch: (scope, url) =>
          Effect.gen(function* () {
            const at = yield* Clock.currentTimeMillis;
            yield* Ref.update(validators, (current) => {
              const key = validatorKey(scope, url);
              const existing = current.map.get(key);
              if (existing === undefined) return current;
              const next = new Map(current.map);
              next.delete(key);
              next.set(key, { ...existing, at });
              return { map: next, bytes: current.bytes };
            });
          }),
        keep: (scope, url, answer) =>
          Effect.gen(function* () {
            const at = yield* Clock.currentTimeMillis;
            const entryBytes = answer.text.length * 2;
            yield* Ref.update(validators, (current) => {
              const key = validatorKey(scope, url);
              const previous = current.map.get(key);
              if (entryBytes > VALIDATOR_MAX_BYTES) {
                if (previous === undefined) return current;
                const next = new Map(current.map);
                next.delete(key);
                return { map: next, bytes: current.bytes - previous.bytes };
              }
              const next = new Map(current.map);
              let totalBytes = current.bytes - (previous?.bytes ?? 0) + entryBytes;
              next.delete(key);
              next.set(key, { ...answer, at, bytes: entryBytes });
              // The least recently used goes first, within count and byte caps.
              while (next.size > VALIDATORS || totalBytes > VALIDATOR_MAX_BYTES) {
                const oldest = next.keys().next().value;
                if (oldest === undefined) break;
                const evicted = next.get(oldest);
                next.delete(oldest);
                totalBytes -= evicted?.bytes ?? 0;
              }
              return { map: next, bytes: totalBytes };
            });
          }),
      });
    }),
  );
}
