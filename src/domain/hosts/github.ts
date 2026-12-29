// GitHub's REST API as Code reads and writes pull requests, and its GraphQL
// for what REST lacks: the merge message GitHub would write, the viewer's
// standing and review threads. Its answers are read into `prs/model.ts`'s and
// `prs/detail.ts`'s shapes here and nowhere else.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { removeAgentCredits } from "../prs/credits.ts";
import {
  capabilitiesOf,
  gitHubViewerPermissions,
  type HostDetail,
  IMMEDIATELY_MERGEABLE,
  type PrActivity,
  type PrBreakdown,
  type PrComment,
  type PrDetail,
  type PrLabelCandidates,
  type PrReaction,
  type PrReactionContent,
  type PrReviewer,
  type PrReviewerCandidate,
  type PrReviewerCandidates,
  type PrStanding,
  type PrThreadComment,
  type PrVerdict,
  type PrWorkflowRun,
  type StandingRead,
  toCanTriage,
  toCanWrite,
} from "../prs/detail.ts";
import {
  anchorOf,
  type PrDiffFile,
  type PrFilesViewed,
  type PrFileViewedState,
  type PrListedComment,
  type PrMention,
  type PrReference,
  type PrReviewPosition,
  type PrReviewPosted,
  type PrReviewSent,
  type PrViewedPress,
  REVIEW_COMMENTS,
} from "../prs/diff.ts";
import { breakdownOf as breakdownFrom } from "../prs/file-kind.ts";
import {
  type Account,
  type Check,
  type CheckReport,
  type Comment,
  FIX_ANNOTATIONS,
  type MergeMethod,
  type PrDraft,
  type PrRef,
  type PrState,
  type PrStatus,
  ReadHead,
} from "../prs/model.ts";
import { fileInPatch, fileOfListed, filesOfPatch, withLinesCut } from "../prs/patch.ts";
import { all, type Credential, refusedIn, send, sendRaw, type Viewed } from "./api.ts";
import { CODE_NEEDS } from "./connection-needs.ts";
import { baseMoved, type HostFailure, HostRefused, NotOnHost, queueChanged } from "./failures.ts";
import type { Http } from "./http.ts";
import type { HostRepo } from "./repo.ts";

const User = Schema.Struct({
  login: Schema.String,
  id: Schema.Number,
  /** "Bot" for an app's account. */
  type: Schema.optionalKey(Schema.String),
});
/** A deleted account shows as no user. */
const Author = Schema.NullOr(User);

export const Pull = Schema.Struct({
  number: Schema.Int,
  commits: Schema.optionalKey(Schema.Int),
  title: Schema.String,
  body: Schema.NullOr(Schema.String),
  state: Schema.Literals(["open", "closed"]),
  draft: Schema.Boolean,
  merged: Schema.Boolean,
  mergeable: Schema.NullOr(Schema.Boolean),
  mergeable_state: Schema.String,
  head: Schema.Struct({ sha: Schema.String, ref: Schema.String }),
  base: Schema.Struct({ ref: Schema.String }),
  requested_reviewers: Schema.Array(User),
  additions: Schema.optionalKey(Schema.Int),
  deletions: Schema.optionalKey(Schema.Int),
});
type Pull = typeof Pull.Type;

const CheckRuns = Schema.Struct({
  check_runs: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      status: Schema.String,
      conclusion: Schema.NullOr(Schema.String),
      details_url: Schema.NullOr(Schema.String),
      html_url: Schema.NullOr(Schema.String),
    }),
  ),
});

const CombinedStatus = Schema.Struct({
  statuses: Schema.Array(
    Schema.Struct({
      context: Schema.String,
      state: Schema.String,
      target_url: Schema.NullOr(Schema.String),
    }),
  ),
});

const IssueComment = Schema.Struct({
  id: Schema.Number,
  node_id: Schema.optionalKey(Schema.String),
  user: Author,
  body: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  html_url: Schema.String,
});

const ReviewComment = Schema.Struct({
  id: Schema.Number,
  user: Author,
  body: Schema.String,
  created_at: Schema.String,
  html_url: Schema.String,
  path: Schema.String,
  line: Schema.NullOr(Schema.Int),
});

/** GitHub works out whether an open pull request merges after it answers,
 * and again as its base moves, without changing the answer's ETag: an open
 * one's own read is never stood for by an unchanged ETag, or its
 * mergeability would stay as first read. */
const mergeabilityChanges = (json: unknown) =>
  typeof json !== "object" || json === null || (json as { state?: unknown }).state !== "open";

const enc = encodeURIComponent;
const repoPath = (repo: HostRepo) => `/repos/${enc(repo.owner)}/${enc(repo.name)}`;

const accountOf = (user: typeof Author.Type): Account =>
  user === null
    ? { id: "ghost", name: "ghost" }
    : { id: String(user.id), name: user.login, ...(user.type === "Bot" ? { bot: true } : {}) };

/** A check run's outcome; one still running is pending, a stale one unknown. */
export const runState = (status: string, conclusion: string | null): Check["state"] => {
  if (status !== "completed") return "pending";
  if (conclusion === "success" || conclusion === "neutral" || conclusion === "skipped")
    return "passed";
  if (conclusion === null || conclusion === "stale") return "unknown";
  return "failed";
};

/** A commit status (what CircleCI and the like report), as a check's outcome. */
const statusState = (state: string): Check["state"] =>
  state === "success"
    ? "passed"
    : state === "failure" || state === "error"
      ? "failed"
      : state === "pending"
        ? "pending"
        : "unknown";

const BLOCKED: Readonly<Record<string, string>> = {
  blocked: "A required check or review is missing",
  behind: "Its base moved on: update the branch first",
  dirty: "It conflicts with its base",
  draft: "It is a draft",
};

export const stateOf = (pull: Pull): PrStatus["state"] =>
  pull.merged ? "merged" : pull.state === "closed" ? "closed" : pull.draft ? "draft" : "open";

export const mergeOf = (pull: Pull, state: PrStatus["state"]): PrStatus["merge"] => {
  if (state !== "open")
    return { can: false, why: state === "draft" ? "It is a draft" : `It is ${state}` };
  if (pull.mergeable === true && ["clean", "has_hooks", "unstable"].includes(pull.mergeable_state))
    return { can: true };
  const blocked = BLOCKED[pull.mergeable_state];
  if (blocked !== undefined) return { can: false, why: blocked };
  return pull.mergeable === false ? { can: false, why: "It can't be merged yet." } : { can: null };
};

/** A review's verdict, as Watch tells it. */
const VERDICTS: Readonly<Record<string, Comment["verdict"]>> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
};

/** The review state: each reviewer's latest decision, a requested change first. */
const reviewOf = (pull: Pull, reviews: readonly VerdictReview[]): PrStatus["review"] => {
  const latest = new Map<string, string>();
  for (const review of reviews)
    if (review.user !== null && review.state !== "COMMENTED" && review.state !== "PENDING")
      latest.set(review.user.login, review.state);
  const decisions = [...latest.values()];
  if (decisions.includes("CHANGES_REQUESTED")) return "changes_requested";
  if (decisions.includes("APPROVED")) return "approved";
  return pull.requested_reviewers.length > 0 ? "waiting" : "none";
};

/** `head`'s checks: its check runs and its commit statuses, every page. */
export const checksOf = (
  credential: Credential,
  ref: PrRef,
  head: string,
): Effect.Effect<readonly Check[], HostFailure, Http> =>
  Effect.gen(function* () {
    const commit = `${repoPath(ref.repo)}/commits/${enc(head)}`;
    const [runs, statuses] = yield* Effect.all(
      [
        all(credential, `${commit}/check-runs?per_page=100`, CheckRuns, (page) => page.check_runs),
        all(credential, `${commit}/status?per_page=100`, CombinedStatus, (page) => page.statuses),
      ],
      { concurrency: 2 },
    );
    return [
      ...runs.map((run) => ({
        name: run.name,
        state: runState(run.status, run.conclusion),
        url: run.details_url ?? run.html_url,
      })),
      ...statuses.map((status) => ({
        name: status.context,
        state: statusState(status.state),
        url: status.target_url,
      })),
    ];
  });

/** Which of a head's checks GitHub requires, as last read for a pull
 * request: kept while its head and its checks' names stay the same. */
export type RequiredChecks = Map<
  string,
  { readonly head: string; readonly names: string; readonly required: ReadonlySet<string> }
>;

/** `checks` with GitHub's word on which the base requires, as T3 reads it,
 * asked only while some run and others passed (Watch's early news) and once
 * per head and set of names. A read that fails or meets another head says
 * none are: Watch then waits for every check, as it does without rules. */
const requiredOf = (
  credential: Credential,
  ref: PrRef,
  head: string,
  checks: readonly Check[],
  known: RequiredChecks,
  signIn: string,
): Effect.Effect<readonly Check[], never, Http> =>
  Effect.gen(function* () {
    if (
      !checks.some((check) => check.state === "pending") ||
      !checks.some((check) => check.state === "passed")
    )
      return checks;
    const key = `${signIn}/${repoPath(ref.repo)}/${ref.number}`;
    const names = checks
      .map((check) => check.name)
      .sort()
      .join("\n");
    let kept = known.get(key);
    if (kept === undefined || kept.head !== head || kept.names !== names) {
      const read = yield* Effect.option(
        query(credential, ref, REQUIRED_CONTEXTS, RequiredContexts),
      );
      const commit = Option.getOrUndefined(read)?.repository?.pullRequest?.commits.nodes[0]?.commit;
      if (commit === undefined || commit.oid !== head) return checks;
      kept = {
        head,
        names,
        required: new Set(
          (commit.statusCheckRollup?.contexts.nodes ?? []).flatMap((each) =>
            each.isRequired === true ? [each.name ?? each.context ?? ""] : [],
          ),
        ),
      };
      known.delete(key);
      if (known.size >= 1000) known.delete(known.keys().next().value as string);
      known.set(key, kept);
    }
    const { required } = kept;
    return checks.map((check) => (required.has(check.name) ? { ...check, required: true } : check));
  });

/** Access is cached for an hour per sign-in, repository and account. */
export const PERMISSION_MS = 60 * 60_000;
export type Permissions = Map<
  string,
  { readonly standing: Comment["standing"]; readonly at: number }
>;
const Permission = Schema.Struct({ permission: Schema.String, user: User });

