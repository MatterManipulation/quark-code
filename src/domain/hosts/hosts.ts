// The one door to GitHub and Bitbucket: it signs each request in and sends it
// to the host's reader. Each host signs in the one way the person chose on its
// connection (`Credentials`): GitHub with the `gh` CLI's account or with a
// token of theirs, Bitbucket with an Atlassian API token and its account's
// email, as Basic. A way that doesn't work is SIGNED_OUT; no other is tried.
// Code stores no credential on disk: read paths coalesce and hold the `gh` CLI
// token briefly in memory (60 s, redacted) and clear it on sign-out or account
// change; every write and account check resolves `gh` afresh.
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import type * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Programs } from "../programs.ts";
import type {
  PrActivity,
  PrBreakdown,
  PrDetail,
  PrLabelCandidates,
  PrReactionContent,
  PrReviewerCandidates,
  PrThreadComment,
  PrWorkflowRun,
  StandingRead,
} from "../prs/detail.ts";
import type {
  PrDiffFile,
  PrFilesViewed,
  PrListedComment,
  PrMention,
  PrReference,
  PrReviewPosted,
  PrReviewSent,
  PrViewedPress,
} from "../prs/diff.ts";
import { PrHostCannot } from "../prs/failures.ts";
import type {
  Account,
  Check,
  CheckReport,
  GitHubPrRef,
  MergeMethod,
  PrBadge,
  PrDraft,
  PrRef,
  PrStatus,
  ReadHead,
} from "../prs/model.ts";
import { type Credential, credentialKey } from "./api.ts";
import * as Bitbucket from "./bitbucket.ts";
import * as BitbucketList from "./bitbucket-list.ts";
import {
  type HostFailure,
  HostRefused,
  RateLimited,
  SignedOut,
  TokenPermissions,
  type TokenUnreadable,
} from "./failures.ts";
import { ghToken } from "./gh-cli.ts";
import type { HostDiff } from "./github.ts";
import * as GitHub from "./github.ts";
import * as GitHubList from "./github-list.ts";
import { Http } from "./http.ts";
import { HostPolicy, Interactive } from "./policy.ts";
import type { Host, HostRepo } from "./repo.ts";

/** How the person chose to sign in to a host. */
export type SignIn =
  | { readonly kind: "gh" }
  | { readonly kind: "token"; readonly token: Redacted.Redacted<string> }
  | {
      readonly kind: "basic";
      readonly email: string;
      readonly token: Redacted.Redacted<string>;
    };

/** Each host's sign-in as its connection has it now: none while the host has
 * no connection, or its token isn't in Matter's secrets. */
export class Credentials extends Context.Service<
  Credentials,
  { readonly of: (host: Host) => Effect.Effect<Option.Option<SignIn>, TokenUnreadable> }
>()("@matter/code/Credentials") {}

/** How a merge was taken: merged now; queued at its head; or auto-merge on
 * (GitHub) once requirements pass. */
export type MergeOutcome = "merged" | "queued" | "auto";

export interface MergeOptions {
  /** The head commit the person reviewed, as read: another is refused, by
   * GitHub itself and, on Bitbucket, by Code's read just before the merge. */
  readonly reviewed: ReadHead;
  /** The base branch the person saw it merge into: another, after a
   * retarget, is refused by each host's last read before the merge. */
  readonly base: string;
  /** Its base merges through a queue, as the card said: the host's last read
   * refuses where it no longer does, or now does. */
  readonly queue: boolean;
  readonly method: MergeMethod;
  /** Drops agents' credit lines from the merge or squash commit's message; existing commits stay unchanged. */
  readonly dropAgentCredits: boolean;
  /** Auto-merge (GitHub): merged once its requirements are met, or now where it may be. */
  readonly auto?: boolean;
}

/** An act on a pull request other than a merge or a revert, as its host is
 * asked: bound to the head the person saw (`reviewed`) where it changes the
 * branch or lets code run. Bitbucket closes (declines) alone. */
