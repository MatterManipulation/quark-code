// One request to a host's API, its answer decoded by a schema and its
// failures in the closed set of `failures.ts`. A credential goes only to its
// host's API, whose address is Code's own and never one a remote or a page
// gave: every address, a next page's included, is checked against it before
// the request is sent, and a redirect is never followed. What a host says
// back reaches no failure with the credential in it. Each request keeps to
// `policy.ts`: its host's slots, pauses, quota reserve and ETags.
import { createHash } from "node:crypto";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type { Account } from "../prs/model.ts";
import { bitbucketScopes, githubPermissionWords } from "./connection-needs.ts";
import {
  HostAnswerUnreadable,
  type HostFailure,
  HostRefused,
  HostUnreachable,
  NotOnHost,
  RateLimited,
  SignedOut,
} from "./failures.ts";
import { Http, type HttpAnswer } from "./http.ts";
import { HostPolicy, retryAtFromHeader, Sharing } from "./policy.ts";
import type { Host } from "./repo.ts";

/** Each host's API: the only origin its credentials go to. */
export const API_BASES: Readonly<Record<Host, string>> = {
  "github.com": "https://api.github.com",
  "bitbucket.org": "https://api.bitbucket.org/2.0",
};

/** What a request carries to its host: the Authorization header's value, and
 * every form of the secret in it (a raw token, its Basic encoding) that no
 * failure may repeat. */
export interface Credential {
  readonly host: Host;
  readonly authorization: Redacted.Redacted<string>;
  readonly secrets: readonly Redacted.Redacted<string>[];
}

/** Who a sign-in is, and whether the host said it lacks what Code needs. */
export interface Viewed {
  readonly account: Account;
  readonly lacksCodeNeeds: boolean;
}

/** One request, its whole answer read, takes no longer. */
const TIMEOUT = Duration.seconds(30);
/** A diff or a file, which can run to megabytes: T3's `DIFF_TIMEOUT`. */
const RAW_TIMEOUT = Duration.seconds(60);
/** A longer answer is refused as it arrives: no host's read of a pull request is near it. */
const MAX_BODY_BYTES = 8 * 1024 * 1024;
/** A host that limits Code without saying until when, with no policy to
 * count its refusals: the policy's first wait. */
const UNSAID_WAIT_MS = 30_000;
/** Pages of one list Code reads; a longer list fails rather than hide what's past it. */
const MAX_PAGES = 20;
const SAID_LENGTH = 200;

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** The host's reason, from its body as either host writes it, without the credential. */
const saidOf = (body: unknown, secrets: readonly string[]): string => {
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const error = record.error;
  const nested =
    typeof error === "object" && error !== null
      ? (error as Record<string, unknown>).message
      : undefined;
  const said = [record.message, nested, body].find((each) => typeof each === "string") ?? "";
  const untold = secrets.reduce(
    (text, secret) => (secret ? text.split(secret).join("…") : text),
    said,
  );
  return untold.slice(0, SAID_LENGTH);
};

/** A host's refusal in an answer that worked as HTTP (GitHub's GraphQL
 * errors): its words without the credential and cut short, as a non-2xx's. */
export const refusedIn = (credential: Credential, words: string): HostRefused =>
  new HostRefused({
    host: credential.host,
    status: 200,
    said: saidOf(words, credential.secrets.map(Redacted.value)),
  });

/** A GraphQL answer without what was asked: its errors' words, as a refusal. */
export const graphqlRefused = (
  credential: Credential,
  errors: readonly { readonly message: string }[] | undefined,
): HostRefused =>
  refusedIn(
    credential,
    errors?.map((each) => each.message).join("; ") ?? "GitHub answered nothing",
  );

/** When a host that limited Code takes requests again, if it said:
 * `Retry-After`, else GitHub's quota reset. */
export const retryAtOf = (
  headers: Readonly<Record<string, string | undefined>>,
  now: number,
): number | undefined => {
  const after = retryAtFromHeader(headers["retry-after"], now);
  if (after !== undefined) return after;
  const reset = Number(headers["x-ratelimit-reset"]);
  if (Number.isFinite(reset) && reset * 1000 > now) return reset * 1000;
  return undefined;
};

