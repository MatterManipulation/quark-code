// Bitbucket Cloud's API as Code reads and writes pull requests, read into
// `prs/model.ts`'s shapes here and nowhere else. Its merge takes no head to
// merge, so Code reads the head just before it and refuses one that moved.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { removeAgentCredits } from "../prs/credits.ts";
import {
  bitbucketViewerPermissions,
  capabilitiesOf,
  type HostDetail,
  type PrActivity,
  type PrComment,
  type PrReviewer,
  type PrReviewerCandidates,
  type PrReviewThread,
  type PrStanding,
} from "../prs/detail.ts";
import {
  anchorOf,
  type PrDiffFile,
  type PrReviewComment,
  type PrReviewPosted,
  type PrReviewSent,
  sameHead,
} from "../prs/diff.ts";
import {
  type Account,
  type Check,
  type CheckReport,
  type MergeMethod,
  type PrDraft,
  type PrRef,
  type PrStatus,
  prPage,
  ReadHead,
} from "../prs/model.ts";
import { filesOfPatch } from "../prs/patch.ts";
import { all, type Credential, isShared, refusedIn, send, sendRaw, type Viewed } from "./api.ts";
import { baseMoved, type HostFailure, HostRefused, headMoved, queueChanged } from "./failures.ts";
import type { Http } from "./http.ts";
import { type Share, Sharing } from "./policy.ts";
import type { HostRepo } from "./repo.ts";

/** An account as Bitbucket names it: `uuid` is the one every account has. */
const User = Schema.Struct({ uuid: Schema.String, display_name: Schema.String });
const Link = Schema.Struct({ href: Schema.String });