/** Everything Code shows of a pull request, read from GitHub now: every page of each list. */
export const readPr = (
  credential: Credential,
  ref: PrRef,
  permissions: Permissions = new Map(),
  signIn = "",
  required: RequiredChecks = new Map(),
  options?: { readonly standing?: boolean; readonly viewerId?: string | undefined },
): Effect.Effect<PrStatus, HostFailure, Http> =>
  Effect.gen(function* () {
    const base = repoPath(ref.repo);
    const pull = (yield* send(
      credential,
      "GET",
      `${base}/pulls/${ref.number}`,
      Pull,
      undefined,
      mergeabilityChanges,
    )).body;
    const [checks, issue, inline, reviews] = yield* Effect.all(
      [
        checksOf(credential, ref, pull.head.sha).pipe(
          Effect.flatMap((found) =>
            requiredOf(credential, ref, pull.head.sha, found, required, signIn),
          ),
        ),
        all(
          credential,
          `${base}/issues/${ref.number}/comments?per_page=100`,
          Schema.Array(IssueComment),
          (page) => page,
        ),
        all(
          credential,
          `${base}/pulls/${ref.number}/comments?per_page=100`,
          Schema.Array(ReviewComment),
          (page) => page,
        ),
        allReviews(credential, ref),
      ],
      { concurrency: 4 },
    );
    const standing = new Map<string, Comment["standing"]>();
    if (options?.standing !== false) {
      const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
      for (const [key, value] of permissions)
        if (now - value.at >= PERMISSION_MS) permissions.delete(key);
      const authors = new Map<string, typeof User.Type>();
      for (const item of [
        ...issue,
        ...inline,
        ...reviews.filter(
          (review) =>
            review.submitted_at !== undefined &&
            (review.body || VERDICTS[review.state] !== undefined),
        ),
      ]) {
        if (item.user === null) continue;
        const id = String(item.user.id);
        if (id === options?.viewerId) continue;
        authors.set(id, item.user);
      }
      const uncached: (readonly [string, string, typeof User.Type])[] = [];
      for (const [id, user] of authors) {
        const key = `${signIn}/${base}/${id}`;
        const known = permissions.get(key);
        if (known !== undefined) standing.set(id, known.standing);
        else uncached.push([id, key, user]);
      }
      if (uncached.length > 0) {
        const resolved = yield* Effect.forEach(
          uncached,
          ([id, key, user]) =>
            send(
              credential,
              "GET",
              `${base}/collaborators/${enc(user.login)}/permission`,
              Permission,
            ).pipe(
              Effect.map(({ body }) => (body.user.id === user.id ? body.permission : "none")),
              Effect.catchTag("NOT_ON_HOST", () => Effect.succeed("none")),
              Effect.map((access) => {
                const value: Comment["standing"] =
                  access === "admin"
                    ? "maintainer"
                    : access === "write"
                      ? "collaborator"
                      : undefined;
                return [id, key, value] as const;
              }),
            ),
          { concurrency: 4 },
        );
        for (const [id, key, value] of resolved) {
          if (permissions.size >= 1000)
            permissions.delete(permissions.keys().next().value as string);
          permissions.set(key, { standing: value, at: now });
          standing.set(id, value);
        }
      }
    }
    const state = stateOf(pull);
    const comment = (
      feed: "issue" | "inline" | "review",
      item: {
        id: number;
        user: typeof Author.Type;
        body: string | null;
        html_url: string;
      },
      at: string,
      place: { path: string | null; line: number | null },
    ): Comment => ({
      id: `${feed}:${item.id}`,
      author: accountOf(item.user),
      ...(standing.get(String(item.user?.id)) === undefined
        ? {}
        : { standing: standing.get(String(item.user?.id)) }),
      body: item.body ?? "",
      url: item.html_url,
      at,
      ...place,
    });
    const nowhere = { path: null, line: null };
    return {
      ref,
      title: pull.title,
      ...(pull.commits === undefined ? {} : { commits: pull.commits }),
      state,
      head: ReadHead.make(pull.head.sha),
      base: pull.base.ref,
      checks,
      review: reviewOf(pull, reviews),
      comments: [
        ...issue.map((item) => comment("issue", item, item.created_at, nowhere)),
        ...inline.map((item) =>
          comment("inline", item, item.created_at, { path: item.path, line: item.line }),
        ),
        // A review with words, and a verdict with none: each is someone's say.
        ...reviews
          .filter(
            (item) =>
              item.submitted_at !== undefined && (item.body || VERDICTS[item.state] !== undefined),
          )
          .map((item) => {
            const said = comment("review", item, item.submitted_at ?? "", nowhere);
            const verdict = VERDICTS[item.state];
            return verdict === undefined ? said : { ...said, verdict };
          }),
      ],
      ...(pull.mergeable === false || pull.mergeable_state === "dirty"
        ? { conflicting: true }
        : {}),
      // The tokenless fixture lacks reviewThreads; add it when a signed-in fixture is recorded.
      unresolved: null,
      merge: mergeOf(pull, state),
      ...(pull.additions === undefined || pull.deletions === undefined
        ? {}
        : { additions: pull.additions, deletions: pull.deletions }),
    };
  }).pipe(Effect.withSpan("GitHub.readPr"));

/** A head's check runs with what each says of itself (its `output`). */
const ReportedRuns = Schema.Struct({
  check_runs: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      name: Schema.String,
      status: Schema.String,
      conclusion: Schema.NullOr(Schema.String),
      output: Schema.Struct({
        title: Schema.NullOr(Schema.String),
        summary: Schema.NullOr(Schema.String),
        annotations_count: Schema.Number,
      }),
    }),
  ),
});

const Annotation = Schema.Struct({
  path: Schema.String,
  start_line: Schema.NullOr(Schema.Number),
  message: Schema.String,
});

/** What GitHub says about each of `head`'s failing check runs, on Fix's click:
 * one read of the head's runs (their output) and, for the first failing run
 * with annotations, one of its first `FIX_ANNOTATIONS`. Never a log. */
export const checkReports = (
  credential: Credential,
  ref: PrRef,
  head: string,
): Effect.Effect<readonly CheckReport[], HostFailure, Http> =>
  Effect.gen(function* () {
    const base = repoPath(ref.repo);
    const runs = (yield* send(
      credential,
      "GET",
      `${base}/commits/${enc(head)}/check-runs?per_page=100`,
      ReportedRuns,
    )).body.check_runs.filter((run) => runState(run.status, run.conclusion) === "failed");
    const noted = runs.find((run) => run.output.annotations_count > 0);
    const annotations =
      noted === undefined
        ? []
        : (yield* send(
            credential,
            "GET",
            `${base}/check-runs/${noted.id}/annotations?per_page=${FIX_ANNOTATIONS}`,
            Schema.Array(Annotation),
          )).body;
    return runs.map((run) => ({
      name: run.name,
      title: run.output.title,
      summary: run.output.summary,
      annotations:
        run === noted
          ? annotations.map((each) => ({
              path: each.path,
              line: each.start_line,
              message: each.message,
            }))
          : [],
      annotationsTotal: run.output.annotations_count,
    }));
  }).pipe(Effect.withSpan("GitHub.checkReports"));

/** The account the credential signs in as, and whether its scopes say it
 * lacks what Code needs. Classic and OAuth tokens (the GitHub CLI's too)
 * report their scopes here; fine-grained tokens give no such signal, so
 * they are never said to lack it. */
export const viewer = (credential: Credential): Effect.Effect<Viewed, HostFailure, Http> =>
  send(credential, "GET", "/user", User).pipe(
    Effect.map(({ body, headers }) => {
      const scopes = headers["x-oauth-scopes"];
      return {
        account: accountOf(body),
        lacksCodeNeeds: scopes !== undefined && !scopes.split(/,\s*/).includes(CODE_NEEDS),
      };
    }),
  );

/** Opens a pull request from `draft.branch` (in the same repository) into `draft.base`. */
export const createPr = (
  credential: Credential,
  repo: HostRepo,
  draft: PrDraft,
): Effect.Effect<PrRef, HostFailure, Http> =>
  send(credential, "POST", `${repoPath(repo)}/pulls`, Pull, {
    title: draft.title,
    body: draft.body,
    head: draft.branch,
    base: draft.base,
    draft: draft.draft,
  }).pipe(Effect.map(({ body }) => ({ repo, number: body.number })));

/** The open pull request from `branch`, if GitHub has one: one Code or the agent made before. */
export const findOpen = (
  credential: Credential,
  repo: HostRepo,
  branch: string,
): Effect.Effect<Option.Option<PrRef>, HostFailure, Http> =>
  send(
    credential,
    "GET",
    `${repoPath(repo)}/pulls?state=open&per_page=1&head=${enc(`${repo.owner}:${branch}`)}`,
    // A list's items leave out what only a pull request's own read has.
    Schema.Array(Schema.Struct({ number: Schema.Int })),
  ).pipe(
    Effect.map(({ body }) =>
      Option.map(Option.fromNullishOr(body[0]), ({ number }) => ({ repo, number })),
    ),
  );

// What T3 reads with GraphQL for a pull request's detail, Code reads with REST
// where it can, so a polled read revalidates by its ETag: the pull request,
// its reviews, comments and commits. Only what REST lacks is GraphQL: the
// viewer's standing (T3's `ViewerPermissions`) and review threads with their
// resolution (from T3's `ReviewThreads`).

const DetailPull = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  body: Schema.NullOr(Schema.String),
  state: Schema.Literals(["open", "closed"]),
  draft: Schema.Boolean,
  merged: Schema.Boolean,
  mergeable: Schema.NullOr(Schema.Boolean),
  mergeable_state: Schema.String,
  user: Author,
  head: Schema.Struct({ sha: Schema.String, ref: Schema.String }),
  base: Schema.Struct({ ref: Schema.String }),
  created_at: Schema.String,
  updated_at: Schema.String,
  merged_at: Schema.NullOr(Schema.String),
  closed_at: Schema.NullOr(Schema.String),
  additions: Schema.optionalKey(Schema.Int),
  deletions: Schema.optionalKey(Schema.Int),
  changed_files: Schema.optionalKey(Schema.Int),
  /** Armed auto-merge, by its method. */
  auto_merge: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({ merge_method: Schema.optionalKey(Schema.NullOr(Schema.String)) }),
    ),
  ),
  requested_reviewers: Schema.Array(User),
  requested_teams: Schema.Array(Schema.Struct({ slug: Schema.String, name: Schema.String })),
  labels: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      color: Schema.NullOr(Schema.String),
      description: Schema.NullOr(Schema.String),
    }),
  ),
});

const VerdictReview = Schema.Struct({
  id: Schema.Number,
  node_id: Schema.optionalKey(Schema.String),
  user: Author,
  body: Schema.NullOr(Schema.String),
  state: Schema.String,
  html_url: Schema.String,
  commit_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  submitted_at: Schema.optionalKey(Schema.String),
});
type VerdictReview = typeof VerdictReview.Type;

const PullCommit = Schema.Struct({
  sha: Schema.String,
  commit: Schema.Struct({
    message: Schema.String,
    author: Schema.NullOr(Schema.Struct({ name: Schema.String, date: Schema.String })),
    committer: Schema.NullOr(Schema.Struct({ date: Schema.String })),
  }),
});

/** GraphQL's answer: `data`, or `errors` saying why not. */
const graphql = <A, I>(data: Schema.Codec<A, I>) =>
  Schema.Struct({
    data: Schema.optionalKey(Schema.NullOr(data)),
    errors: Schema.optionalKey(Schema.Array(Schema.Struct({ message: Schema.String }))),
  });

const ViewerPermissions = graphql(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        mergeCommitAllowed: Schema.Boolean,
        squashMergeAllowed: Schema.Boolean,
        rebaseMergeAllowed: Schema.Boolean,
        autoMergeAllowed: Schema.Boolean,
        viewerPermission: Schema.NullOr(Schema.String),
        pullRequest: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            state: Schema.Literals(["OPEN", "CLOSED", "MERGED"]),
            isDraft: Schema.Boolean,
            headRefOid: Schema.String,
            headRefName: Schema.String,
            baseRefName: Schema.String,
            viewerCanUpdate: Schema.Boolean,
            viewerDidAuthor: Schema.Boolean,
            /** Permitted, and the base has moved on: false when it is current. */
            viewerCanUpdateBranch: Schema.Boolean,
            headRepository: Schema.NullOr(
              Schema.Struct({
                viewerPermission: Schema.NullOr(Schema.String),
                nameWithOwner: Schema.String,
              }),
            ),
            isCrossRepository: Schema.Boolean,
            maintainerCanModify: Schema.Boolean,
            /** Its base merges through a queue: a merge enqueues it. */
            isMergeQueueEnabled: Schema.Boolean,
            headRepositoryOwner: Schema.NullOr(Schema.Struct({ __typename: Schema.String })),
            headRef: Schema.NullOr(Schema.Struct({ id: Schema.String })),
            /** Asked only with the head's branch: how far the base moved on. */
            baseRef: Schema.optionalKey(
              Schema.NullOr(
                Schema.Struct({
                  compare: Schema.NullOr(Schema.Struct({ behindBy: Schema.Int })),
                }),
              ),
            ),
          }),
        ),
      }),
    ),
  }),
);

const VIEWER_PERMISSIONS =
  "query ViewerPermissions($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed autoMergeAllowed viewerPermission pullRequest(number:$number){title state isDraft headRefOid headRefName baseRefName viewerCanUpdate viewerDidAuthor viewerCanUpdateBranch headRepository{viewerPermission nameWithOwner} isCrossRepository maintainerCanModify isMergeQueueEnabled headRepositoryOwner{__typename} headRef{id}}}}";