/** Whether GitHub's GraphQL said, in an answer that worked as HTTP, that it
 * limited Code: T3's `isRateLimited` for GraphQL errors (an error of type
 * `RATE_LIMITED`, one saying the limit was exceeded, or none left in the
 * quota beside any error). */
export const graphqlLimited = (
  headers: Readonly<Record<string, string | undefined>>,
  body: unknown,
): boolean => {
  const errors =
    typeof body === "object" && body !== null ? (body as { errors?: unknown }).errors : undefined;
  if (!Array.isArray(errors) || errors.length === 0) return false;
  return (
    headers["x-ratelimit-remaining"] === "0" ||
    errors.some((error: unknown) => {
      const { type, message } = (typeof error === "object" && error !== null ? error : {}) as {
        type?: unknown;
        message?: unknown;
      };
      return (
        type === "RATE_LIMITED" ||
        (typeof message === "string" && /rate limit (already )?exceeded/i.test(message))
      );
    })
  );
};

/** One credential's fingerprint, keeping no Authorization value: its host
 * and account for the policy, and for caches by sign-in. */
export const credentialKey = (credential: Credential): string =>
  `${credential.host}:${createHash("sha256").update(Redacted.value(credential.authorization)).digest("hex")}`;

/** A non-2xx answer as one of the closed set. GitHub's limits answer 403 or
 * 429; its secondary limits say so only in words. */
const failureOf = (
  host: Host,
  response: HttpAnswer,
  body: unknown,
  secrets: readonly string[],
  now: number,
): HostFailure => {
  const { status, headers } = response;
  const said = saidOf(body, secrets);
  if (status >= 300 && status < 400)
    return new HostRefused({
      host,
      status,
      said: "It answered with a redirect, which Code doesn't follow",
    });
  if (status === 401) return new SignedOut({ host });
  if (
    status === 429 ||
    (status === 403 &&
      (headers["x-ratelimit-remaining"] === "0" ||
        headers["retry-after"] !== undefined ||
        /secondary rate limit|abuse/i.test(said)))
  )
    return new RateLimited({ host, retryAt: retryAtOf(headers, now) ?? now + UNSAID_WAIT_MS });
  if (status === 404) return new NotOnHost({ host });
  const accepted = host === "github.com" ? headers["x-accepted-github-permissions"] : undefined;
  const required = accepted
    ? githubPermissionWords(accepted)
    : host === "github.com"
      ? headers["x-accepted-oauth-scopes"]
      : status === 403 && said === "Your credentials lack one or more required privilege scopes."
        ? bitbucketScopes
        : undefined;
  const retryAt = retryAtFromHeader(headers["retry-after"], now);
  return new HostRefused({
    host,
    status,
    said,
    ...(required ? { required: saidOf({ message: required }, secrets) } : {}),
    ...(retryAt === undefined ? {} : { retryAt }),
  });
};

/** An answer: its decoded body and the headers that page lists. */
export interface Answer<A> {
  readonly body: A;
  readonly headers: Readonly<Record<string, string | undefined>>;
}

const API_ORIGINS: Readonly<Record<Host, string>> = {
  "github.com": new URL(API_BASES["github.com"]).origin,
  "bitbucket.org": new URL(API_BASES["bitbucket.org"]).origin,
};

/** Whether `url` is under the host's API. */
const isOwn = (host: Host, url: string): boolean =>
  URL.canParse(url) && new URL(url).origin === API_ORIGINS[host];

/** What a raw read asks for: GitHub's diff or raw file, and how much of it. */
export interface RawRead {
  readonly accept: string;
  readonly maxBytes: number;
}

/** A raw read's text, and whether it stopped at its limit. */
export interface RawAnswer {
  readonly text: string;
  readonly cut: boolean;
}

/** One exchange with the credential's host: its admission, slot, ETag and
 * failures as every request has them. `raw` reads the body as text, cut at
 * its limit, in place of JSON. */