export const Pull = Schema.Struct({
  id: Schema.Int,
  title: Schema.String,
  description: Schema.String,
  state: Schema.Literals(["OPEN", "MERGED", "DECLINED", "SUPERSEDED"]),
  draft: Schema.Boolean,
  source: Schema.Struct({
    branch: Schema.Struct({ name: Schema.String }),
    commit: Schema.Struct({ hash: Schema.String }),
  }),
  destination: Schema.Struct({
    branch: Schema.Struct({ name: Schema.String }),
    commit: Schema.optionalKey(Schema.NullOr(Schema.Struct({ hash: Schema.String }))),
  }),
  updated_on: Schema.optionalKey(Schema.String),
  participants: Schema.Array(
    Schema.Struct({
      role: Schema.String,
      approved: Schema.Boolean,
      state: Schema.NullOr(Schema.String),
      user: Schema.optionalKey(User),
      participated_on: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});
type Pull = typeof Pull.Type;

/** One page of a Bitbucket list: its items, and the next page's address while there is one. */
const paged = <A, I>(item: Schema.Codec<A, I>) =>
  Schema.Struct({ values: Schema.Array(item), next: Schema.optionalKey(Schema.String) });

/** Every item of the Bitbucket list at `path`, page after page. */
const listed = <A, I>(credential: Credential, path: string, item: Schema.Codec<A, I>) =>
  all(
    credential,
    path,
    paged(item),
    (page) => page.values,
    (page) => page.next,
  );

const Status = Schema.Struct({
  key: Schema.String,
  name: Schema.NullOr(Schema.String),
  state: Schema.String,
  url: Schema.NullOr(Schema.String),
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const CommentItem = Schema.Struct({
  id: Schema.Number,
  user: User,
  created_on: Schema.String,
  deleted: Schema.Boolean,
  /** The author's own unpublished draft. */
  pending: Schema.Boolean,
  content: Schema.Struct({ raw: Schema.String }),
  inline: Schema.optionalKey(Schema.Struct({ path: Schema.String, to: Schema.NullOr(Schema.Int) })),
  links: Schema.Struct({ html: Link }),
});

const Task = Schema.Struct({ state: Schema.Literals(["RESOLVED", "UNRESOLVED"]) });

const enc = encodeURIComponent;
const repoPath = (repo: HostRepo) => `/repositories/${enc(repo.owner)}/${enc(repo.name)}`;
const pullPath = (ref: PrRef) => `${repoPath(ref.repo)}/pullrequests/${ref.number}`;

const accountOf = (user: typeof User.Type): Account => ({ id: user.uuid, name: user.display_name });

const statusState = (state: string): Check["state"] =>
  state === "SUCCESSFUL"
    ? "passed"
    : state === "FAILED" || state === "STOPPED"
      ? "failed"
      : state === "INPROGRESS"
        ? "pending"
        : "unknown";

export const stateOf = (pull: {
  readonly state: Pull["state"];
  readonly draft?: boolean;
}): PrStatus["state"] =>
  pull.state === "MERGED"
    ? "merged"
    : pull.state === "OPEN"
      ? pull.draft
        ? "draft"
        : "open"
      : "closed";

const reviewOf = (pull: Pull): PrStatus["review"] => {
  const reviewers = pull.participants.filter((each) => each.role === "REVIEWER");
  if (reviewers.some((each) => each.state === "changes_requested")) return "changes_requested";
  if (reviewers.some((each) => each.approved || each.state === "approved")) return "approved";
  return reviewers.length > 0 ? "waiting" : "none";
};

// Bitbucket charges every answer, 1,000 an hour, so the lane's repeated reads
// of one pull request share theirs (`Share`). An act, Refresh, a window just
// opened and an agent's read ask for themselves.

/** A status always asks, and the lane reads the detail and activity by its
 * next look: they take the pull request and Git's check as the status did. */
const inTurn = (fresh: boolean): Share => ({ lasts: 30_000, mark: "", fresh });
/** A list is shared while the pull request's time of change and both heads
 * are the same. A new comment and a push move them; a comment edited or
 * deleted, or a thread resolved, may not, so for so long at most. */
const unmoved = (pull: Pull): Share => ({
  lasts: 5 * 60_000,
  mark:
    pull.updated_on &&
    `${pull.updated_on} ${pull.source.commit.hash} ${pull.destination.commit?.hash}`,
});

const read = <A, I>(
  credential: Credential,
  ref: PrRef,
  schema: Schema.Codec<A, I>,
  fresh: boolean,
) =>
  send(credential, "GET", pullPath(ref), schema).pipe(
    Effect.map(({ body }) => body),
    Effect.provideService(Sharing, inTurn(fresh)),
  );

/** The pull request's checks: its statuses, every page. */
export const checksOf = (
  credential: Credential,
  ref: PrRef,
): Effect.Effect<readonly Check[], HostFailure, Http> =>
  listed(credential, `${pullPath(ref)}/statuses?pagelen=100`, Status).pipe(
    Effect.map((statuses) =>
      statuses.map((status) => ({
        name: status.name ?? status.key,
        state: statusState(status.state),
        url: status.url,
      })),
    ),
  );

/** How long a commenter's workspace membership is taken as read: a member
 * removed from the workspace can wake Watch for this long at most. */
export const MEMBERSHIP_MS = 60 * 60_000;

/** Commenters' workspace memberships as last read, by sign-in, workspace and account. */
export type Memberships = Map<string, { readonly member: boolean; readonly at: number }>;

/** Everything Code shows of a pull request, read from Bitbucket now: every page of each list. */
export const readPr = (
  credential: Credential,
  ref: PrRef,
  memberships: Memberships = new Map(),
  signIn = "",
  options?: { readonly standing?: boolean; readonly viewerId?: string | undefined },
): Effect.Effect<PrStatus, HostFailure, Http> =>
  Effect.gen(function* () {
    const path = pullPath(ref);
    const pull = yield* read(credential, ref, Pull, true);
    const open = stateOf(pull) === "open" || stateOf(pull) === "draft";
    const readConflicting = open
      ? Effect.map(gitMergeability(credential, ref, true), conflicts)
      : Effect.succeed(false);
    // Whether it conflicts is Git's check, as the detail reads it; a check that fails on Bitbucket's side says nothing.
    const [checks, comments, tasks, conflicting] = yield* Effect.all(
      [
        checksOf(credential, ref),
        // Watch hears of every comment in its turn, whatever moved.
        listed(credential, `${path}/comments?pagelen=100`, CommentItem).pipe(
          Effect.provideService(Sharing, {
            ...unmoved(pull),
            fresh: options?.standing !== false,
          }),
        ),
        listed(credential, `${path}/tasks?pagelen=100`, Task),
        readConflicting,
      ],
      { concurrency: 4 },
    );
    // A vote is a verdict with no words, one a participant, as it stands now:
    // Watch's alone, so read while it is open.
    const votes = (open ? pull.participants : []).flatMap((each) => {
      const verdict = verdictOf(each);
      return verdict === null || each.user === undefined
        ? []
        : [{ user: each.user, verdict, at: each.participated_on ?? null }];
    });
    const standing = new Map<string, boolean>();
    if (options?.standing !== false) {
      const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
      for (const [key, value] of memberships)
        if (now - value.at >= MEMBERSHIP_MS) memberships.delete(key);
      const speakers = new Map<string, typeof User.Type>();
      for (const user of [
        ...comments.filter((each) => !each.deleted && !each.pending).map((each) => each.user),
        ...votes.map((each) => each.user),
      ]) {
        if (user.uuid === options?.viewerId || speakers.has(user.uuid)) continue;
        speakers.set(user.uuid, user);
      }
      const uncached: (readonly [string, string, typeof User.Type])[] = [];
      for (const [uuid, user] of speakers) {
        const key = `${signIn}/${ref.repo.owner}/${uuid}`;
        const known = memberships.get(key);
        if (known !== undefined) standing.set(uuid, known.member);
        else uncached.push([uuid, key, user]);
      }
      if (uncached.length > 0) {
        const resolved = yield* Effect.forEach(
          uncached,
          ([uuid, key, user]) =>
            send(
              credential,
              "GET",
              `/workspaces/${enc(ref.repo.owner)}/members/${enc(user.uuid)}`,
              Schema.Struct({ user: User }),
            ).pipe(
              Effect.map(({ body }) => body.user.uuid === user.uuid),
              Effect.catchTag("NOT_ON_HOST", () => Effect.succeed(false)),
              Effect.map((member) => [uuid, key, member] as const),
            ),
          { concurrency: 4 },
        );
        for (const [uuid, key, member] of resolved) {
          if (memberships.size >= 1000)
            memberships.delete(memberships.keys().next().value as string);
          memberships.set(key, { member, at: now });
          standing.set(uuid, member);
        }
      }
    }
    const state = stateOf(pull);
    return {
      ref,
      title: pull.title,
      state,
      head: ReadHead.make(pull.source.commit.hash),
      base: pull.destination.branch.name,
      checks,
      review: reviewOf(pull),
      comments: [
        ...comments
          .filter((item) => !item.deleted && !item.pending)
          .map((item) => ({
            id: `comment:${item.id}`,
            author: accountOf(item.user),
            ...(standing.get(item.user.uuid) ? { standing: "member" as const } : {}),
            body: item.content.raw,
            url: item.links.html.href,
            at: item.created_on,
            path: item.inline?.path ?? null,
            line: item.inline?.to ?? null,
          })),
        ...votes.map(({ user, verdict, at }) => ({
          // A vote changed is another say: its state and time name it.
          id: `vote:${user.uuid}:${verdict}:${at ?? ""}`,
          author: accountOf(user),
          ...(standing.get(user.uuid) ? { standing: "member" as const } : {}),
          body: "",
          url: prPage(ref),
          at: at ?? "",
          path: null,
          line: null,
          verdict,
        })),
      ],
      ...(conflicting ? { conflicting: true } : {}),
      unresolved: tasks.filter((task) => task.state === "UNRESOLVED").length,
      // Bitbucket says whether it merges only by merging.
      merge: state === "open" ? { can: null } : { can: false, why: `It is ${state}` },
    };
  }).pipe(Effect.withSpan("Bitbucket.readPr"));

/** What Bitbucket says about each failing status, on Fix's click: one read
 * of the pull request's statuses, each failing one's description. Its
 * statuses have no annotations. */
export const checkReports = (
  credential: Credential,
  ref: PrRef,
): Effect.Effect<readonly CheckReport[], HostFailure, Http> =>
  send(credential, "GET", `${pullPath(ref)}/statuses?pagelen=100`, paged(Status)).pipe(
    Effect.map(({ body }) =>
      body.values
        .filter((status) => statusState(status.state) === "failed")
        .map((status) => ({
          name: status.name ?? status.key,
          title: null,
          summary: status.description || null,
          annotations: [],
          annotationsTotal: 0,
        })),
    ),
    Effect.withSpan("Bitbucket.checkReports"),
  );

/** The account the credential signs in as. Bitbucket says nothing of a
 * token's scopes here: a missing one shows where a request needs it. */
export const viewer = (credential: Credential): Effect.Effect<Viewed, HostFailure, Http> =>
  send(credential, "GET", "/user", User).pipe(
    Effect.map(({ body }) => ({ account: accountOf(body), lacksCodeNeeds: false })),
  );

/** Opens a pull request from `draft.branch` into `draft.base`, leaving the branch when it merges. */
export const createPr = (
  credential: Credential,
  repo: HostRepo,
  draft: PrDraft,
): Effect.Effect<PrRef, HostFailure, Http> =>
  send(credential, "POST", `${repoPath(repo)}/pullrequests`, Pull, {
    title: draft.title,
    description: draft.body,
    source: { branch: { name: draft.branch } },
    destination: { branch: { name: draft.base } },
    draft: draft.draft,
    close_source_branch: false,
    ...(draft.reviewers === undefined
      ? {}
      : { reviewers: draft.reviewers.map((uuid) => ({ uuid })) }),
  }).pipe(Effect.map(({ body }) => ({ repo, number: body.id })));

/** What a lookup by branch reads of each match: a list answer leaves out
 * every field `fields=` doesn't ask for (`participants` among them), so a
 * match is read as its number alone. */
const Found = Schema.Struct({ id: Schema.Int });

/** The open pull request from `branch`, if Bitbucket has one: one Code, the
 * agent or the person made before. */
export const findOpen = (
  credential: Credential,
  repo: HostRepo,
  branch: string,
): Effect.Effect<Option.Option<PrRef>, HostFailure, Http> => {
  const query = enc(`source.branch.name="${branch.replace(/["\\]/g, "\\$&")}" AND state="OPEN"`);
  return send(
    credential,
    "GET",
    `${repoPath(repo)}/pullrequests?pagelen=1&q=${query}`,
    paged(Found),
  ).pipe(
    Effect.map(({ body }) =>
      Option.map(Option.fromNullishOr(body.values[0]), (pull) => ({ repo, number: pull.id })),
    ),
  );
};

// A pull request's detail and activity on Bitbucket, from T3 Code's
// `BitbucketPullRequestApi` and `bitbucketPullRequestJson.ts`: the pull
// request, whether Git can merge it, the viewer's repository permission, its
// comments assembled into threads after every page is read, and its commits.
// T3 reads Git's mergeability from `/conflicts`, which redirects; Code
// follows no redirect, so it reads the documented `mergeability/checks`.

const Participant = Schema.Struct({
  user: User,
  role: Schema.String,
  approved: Schema.Boolean,
  state: Schema.NullOr(Schema.String),
  participated_on: Schema.NullOr(Schema.String),
});

const DetailPull = Schema.Struct({
  ...Pull.fields,
  author: Schema.NullOr(User),
  created_on: Schema.String,
  updated_on: Schema.String,
  /** When it merged or was declined, where Bitbucket says. */
  closed_on: Schema.optionalKey(Schema.NullOr(Schema.String)),
  participants: Schema.Array(Participant),
});

const Mergeability = Schema.Struct({
  values: Schema.Array(
    Schema.Struct({ type: Schema.String, reason: Schema.optionalKey(Schema.String) }),
  ),
});

/** Git's reason in the mergeability checks. One that fails on Bitbucket's side
 * leaves it unknown, as T3's `recoverRead`. */
const gitMergeability = (
  credential: Credential,
  ref: PrRef,
  fresh: boolean,
): Effect.Effect<string | undefined, HostFailure, Http> =>
  send(credential, "GET", `${pullPath(ref)}/mergeability/checks`, Mergeability).pipe(
    Effect.provideService(Sharing, inTurn(fresh)),
    Effect.map(
      ({ body }) => body.values.find((each) => each.type === "git_mergeability_check")?.reason,
    ),
    Effect.catchTag("HOST_REFUSED", () => Effect.succeed(undefined)),
  );
const conflicts = (reason: string | undefined) =>
  reason === "conflicts" || reason === "merge_impossible";

const Permission = Schema.Struct({ permission: Schema.String });

const ThreadComment = Schema.Struct({
  id: Schema.Int,
  user: Schema.NullOr(User),
  created_on: Schema.String,
  deleted: Schema.Boolean,
  pending: Schema.Boolean,
  content: Schema.Struct({ raw: Schema.String }),
  parent: Schema.optionalKey(Schema.Struct({ id: Schema.Int })),
  inline: Schema.optionalKey(
    Schema.Struct({
      path: Schema.String,
      from: Schema.optionalKey(Schema.NullOr(Schema.Int)),
      to: Schema.optionalKey(Schema.NullOr(Schema.Int)),
      outdated: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  /** Present once someone resolved the conversation it starts. */
  resolution: Schema.optionalKey(Schema.NullOr(Schema.Unknown)),
  links: Schema.Struct({ html: Schema.optionalKey(Link) }),
});
type ThreadComment = typeof ThreadComment.Type;

const PullCommit = Schema.Struct({
  hash: Schema.String,
  message: Schema.String,
  date: Schema.String,
  author: Schema.Struct({
    raw: Schema.String,
    user: Schema.optionalKey(Schema.Struct({ display_name: Schema.String })),
  }),
});

const accountOrNull = (user: typeof User.Type | null) => (user === null ? null : accountOf(user));

/** What the viewer may do with the pull request. A 403, 404 or 410 grants:
 * "Permission endpoints may return 403/404/410 (CHANGE-2770); let writes
 * enforce access." No row grants too. Bitbucket exposes no strategy
 * permissions, so every merge method is claimed and fails at merge. It rarely
 * changes, so repeated reads share it for ten minutes: an act asks. */
export const standingOf = (
  credential: Credential,
  ref: PrRef,
): Effect.Effect<PrStanding, HostFailure, Http> =>
  send(
    credential,
    "GET",
    `/user/workspaces/${enc(ref.repo.owner)}/permissions/repositories?q=${enc(
      `repository.full_name="${`${ref.repo.owner}/${ref.repo.name}`.replace(/["\\]/g, "\\$&")}"`,
    )}`,
    paged(Permission),
  ).pipe(
    Effect.provideService(Sharing, { lasts: 10 * 60_000, mark: "" }),
    Effect.map(({ body }) => {
      const permission = body.values[0]?.permission.trim().toLowerCase();
      return permission === undefined || permission === "admin" || permission === "write";
    }),
    Effect.catchIf(
      (failure) =>
        failure._tag === "NOT_ON_HOST" ||
        (failure._tag === "HOST_REFUSED" && (failure.status === 403 || failure.status === 410)),
      () => Effect.succeed(true),
    ),
    Effect.map((canWrite) => ({
      permissions: bitbucketViewerPermissions({ canWrite }),
      mergeMethods: { merge: true, squash: true, rebase: true },
    })),
    Effect.withSpan("Bitbucket.standingOf"),
  );

const verdictOf = (participant: { readonly state: string | null; readonly approved: boolean }) =>
  participant.state === "changes_requested"
    ? "changes_requested"
    : participant.state === "approved" || participant.approved
      ? "approved"
      : null;

/** One page of a pull request's diffstat: a file's lines added and removed. */
const DiffStat = Schema.Struct({
  lines_added: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  lines_removed: Schema.optionalKey(Schema.NullOr(Schema.Int)),
});

/** A pull request's detail, read from Bitbucket now. Its lines and files are
 * its diffstat's, every page, as T3's `getDiffStat`. The pull request's own
 * diffstat redirects to the repository's for its two commits, which Code
 * follows no redirect to, so it reads that one: the head against its base,
 * from where they part (`topic`, Bitbucket's default). */
export const detailOf = (
  credential: Credential,
  ref: PrRef,
): Effect.Effect<HostDetail, HostFailure, Http> =>
  Effect.gen(function* () {
    const readPullAndStats: Effect.Effect<
      {
        readonly pull: typeof DetailPull.Type;
        readonly stats: readonly (typeof DiffStat.Type)[] | null;
      },
      HostFailure,
      Http
    > = Effect.gen(function* () {
      const pull = yield* read(credential, ref, DetailPull, false);
      const base = pull.destination.commit?.hash;
      const stats =
        base === undefined
          ? null
          : yield* listed(
              credential,
              `${repoPath(ref.repo)}/diffstat/${enc(pull.source.commit.hash)}..${enc(base)}?pagelen=50`,
              DiffStat,
            ).pipe(Effect.provideService(Sharing, unmoved(pull)));
      return { pull, stats };
    });
    const [{ pull, stats }, git, standing] = yield* Effect.all(
      [readPullAndStats, gitMergeability(credential, ref, false), standingOf(credential, ref)],
      { concurrency: 3 },
    );
    const state = stateOf(pull);
    return {
      ref,
      title: pull.title,
      body: pull.description,
      author: accountOrNull(pull.author),
      state,
      head: ReadHead.make(pull.source.commit.hash),
      headBranch: pull.source.branch.name,
      base: pull.destination.branch.name,
      createdAt: pull.created_on,
      updatedAt: pull.updated_on,
      // Settled when Bitbucket says, else at its last change: a merge or a
      // decline is the last thing that happens to it.
      mergedAt: state === "merged" ? (pull.closed_on ?? pull.updated_on) : null,
      closedAt:
        state === "merged" || state === "closed" ? (pull.closed_on ?? pull.updated_on) : null,
      additions: stats?.reduce((sum, each) => sum + (each.lines_added ?? 0), 0) ?? null,
      deletions: stats?.reduce((sum, each) => sum + (each.lines_removed ?? 0), 0) ?? null,
      changedFiles: stats?.length ?? null,
      reviewers: pull.participants.flatMap((participant): PrReviewer[] => {
        const verdict = verdictOf(participant);
        if (participant.role !== "REVIEWER" && verdict === null) return [];
        return [
          {
            account: accountOf(participant.user),
            kind: "user",
            requested: participant.role === "REVIEWER" && verdict === null,
            verdict,
            at: verdict === null ? null : participant.participated_on,
            commit: null,
          },
        ];
      }),
      labels: [],
      mergeability:
        git === "clean"
          ? ("mergeable" as const)
          : conflicts(git)
            ? ("conflicting" as const)
            : ("unknown" as const),
      behindBy: null,
      // Bitbucket has no auto-merge, merge queue or forks' workflows Code reads.
      autoMerge: null,
      mergeQueue: false,
      fork: null,
      workflowApprovals: 0,
      capabilities: capabilitiesOf("bitbucket.org"),
      viewer: standing,
    };
  }).pipe(Effect.withSpan("Bitbucket.detailOf"));

/** Review threads from every comment: replies and parents can span pages,
 * so threads are assembled after the last one. T3's `buildReviewThreads`. */
export const threadsOf = (
  comments: readonly ThreadComment[],
  me: Account | null = null,
): PrReviewThread[] => {
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const rootOf = (comment: ThreadComment) => {
    let current = comment;
    for (let step = 0; step < byId.size; step += 1) {
      const parent = byId.get(current.parent?.id ?? -1);
      if (parent === undefined) return current;
      current = parent;
    }
    return current;
  };
  const threads = new Map<
    number,
    Omit<PrReviewThread, "comments" | "commentCount" | "moreComments">
  >();
  const replies = new Map<number, ThreadComment[]>();
  for (const comment of comments) {
    const root = rootOf(comment);
    const inline = root.inline;
    if (inline === undefined || inline.path === "") continue;
    if (root.id === comment.id) {
      const side = inline.to == null ? "left" : "right";
      const line = side === "left" ? inline.from : inline.to;
      threads.set(root.id, {
        id: String(root.id),
        path: inline.path,
        line: typeof line === "number" && line > 0 ? line : null,
        side,
        resolved: root.resolution != null,
        outdated: inline.outdated === true,
      });
    }
    const bucket = replies.get(root.id);
    if (bucket === undefined) replies.set(root.id, [comment]);
    else bucket.push(comment);
  }
  return [...threads.values()].flatMap((thread) => {
    const entries = (replies.get(Number(thread.id)) ?? [])
      .toSorted((one, other) => one.created_on.localeCompare(other.created_on))
      .map((comment) => ({
        id: String(comment.id),
        author: accountOrNull(comment.user),
        body: comment.content.raw,
        at: comment.created_on,
        url: comment.links.html?.href ?? null,
        reactions: [],
        canEdit: me !== null && comment.user?.uuid === me.id,
      }));
    return entries.length === 0
      ? []
      : [{ ...thread, comments: entries, commentCount: entries.length, moreComments: null }];
  });
};

/** What has been said and done on a pull request, read from Bitbucket now, resolving `viewer` concurrently.
 * A verdict is a participant's vote, with no words of its own. */
export const activityWith = (
  credential: Credential,
  ref: PrRef,
  viewerEffect: Effect.Effect<Account, HostFailure, Http>,
): Effect.Effect<PrActivity, HostFailure, Http> =>
  Effect.gen(function* () {
    const path = pullPath(ref);
    const readPull = read(credential, ref, DetailPull, false);
    // With no pull request to share yet, the lists are read beside it, not
    // after, and unshared: they may be older than the time of change it says.
    const share = (yield* isShared(credential, path)) ? unmoved(yield* readPull) : undefined;
    const shared = Effect.provideService(Sharing, share);
    const [pull, rawComments, commits, me] = yield* Effect.all(
      [
        readPull,
        listed(credential, `${path}/comments?pagelen=100`, ThreadComment).pipe(shared),
        listed(credential, `${path}/commits?pagelen=50`, PullCommit).pipe(shared),
        viewerEffect,
      ],
      { concurrency: 4 },
    );
    const said = rawComments.filter(
      (each) => !each.deleted && !each.pending && each.content.raw.trim() !== "",
    );
    const threads = threadsOf(said, me);
    const inThreads = new Set(threads.flatMap((thread) => thread.comments.map((each) => each.id)));
    const comments: PrComment[] = [
      ...said
        .filter((each) => !inThreads.has(String(each.id)))
        .map(
          (each): PrComment => ({
            id: String(each.id),
            kind: "issue-comment",
            author: accountOrNull(each.user),
            body: each.content.raw,
            at: each.created_on,
            url: each.links.html?.href ?? null,
            verdict: null,
            commit: null,
            reactions: [],
            canEdit: each.user?.uuid === me.id,
          }),
        ),
      ...pull.participants.flatMap((participant): PrComment[] => {
        const verdict = verdictOf(participant);
        if (verdict === null || participant.participated_on === null) return [];
        return [
          {
            id: `review:${pull.id}:${participant.user.uuid}`,
            kind: "review",
            author: accountOf(participant.user),
            body: "",
            at: participant.participated_on,
            url: null,
            verdict,
            commit: null,
            reactions: [],
            canEdit: false,
          },
        ];
      }),
    ].sort((one, other) => one.at.localeCompare(other.at));
    return {
      comments,
      threads,
      // Bitbucket lists commits newest first; activity is oldest first.
      commits: commits
        .map((each) => ({
          oid: each.hash,
          headline: each.message.split("\n", 1)[0] ?? "",
          at: each.date,
          author: each.author.user?.display_name ?? each.author.raw,
        }))
        .reverse(),
      threadsTruncated: false,
    };
  }).pipe(Effect.withSpan("Bitbucket.activityOf"));

// The acts on a pull request's words and people, as T3's
// `BitbucketPullRequestApi` sends them.

/** A new title or description: a partial PUT, which keeps what it doesn't name. */
export const editPr = (
  credential: Credential,
  ref: PrRef,
  change: { readonly title?: string; readonly body?: string },
): Effect.Effect<void, HostFailure, Http> =>
  send(credential, "PUT", pullPath(ref), Schema.Unknown, {
    ...(change.title === undefined ? {} : { title: change.title }),
    ...(change.body === undefined ? {} : { description: change.body }),
  }).pipe(Effect.asVoid);

/** A comment on the conversation. */
/** Posts a conversation comment, answering its number as edits name it. */
export const commentOn = (
  credential: Credential,
  ref: PrRef,
  body: string,
): Effect.Effect<string, HostFailure, Http> =>
  send(credential, "POST", `${pullPath(ref)}/comments`, Schema.Struct({ id: Schema.Int }), {
    content: { raw: body },
  }).pipe(Effect.map(({ body }) => String(body.id)));

/** One comment's new words, by its number. */
export const editComment = (
  credential: Credential,
  ref: PrRef,
  comment: string,
  body: string,
): Effect.Effect<void, HostFailure, Http> =>
  send(credential, "PUT", `${pullPath(ref)}/comments/${enc(comment)}`, Schema.Unknown, {
    content: { raw: body },
  }).pipe(Effect.asVoid);

/** Resolves the conversation a comment starts, or opens it again. */
export const resolveThread = (
  credential: Credential,
  ref: PrRef,
  comment: string,
  resolved: boolean,
): Effect.Effect<void, HostFailure, Http> =>
  send(
    credential,
    resolved ? "POST" : "DELETE",
    `${pullPath(ref)}/comments/${enc(comment)}/resolve`,
    Schema.Unknown,
  ).pipe(Effect.asVoid);

const Reviewers = Schema.Struct({
  author: Schema.NullOr(User),
  reviewers: Schema.Array(User),
});
const Member = Schema.Struct({ user: User });
/** A page of the workspace's members: T3's `MAX_PAGE_SIZE`. */
const MEMBERS = 50;

const membersOf = (credential: Credential, repo: HostRepo) =>
  send(
    credential,
    "GET",
    `/workspaces/${enc(repo.owner)}/members?pagelen=${MEMBERS}`,
    paged(Member),
  ).pipe(Effect.map(({ body }) => body));

/** The workspace's first 50 members, by the names the host shows. */
export const members = (
  credential: Credential,
  repo: HostRepo,
): Effect.Effect<readonly { readonly id: string; readonly name: string }[], HostFailure, Http> =>
  membersOf(credential, repo).pipe(
    Effect.map(({ values }) =>
      values.map(({ user }) => ({ id: user.uuid, name: user.display_name })),
    ),
    Effect.withSpan("Bitbucket.members"),
  );

/** Who may be asked for a review: the workspace's first 50 members, without
 * the author, whom Bitbucket refuses. */
export const reviewerCandidates = (
  credential: Credential,
  ref: PrRef,
): Effect.Effect<PrReviewerCandidates, HostFailure, Http> =>
  Effect.gen(function* () {
    const pull = (yield* send(credential, "GET", pullPath(ref), Reviewers)).body;
    const members = yield* membersOf(credential, ref.repo);
    const requested = new Set(pull.reviewers.map((each) => each.uuid));
    return {
      candidates: members.values.flatMap(({ user }) =>
        user.uuid === pull.author?.uuid
          ? []
          : [
              {
                id: user.uuid,
                kind: "user" as const,
                name: user.display_name,
                requested: requested.has(user.uuid),
              },
            ],
      ),
      truncated: members.next !== undefined,
    };
  }).pipe(Effect.withSpan("Bitbucket.reviewerCandidates"));

/** Asks people for a review, or takes it back: Bitbucket replaces the whole
 * list, so it is read just before. */
export const requestReviewers = (
  credential: Credential,
  ref: PrRef,
  reviewers: readonly { readonly id: string }[],
  requested: boolean,
): Effect.Effect<void, HostFailure, Http> =>
  Effect.gen(function* () {
    const pull = (yield* send(credential, "GET", pullPath(ref), Reviewers)).body;
    const uuids = new Set(pull.reviewers.map((each) => each.uuid));
    for (const each of reviewers) {
      if (requested) uuids.add(each.id);
      else uuids.delete(each.id);
    }
    yield* send(credential, "PUT", pullPath(ref), Schema.Unknown, {
      reviewers: [...uuids].map((uuid) => ({ uuid })),
    });
  }).pipe(Effect.withSpan("Bitbucket.requestReviewers"));

// The Code tab's reads and the review's writes: T3's Bitbucket
// `getPullRequestDiff`, `submitReview` and `replyToComment`.

/** The whole patch is read up to this, and cut there: T3's `DIFF_MAX_BYTES`. */
const DIFF_BYTES = 8 * 1024 * 1024;
/** A file read whole to unfold its unchanged lines. */
const FILE_BYTES = 1024 * 1024;

const isCommit = (commit: string) => /^[0-9a-f]{7,64}$/.test(commit);

/**
 * A pull request's diff, or one commit's, whole: Bitbucket doesn't page it.
 * The pull request's own `/diff` redirects to the repository's for its two
 * commits, which Code follows no redirect to, so it reads that one: the head
 * against its base, from where they part, as the detail's diffstat does. A
 * patch past 8 MB is cut, its last file shown without its lines.
 */
export const diffOf = (
  credential: Credential,
  ref: PrRef,
  commit: string | null,
): Effect.Effect<readonly PrDiffFile[], HostFailure, Http> =>
  Effect.gen(function* () {
    if (commit !== null && !isCommit(commit))
      return yield* refusedIn(credential, "That isn't a commit of this pull request.");
    let spec = commit;
    if (spec === null) {
      const pull = (yield* send(credential, "GET", pullPath(ref), DetailPull)).body;
      const base = pull.destination.commit?.hash;
      spec =
        base === undefined
          ? pull.source.commit.hash
          : `${enc(pull.source.commit.hash)}..${enc(base)}`;
    }
    const { text, cut } = yield* sendRaw(credential, `${repoPath(ref.repo)}/diff/${spec}`, {
      accept: "text/plain",
      maxBytes: DIFF_BYTES,
    });
    return filesOfPatch(text, cut);
  }).pipe(Effect.withSpan("Bitbucket.diffOf"));

/** One file as `revision` has it, to unfold its unchanged lines. */
export const fileLinesOf = (
  credential: Credential,
  ref: PrRef,
  revision: string,
  path: string,
): Effect.Effect<string, HostFailure, Http> =>
  sendRaw(
    credential,
    `${repoPath(ref.repo)}/src/${enc(revision)}/${path.split("/").map(enc).join("/")}`,
    { accept: "*/*", maxBytes: FILE_BYTES },
  ).pipe(
    Effect.flatMap(({ text, cut }) =>
      cut
        ? Effect.fail(refusedIn(credential, `${path} is too large to unfold.`))
        : Effect.succeed(text),
    ),
  );

/** A comment Bitbucket took, by its number. */
const Posted = Schema.Struct({ id: Schema.Int });

/** Where a line comment sits as Bitbucket takes it: `to` a new line, `from` an old one. */
const inlineOf = (comment: PrReviewComment) => {
  const { line, side } = anchorOf(comment.position);
  return { path: comment.path, ...(side === "left" ? { from: line } : { to: line }) };
};

/**
 * A review as Bitbucket takes it, in several requests, T3's order: each
 * line comment, then the summary, then the verdict last, so a review that
 * failed part-way never leaves an approval. Bitbucket takes one line, never
 * a range: a range is sent on its last line, as the window drafts it.
 */
export const submitReview = (
  credential: Credential,
  ref: PrRef,
  review: PrReviewSent,
): Effect.Effect<PrReviewPosted, HostFailure, Http> =>
  Effect.gen(function* () {
    const comments: { id: string; path: string; line: number }[] = [];
    let summary: number | null = null;
    // Each part is its own request: the head is read again before each, and
    // a push between them stops the review, saying what was already posted.
    const atHead = Effect.gen(function* () {
      const now = (yield* send(credential, "GET", pullPath(ref), DetailPull)).body;
      if (sameHead(now.source.commit.hash, review.head)) return;
      const parts = [
        ...(comments.length === 0
          ? []
          : [`${comments.length} line comment${comments.length === 1 ? "" : "s"}`]),
        ...(summary === null ? [] : ["the summary"]),
      ];
      return yield* new HostRefused({
        host: "bitbucket.org",
        status: 409,
        said:
          parts.length === 0
            ? "Nothing was posted."
            : `${parts.join(" and ")} ${parts.length === 1 && comments.length <= 1 ? "was" : "were"} posted; no verdict was given.`,
      });
    });
    for (const comment of review.comments) {
      yield* atHead;
      const { body } = yield* send(credential, "POST", `${pullPath(ref)}/comments`, Posted, {
        content: { raw: comment.body },
        inline: inlineOf(comment),
      });
      comments.push({
        id: String(body.id),
        path: comment.path,
        line: anchorOf(comment.position).line,
      });
    }
    if (review.body.trim().length > 0) {
      yield* atHead;
      summary = (yield* send(credential, "POST", `${pullPath(ref)}/comments`, Posted, {
        content: { raw: review.body },
      })).body.id;
    }
    if (review.verdict !== "comment") {
      yield* atHead;
      yield* send(
        credential,
        "POST",
        `${pullPath(ref)}/${review.verdict === "approve" ? "approve" : "request-changes"}`,
        Schema.Unknown,
      );
    }
    return { review: summary === null ? null : String(summary), comments };
  }).pipe(Effect.withSpan("Bitbucket.submitReview"));

/** A reply in the conversation a comment starts, answering the reply's number. */
export const replyToThread = (
  credential: Credential,
  ref: PrRef,
  thread: string,
  body: string,
): Effect.Effect<string, HostFailure, Http> =>
  send(credential, "POST", `${pullPath(ref)}/comments`, Posted, {
    content: { raw: body },
    parent: { id: Number(thread) },
  }).pipe(Effect.map(({ body: answer }) => String(answer.id)));

/** Bitbucket's own names for the merge methods (T3's `mergeStrategy`). */
const STRATEGIES: Readonly<Record<MergeMethod, string>> = {
  merge: "merge_commit",
  squash: "squash",
  rebase: "rebase_fast_forward",
};

/** The message Bitbucket writes for a merge or a squash, as it writes it:
 * the branch and number, the title, each commit's message oldest first, and
 * who approved. Code sends one only to leave agents' credits out of it. */
export const mergeMessageOf = (input: {
  readonly branch: string;
  readonly number: number;
  readonly title: string;
  readonly commits: readonly string[];
  readonly approvers: readonly string[];
}): string =>
  [
    `Merged in ${input.branch} (pull request #${input.number})`,
    input.title,
    ...input.commits.map((message) => `* ${message.trim()}`),
    ...(input.approvers.length === 0
      ? []
      : [input.approvers.map((name) => `Approved-by: ${name}`).join("\n")]),
  ].join("\n\n");

/**
 * Merges the pull request only as its head is `reviewed`, read just before
 * the merge is asked for: Bitbucket's merge takes no head, so a push in
 * the moment between that read and the merge would still go in. With
 * `dropAgentCredits`, a merge or squash commit's message is Bitbucket's own
 * without agents' credit lines, built before that read; a fast-forward
 * keeps each commit as it is.
 */
export const mergePr = (
  credential: Credential,
  ref: PrRef,
  options: {
    readonly reviewed: ReadHead;
    readonly base: string;
    /** Bitbucket has no merge queue: a card that showed one is refused. */
    readonly queue: boolean;
    readonly method: MergeMethod;
    readonly dropAgentCredits: boolean;
  },
): Effect.Effect<"merged", HostFailure, Http> =>
  Effect.gen(function* () {
    const path = pullPath(ref);
    const read = () => Effect.map(send(credential, "GET", path, DetailPull), ({ body }) => body);
    let message: string | undefined;
    if (options.dropAgentCredits && options.method !== "rebase") {
      const pull = yield* read();
      const commits = yield* listed(credential, `${path}/commits?pagelen=50`, PullCommit);
      const own = mergeMessageOf({
        branch: pull.source.branch.name,
        number: ref.number,
        title: pull.title,
        // Bitbucket lists the newest first.
        commits: [...commits].reverse().map((commit) => commit.message),
        approvers: pull.participants
          .filter((each) => each.approved)
          .map((each) => each.user.display_name),
      });
      const cleaned = removeAgentCredits(own);
      if (cleaned !== own) message = cleaned;
    }
    const now = yield* read();
    if (!sameHead(now.source.commit.hash, options.reviewed))
      return yield* headMoved("bitbucket.org");
    // A retarget while the card waited: the base it shows is the one it merges into.
    if (now.destination.branch.name !== options.base) return yield* baseMoved("bitbucket.org");
    if (options.queue) return yield* queueChanged("bitbucket.org");
    // A merge that runs long answers 202 with a task: it was taken.
    yield* send(credential, "POST", `${path}/merge`, Schema.Unknown, {
      merge_strategy: STRATEGIES[options.method],
      ...(message === undefined ? {} : { message }),
    });
    return "merged" as const;
  }).pipe(Effect.withSpan("Bitbucket.mergePr"));

/** Declines it: Bitbucket's close. */
export const decline = (
  credential: Credential,
  ref: PrRef,
): Effect.Effect<void, HostFailure, Http> =>
  send(credential, "POST", `${pullPath(ref)}/decline`, Schema.Unknown).pipe(
    Effect.asVoid,
    Effect.withSpan("Bitbucket.decline"),
  );