/** The same, with how far the base moved on past the head (T3's `baseRef.compare`). */
const VIEWER_PERMISSIONS_BEHIND =
  "query ViewerPermissions($owner:String!,$name:String!,$number:Int!,$headRef:String!){repository(owner:$owner,name:$name){mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed autoMergeAllowed viewerPermission pullRequest(number:$number){title state isDraft headRefOid headRefName baseRefName viewerCanUpdate viewerDidAuthor viewerCanUpdateBranch headRepository{viewerPermission nameWithOwner} isCrossRepository maintainerCanModify isMergeQueueEnabled headRepositoryOwner{__typename} headRef{id} baseRef{compare(headRef:$headRef){behindBy}}}}}";

const RequiredContexts = graphql(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({
            commits: Schema.Struct({
              nodes: Schema.Array(
                Schema.Struct({
                  commit: Schema.Struct({
                    oid: Schema.String,
                    statusCheckRollup: Schema.NullOr(
                      Schema.Struct({
                        contexts: Schema.Struct({
                          nodes: Schema.Array(
                            Schema.Struct({
                              name: Schema.optionalKey(Schema.String),
                              context: Schema.optionalKey(Schema.String),
                              isRequired: Schema.optionalKey(Schema.Boolean),
                            }),
                          ),
                        }),
                      }),
                    ),
                  }),
                }),
              ),
            }),
          }),
        ),
      }),
    ),
  }),
);

// T3's `isRequired(pullRequestNumber:)`, on the head's first hundred contexts.
const REQUIRED_CONTEXTS =
  "query RequiredChecks($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){commits(last:1){nodes{commit{oid statusCheckRollup{contexts(first:100){nodes{...on CheckRun{name isRequired(pullRequestNumber:$number)} ...on StatusContext{context isRequired(pullRequestNumber:$number)}}}}}}}}}}";

const GraphAuthor = Schema.NullOr(
  Schema.Struct({
    __typename: Schema.optionalKey(Schema.String),
    login: Schema.String,
    databaseId: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  }),
);

/** GitHub's reaction groups, by T3's names. */
const REACTIONS = {
  THUMBS_UP: "thumbs-up",
  THUMBS_DOWN: "thumbs-down",
  LAUGH: "laugh",
  HOORAY: "hooray",
  CONFUSED: "confused",
  HEART: "heart",
  ROCKET: "rocket",
  EYES: "eyes",
} as const satisfies Record<string, PrReactionContent>;
export const REACTION_OF_CONTENT = Object.fromEntries(
  Object.entries(REACTIONS).map(([graph, content]) => [content, graph]),
) as Record<PrReactionContent, keyof typeof REACTIONS>;

const ReactionGroups = Schema.Array(
  Schema.Struct({
    content: Schema.String,
    viewerHasReacted: Schema.Boolean,
    reactors: Schema.Struct({ totalCount: Schema.Int }),
  }),
);
const reactionsOf = (groups: typeof ReactionGroups.Type | null | undefined): PrReaction[] =>
  (groups ?? []).flatMap((group) => {
    const content = REACTIONS[group.content as keyof typeof REACTIONS];
    return content === undefined || group.reactors.totalCount === 0
      ? []
      : [{ content, count: group.reactors.totalCount, viewerHasReacted: group.viewerHasReacted }];
  });

/** What the viewer may do with a comment and its reactions, by its node id. */
const Said = Schema.Struct({
  id: Schema.String,
  viewerCanUpdate: Schema.Boolean,
  reactionGroups: Schema.optionalKey(Schema.NullOr(ReactionGroups)),
});

/** One review comment as GraphQL answers it. */
const GraphThreadComment = Schema.Struct({
  id: Schema.String,
  author: GraphAuthor,
  body: Schema.String,
  createdAt: Schema.String,
  url: Schema.String,
  viewerCanUpdate: Schema.optionalKey(Schema.Boolean),
  reactionGroups: Schema.optionalKey(Schema.NullOr(ReactionGroups)),
});

/** A page of one thread's comments, and the cursor past it. */
const ThreadComments = Schema.Struct({
  totalCount: Schema.Int,
  /** Absent, none are past those read. */
  pageInfo: Schema.optionalKey(
    Schema.Struct({
      hasNextPage: Schema.Boolean,
      endCursor: Schema.NullOr(Schema.String),
    }),
  ),
  nodes: Schema.Array(GraphThreadComment),
});

const graphAccount = (author: typeof GraphAuthor.Type): Account | null =>
  author === null
    ? null
    : {
        id: author.databaseId == null ? author.login : String(author.databaseId),
        name: author.login,
        ...(author.__typename === "Bot" ? { bot: true } : {}),
      };

const threadCommentOf = (comment: typeof GraphThreadComment.Type): PrThreadComment => ({
  id: comment.id,
  author: graphAccount(comment.author),
  body: comment.body,
  at: comment.createdAt,
  url: comment.url,
  reactions: reactionsOf(comment.reactionGroups),
  canEdit: comment.viewerCanUpdate ?? false,
});

const THREAD_COMMENT = `id author{__typename login ... on User{databaseId} ... on Bot{databaseId}} body createdAt url viewerCanUpdate reactionGroups{content viewerHasReacted reactors{totalCount}}`;

const ReviewThreads = graphql(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({
            /** The newest hundred of each, for their reactions and whether the viewer may edit them. */
            comments: Schema.optionalKey(Schema.Struct({ nodes: Schema.Array(Said) })),
            reviews: Schema.optionalKey(Schema.Struct({ nodes: Schema.Array(Said) })),
            reviewThreads: Schema.Struct({
              totalCount: Schema.Int,
              nodes: Schema.Array(
                Schema.Struct({
                  id: Schema.String,
                  isResolved: Schema.Boolean,
                  isOutdated: Schema.Boolean,
                  path: Schema.String,
                  line: Schema.NullOr(Schema.Int),
                  diffSide: Schema.Literals(["LEFT", "RIGHT"]),
                  comments: ThreadComments,
                }),
              ),
            }),
          }),
        ),
      }),
    ),
  }),
);

// One page of review threads, ten comments riding with each: T3's
// `ReviewThreadPage` ("A hundred threads times a hundred comments made GitHub
// reserve 10,000 nested rows and charge 104 points").
// The conversation's newest hundred comments and reviews ride along for
// their reactions and the viewer's right to edit them, which REST doesn't say.
const REACTED = "reactionGroups{content viewerHasReacted reactors{totalCount}}";
const REVIEW_THREADS = `query ReviewThreads($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){comments(last:100){nodes{id viewerCanUpdate ${REACTED}}} reviews(last:100){nodes{id viewerCanUpdate ${REACTED}}} reviewThreads(first:100){totalCount nodes{id isResolved isOutdated path line diffSide comments(first:10){totalCount pageInfo{hasNextPage endCursor} nodes{${THREAD_COMMENT}}}}}}}}`;

/** A GraphQL read of one pull request: its `data`, or a refusal in GitHub's words. */
const query = <A, I>(
  credential: Credential,
  ref: PrRef,
  text: string,
  schema: Schema.Codec<
    { readonly data?: A | null; readonly errors?: readonly { readonly message: string }[] },
    I
  >,
  more: Readonly<Record<string, unknown>> = {},
) =>
  send(credential, "POST", "/graphql", schema, {
    query: text,
    variables: { owner: ref.repo.owner, name: ref.repo.name, number: ref.number, ...more },
  }).pipe(
    Effect.flatMap(({ body }) =>
      body.data != null
        ? Effect.succeed(body.data)
        : Effect.fail(
            refusedIn(
              credential,
              body.errors?.map((each) => each.message).join("; ") ?? "GitHub answered nothing",
            ),
          ),
    ),
  );

/** What the viewer may do with the pull request, read now: T3's
 * `ViewerPermissions`, with the pull request's `state` and
 * `viewerCanUpdateBranch`, which T3 reads in its detail for update-branch;
 * with what the same read says of the pull request:
 * its title, whether it is open, its fork and its base's merge queue. */
export const standingReadOf = (
  credential: Credential,
  ref: PrRef,
): Effect.Effect<StandingRead, HostFailure, Http> =>
  Effect.map(standingRead(credential, ref), (read) => ({
    standing: read.standing,
    pull: {
      title: read.title,
      open: read.open,
      state: read.state,
      head: read.head,
      headBranch: read.headBranch,
      base: read.base,
      fork: read.fork,
      mergeQueue: read.mergeQueue,
    },
  }));

/** The viewer's standing, and with `headRef` how many commits the base is ahead of it. */
const standingRead = (
  credential: Credential,
  ref: PrRef,
  canMergeNow?: boolean,
  headRef?: string,
): Effect.Effect<
  {
    standing: PrStanding;
    behindBy: number | null;
    mergeQueue: boolean;
    fork: PrDetail["fork"];
    title: string;
    open: boolean;
    state: PrState;
    head: ReadHead;
    headBranch: string;
    base: string;
  },
  HostFailure,
  Http
> =>
  Effect.gen(function* () {
    const { repository } = yield* query(
      credential,
      ref,
      headRef === undefined ? VIEWER_PERMISSIONS : VIEWER_PERMISSIONS_BEHIND,
      ViewerPermissions,
      headRef === undefined ? {} : { headRef },
    );
    if (repository === null || repository.pullRequest === null)
      return yield* new NotOnHost({ host: "github.com" });
    const pull = repository.pullRequest;
    const behindBy = pull.baseRef?.compare?.behindBy ?? null;
    return {
      behindBy,
      title: pull.title,
      open: pull.state === "OPEN",
      state: (pull.state === "MERGED"
        ? "merged"
        : pull.state === "CLOSED"
          ? "closed"
          : pull.isDraft
            ? "draft"
            : "open") satisfies PrState as PrState,
      head: ReadHead.make(pull.headRefOid),
      headBranch: pull.headRefName,
      base: pull.baseRefName,
      mergeQueue: pull.isMergeQueueEnabled,
      fork: pull.isCrossRepository
        ? {
            repository: pull.headRepository?.nameWithOwner ?? null,
            maintainerEdits: pull.maintainerCanModify,
          }
        : null,
      standing: {
        permissions: gitHubViewerPermissions({
          canWrite: toCanWrite(repository.viewerPermission),
          canDeleteBranch: toCanWrite(pull.headRepository?.viewerPermission),
          canTriage: toCanTriage(repository.viewerPermission),
          canUpdate: pull.viewerCanUpdate,
          didAuthor: pull.viewerDidAuthor,
          // As T3's full permission read: only an open pull request's branch updates.
          canUpdateBranch: pull.state === "OPEN" && pull.viewerCanUpdateBranch,
          autoMergeAllowed: repository.autoMergeAllowed,
          ...(canMergeNow === undefined ? {} : { canMergeNow }),
          canEditMaintainerEdits:
            pull.state === "OPEN" &&
            pull.isCrossRepository &&
            pull.viewerDidAuthor &&
            pull.headRepositoryOwner?.__typename === "User" &&
            pull.headRepository !== null &&
            pull.headRef !== null,
        }),
        mergeMethods: {
          merge: repository.mergeCommitAllowed,
          squash: repository.squashMergeAllowed,
          rebase: repository.rebaseMergeAllowed,
        },
      },
    };
  }).pipe(Effect.withSpan("GitHub.standingOf"));

const REVIEW_STATES: Readonly<Record<string, PrReviewer["verdict"]>> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
};

/** Each reviewer's latest decision, by account, or their latest comment where
 * they made none: GitHub keeps a reply on a line as a review that comments,
 * which leaves an approval, a request for changes or a dismissal as it was. */
const latestReviews = (reviews: readonly VerdictReview[]) => {
  const latest = new Map<string, VerdictReview>();
  for (const review of reviews) {
    if (review.user === null || review.submitted_at === undefined) continue;
    if (!(review.state in REVIEW_STATES)) continue;
    const id = String(review.user.id);
    const kept = latest.get(id);
    if (review.state === "COMMENTED" && kept !== undefined && kept.state !== "COMMENTED") continue;
    latest.set(id, review);
  }
  return latest;
};

const allReviews = (credential: Credential, ref: PrRef) =>
  all(
    credential,
    `${repoPath(ref.repo)}/pulls/${ref.number}/reviews?per_page=100`,
    Schema.Array(VerdictReview),
    (page) => page,
  );