const exchanged = (
  credential: Credential,
  method: Method,
  path: string,
  body: unknown,
  raw: RawRead | undefined,
  revalidates: (json: unknown) => boolean = () => true,
) => {
  const written = body === undefined ? undefined : JSON.stringify(body);
  return Effect.gen(function* () {
    const { host } = credential;
    const url = path.startsWith("https://") ? path : `${API_BASES[host]}${path}`;
    const unreachable = (cause: unknown) => new HostUnreachable({ host, cause });
    if (!isOwn(host, url)) return yield* unreachable(new Error(`${url} isn't ${host}'s API`));
    const secrets = credential.secrets.map(Redacted.value);
    const http = yield* Http;
    const policy = Option.getOrUndefined(yield* Effect.serviceOption(HostPolicy));
    const scope = credentialKey(credential);
    const admit =
      policy?.admit(scope, host, path === "/graphql" ? "graphql" : "core") ?? Effect.void;
    yield* admit;
    // An answer in another form is another answer: its ETag is kept apart.
    const kept = raw === undefined ? url : `${url} ${raw.accept}`;
    // Polled GitHub reads revalidate: an unchanged answer costs nothing.
    const validator =
      policy !== undefined && method === "GET" && host === "github.com"
        ? yield* policy.validator(scope, kept)
        : undefined;
    const accept =
      raw?.accept ?? (host === "github.com" ? "application/vnd.github+json" : "application/json");
    const request = http
      .send(
        {
          method,
          url,
          headers: {
            authorization: Redacted.value(credential.authorization),
            accept,
            "user-agent": "Matter-Code",
            ...(host === "github.com" ? { "x-github-api-version": "2022-11-28" } : {}),
            ...(validator === undefined ? {} : { "if-none-match": validator.etag }),
          },
          ...(written === undefined ? {} : { body: written }),
        },
        raw?.maxBytes ?? MAX_BODY_BYTES,
        raw === undefined ? "fail" : "cut",
      )
      .pipe(
        Effect.timeout(raw === undefined ? TIMEOUT : RAW_TIMEOUT),
        Effect.mapError(unreachable),
      );
    // In one of the host's slots: admitted again once the slot is had (a
    // pause or the quota's reserve may have come while it waited), and what
    // the answer says of the host's limits published before the slot goes,
    // so a request waiting for it never goes out past them.
    const exchange = Effect.gen(function* () {
      if (policy !== undefined) yield* admit;
      const response = yield* request;
      if (policy !== undefined && host === "github.com")
        yield* policy.observe(scope, response.headers);
      const unchanged = validator !== undefined && response.status === 304;
      const text = unchanged ? validator.text : response.text;
      const refused = !unchanged && (response.status < 200 || response.status >= 300);
      // A raw answer is JSON only where the host refused it; a 304 reuses the parsed JSON.
      const json: unknown =
        unchanged && raw === undefined && "json" in validator
          ? validator.json
          : text && (raw === undefined || refused)
            ? yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
                Effect.orElseSucceed(() => text),
              )
            : raw === undefined
              ? null
              : text;
      if (refused || (host === "github.com" && graphqlLimited(response.headers, json))) {
        const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
        const failure = refused
          ? failureOf(host, response, json, secrets, now)
          : new RateLimited({
              host,
              retryAt: retryAtOf(response.headers, now) ?? now + UNSAID_WAIT_MS,
              maybeDone: true,
            });
        if (failure._tag === "RATE_LIMITED" && policy !== undefined) {
          const paused = yield* policy.limited(scope, host, retryAtOf(response.headers, now));
          return yield* refused
            ? paused
            : new RateLimited({ host, retryAt: paused.retryAt, maybeDone: true });
        }
        return yield* failure;
      }
      return { response, unchanged, text, json };
    });
    // A write on Bitbucket, whatever came of it, may change what its reads share.
    const { response, unchanged, text, json } = yield* policy === undefined
      ? exchange
      : host === "bitbucket.org" && method !== "GET"
        ? Effect.ensuring(policy.slot(host)(exchange), policy.unshare)
        : policy.slot(host)(exchange);
    // A cut answer isn't the host's whole one: it is never revalidated.
    const cut = !unchanged && response.cut === true;
    if (policy !== undefined) {
      yield* policy.answered(scope);
      const etag = response.headers.etag;
      if (unchanged) yield* policy.touch(scope, kept);
      else if (
        !cut &&
        etag !== undefined &&
        method === "GET" &&
        host === "github.com" &&
        revalidates(json)
      ) {
        yield* policy.keep(scope, kept, {
          etag,
          text,
          link: response.headers.link,
          ...(raw === undefined ? { json } : {}),
        });
      }
    }
    return {
      json,
      text,
      cut,
      headers:
        unchanged && validator !== undefined
          ? { ...response.headers, link: validator.link }
          : response.headers,
    };
  });
};