export type PrHostAct =
  | { readonly action: "ready" | "draft" | "close" | "reopen" | "disable-auto-merge" }
  | {
      readonly action: "update-branch";
      readonly reviewed: ReadHead;
      readonly method: "merge" | "rebase";
    }
  | {
      readonly action: "delete-branch";
      readonly reviewed: ReadHead;
      /** The branch and its repository a card showed, compared last. */
      readonly shown: { readonly branch: string; readonly repository: string } | null;
    };

export class Hosts extends Context.Service<
  Hosts,
  {
    readonly read: (
      ref: PrRef,
      options?: { readonly standing?: boolean },
    ) => Effect.Effect<PrStatus, HostFailure>;
    /** Drops cached in-memory sign-in tokens when access changes. */
    readonly clearAccess?: (host?: Host) => Effect.Effect<void>;
    /** What each host's sign-in was last refused for lacking, this run: a
     * scope a read needs that the token hasn't. Gone once it signs in again. */
    readonly lacking: Stream.Stream<ReadonlyMap<Host, string>>;
    /** A pull request's detail: reviewers, labels, mergeability, and what
     * the host and the viewer may do with it. */
    readonly detail: (ref: PrRef) => Effect.Effect<PrDetail, HostFailure>;
    /** What has been said and done on it: comments, review threads, verdicts, commits. */
    readonly activity: (ref: PrRef) => Effect.Effect<PrActivity, HostFailure>;
    /** What the viewer may do with it, read now: the check before a write.
     * This, `checkReports`, `create`, `ready` and `merge` are acts: they go
     * out through a background pause and may spend GitHub's reserve. */
    /** The viewer's standing, read now, with what GitHub's same read says of
     * the pull request (`StandingRead`). */
    readonly standing: (ref: PrRef) => Effect.Effect<StandingRead, HostFailure>;
    /** `head`'s checks, read alone: a shown pull request's are read more often. */
    readonly checks: (ref: PrRef, head: string) => Effect.Effect<readonly Check[], HostFailure>;
    /** What the host says about the failing checks of `head`, the head the
     * person saw: read once, on their click of Fix (`checkReports`). */
    readonly checkReports: (
      ref: PrRef,
      head: string,
    ) => Effect.Effect<readonly CheckReport[], HostFailure>;
    /** The account Code signs in to the host as: its own comments never wake
     * an agent. What the sign-in may do is never asked here. */
    readonly viewer: (host: Host) => Effect.Effect<Account, HostFailure>;
    /** Asks the host now who `signIn` is, whatever was read before: a
     * connection being made, and its check, which a token revoked since must
     * fail. A sign-in whose scopes lack what Code needs fails
     * TOKEN_PERMISSIONS here. */
    readonly identify: (host: Host, signIn: SignIn) => Effect.Effect<Account, HostFailure>;
    /** `identify` for the sign-in the host's connection names. */
    readonly account: (host: Host) => Effect.Effect<Account, HostFailure>;
    readonly create: (repo: HostRepo, draft: PrDraft) => Effect.Effect<PrRef, HostFailure>;
    readonly findOpen: (
      repo: HostRepo,
      branch: string,
    ) => Effect.Effect<Option.Option<PrRef>, HostFailure>;
    /** Merges a pull request at the head the person reviewed, or (GitHub)
     * enqueues it, through its base's merge queue or as its auto-merge. */
    readonly merge: (ref: PrRef, options: MergeOptions) => Effect.Effect<MergeOutcome, HostFailure>;
    readonly act: (ref: PrRef, act: PrHostAct) => Effect.Effect<void, HostFailure | PrHostCannot>;
    /** Opens a pull request that reverts this merged one, and answers it (GitHub). */
    readonly revert: (ref: GitHubPrRef) => Effect.Effect<PrRef, HostFailure>;
    /** A fork's runs on `head` that wait for a maintainer now. */
    readonly pendingRuns: (
      ref: GitHubPrRef,
      head: ReadHead,
      branch: string,
    ) => Effect.Effect<readonly PrWorkflowRun[], HostFailure>;
    /** Approves the runs `runs` names that still wait at `reviewed` (null:
     * each that waits now), answering those it skipped. */
    readonly approveWorkflows: (
      ref: GitHubPrRef,
      reviewed: ReadHead,
      runs: readonly number[] | null,
    ) => Effect.Effect<{ readonly skipped: readonly number[] }, HostFailure>;
    /** The diff stat split by kind of file, where the host lists files with their lines (GitHub). */
    readonly breakdown: (ref: PrRef) => Effect.Effect<PrBreakdown, HostFailure>;
    // The acts on a pull request's words and people. Each is an act: it goes
    // out through a background pause and may spend GitHub's reserve.
    /** Maintainers' edits are GitHub's alone, checked before. */
    readonly edit: (
      ref: PrRef,
      change: {
        readonly title?: string;
        readonly body?: string;
        readonly maintainerEdits?: boolean;
      },
    ) => Effect.Effect<void, HostFailure>;
    /** Answers the new comment's id, as edits and reactions name it. */
    readonly comment: (ref: PrRef, body: string) => Effect.Effect<string, HostFailure>;
    readonly editComment: (
      ref: PrRef,
      comment: { readonly id: string; readonly kind: "issue-comment" | "review-comment" },
      body: string,
    ) => Effect.Effect<void, HostFailure>;
    /** On GitHub only: Bitbucket has no reactions. */
    readonly react: (
      ref: GitHubPrRef,
      subject: string,
      content: PrReactionContent,
      on: boolean,
    ) => Effect.Effect<void, HostFailure>;
    readonly resolve: (
      ref: PrRef,
      thread: string,
      resolved: boolean,
    ) => Effect.Effect<void, HostFailure>;
    readonly reviewerCandidates: (
      ref: PrRef,
      search?: string,
    ) => Effect.Effect<PrReviewerCandidates, HostFailure>;
    /** The members of a Bitbucket repository's workspace, its first 50. */
    readonly members: (
      repo: HostRepo,
    ) => Effect.Effect<readonly { readonly id: string; readonly name: string }[], HostFailure>;
    readonly requestReviewers: (
      ref: PrRef,
      reviewers: readonly { readonly id: string; readonly kind: "user" | "team" }[],
      requested: boolean,
    ) => Effect.Effect<void, HostFailure>;
    /** On GitHub only: Bitbucket has no labels. */
    readonly labelCandidates: (
      ref: GitHubPrRef,
      applied: ReadonlySet<string>,
    ) => Effect.Effect<PrLabelCandidates, HostFailure>;
    readonly setLabels: (
      ref: GitHubPrRef,
      names: readonly string[],
      applied: boolean,
    ) => Effect.Effect<void, HostFailure>;
    // The Pull requests page's list: GitHub's search for one group across
    // the host, Bitbucket's read of one repository, and GitHub's diff stats.
    readonly searchPrs: (
      input: Parameters<typeof GitHubList.searchPrs>[1],
    ) => Effect.Effect<GitHubList.SearchRead, HostFailure>;
    readonly listRepoPrs: (
      input: Parameters<typeof BitbucketList.listPrs>[1],
    ) => Effect.Effect<BitbucketList.RepoRead, HostFailure>;
    readonly prStats: (
      refs: readonly PrRef[],
    ) => Effect.Effect<readonly GitHubList.ListStat[], HostFailure>;
    /** What one light request to GitHub says of each; null for one it can't
     * find. A limit that refuses it holds back nothing else. */
    readonly prBadges: (
      refs: readonly PrRef[],
    ) => Effect.Effect<readonly (PrBadge | null)[], HostFailure>;
    // The Code tab's reads, and the review's writes.
    /** A page of its diff, or one commit's: GitHub pages a large one by its
     * files (`page`, from 1); Bitbucket gives the whole at once. */
    readonly diff: (
      ref: PrRef,
      scope: { readonly commit: string | null; readonly page: number | null },
    ) => Effect.Effect<HostDiff, HostFailure>;
    /** One file GitHub's list withheld, cut from the whole diff. */
    readonly diffFile: (
      ref: GitHubPrRef,
      commit: string | null,
      path: string,
    ) => Effect.Effect<PrDiffFile, HostFailure>;
    /** One file whole as `revision` has it: what unfolds its unchanged lines. */
    readonly fileText: (
      ref: PrRef,
      revision: string,
      path: string,
    ) => Effect.Effect<string, HostFailure>;
    /** GitHub's own viewed marks of the account Code signs in as. */
    readonly filesViewed: (ref: GitHubPrRef) => Effect.Effect<PrFilesViewed, HostFailure>;
    readonly setFilesViewed: (
      ref: GitHubPrRef,
      presses: readonly PrViewedPress[],
    ) => Effect.Effect<void, HostFailure>;
    readonly submitReview: (
      ref: PrRef,
      review: PrReviewSent,
    ) => Effect.Effect<PrReviewPosted, HostFailure>;
    /** A posted GitHub review's line comments, read after it. */
    readonly reviewComments: (
      ref: GitHubPrRef,
      review: number,
    ) => Effect.Effect<readonly PrListedComment[], HostFailure>;
    /** Answers the reply's id. */
    readonly replyToThread: (
      ref: PrRef,
      thread: string,
      body: string,
    ) => Effect.Effect<string, HostFailure>;
    /** A thread's comments past `cursor` (GitHub pages them). */
    readonly threadComments: (
      ref: GitHubPrRef,
      thread: string,
      cursor: string,
    ) => Effect.Effect<
      { readonly comments: readonly PrThreadComment[]; readonly next: string | null },
      HostFailure
    >;
    /** Who `@` completes, and what `#` does (GitHub). */
    readonly mentions: (
      ref: GitHubPrRef,
      search: string | null,
    ) => Effect.Effect<readonly PrMention[], HostFailure>;
    readonly references: (
      ref: GitHubPrRef,
      search: string | null,
    ) => Effect.Effect<readonly PrReference[], HostFailure>;
  }