/** A pull request's detail, read from GitHub now. */
export const detailOf = (
  credential: Credential,
  ref: PrRef,
): Effect.Effect<HostDetail, HostFailure, Http> =>
  Effect.gen(function* () {
    const base = repoPath(ref.repo);
    const [pullAnswer, reviewList] = yield* Effect.all(
      [
        send(
          credential,
          "GET",
          `${base}/pulls/${ref.number}`,
          DetailPull,
          undefined,
          mergeabilityChanges,
        ),
        allReviews(credential, ref),
      ],
      { concurrency: 2 },
    );
    const pull = pullAnswer.body;
    const reviews = latestReviews(reviewList);
    const open = pull.state === "open" && !pull.merged;
    const { standing, behindBy, mergeQueue, fork } = yield* standingRead(
      credential,
      ref,
      pull.mergeable === true && ["clean", "has_hooks", "unstable"].includes(pull.mergeable_state),
      // How far the base moved on matters only while it is open.
      open ? pull.head.ref : undefined,
    );
    const requested = new Set(pull.requested_reviewers.map((user) => String(user.id)));
    const reviewer = (user: typeof User.Type): PrReviewer => {
      const review = reviews.get(String(user.id));
      return {
        account: accountOf(user),
        kind: "user",
        requested: requested.has(String(user.id)),
        verdict: review === undefined ? null : (REVIEW_STATES[review.state] ?? null),
        at: review?.submitted_at ?? null,
        commit: review?.commit_id ?? null,
      };
    };
    const reviewed = [...reviews.values()].flatMap((review) =>
      review.user === null || requested.has(String(review.user.id)) ? [] : [review.user],
    );
    const state = stateOf({ ...pull, head: pull.head, requested_reviewers: [] });
    const mergeability: PrDetail["mergeability"] =
      pull.mergeable === true ? "mergeable" : pull.mergeable === false ? "conflicting" : "unknown";
    return {
      ref,
      title: pull.title,
      body: pull.body ?? "",
      author: pull.user === null ? null : accountOf(pull.user),
      state,
      head: ReadHead.make(pull.head.sha),
      headBranch: pull.head.ref,
      base: pull.base.ref,
      createdAt: pull.created_at,
      updatedAt: pull.updated_at,
      mergedAt: pull.merged_at,
      closedAt: pull.closed_at,
      additions: pull.additions ?? null,
      deletions: pull.deletions ?? null,
      changedFiles: pull.changed_files ?? null,
      reviewers: [
        ...pull.requested_reviewers.map(reviewer),
        ...pull.requested_teams.map(
          (team): PrReviewer => ({
            account: { id: `team:${team.slug}`, name: team.name },
            kind: "team",
            requested: true,
            verdict: null,
            at: null,
            commit: null,
          }),
        ),
        ...reviewed.map(reviewer),
      ],
      labels: pull.labels.map(({ name, color, description }) => ({ name, color, description })),
      mergeability,
      behindBy: open ? behindBy : null,
      autoMerge:
        pull.auto_merge == null
          ? ({ _tag: "off" } as const)
          : ({ _tag: "on", method: methodOf(pull.auto_merge.merge_method) } as const),
      mergeQueue,
      fork,
      // A fork's runs wait for a maintainer; a read that fails leaves none
      // to approve, as T3's `unavailable`.
      workflowApprovals:
        open && fork !== null
          ? yield* awaitingApproval(credential, ref, pull.head.sha, pull.head.ref).pipe(
              Effect.map((runs) => runs.length),
              Effect.catchIf(
                (failure) => failure._tag !== "RATE_LIMITED",
                () => Effect.succeed(0),
              ),
            )
          : 0,
      capabilities: capabilitiesOf("github.com"),
      viewer: standing,
    };
  }).pipe(Effect.withSpan("GitHub.detailOf"));

/** A merge method as GitHub names it, where Code knows it. */
const methodOf = (named: string | null | undefined): MergeMethod | null => {
  const method = named?.toLowerCase();
  return method === "merge" || method === "squash" || method === "rebase" ? method : null;
};

const WorkflowRuns = Schema.Struct({
  total_count: Schema.optionalKey(Schema.Int),
  workflow_runs: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      name: Schema.NullOr(Schema.String),
      run_number: Schema.Int,
      head_branch: Schema.NullOr(Schema.String),
      status: Schema.NullOr(Schema.String),
      conclusion: Schema.NullOr(Schema.String),
    }),
  ),
});

/** The most runs read for approval; past it, T3 refuses to approve any. */
const WORKFLOW_APPROVAL_LIMIT = 1_000;

/** The head's workflow runs from its fork that wait for a maintainer's
 * approval: T3's `listActionRequiredRuns`. */
const awaitingApproval = (credential: Credential, ref: PrRef, head: string, branch: string) =>
  Effect.gen(function* () {
    const runs: PrWorkflowRun[] = [];
    for (let page = 1; runs.length <= WORKFLOW_APPROVAL_LIMIT; page += 1) {
      const { body } = yield* send(
        credential,
        "GET",
        `${repoPath(ref.repo)}/actions/runs?head_sha=${enc(head)}&branch=${enc(branch)}&event=pull_request&status=action_required&per_page=100&page=${page}`,
        WorkflowRuns,
      );
      // Maintainer-gated runs can report completed/action_required.
      for (const run of body.workflow_runs)
        if (
          (run.conclusion === "action_required" || run.status === "action_required") &&
          run.head_branch === branch
        )
          runs.push({ id: run.id, name: run.name ?? "Workflow", number: run.run_number });
      if (body.workflow_runs.length < 100) break;
    }
    return runs;
  });

/** The fork's runs on `head` that wait for a maintainer now, as a card lists them. */
export const pendingRuns = (
  credential: Credential,
  ref: PrRef,
  head: ReadHead,
  branch: string,
): Effect.Effect<readonly PrWorkflowRun[], HostFailure, Http> =>
  awaitingApproval(credential, ref, head, branch).pipe(Effect.withSpan("GitHub.pendingRuns"));

/** What has been said and done on a pull request, read from GitHub now, resolving `viewer` concurrently. */
export const activityWith = (
  credential: Credential,
  ref: PrRef,
  viewerEffect: Effect.Effect<Account, HostFailure, Http>,
): Effect.Effect<PrActivity, HostFailure, Http> =>
  Effect.gen(function* () {
    const base = repoPath(ref.repo);
    const [issue, reviews, commits, { repository }, me] = yield* Effect.all(
      [
        all(
          credential,
          `${base}/issues/${ref.number}/comments?per_page=100`,
          Schema.Array(IssueComment),
          (page) => page,
        ),
        allReviews(credential, ref),
        all(
          credential,
          `${base}/pulls/${ref.number}/commits?per_page=100`,
          Schema.Array(PullCommit),
          (page) => page,
        ),
        query(credential, ref, REVIEW_THREADS, ReviewThreads),
        viewerEffect,
      ],
      { concurrency: 5 },
    );
    const pull = repository?.pullRequest;
    const threads = pull?.reviewThreads;
    if (pull == null || threads === undefined) return yield* new NotOnHost({ host: "github.com" });
    const said = new Map(
      [...(pull.comments?.nodes ?? []), ...(pull.reviews?.nodes ?? [])].map((each) => [
        each.id,
        each,
      ]),
    );
    // Past the newest hundred GraphQL answered for, the author may edit their own.
    const mine = (user: typeof Author.Type) => user !== null && String(user.id) === me.id;
    const comments: PrComment[] = [
      ...issue.map((item): PrComment => {
        const id = item.node_id ?? `issue:${item.id}`;
        const known = said.get(id);
        return {
          id,
          kind: "issue-comment",
          author: item.user === null ? null : accountOf(item.user),
          body: item.body ?? "",
          at: item.created_at,
          url: item.html_url,
          verdict: null,
          commit: null,
          reactions: reactionsOf(known?.reactionGroups),
          canEdit: known?.viewerCanUpdate ?? mine(item.user),
        };
      }),
      ...reviews.flatMap((item): PrComment[] => {
        if (item.submitted_at === undefined || !(item.state in REVIEW_STATES)) return [];
        // A review that says nothing and decides nothing only carries its line
        // comments, which are their threads'.
        if (item.state === "COMMENTED" && (item.body ?? "").trim() === "") return [];
        const id = item.node_id ?? `review:${item.id}`;
        return [
          {
            id,
            kind: "review",
            author: item.user === null ? null : accountOf(item.user),
            body: item.body ?? "",
            at: item.submitted_at,
            url: item.html_url,
            verdict: REVIEW_STATES[item.state] ?? null,
            commit: item.commit_id ?? null,
            reactions: reactionsOf(said.get(id)?.reactionGroups),
            // A review's own words are never edited here, as in T3.
            canEdit: false,
          },
        ];
      }),
    ].sort((one, other) => one.at.localeCompare(other.at));
    return {
      comments,
      threads: threads.nodes.map((thread) => ({
        id: thread.id,
        path: thread.path,
        line: thread.line,
        side: thread.diffSide === "LEFT" ? ("left" as const) : ("right" as const),
        resolved: thread.isResolved,
        outdated: thread.isOutdated,
        comments: thread.comments.nodes.map(threadCommentOf),
        commentCount: thread.comments.totalCount,
        moreComments: thread.comments.pageInfo?.hasNextPage
          ? thread.comments.pageInfo.endCursor
          : null,
      })),
      commits: commits.map((each) => ({
        oid: each.sha,
        headline: each.commit.message.split("\n", 1)[0] ?? "",
        at: each.commit.committer?.date ?? each.commit.author?.date ?? "",
        author: each.commit.author?.name ?? null,
      })),
      threadsTruncated: threads.totalCount > threads.nodes.length,
    };
  }).pipe(Effect.withSpan("GitHub.activityOf"));

/** What has been said and done on a pull request, read from GitHub now. */
export const activityOf = (
  credential: Credential,
  ref: PrRef,
  me: Account,
): Effect.Effect<PrActivity, HostFailure, Http> =>
  activityWith(credential, ref, Effect.succeed(me));

// A pull request's diff stat by kind of file: T3's `PullRequestFileStats`,
// five pages of a hundred files at most, and none past them.

const FileStats = graphql(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({
            files: Schema.NullOr(
              Schema.Struct({
                pageInfo: Schema.Struct({
                  hasNextPage: Schema.Boolean,
                  endCursor: Schema.NullOr(Schema.String),
                }),
                nodes: Schema.Array(
                  Schema.Struct({
                    path: Schema.String,
                    additions: Schema.Int,
                    deletions: Schema.Int,
                  }),
                ),
              }),
            ),
          }),
        ),
      }),
    ),
  }),
);
const FILE_STATS =
  "query PullRequestFileStats($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$number){files(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{path additions deletions}}}}}";
/** Pages of files read for the split: T3's `FILES_VIEWED_MAX_PAGES`. */
const FILE_STATS_PAGES = 5;

export const breakdownOf = (
  credential: Credential,
  ref: PrRef,
): Effect.Effect<PrBreakdown, HostFailure, Http> =>
  Effect.gen(function* () {
    const files: { path: string; additions: number; deletions: number }[] = [];
    let after: string | null = null;
    for (let page = 0; page < FILE_STATS_PAGES; page += 1) {
      const data: NonNullable<typeof FileStats.Type.data> = yield* query(
        credential,
        ref,
        FILE_STATS,
        FileStats,
        { after },
      );
      const list = data.repository?.pullRequest?.files;
      if (list == null) return yield* new NotOnHost({ host: "github.com" });
      files.push(...list.nodes);
      if (!list.pageInfo.hasNextPage) return breakdownFrom(files);
      after = list.pageInfo.endCursor;
    }
    return null;
  }).pipe(Effect.withSpan("GitHub.breakdownOf"));

// The acts on a pull request's words and people: T3's
// `GitHubPullRequestApi` writes, REST where it has them and GraphQL for
// what only GraphQL does (an edit by node id, reactions, resolving).