const sharedAs = (credential: Credential, path: string) => `${credentialKey(credential)} ${path}`;

/** Whether a read on its pace has `path`'s answer to share now. */
export const isShared = (credential: Credential, path: string): Effect.Effect<boolean> =>
  Effect.flatMap(
    Effect.serviceOption(HostPolicy),
    Option.match({
      onNone: () => Effect.succeed(false),
      onSome: (policy) => policy.shares(sharedAs(credential, path)),
    }),
  );

/**
 * Sends one request to the credential's host and decodes its answer with
 * `schema`. `path` is under the API, or a next page's full address, which is
 * refused unless it is the API's own. Fields the host adds are ignored: its
 * answers carry far more than Code reads.
 */
export const send = <A, I>(
  credential: Credential,
  method: Method,
  path: string,
  schema: Schema.Codec<A, I>,
  body?: unknown,
  /** Whether an unchanged ETag may stand for this answer later; by default it may. */
  revalidates?: (json: unknown) => boolean,
): Effect.Effect<Answer<A>, HostFailure, Http> =>
  Effect.gen(function* () {
    const asked = exchanged(credential, method, path, body, undefined, revalidates);
    const policy = Option.getOrUndefined(yield* Effect.serviceOption(HostPolicy));
    const share = yield* Sharing;
    const { json, headers } = yield* share === undefined || policy === undefined
      ? asked
      : policy.shared(sharedAs(credential, path), share, asked);
    const decoded = yield* Schema.decodeUnknownEffect(schema)(json).pipe(
      Effect.mapError((cause) => new HostAnswerUnreadable({ host: credential.host, cause })),
    );
    return { body: decoded, headers };
  }).pipe(Effect.withSpan("HostApi.send"));

/** Reads `path` as text, in the form `read.accept` names: a diff, a raw
 * file. Past `read.maxBytes` it answers what came before, saying it was cut. */
export const sendRaw = (
  credential: Credential,
  path: string,
  read: RawRead,
): Effect.Effect<RawAnswer, HostFailure, Http> =>
  Effect.map(exchanged(credential, "GET", path, undefined, read), ({ text, cut }) => ({
    text,
    cut,
  })).pipe(Effect.withSpan("HostApi.sendRaw"));

/** The next page's address from GitHub's `Link` header. */
const githubNext = (headers: Answer<unknown>["headers"]): string | undefined =>
  /<([^>]+)>;\s*rel="next"/.exec(headers.link ?? "")?.[1];

/**
 * Every item of a list, page after page: GitHub's `Link: rel="next"`,
 * Bitbucket's `next`, each address checked as its own. `items` picks the
 * list from a page and `next` Bitbucket's link from it.
 */
export const all = <Page, I, Item>(
  credential: Credential,
  path: string,
  page: Schema.Codec<Page, I>,
  items: (page: Page) => readonly Item[],
  next: (page: Page) => string | undefined = () => undefined,
): Effect.Effect<readonly Item[], HostFailure, Http> =>
  Effect.gen(function* () {
    const found: Item[] = [];
    let address: string | undefined = path;
    for (let read = 0; address !== undefined; read += 1) {
      if (read === MAX_PAGES)
        return yield* new HostRefused({
          host: credential.host,
          status: 200,
          said: "It has more than Code reads; read the rest on its page",
        });
      const answer: Answer<Page> = yield* send(credential, "GET", address, page);
      found.push(...items(answer.body));
      address = credential.host === "github.com" ? githubNext(answer.headers) : next(answer.body);
    }
    return found;
  });