>()("@matter/code/Hosts") {
  static readonly layer = Layer.effect(
    Hosts,
    Effect.gen(function* () {
      const credentials = yield* Credentials;
      const programs = yield* Programs;
      const client = yield* Http;
      const policy = yield* HostPolicy;
      const layerScope = yield* Effect.scope;

      /** Short-TTL in-memory cache + in-flight coalescing for `gh auth token`,
       * held strictly as `Redacted` and cleared immediately on 401/SignedOut or access change. */
      const GH_TOKEN_TTL_MS = 60_000;
      interface GhTokenCache {
        readonly generation: number;
        readonly cached: { readonly token: Redacted.Redacted<string>; readonly at: number } | null;
        readonly inFlight: Deferred.Deferred<Option.Option<Redacted.Redacted<string>>> | null;
      }
      const ghCache = yield* Ref.make<GhTokenCache>({
        generation: 0,
        cached: null,
        inFlight: null,
      });
      const clearGhToken = Ref.update(ghCache, (state) => ({
        generation: state.generation + 1,
        cached: null,
        inFlight: null,
      }));
      const readGhToken = (fresh: boolean) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          if (!fresh) {
            const state = yield* Ref.get(ghCache);
            if (state.cached !== null && now - state.cached.at < GH_TOKEN_TTL_MS)
              return Option.some(state.cached.token);
            if (state.inFlight !== null) return yield* Deferred.await(state.inFlight);
          }
          type GhPick =
            | { readonly _tag: "hit"; readonly token: Redacted.Redacted<string> }
            | {
                readonly _tag: "join";
                readonly deferred: Deferred.Deferred<Option.Option<Redacted.Redacted<string>>>;
              }
            | { readonly _tag: "run"; readonly generation: number };
          const mine = yield* Deferred.make<Option.Option<Redacted.Redacted<string>>>();
          const picked = yield* Ref.modify(ghCache, (state): readonly [GhPick, GhTokenCache] => {
            if (!fresh) {
              if (state.cached !== null && now - state.cached.at < GH_TOKEN_TTL_MS)
                return [{ _tag: "hit", token: state.cached.token }, state];
              if (state.inFlight !== null)
                return [{ _tag: "join", deferred: state.inFlight }, state];
            }
            return [
              { _tag: "run", generation: state.generation },
              {
                generation: state.generation,
                cached: fresh ? null : state.cached,
                inFlight: fresh ? state.inFlight : mine,
              },
            ];
          });
          if (picked._tag === "hit") return Option.some(picked.token);
          if (picked._tag === "join") return yield* Deferred.await(picked.deferred);
          const { generation } = picked;
          const work = Effect.provideService(ghToken, Programs, programs).pipe(
            Effect.map(Option.map((raw) => Redacted.make(raw))),
            Effect.flatMap((result) =>
              Effect.gen(function* () {
                const ended = yield* Clock.currentTimeMillis;
                yield* Ref.update(ghCache, (state) => {
                  const sameGen = state.generation === generation;
                  const nextInFlight = state.inFlight === mine ? null : state.inFlight;
                  const nextCached = sameGen
                    ? Option.isSome(result)
                      ? { token: result.value, at: ended }
                      : null
                    : state.cached;
                  return { ...state, cached: nextCached, inFlight: nextInFlight };
                });
                return result;
              }),
            ),
            Effect.exit,
            Effect.flatMap((exit) =>
              Ref.update(ghCache, (state) =>
                state.inFlight === mine ? { ...state, inFlight: null } : state,
              ).pipe(Effect.andThen(Deferred.done(mine, exit))),
            ),
          );
          yield* Effect.forkIn(work, layerScope);
          return yield* Deferred.await(mine);
        });

      const credentialOf = Effect.fn("Hosts.credentialOf")(function* (
        host: Host,
        signIn: SignIn,
        fresh = false,
      ) {
        if (signIn.kind === "basic") {
          const token = Redacted.value(signIn.token);
          const basic = Buffer.from(`${signIn.email}:${token}`).toString("base64");
          return {
            host,
            authorization: Redacted.make(`Basic ${basic}`),
            secrets: [Redacted.make(token), Redacted.make(basic)],
          } satisfies Credential;
        }
        const token = signIn.kind === "gh" ? yield* readGhToken(fresh) : Option.some(signIn.token);
        if (Option.isNone(token)) return yield* new SignedOut({ host });
        const value = Redacted.value(token.value);
        return {
          host,
          authorization: Redacted.make(`Bearer ${value}`),
          secrets: [Redacted.make(value)],
        } satisfies Credential;
      });
      const chosen = (host: Host) =>
        Effect.flatMap(credentials.of(host), (signIn) =>
          Option.isNone(signIn)
            ? Effect.fail(new SignedOut({ host }))
            : Effect.succeed(signIn.value),
        );

      const lacking = yield* SubscriptionRef.make<ReadonlyMap<Host, string>>(new Map());
      const lacks = (host: Host, needs: string | null) =>
        SubscriptionRef.update(lacking, (all) => {
          if ((all.get(host) ?? null) === needs) return all;
          const next = new Map(all);
          if (needs === null) next.delete(host);
          else next.set(host, needs);
          return next;
        });
      const signedIn = <A>(
        host: Host,
        use: (credential: Credential) => Effect.Effect<A, HostFailure, Http>,
        signIn?: SignIn,
        fresh = false,
      ): Effect.Effect<A, HostFailure> =>
        (signIn === undefined ? chosen(host) : Effect.succeed(signIn)).pipe(
          Effect.flatMap((each) => credentialOf(host, each, fresh)),
          Effect.flatMap(use),
          // A refusal for a scope the token lacks is the connection's to show;
          // a 401/SignedOut clears any cached gh token immediately.
          Effect.tapError((failure) =>
            failure._tag === "SIGNED_OUT" && host === "github.com"
              ? clearGhToken
              : failure instanceof HostRefused && failure.required !== undefined
                ? lacks(host, failure.required)
                : Effect.void,
          ),
          Effect.provideService(Http, client),
          Effect.provideService(HostPolicy, policy),
        );

      /** A call made for an act, or for a write's own check: the person's or
       * an agent's explicit act, never a background read, so it goes out
       * through a pause and may spend GitHub's reserve. */
      const asAct = <A>(call: Effect.Effect<A, HostFailure>) =>
        Effect.provideService(call, Interactive, true);

      /** Each sign-in's account, by what it sends: an account behind a credential never changes. */
      const accounts = new Map<string, Account>();
      const memberships: Bitbucket.Memberships = new Map();
      const permissions: GitHub.Permissions = new Map();
      const required: GitHub.RequiredChecks = new Map();
      const asked = (host: Host, credential: Credential) =>
        reader(host)
          .viewer(credential)
          .pipe(
            Effect.tap(({ account }) =>
              Effect.sync(() => {
                const key = credentialKey(credential);
                accounts.delete(key);
                if (accounts.size >= 256) accounts.delete(accounts.keys().next().value as string);
                accounts.set(key, account);
              }),
            ),
            // A sign-in the host no longer takes is no one's account.
            Effect.tapError(() => Effect.sync(() => accounts.delete(credentialKey(credential)))),
          );
      const viewerWith = (host: Host, each: Credential) => {
        const known = accounts.get(credentialKey(each));
        return known !== undefined
          ? Effect.succeed(known)
          : Effect.map(asked(host, each), ({ account }) => account);
      };
      // A connection being made or checked is the person's own act: always read gh fresh.
      const identify = (host: Host, signIn: SignIn) =>
        signedIn(
          host,
          (each) =>
            Effect.flatMap(asked(host, each), ({ account, lacksCodeNeeds }) =>
              lacksCodeNeeds
                ? Effect.fail(
                    new TokenPermissions({ host, via: signIn.kind === "gh" ? "gh" : "token" }),
                  )
                : Effect.succeed(account),
            ),
          signIn,
          true,
        ).pipe(
          Effect.tap(() => lacks(host, null)),
          Effect.provideService(Interactive, true),
        );
      const account = (host: Host) => Effect.flatMap(chosen(host), (each) => identify(host, each));
      const viewer = (host: Host) => signedIn(host, (each) => viewerWith(host, each));

      const reader = (host: Host) => (host === "github.com" ? GitHub : Bitbucket);

      return Hosts.of({
        lacking: SubscriptionRef.changes(lacking),
        clearAccess: (host) =>
          host === undefined || host === "github.com" ? clearGhToken : Effect.void,
        read: (ref, options) =>
          signedIn(ref.repo.host, (each) => {
            const key = credentialKey(each);
            const readOptions = {
              ...(options?.standing === undefined ? {} : { standing: options.standing }),
              viewerId: accounts.get(key)?.id,
            };
            return ref.repo.host === "github.com"
              ? GitHub.readPr(each, ref, permissions, key, required, readOptions)
              : Bitbucket.readPr(each, ref, memberships, key, readOptions);
          }),
        detail: (ref) =>
          signedIn(ref.repo.host, (each) =>
            Effect.all(
              [reader(ref.repo.host).detailOf(each, ref), viewerWith(ref.repo.host, each)],
              { concurrency: 2 },
            ).pipe(Effect.map(([detail, me]): PrDetail => ({ ...detail, me }))),
          ),
        activity: (ref) =>
          signedIn(ref.repo.host, (each) =>
            reader(ref.repo.host).activityWith(each, ref, viewerWith(ref.repo.host, each)),
          ),
        breakdown: (ref) =>
          ref.repo.host === "github.com"
            ? signedIn(ref.repo.host, (each) => GitHub.breakdownOf(each, ref))
            : Effect.succeed(null),
        edit: (ref, change) =>
          asAct(
            signedIn(
              ref.repo.host,
              (each) =>
                ref.repo.host === "github.com"
                  ? GitHub.editPr(each, ref, change)
                  : Bitbucket.editPr(each, ref, change),
              undefined,
              true,
            ),
          ),
        comment: (ref, body) =>
          asAct(
            signedIn(
              ref.repo.host,
              (each) => reader(ref.repo.host).commentOn(each, ref, body),
              undefined,
              true,
            ),
          ),
        editComment: (ref, comment, body) =>
          asAct(
            signedIn(
              ref.repo.host,
              (each) =>
                ref.repo.host === "github.com"
                  ? GitHub.editComment(each, comment, body)
                  : Bitbucket.editComment(each, ref, comment.id, body),
              undefined,
              true,
            ),
          ),
        react: (ref, subject, content, on) =>
          asAct(
            signedIn(
              ref.repo.host,
              (each) => GitHub.react(each, subject, content, on),
              undefined,
              true,
            ),
          ),
        resolve: (ref, thread, resolved) =>
          asAct(
            signedIn(
              ref.repo.host,
              (each) =>
                ref.repo.host === "github.com"
                  ? GitHub.resolveThread(each, thread, resolved)
                  : Bitbucket.resolveThread(each, ref, thread, resolved),
              undefined,
              true,
            ),
          ),
        reviewerCandidates: (ref, search) =>
          asAct(
            signedIn(ref.repo.host, (each) =>
              ref.repo.host === "github.com"
                ? GitHub.reviewerCandidates(each, ref, search)
                : Bitbucket.reviewerCandidates(each, ref),
            ),
          ),
        members: (repo) => asAct(signedIn(repo.host, (each) => Bitbucket.members(each, repo))),
        requestReviewers: (ref, reviewers, requested) =>
          asAct(
            signedIn(
              ref.repo.host,
              (each) => reader(ref.repo.host).requestReviewers(each, ref, reviewers, requested),
              undefined,
              true,
            ),
          ),
        labelCandidates: (ref, applied) =>
          asAct(signedIn(ref.repo.host, (each) => GitHub.labelCandidates(each, ref, applied))),
        setLabels: (ref, names, applied) =>
          asAct(
            signedIn(
              ref.repo.host,
              (each) => GitHub.setLabels(each, ref, names, applied),
              undefined,
              true,
            ),
          ),
        standing: (ref) =>
          asAct(
            signedIn(
              ref.repo.host,
              (each): Effect.Effect<StandingRead, HostFailure, Http> =>
                ref.repo.host === "github.com"
                  ? GitHub.standingReadOf(each, ref)
                  : Effect.map(Bitbucket.standingOf(each, ref), (standing) => ({ standing })),
              undefined,
              true,
            ),
          ),
        checks: (ref, head) =>
          signedIn(ref.repo.host, (each) =>
            ref.repo.host === "github.com"
              ? GitHub.checksOf(each, ref, head)
              : Bitbucket.checksOf(each, ref),
          ),
        checkReports: (ref, head) =>
          asAct(
            signedIn(ref.repo.host, (each) =>
              ref.repo.host === "github.com"
                ? GitHub.checkReports(each, ref, head)
                : Bitbucket.checkReports(each, ref),
            ),
          ),
        viewer,
        identify,
        account,
        create: (repo, draft) =>
          asAct(
            signedIn(
              repo.host,
              (each) => reader(repo.host).createPr(each, repo, draft),
              undefined,
              true,
            ),
          ),
        findOpen: (repo, branch) =>
          signedIn(repo.host, (each) => reader(repo.host).findOpen(each, repo, branch)),
        merge: (ref, options) =>
          asAct(
            signedIn(
              ref.repo.host,
              (each): Effect.Effect<MergeOutcome, HostFailure, Http> =>
                ref.repo.host === "github.com"
                  ? GitHub.mergePr(each, ref, options)
                  : Bitbucket.mergePr(each, ref, options),
              undefined,
              true,
            ),
          ),
        act: (ref, act) => {
          if (ref.repo.host !== "github.com")
            return act.action === "close"
              ? asAct(
                  signedIn(ref.repo.host, (each) => Bitbucket.decline(each, ref), undefined, true),
                )
              : Effect.fail(new PrHostCannot({ action: act.action }));
          return asAct(
            signedIn(
              ref.repo.host,
              (each): Effect.Effect<void, HostFailure, Http> => {
                switch (act.action) {
                  case "disable-auto-merge":
                  case "ready":
                  case "draft":
                    return GitHub.simpleAct(each, ref, act.action);
                  case "close":
                  case "reopen":
                    return GitHub.setOpen(each, ref, act.action === "reopen");
                  case "update-branch":
                    return GitHub.updateBranch(each, ref, act);
                  case "delete-branch":
                    return GitHub.deleteBranch(each, ref, act.reviewed, act.shown);
                }
              },
              undefined,
              true,
            ),
          );
        },
        revert: (ref) =>
          asAct(signedIn(ref.repo.host, (each) => GitHub.revertPr(each, ref), undefined, true)),
        pendingRuns: (ref, head, branch) =>
          asAct(signedIn(ref.repo.host, (each) => GitHub.pendingRuns(each, ref, head, branch))),
        approveWorkflows: (ref, reviewed, runs) =>
          asAct(
            signedIn(
              ref.repo.host,
              (each) => GitHub.approveWorkflows(each, ref, reviewed, runs),
              undefined,
              true,
            ),
          ),
        searchPrs: (input) => signedIn("github.com", (each) => GitHubList.searchPrs(each, input)),
        listRepoPrs: (input) =>
          signedIn("bitbucket.org", (each) => BitbucketList.listPrs(each, input)),
        prStats: (refs) => signedIn("github.com", (each) => GitHubList.statsOf(each, refs)),
        prBadges: (refs) =>
          signedIn("github.com", (each) =>
            Effect.provideService(GitHubList.badgesOf(each, refs), HostPolicy, {
              ...policy,
              // Its refusal pauses no one: the lane alone leaves it for a while.
              limited: (_scope, host, said) =>
                Effect.succeed(new RateLimited({ host, retryAt: said ?? 0 })),
            }),
          ),
        diff: (ref, scope) =>
          signedIn(ref.repo.host, (each) =>
            ref.repo.host === "github.com"
              ? GitHub.diffOf(each, ref, scope)
              : Effect.map(Bitbucket.diffOf(each, ref, scope.commit), (files) => ({
                  files,
                  next: null,
                  withheldReadable: false,
                })),
          ),
        diffFile: (ref, commit, path) =>
          signedIn(ref.repo.host, (each) => GitHub.diffFileOf(each, ref, commit, path)),
        fileText: (ref, revision, path) =>
          signedIn(ref.repo.host, (each) =>
            ref.repo.host === "github.com"
              ? GitHub.fileLinesOf(each, ref, revision, path)
              : Bitbucket.fileLinesOf(each, ref, revision, path),
          ),
        filesViewed: (ref) => signedIn(ref.repo.host, (each) => GitHub.filesViewedOf(each, ref)),
        setFilesViewed: (ref, presses) =>
          asAct(
            signedIn(
              ref.repo.host,
              (each) => GitHub.setFilesViewed(each, ref, presses),
              undefined,
              true,
            ),
          ),
        reviewComments: (ref, review) =>
          signedIn(ref.repo.host, (each) => GitHub.reviewCommentsOf(each, ref, review)),
        submitReview: (ref, review) =>
          asAct(
            signedIn(
              ref.repo.host,
              (each) =>
                ref.repo.host === "github.com"
                  ? GitHub.submitReview(each, ref, review)
                  : Bitbucket.submitReview(each, ref, review),
              undefined,
              true,
            ),
          ),
        replyToThread: (ref, thread, body) =>
          asAct(
            signedIn(
              ref.repo.host,
              (each) =>
                ref.repo.host === "github.com"
                  ? GitHub.replyToThread(each, thread, body)
                  : Bitbucket.replyToThread(each, ref, thread, body),
              undefined,
              true,
            ),
          ),
        threadComments: (ref, thread, cursor) =>
          signedIn(ref.repo.host, (each) => GitHub.threadCommentsOf(each, ref, thread, cursor)),
        mentions: (ref, search) =>
          signedIn(ref.repo.host, (each) => GitHub.mentionsOf(each, ref, search)),
        references: (ref, search) =>
          signedIn(ref.repo.host, (each) => GitHub.referencesOf(each, ref, search)),
      });
    }),
  ).pipe(Layer.provide(HostPolicy.layer));
}