/** A GraphQL write: its `data`, or a refusal in GitHub's words. */
const mutate = (credential: Credential, text: string, variables: Record<string, unknown>) =>
  send(
    credential,
    "POST",
    "/graphql",
    Schema.Struct({
      data: Schema.optionalKey(Schema.NullOr(Schema.Unknown)),
      errors: Schema.optionalKey(Schema.Array(Schema.Struct({ message: Schema.String }))),
    }),
    { query: text, variables },
  ).pipe(
    Effect.flatMap(({ body }) =>
      body.errors === undefined || body.errors.length === 0
        ? Effect.void
        : Effect.fail(refusedIn(credential, body.errors.map((each) => each.message).join("; "))),
    ),
  );

/** A new title or description: only the fields given change. */
export const editPr = (
  credential: Credential,
  ref: PrRef,
  change: {
    readonly title?: string;
    readonly body?: string;
    readonly maintainerEdits?: boolean;
  },
): Effect.Effect<void, HostFailure, Http> =>
  send(credential, "PATCH", `${repoPath(ref.repo)}/pulls/${ref.number}`, Schema.Unknown, {
    ...(change.title === undefined ? {} : { title: change.title }),
    ...(change.body === undefined ? {} : { body: change.body }),
    ...(change.maintainerEdits === undefined
      ? {}
      : { maintainer_can_modify: change.maintainerEdits }),
  }).pipe(Effect.asVoid);

/** A comment on the conversation. */
/** Posts a conversation comment, answering its node id: the one edits and reactions name. */
export const commentOn = (
  credential: Credential,
  ref: PrRef,
  body: string,
): Effect.Effect<string, HostFailure, Http> =>
  send(
    credential,
    "POST",
    `${repoPath(ref.repo)}/issues/${ref.number}/comments`,
    Schema.Struct({ node_id: Schema.String }),
    { body },
  ).pipe(Effect.map(({ body }) => body.node_id));

/** One comment's new words, by its node id: a conversation comment or one in a review thread. */
export const editComment = (
  credential: Credential,
  comment: { readonly id: string; readonly kind: "issue-comment" | "review-comment" },
  body: string,
): Effect.Effect<void, HostFailure, Http> =>
  comment.kind === "issue-comment"
    ? mutate(
        credential,
        "mutation UpdateComment($id:ID!,$body:String!){updateIssueComment(input:{id:$id,body:$body}){issueComment{id}}}",
        { id: comment.id, body },
      )
    : mutate(
        credential,
        "mutation UpdateReviewComment($id:ID!,$body:String!){updatePullRequestReviewComment(input:{pullRequestReviewCommentId:$id,body:$body}){pullRequestReviewComment{id}}}",
        { id: comment.id, body },
      );

/** Gives or takes back the viewer's reaction on a comment, by its node id. */
export const react = (
  credential: Credential,
  subject: string,
  content: PrReactionContent,
  on: boolean,
): Effect.Effect<void, HostFailure, Http> =>
  mutate(
    credential,
    on
      ? "mutation AddReaction($id:ID!,$content:ReactionContent!){addReaction(input:{subjectId:$id,content:$content}){reaction{content}}}"
      : "mutation RemoveReaction($id:ID!,$content:ReactionContent!){removeReaction(input:{subjectId:$id,content:$content}){reaction{content}}}",
    { id: subject, content: REACTION_OF_CONTENT[content] },
  );

/** Resolves a review thread, or opens it again. */
export const resolveThread = (
  credential: Credential,
  thread: string,
  resolved: boolean,
): Effect.Effect<void, HostFailure, Http> =>
  mutate(
    credential,
    resolved
      ? "mutation ResolveThread($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}"
      : "mutation UnresolveThread($id:ID!){unresolveReviewThread(input:{threadId:$id}){thread{isResolved}}}",
    { id: thread },
  );

const ReviewerCandidates = graphql(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        assignableUsers: Schema.Struct({
          pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean }),
          nodes: Schema.Array(Schema.Struct({ login: Schema.String })),
        }),
        pullRequest: Schema.NullOr(
          Schema.Struct({
            author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
            reviewRequests: Schema.Struct({
              nodes: Schema.Array(
                Schema.Struct({
                  requestedReviewer: Schema.NullOr(
                    Schema.Struct({
                      login: Schema.optionalKey(Schema.String),
                      slug: Schema.optionalKey(Schema.String),
                      combinedSlug: Schema.optionalKey(Schema.String),
                    }),
                  ),
                }),
              ),
            }),
          }),
        ),
      }),
    ),
  }),
);
// T3's `ReviewerCandidates`: `assignableUsers` is the list GitHub's own
// picker is built from, which a reader without push access can still read;
// a team only where one was already asked, so it can be taken back.
const REVIEWER_CANDIDATES =
  "query ReviewerCandidates($owner:String!,$name:String!,$number:Int!,$query:String){repository(owner:$owner,name:$name){assignableUsers(first:100,query:$query){pageInfo{hasNextPage} nodes{login}} pullRequest(number:$number){author{login} reviewRequests(first:100){nodes{requestedReviewer{... on User{login} ... on Bot{login} ... on Team{slug combinedSlug}}}}}}}";

/** Who the viewer may ask for a review, those asked already marked: T3's
 * `toReviewerCandidates`, without the author. With `search`, the host's
 * matches alone. */
export const reviewerCandidates = (
  credential: Credential,
  ref: PrRef,
  search?: string,
): Effect.Effect<PrReviewerCandidates, HostFailure, Http> =>
  Effect.gen(function* () {
    const { repository } = yield* query(credential, ref, REVIEWER_CANDIDATES, ReviewerCandidates, {
      query: search ?? null,
    });
    if (repository === null || repository.pullRequest === null)
      return yield* new NotOnHost({ host: "github.com" });
    const author = repository.pullRequest.author?.login;
    const candidates = new Map<string, PrReviewerCandidate>();
    for (const { requestedReviewer: asked } of repository.pullRequest.reviewRequests.nodes) {
      if (asked === null) continue;
      if (asked.slug !== undefined)
        candidates.set(`team ${asked.slug}`, {
          id: asked.slug,
          kind: "team",
          name: asked.combinedSlug ?? asked.slug,
          requested: true,
        });
      else if (asked.login !== undefined)
        candidates.set(`user ${asked.login}`, {
          id: asked.login,
          kind: "user",
          name: asked.login,
          requested: true,
        });
    }
    const matched = new Set<string>();
    for (const { login } of repository.assignableUsers.nodes) {
      matched.add(login);
      if (login === author || candidates.has(`user ${login}`)) continue;
      candidates.set(`user ${login}`, { id: login, kind: "user", name: login, requested: false });
    }
    return {
      candidates: [...candidates.values()].filter(
        (each) => !search?.trim() || (each.kind === "user" && matched.has(each.id)),
      ),
      truncated: repository.assignableUsers.pageInfo.hasNextPage,
    };
  }).pipe(Effect.withSpan("GitHub.reviewerCandidates"));

/** Asks people and teams for a review, or takes the request back. */
export const requestReviewers = (
  credential: Credential,
  ref: PrRef,
  reviewers: readonly { readonly id: string; readonly kind: "user" | "team" }[],
  requested: boolean,
): Effect.Effect<void, HostFailure, Http> =>
  send(
    credential,
    requested ? "POST" : "DELETE",
    `${repoPath(ref.repo)}/pulls/${ref.number}/requested_reviewers`,
    Schema.Unknown,
    {
      reviewers: reviewers.filter((each) => each.kind === "user").map((each) => each.id),
      team_reviewers: reviewers.filter((each) => each.kind === "team").map((each) => each.id),
    },
  ).pipe(Effect.asVoid);

const RepositoryLabel = Schema.Struct({
  name: Schema.String,
  color: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
});

/** The repository's labels, its first hundred, each marked where `applied` has it. */
export const labelCandidates = (
  credential: Credential,
  ref: PrRef,
  applied: ReadonlySet<string>,
): Effect.Effect<PrLabelCandidates, HostFailure, Http> =>
  send(
    credential,
    "GET",
    `${repoPath(ref.repo)}/labels?per_page=100`,
    Schema.Array(RepositoryLabel),
  ).pipe(
    Effect.map(({ body, headers }) => ({
      candidates: body.map((label) => ({ ...label, applied: applied.has(label.name) })),
      truncated: /rel="next"/.test(headers.link ?? ""),
    })),
  );

/** Puts labels on, or takes them off one by one: GitHub takes one off at a time. */
export const setLabels = (
  credential: Credential,
  ref: PrRef,
  names: readonly string[],
  applied: boolean,
): Effect.Effect<void, HostFailure, Http> =>
  applied
    ? send(
        credential,
        "POST",
        `${repoPath(ref.repo)}/issues/${ref.number}/labels`,
        Schema.Unknown,
        { labels: names },
      ).pipe(Effect.asVoid)
    : Effect.forEach(
        names,
        (name) =>
          send(
            credential,
            "DELETE",
            `${repoPath(ref.repo)}/issues/${ref.number}/labels/${enc(name)}`,
            Schema.Unknown,
          ).pipe(
            // One already off is off.
            Effect.catchTag("NOT_ON_HOST", () => Effect.void),
          ),
        { discard: true },
      );

// The Code tab's reads and the review's writes: T3's `getPullRequestDiff`,
// `getPullRequestFilesViewed`, `setPullRequestFilesViewed`, `submitReview`,
// `replyToReviewThread`, `searchRepositoryAuthors` and
// `searchRepositoryReferences`.

/** A whole diff past this is cut, and read by its pages of files: T3's `DIFF_MAX_OUTPUT_BYTES`. */
const DIFF_BYTES = 8 * 1024 * 1024;
/** One withheld file is cut from a whole diff up to this: T3's `WITHHELD_FILE_DIFF_MAX_OUTPUT_BYTES`. */
const WITHHELD_DIFF_BYTES = 32 * 1024 * 1024;
/** Files a page of GitHub's list holds: T3's `DIFF_FILES_PAGE_SIZE`. */
const FILES_PAGE = 100;
/** A file read whole to unfold its unchanged lines: T3's `DIFF_FILE_MAX_OUTPUT_BYTES`. */
const FILE_BYTES = 1024 * 1024;
const DIFF_ACCEPT = "application/vnd.github.diff";

const ListedFile = Schema.Struct({
  filename: Schema.String,
  previous_filename: Schema.optionalKey(Schema.String),
  status: Schema.String,
  additions: Schema.Int,
  deletions: Schema.Int,
  sha: Schema.optionalKey(Schema.NullOr(Schema.String)),
  patch: Schema.optionalKey(Schema.String),
});
const CommitFiles = Schema.Struct({
  files: Schema.optionalKey(Schema.NullOr(Schema.Array(ListedFile))),
});

/** A commit's id as GitHub takes one in a path. */
const isCommit = (commit: string) => /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(commit);

/** A diff as a host gives it: its files, the host's next page where it pages them. */
export interface HostDiff {
  readonly files: readonly PrDiffFile[];
  readonly next: number | null;
  readonly withheldReadable: boolean;
}

const filesPage = (
  credential: Credential,
  ref: PrRef,
  commit: string | null,
  page: number,
  withheldReadable: boolean,
): Effect.Effect<HostDiff, HostFailure, Http> => {
  const paging = `per_page=${FILES_PAGE}&page=${page}`;
  const files =
    commit === null
      ? Effect.map(
          send(
            credential,
            "GET",
            `${repoPath(ref.repo)}/pulls/${ref.number}/files?${paging}`,
            Schema.Array(ListedFile),
          ),
          ({ body }) => body,
        )
      : Effect.map(
          send(credential, "GET", `${repoPath(ref.repo)}/commits/${commit}?${paging}`, CommitFiles),
          ({ body }) => body.files ?? [],
        );
  return Effect.map(files, (listed) => ({
    files: listed.map(fileOfListed),
    // Counted raw, so an entry Code can't read never ends the paging early.
    next: listed.length >= FILES_PAGE ? page + 1 : null,
    withheldReadable,
  }));
};

/**
 * A pull request's diff, or one commit's: T3's `getPullRequestDiff`. The
 * whole diff in one read where GitHub gives it within 8 MB; past that, or
 * past the 300 files GitHub draws a diff for (406), its list of files a
 * hundred at a time, whose large files come without lines, each read alone
 * by `diffFileOf`. A commit is read by its pages from the first.
 */
export const diffOf = (
  credential: Credential,
  ref: PrRef,
  scope: { readonly commit: string | null; readonly page: number | null },
): Effect.Effect<HostDiff, HostFailure, Http> => {
  if (scope.commit !== null && !isCommit(scope.commit))
    return Effect.fail(refusedIn(credential, "That isn't a commit of this pull request."));
  if (scope.page !== null || scope.commit !== null)
    return filesPage(credential, ref, scope.commit, scope.page ?? 1, true);
  return sendRaw(credential, `${repoPath(ref.repo)}/pulls/${ref.number}`, {
    accept: DIFF_ACCEPT,
    maxBytes: DIFF_BYTES,
  }).pipe(
    Effect.flatMap(({ text, cut }) =>
      cut
        ? filesPage(credential, ref, null, 1, true)
        : Effect.succeed({ files: filesOfPatch(text), next: null, withheldReadable: true }),
    ),
    // That refusal covers one file's read too, so none is offered.
    Effect.catchIf(
      (failure) => failure instanceof HostRefused && failure.status === 406,
      () => filesPage(credential, ref, null, 1, false),
    ),
  );
};

/** One file the list withheld, cut from the whole diff (GitHub has no
 * diff of one file), its very long lines cut too. */
export const diffFileOf = (
  credential: Credential,
  ref: PrRef,
  commit: string | null,
  path: string,
): Effect.Effect<PrDiffFile, HostFailure, Http> => {
  if (commit !== null && !isCommit(commit))
    return Effect.fail(refusedIn(credential, "That isn't a commit of this pull request."));
  return sendRaw(
    credential,
    commit === null
      ? `${repoPath(ref.repo)}/pulls/${ref.number}`
      : `${repoPath(ref.repo)}/commits/${commit}`,
    { accept: DIFF_ACCEPT, maxBytes: WITHHELD_DIFF_BYTES },
  ).pipe(
    Effect.flatMap(({ text, cut }) => {
      const file = cut ? null : fileInPatch(text, path);
      return file === null
        ? Effect.fail(
            refusedIn(
              credential,
              cut
                ? `The diff for ${path} is too large to load.`
                : `GitHub's diff does not include ${path}.`,
            ),
          )
        : Effect.succeed(withLinesCut(file));
    }),
  );
};

/** A path's segments, each as a URL takes it. */
const pathOf = (path: string) => path.split("/").map(enc).join("/");

/** One file's lines `from` to `to` as `revision` has it: what unfolds
 * unchanged lines between hunks. */
export const fileLinesOf = (
  credential: Credential,
  ref: PrRef,
  revision: string,
  path: string,
): Effect.Effect<string, HostFailure, Http> =>
  sendRaw(credential, `${repoPath(ref.repo)}/contents/${pathOf(path)}?ref=${enc(revision)}`, {
    accept: "application/vnd.github.raw",
    maxBytes: FILE_BYTES,
  }).pipe(
    Effect.flatMap(({ text, cut }) =>
      cut
        ? Effect.fail(refusedIn(credential, `${path} is too large to unfold.`))
        : Effect.succeed(text),
    ),
  );

const FilesViewed = graphql(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({
            files: Schema.NullOr(
              Schema.Struct({
                pageInfo: Schema.Struct({
                  hasNextPage: Schema.Boolean,
                  endCursor: Schema.NullOr(Schema.String),
                }),
                nodes: Schema.Array(
                  Schema.Struct({ path: Schema.String, viewerViewedState: Schema.String }),
                ),
              }),
            ),
          }),
        ),
      }),
    ),
  }),
);
// GraphQL only, since the REST file list carries no viewed state: T3's `PullRequestFilesViewed`.
const FILES_VIEWED =
  "query PullRequestFilesViewed($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$number){files(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{path viewerViewedState}}}}}";
/** Pages of marks read: T3's `FILES_VIEWED_MAX_PAGES`. */
const FILES_VIEWED_PAGES = 5;

const viewedStateOf = (raw: string): PrFileViewedState => {
  const state = raw.trim().toUpperCase();
  return state === "VIEWED" ? "viewed" : state === "DISMISSED" ? "dismissed" : "unviewed";
};

/** Which files the account Code signs in as has marked viewed, GitHub's own marks. */
export const filesViewedOf = (
  credential: Credential,
  ref: PrRef,
): Effect.Effect<PrFilesViewed, HostFailure, Http> =>
  Effect.gen(function* () {
    const files: { path: string; state: PrFileViewedState }[] = [];
    let after: string | null = null;
    for (let page = 0; page < FILES_VIEWED_PAGES; page += 1) {
      const data: NonNullable<typeof FilesViewed.Type.data> = yield* query(
        credential,
        ref,
        FILES_VIEWED,
        FilesViewed,
        { after },
      );
      const list = data.repository?.pullRequest?.files;
      if (list == null) return yield* new NotOnHost({ host: "github.com" });
      for (const node of list.nodes)
        if (node.path !== "")
          files.push({ path: node.path, state: viewedStateOf(node.viewerViewedState) });
      if (!list.pageInfo.hasNextPage) return { files, truncated: false };
      after = list.pageInfo.endCursor;
    }
    return { files, truncated: true };
  }).pipe(Effect.withSpan("GitHub.filesViewedOf"));

const PullId = graphql(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({ pullRequest: Schema.NullOr(Schema.Struct({ id: Schema.String })) }),
    ),
  }),
);
const PULL_ID =
  "query PullRequestId($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){id}}}";

/** Ticks files viewed or unticks them, in one request: each press an alias
 * of its own, which GitHub runs in order, so the last press of a path wins. */
export const setFilesViewed = (
  credential: Credential,
  ref: PrRef,
  presses: readonly PrViewedPress[],
): Effect.Effect<void, HostFailure, Http> =>
  Effect.gen(function* () {
    if (presses.length === 0) return;
    const { repository } = yield* query(credential, ref, PULL_ID, PullId);
    const id = repository?.pullRequest?.id;
    if (id === undefined) return yield* new NotOnHost({ host: "github.com" });
    const fields = presses.map(
      (press, index) =>
        `f${index}:${press.viewed ? "markFileAsViewed" : "unmarkFileAsViewed"}(input:{pullRequestId:$pr,path:$p${index}}){clientMutationId}`,
    );
    const declared = presses.map((_, index) => `$p${index}:String!`).join(",");
    yield* mutate(credential, `mutation SetFilesViewed($pr:ID!,${declared}){${fields.join(" ")}}`, {
      pr: id,
      ...Object.fromEntries(presses.map((press, index) => [`p${index}`, press.path])),
    });
  }).pipe(Effect.withSpan("GitHub.setFilesViewed"));

const REVIEW_EVENTS: Readonly<Record<PrVerdict, string>> = {
  comment: "COMMENT",
  approve: "APPROVE",
  "request-changes": "REQUEST_CHANGES",
};

const gitHubPosition = (position: PrReviewPosition) => {
  const { line, side } = anchorOf(position);
  return { line, side: side === "left" ? ("LEFT" as const) : ("RIGHT" as const) };
};

const Reviewed = Schema.Struct({ id: Schema.Int, node_id: Schema.String });
const ReviewComments = Schema.Array(
  Schema.Struct({
    node_id: Schema.String,
    path: Schema.String,
    line: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  }),
);

/** A review in one request, T3's `buildReviewSubmission`: the verdict, the
 * summary and every line comment, on the head the person reviewed. GitHub's
 * answer names the review, not its line comments: `reviewCommentsOf` reads
 * them after, as a read. */
export const submitReview = (
  credential: Credential,
  ref: PrRef,
  review: PrReviewSent,
): Effect.Effect<PrReviewPosted, HostFailure, Http> =>
  send(credential, "POST", `${repoPath(ref.repo)}/pulls/${ref.number}/reviews`, Reviewed, {
    event: REVIEW_EVENTS[review.verdict],
    body: review.body,
    commit_id: review.head,
    comments: review.comments.map((comment) => {
      const end = gitHubPosition(comment.position);
      const start = comment.start === undefined ? null : gitHubPosition(comment.start);
      // GitHub refuses a start that is the end itself, so a one-line range is sent as one line.
      const ranged = start !== null && (start.line !== end.line || start.side !== end.side);
      return {
        path: comment.path,
        ...(ranged ? { start_line: start.line, start_side: start.side } : {}),
        ...end,
        body: comment.body,
      };
    }),
  }).pipe(
    Effect.map(({ body }) => ({
      review: body.node_id,
      comments: review.comments.length === 0 ? [] : null,
      ...(review.comments.length === 0 ? {} : { reviewNumber: body.id }),
    })),
    Effect.withSpan("GitHub.submitReview"),
  );

/** A posted review's line comments, in the order sent. */
export const reviewCommentsOf = (
  credential: Credential,
  ref: PrRef,
  review: number,
): Effect.Effect<readonly PrListedComment[], HostFailure, Http> =>
  send(
    credential,
    "GET",
    `${repoPath(ref.repo)}/pulls/${ref.number}/reviews/${review}/comments?per_page=${REVIEW_COMMENTS}`,
    ReviewComments,
  ).pipe(
    Effect.map(({ body }) =>
      body.map((each) => ({ id: each.node_id, path: each.path, line: each.line ?? null })),
    ),
  );

const Replied = Schema.Struct({
  data: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        addPullRequestReviewThreadReply: Schema.NullOr(
          Schema.Struct({ comment: Schema.NullOr(Schema.Struct({ id: Schema.String })) }),
        ),
      }),
    ),
  ),
  errors: Schema.optionalKey(Schema.Array(Schema.Struct({ message: Schema.String }))),
});

/** A reply in a review thread, answering the new comment's node id. */
export const replyToThread = (
  credential: Credential,
  thread: string,
  body: string,
): Effect.Effect<string, HostFailure, Http> =>
  send(credential, "POST", "/graphql", Replied, {
    query:
      "mutation ReplyToThread($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id}}}",
    variables: { id: thread, body },
  }).pipe(
    Effect.flatMap(({ body: answer }) => {
      const id = answer.data?.addPullRequestReviewThreadReply?.comment?.id;
      return id !== undefined && (answer.errors?.length ?? 0) === 0
        ? Effect.succeed(id)
        : Effect.fail(
            refusedIn(
              credential,
              answer.errors?.map((each) => each.message).join("; ") ?? "GitHub answered nothing",
            ),
          );
    }),
  );

const MoreComments = graphql(
  Schema.Struct({
    node: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.optionalKey(Schema.Struct({ number: Schema.Int })),
        comments: Schema.optionalKey(ThreadComments),
      }),
    ),
  }),
);

/** A thread's comments past `cursor`, fifty at a time, and the cursor past
 * them; refused for a thread of another pull request. */
export const threadCommentsOf = (
  credential: Credential,
  ref: PrRef,
  thread: string,
  cursor: string,
): Effect.Effect<{ comments: PrThreadComment[]; next: string | null }, HostFailure, Http> =>
  send(credential, "POST", "/graphql", MoreComments, {
    query: `query ThreadComments($id:ID!,$after:String){node(id:$id){... on PullRequestReviewThread{pullRequest{number} comments(first:50,after:$after){totalCount pageInfo{hasNextPage endCursor} nodes{${THREAD_COMMENT}}}}}}`,
    variables: { id: thread, after: cursor },
  }).pipe(
    Effect.flatMap(({ body }) => {
      const node = body.data?.node;
      if (node == null || node.comments === undefined || node.pullRequest?.number !== ref.number)
        return Effect.fail(new NotOnHost({ host: "github.com" }));
      return Effect.succeed({
        comments: node.comments.nodes.map(threadCommentOf),
        next: node.comments.pageInfo?.hasNextPage ? node.comments.pageInfo.endCursor : null,
      });
    }),
  );

const Mentionable = graphql(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        mentionableUsers: Schema.Struct({
          nodes: Schema.Array(
            Schema.Struct({
              login: Schema.String,
              name: Schema.NullOr(Schema.String),
              databaseId: Schema.NullOr(Schema.Number),
            }),
          ),
        }),
      }),
    ),
  }),
);

/** Who `@` completes: T3's `RepositoryAuthors`, mentionable users, fifty at most. */
export const mentionsOf = (
  credential: Credential,
  ref: PrRef,
  search: string | null,
): Effect.Effect<readonly PrMention[], HostFailure, Http> =>
  query(
    credential,
    ref,
    "query RepositoryAuthors($owner:String!,$name:String!,$query:String){repository(owner:$owner,name:$name){mentionableUsers(first:50,query:$query){nodes{login name databaseId}}}}",
    Mentionable,
    { query: search },
  ).pipe(
    Effect.map(({ repository }) =>
      (repository?.mentionableUsers.nodes ?? []).map((node) => ({
        id: node.databaseId === null ? null : String(node.databaseId),
        login: node.login,
        name: node.name === null || node.name.trim() === "" ? null : node.name.trim(),
      })),
    ),
  );

const ReferenceNode = Schema.Struct({
  __typename: Schema.String,
  number: Schema.optionalKey(Schema.Int),
  title: Schema.optionalKey(Schema.String),
  issueState: Schema.optionalKey(Schema.String),
  pullRequestState: Schema.optionalKey(Schema.String),
});
const References = graphql(
  Schema.Struct({
    search: Schema.Struct({ nodes: Schema.Array(Schema.NullOr(ReferenceNode)) }),
    repository: Schema.optionalKey(
      Schema.NullOr(Schema.Struct({ issueOrPullRequest: Schema.NullOr(ReferenceNode) })),
    ),
  }),
);
const REFERENCE =
  "__typename ... on Issue{number title issueState:state} ... on PullRequest{number title pullRequestState:state}";

/** Quotes typed words so GitHub can't read them as qualifiers that widen the search. */
const searchPhrase = (text: string) => `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

const referenceOf = (node: typeof ReferenceNode.Type | null): PrReference | null => {
  if (node === null || node.number === undefined || node.title === undefined) return null;
  if (node.__typename === "Issue")
    return {
      number: node.number,
      title: node.title,
      kind: "issue",
      state: node.issueState === "OPEN" ? "open" : "closed",
    };
  if (node.__typename === "PullRequest")
    return {
      number: node.number,
      title: node.title,
      kind: "pull-request",
      state:
        node.pullRequestState === "OPEN"
          ? "open"
          : node.pullRequestState === "MERGED"
            ? "merged"
            : "closed",
    };
  return null;
};

/** What `#` completes: T3's `RepositoryReferences`, the repository's issues
 * and pull requests, recently updated or by title, and a typed number exactly. */
export const referencesOf = (
  credential: Credential,
  ref: PrRef,
  search: string | null,
): Effect.Effect<readonly PrReference[], HostFailure, Http> => {
  const text = search?.trim() ?? "";
  const numbered = /^\d+$/.test(text) ? Number(text) : 0;
  // GraphQL checks `$exact: Int!` even when `@include` skips the lookup.
  const exact = numbered > 0 && numbered <= 2_147_483_647;
  const titled = text === "" || /^\d+$/.test(text) ? [] : [`in:title ${searchPhrase(text)}`];
  const read = (lookup: boolean) =>
    query(
      credential,
      ref,
      `query RepositoryReferences($owner:String!,$name:String!,$q:String!,$exact:Int!,$lookup:Boolean!){search(query:$q,type:ISSUE,first:20){nodes{${REFERENCE}}} repository(owner:$owner,name:$name) @include(if:$lookup){issueOrPullRequest(number:$exact){${REFERENCE}}}}`,
      References,
      {
        q: [`repo:${ref.repo.owner}/${ref.repo.name}`, ...titled, "sort:updated-desc"].join(" "),
        exact: lookup ? numbered : 0,
        lookup,
      },
    );
  return read(exact).pipe(
    // A missing number fails the whole query, which would lose the search's answers.
    Effect.catchIf(
      () => exact,
      () => read(false),
    ),
    Effect.map((data) => {
      const found = [data.repository?.issueOrPullRequest ?? null, ...data.search.nodes]
        .map(referenceOf)
        .filter((each) => each !== null);
      const seen = new Set<number>();
      return found.filter((each) => !seen.has(each.number) && seen.add(each.number) !== undefined);
    }),
  );
};

// The acts on a pull request (T3's `runPullRequestAction`): each reads what
// it acts on first, in its own turn, and refuses where it moved since the
// person saw it. A merge, auto-merge, an update of the branch, a branch's
// deletion and a fork's workflows are bound to the head the person saw.

/** A refusal in GitHub's own sense that the head moved since it was read: 409, as its merge says. */
const headMoved = () =>
  new HostRefused({
    host: "github.com",
    status: 409,
    said: "Its head moved since you reviewed it",
  });

const mutation = <A, I>(
  credential: Credential,
  text: string,
  data: Schema.Codec<A, I>,
  variables: Readonly<Record<string, unknown>>,
) =>
  send(credential, "POST", "/graphql", graphql(data), { query: text, variables }).pipe(
    Effect.flatMap(({ body }) =>
      body.data != null && (body.errors === undefined || body.errors.length === 0)
        ? Effect.succeed(body.data)
        : Effect.fail(
            refusedIn(
              credential,
              body.errors?.map((each) => each.message).join("; ") ?? "GitHub answered nothing",
            ),
          ),
    ),
  );

const ActionState = graphql(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({
            id: Schema.String,
            headRefOid: Schema.String,
            baseRefName: Schema.String,
            isMergeQueueEnabled: Schema.Boolean,
            mergeStateStatus: Schema.NullOr(Schema.String),
            baseRef: Schema.NullOr(
              Schema.Struct({ compare: Schema.NullOr(Schema.Struct({ behindBy: Schema.Int })) }),
            ),
            /** Asked only where the merge message is to lose agents' credits. */
            viewerMergeBodyText: Schema.optionalKey(Schema.String),
          }),
        ),
      }),
    ),
  }),
);

/** What `gh pr merge` and `gh pr update-branch` read before they act: T3's
 * `PullRequestActionState`, with the merge message GitHub would write as
 * the viewer when `message` names its kind. */
const actionState = (credential: Credential, ref: PrRef, message?: "SQUASH" | "MERGE") =>
  query(
    credential,
    ref,
    message === undefined
      ? "query PullRequestActionState($owner:String!,$name:String!,$number:Int!,$headRef:String!){repository(owner:$owner,name:$name){pullRequest(number:$number){id headRefOid baseRefName isMergeQueueEnabled mergeStateStatus baseRef{compare(headRef:$headRef){behindBy}}}}}"
      : "query PullRequestActionState($owner:String!,$name:String!,$number:Int!,$headRef:String!,$method:PullRequestMergeMethod!){repository(owner:$owner,name:$name){pullRequest(number:$number){id headRefOid baseRefName isMergeQueueEnabled mergeStateStatus baseRef{compare(headRef:$headRef){behindBy}} viewerMergeBodyText(mergeType:$method)}}}",
    ActionState,
    {
      headRef: `refs/pull/${ref.number}/head`,
      ...(message === undefined ? {} : { method: message }),
    },
  ).pipe(
    Effect.flatMap(({ repository }) =>
      repository?.pullRequest == null
        ? Effect.fail(new NotOnHost({ host: "github.com" }))
        : Effect.succeed(repository.pullRequest),
    ),
  );

const GRAPHQL_METHODS: Readonly<Record<MergeMethod, string>> = {
  merge: "MERGE",
  squash: "SQUASH",
  rebase: "REBASE",
};

/**
 * Immediate merge and queue entry bind the reviewed head. Explicit auto-merge
 * can take later pushes once requirements pass. With `dropAgentCredits`,
 * the merge commit's body is GitHub's own without agents' credit lines.
 * Rebase keeps each commit and GitHub's queue writes its own message.
 */
export const mergePr = (
  credential: Credential,
  ref: PrRef,
  options: {
    readonly reviewed: ReadHead;
    readonly base: string;
    readonly queue: boolean;
    readonly method: MergeMethod;
    readonly dropAgentCredits: boolean;
    readonly auto?: boolean;
  },
): Effect.Effect<"merged" | "queued" | "auto", HostFailure, Http> =>
  Effect.gen(function* () {
    const { reviewed, method } = options;
    const credits = options.dropAgentCredits && method !== "rebase";
    const state = yield* actionState(
      credential,
      ref,
      credits ? (method === "squash" ? "SQUASH" : "MERGE") : undefined,
    );
    if (state.headRefOid !== reviewed) return yield* headMoved();
    // A retarget while the card waited: the base it shows is the one it merges into.
    if (state.baseRefName !== options.base) return yield* baseMoved("github.com");
    // The queue the card showed, or none: a merge never goes another way than shown.
    if (state.isMergeQueueEnabled !== options.queue) return yield* queueChanged("github.com");
    const own = state.viewerMergeBodyText;
    const cleaned = own === undefined ? undefined : removeAgentCredits(own);
    // GitHub's merge queue chooses its own message and ignores custom text.
    const message = state.isMergeQueueEnabled || cleaned === own ? undefined : cleaned;
    const ready = IMMEDIATELY_MERGEABLE.has(state.mergeStateStatus?.toUpperCase() ?? "");
    if (state.isMergeQueueEnabled && (ready || options.auto !== true)) {
      yield* mutation(
        credential,
        "mutation EnqueuePullRequest($input:EnqueuePullRequestInput!){enqueuePullRequest(input:$input){mergeQueueEntry{id}}}",
        Schema.Struct({ enqueuePullRequest: Schema.NullOr(Schema.Unknown) }),
        { input: { pullRequestId: state.id, expectedHeadOid: reviewed } },
      );
      return "queued" as const;
    }
    // Explicit auto-merge can wait for requirements. A ready PR merges at once.
    if (options.auto === true && !ready) {
      yield* mutation(
        credential,
        "mutation EnablePullRequestAutoMerge($input:EnablePullRequestAutoMergeInput!){enablePullRequestAutoMerge(input:$input){pullRequest{number}}}",
        Schema.Struct({ enablePullRequestAutoMerge: Schema.NullOr(Schema.Unknown) }),
        {
          input: {
            pullRequestId: state.id,
            // GitHub refuses it if a push came since the head was read.
            expectedHeadOid: reviewed,
            // A queue merges by its own method: none is sent, as its card says.
            ...(state.isMergeQueueEnabled ? {} : { mergeMethod: GRAPHQL_METHODS[method] }),
            ...(message === undefined ? {} : { commitBody: message }),
          },
        },
      );
      return "auto" as const;
    }
    yield* send(
      credential,
      "PUT",
      `${repoPath(ref.repo)}/pulls/${ref.number}/merge`,
      Schema.Unknown,
      {
        sha: reviewed,
        merge_method: method,
        ...(message === undefined ? {} : { commit_message: message }),
      },
    );
    return "merged" as const;
  }).pipe(Effect.withSpan("GitHub.mergePr"));

/** The pull request's node id, which GitHub's mutations on it are addressed by. */
const nodeIdOf = (credential: Credential, ref: PrRef) =>
  send(
    credential,
    "GET",
    `${repoPath(ref.repo)}/pulls/${ref.number}`,
    Schema.Struct({ node_id: Schema.String }),
  ).pipe(Effect.map(({ body }) => body.node_id));

const SIMPLE: Readonly<Record<"ready" | "draft" | "disable-auto-merge", string>> = {
  ready:
    "mutation MarkPullRequestReadyForReview($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{isDraft}}}",
  draft:
    "mutation ConvertPullRequestToDraft($id:ID!){convertPullRequestToDraft(input:{pullRequestId:$id}){pullRequest{isDraft}}}",
  "disable-auto-merge":
    "mutation DisablePullRequestAutoMerge($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){pullRequest{number}}}",
};

/** Marks it ready for review, makes it a draft again, or turns auto-merge off. */
export const simpleAct = (
  credential: Credential,
  ref: PrRef,
  action: keyof typeof SIMPLE,
): Effect.Effect<void, HostFailure, Http> =>
  Effect.gen(function* () {
    const id = yield* nodeIdOf(credential, ref);
    yield* mutation(credential, SIMPLE[action], Schema.Record(Schema.String, Schema.Unknown), {
      id,
    });
  }).pipe(Effect.withSpan("GitHub.simpleAct"));

/** Closes it, or opens a closed one again. */
export const setOpen = (
  credential: Credential,
  ref: PrRef,
  open: boolean,
): Effect.Effect<void, HostFailure, Http> =>
  send(credential, "PATCH", `${repoPath(ref.repo)}/pulls/${ref.number}`, Schema.Unknown, {
    state: open ? "open" : "closed",
  }).pipe(Effect.asVoid, Effect.withSpan("GitHub.setOpen"));

/** Brings the base into its branch, by a merge or a rebase, only while its
 * head is `reviewed`; nothing where the branch is already current. */
export const updateBranch = (
  credential: Credential,
  ref: PrRef,
  options: { readonly reviewed: ReadHead; readonly method: "merge" | "rebase" },
): Effect.Effect<void, HostFailure, Http> =>
  Effect.gen(function* () {
    const state = yield* actionState(credential, ref);
    if (state.headRefOid !== options.reviewed) return yield* headMoved();
    if (state.baseRef?.compare?.behindBy === 0) return;
    yield* mutation(
      credential,
      "mutation UpdatePullRequestBranch($id:ID!,$head:GitObjectID!,$method:PullRequestBranchUpdateMethod!){updatePullRequestBranch(input:{pullRequestId:$id,expectedHeadOid:$head,updateMethod:$method}){pullRequest{headRefOid}}}",
      Schema.Struct({ updatePullRequestBranch: Schema.NullOr(Schema.Unknown) }),
      {
        id: state.id,
        head: options.reviewed,
        method: options.method === "rebase" ? "REBASE" : "MERGE",
      },
    );
  }).pipe(Effect.withSpan("GitHub.updateBranch"));

/** Opens a pull request that reverts this merged one, and answers it. */
export const revertPr = (
  credential: Credential,
  ref: PrRef,
): Effect.Effect<PrRef, HostFailure, Http> =>
  Effect.gen(function* () {
    const id = yield* nodeIdOf(credential, ref);
    const data = yield* mutation(
      credential,
      "mutation RevertPullRequest($id:ID!){revertPullRequest(input:{pullRequestId:$id}){revertPullRequest{number}}}",
      Schema.Struct({
        revertPullRequest: Schema.NullOr(
          Schema.Struct({
            revertPullRequest: Schema.NullOr(Schema.Struct({ number: Schema.Int })),
          }),
        ),
      }),
      { id },
    );
    const opened = data.revertPullRequest?.revertPullRequest;
    if (opened == null) return yield* refusedIn(credential, "GitHub opened no revert");
    return { repo: ref.repo, number: opened.number };
  }).pipe(Effect.withSpan("GitHub.revertPr"));

const BranchToDelete = graphql(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({
            state: Schema.Literals(["OPEN", "CLOSED", "MERGED"]),
            headRefName: Schema.String,
            baseRefName: Schema.String,
            headRefOid: Schema.String,
            headRepository: Schema.NullOr(
              Schema.Struct({ id: Schema.String, nameWithOwner: Schema.String }),
            ),
          }),
        ),
      }),
    ),
  }),
);

const SourceBranch = graphql(
  Schema.Struct({
    node: Schema.NullOr(
      Schema.Struct({
        __typename: Schema.String,
        defaultBranchRef: Schema.optionalKey(Schema.NullOr(Schema.Struct({ name: Schema.String }))),
        ref: Schema.optionalKey(
          Schema.NullOr(
            Schema.Struct({ target: Schema.NullOr(Schema.Struct({ oid: Schema.String })) }),
          ),
        ),
      }),
    ),
  }),
);

/** Why a branch isn't deleted, in the person's words (T3's `GitHubBranchDeletionRefusedError`). */
const BRANCH_REFUSALS = {
  "open-pr": "It is still open: close or merge it first",
  "source-unavailable": "Its branch's repository is gone, or this account can't reach it",
  "unsafe-branch": "Its branch is a default branch",
  "head-changed": "Its branch moved since you looked",
  "source-changed": "Its branch or the repository it is in changed since you looked",
} as const;

/** Deletes a closed or merged pull request's branch from its own
 * repository, only while the branch is at `reviewed`, its last head: T3's
 * reads before it, so a branch that moved on or is a default one stays. One
 * already gone is left as it is. */
export const deleteBranch = (
  credential: Credential,
  ref: PrRef,
  reviewed: ReadHead,
  /** The branch and its repository (`owner/name`) a card showed; null where
   * none was shown (the window's, bound by the head alone). */
  shown: { readonly branch: string; readonly repository: string } | null = null,
): Effect.Effect<void, HostFailure, Http> =>
  Effect.gen(function* () {
    const refuse = (reason: keyof typeof BRANCH_REFUSALS) =>
      refusedIn(credential, BRANCH_REFUSALS[reason]);
    const { repository } = yield* query(
      credential,
      ref,
      "query PullRequestBranchToDelete($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){state headRefName baseRefName headRefOid headRepository{id nameWithOwner}}}}",
      BranchToDelete,
    );
    const branch = repository?.pullRequest;
    if (branch == null) return yield* new NotOnHost({ host: "github.com" });
    if (branch.state === "OPEN") return yield* refuse("open-pr");
    if (branch.headRefOid !== reviewed) return yield* refuse("head-changed");
    const repositoryId = branch.headRepository?.id;
    if (repositoryId === undefined) return yield* refuse("source-unavailable");
    // What the card named goes, or nothing does.
    if (
      shown !== null &&
      (branch.headRefName !== shown.branch ||
        branch.headRepository?.nameWithOwner.toLowerCase() !== shown.repository.toLowerCase())
    )
      return yield* refuse("source-changed");
    if (branch.headRefName === branch.baseRefName) return yield* refuse("unsafe-branch");
    const qualified = `refs/heads/${branch.headRefName}`;
    const source = yield* send(credential, "POST", "/graphql", SourceBranch, {
      query:
        "query PullRequestSourceBranch($repositoryId:ID!,$ref:String!){node(id:$repositoryId){__typename ...on Repository{defaultBranchRef{name} ref(qualifiedName:$ref){target{oid}}}}}",
      variables: { repositoryId, ref: qualified },
    }).pipe(Effect.map(({ body }) => body.data?.node ?? null));
    if (source === null || source.__typename !== "Repository")
      return yield* refuse("source-unavailable");
    if (source.ref == null) return;
    if (source.defaultBranchRef == null || branch.headRefName === source.defaultBranchRef.name)
      return yield* refuse("unsafe-branch");
    if (source.ref.target?.oid !== branch.headRefOid) return yield* refuse("head-changed");
    yield* mutation(
      credential,
      "mutation DeletePullRequestBranch($input:UpdateRefsInput!){updateRefs(input:$input){clientMutationId}}",
      Schema.Struct({ updateRefs: Schema.NullOr(Schema.Unknown) }),
      {
        input: {
          repositoryId,
          refUpdates: [
            {
              name: qualified,
              beforeOid: branch.headRefOid,
              afterOid: "0000000000000000000000000000000000000000",
            },
          ],
        },
      },
    );
  }).pipe(Effect.withSpan("GitHub.deleteBranch"));

const Heads = graphql(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequests: Schema.Struct({
          pageInfo: Schema.Struct({
            hasNextPage: Schema.Boolean,
            endCursor: Schema.NullOr(Schema.String),
          }),
          nodes: Schema.Array(
            Schema.Struct({
              number: Schema.Int,
              headRefOid: Schema.String,
              isCrossRepository: Schema.Boolean,
              headRepositoryOwner: Schema.NullOr(Schema.Struct({ login: Schema.String })),
            }),
          ),
        }),
      }),
    ),
  }),
);

type HeadNode = NonNullable<
  NonNullable<(typeof Heads.Type)["data"]>["repository"]
>["pullRequests"]["nodes"][number];

const ForkHead = graphql(
  Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({
            state: Schema.Literals(["OPEN", "CLOSED", "MERGED"]),
            headRefName: Schema.String,
            headRefOid: Schema.String,
            isCrossRepository: Schema.Boolean,
            headRepositoryOwner: Schema.NullOr(Schema.Struct({ login: Schema.String })),
          }),
        ),
      }),
    ),
  }),
);

/** Lets the fork's workflow runs on `reviewed` run: T3's approval, which
 * reads the head again before each run and approves only runs of that one
 * head, on that one fork's branch, of this pull request alone. */
/** Approves the fork's runs on `reviewed` that `shown` names and that still
 * wait (null: every one that waits now), each after its head is read again;
 * a run that waits no more is skipped and answered, and one that wasn't
 * shown is never approved. */
export const approveWorkflows = (
  credential: Credential,
  ref: PrRef,
  reviewed: ReadHead,
  shown: readonly number[] | null,
): Effect.Effect<{ readonly skipped: readonly number[] }, HostFailure, Http> =>
  Effect.gen(function* () {
    const fork = query(
      credential,
      ref,
      "query PullRequestForkHead($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){state headRefName headRefOid isCrossRepository headRepositoryOwner{login}}}}",
      ForkHead,
    ).pipe(
      Effect.flatMap(({ repository }) =>
        repository?.pullRequest == null
          ? Effect.fail(new NotOnHost({ host: "github.com" }))
          : Effect.succeed(repository.pullRequest),
      ),
    );
    const first = yield* fork;
    if (!first.isCrossRepository) return { skipped: shown ?? [] };
    const owner = first.headRepositoryOwner?.login;
    if (owner === undefined)
      return yield* refusedIn(credential, "GitHub doesn't say which fork its head is on");
    if (first.headRefOid !== reviewed) return yield* headMoved();
    // The head is this pull request's alone: another of the fork's on the same commit would share its runs.
    const heads: HeadNode[] = [];
    let after: string | null = null;
    do {
      const page: typeof Heads.Type = (yield* send(credential, "POST", "/graphql", Heads, {
        query:
          "query PullRequestHeads($owner:String!,$name:String!,$head:String!,$after:String){repository(owner:$owner,name:$name){pullRequests(first:100,after:$after,states:[OPEN],headRefName:$head){pageInfo{hasNextPage endCursor}nodes{number headRefOid isCrossRepository headRepositoryOwner{login}}}}}",
        variables: { owner: ref.repo.owner, name: ref.repo.name, head: first.headRefName, after },
      })).body;
      const list = page.data?.repository?.pullRequests;
      if (list === undefined) return yield* refusedIn(credential, "GitHub listed no pull requests");
      heads.push(...list.nodes);
      if (heads.length > WORKFLOW_APPROVAL_LIMIT)
        return yield* refusedIn(credential, "Too many pull requests share its branch's name");
      after = list.pageInfo.hasNextPage ? list.pageInfo.endCursor : null;
    } while (after !== null);
    const exact = heads.filter(
      (each) =>
        each.headRefOid === reviewed &&
        each.isCrossRepository &&
        each.headRepositoryOwner?.login.toLowerCase() === owner.toLowerCase(),
    );
    if (exact.length !== 1 || exact[0]?.number !== ref.number)
      return yield* refusedIn(credential, "Another pull request shares its head");
    const runs =
      shown ??
      (yield* awaitingApproval(credential, ref, reviewed, first.headRefName)).map((run) => run.id);
    if (runs.length > WORKFLOW_APPROVAL_LIMIT)
      return yield* refusedIn(credential, "It has more workflow runs than Code approves at once");
    const skipped: number[] = [];
    for (const run of runs) {
      // Read again before each run: a push meanwhile approves nothing more.
      const now = yield* fork;
      if (
        !now.isCrossRepository ||
        now.headRefOid !== reviewed ||
        now.headRefName !== first.headRefName ||
        now.headRepositoryOwner?.login.toLowerCase() !== owner.toLowerCase()
      )
        return yield* headMoved();
      const still = yield* awaitingApproval(credential, ref, reviewed, first.headRefName);
      if (!still.some((each) => each.id === run)) {
        skipped.push(run);
        continue;
      }
      yield* send(
        credential,
        "POST",
        `${repoPath(ref.repo)}/actions/runs/${run}/approve`,
        Schema.Unknown,
      );
    }
    return { skipped };
  }).pipe(Effect.withSpan("GitHub.approveWorkflows"));
