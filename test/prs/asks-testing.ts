// What the tests of the pull request tools that ask the person share: Code
// with 15001 read, the host's answers each act needs, and how to tell a write.
import * as Effect from "effect/Effect";
import { fixture, type Sent } from "../domain/testing.ts";
import { API, PR_HEAD, prAnswers } from "../git/git-testing.ts";
import { threadOf } from "../threads-testing.ts";
import { readUntil, withPr } from "./prs-testing.ts";

export const GRAPHQL = "POST https://api.github.com/graphql";
export const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "new file mode 100644",
  "index 0000000..3333333",
  "--- /dev/null",
  "+++ b/src/a.ts",
  "@@ -0,0 +1,2 @@",
  "+export const a = 1;",
  "+export const b = 2;",
  "",
].join("\n");

export const answersOf = () => ({
  ...prAnswers(),
  [`${API}/pulls/15001/commits?per_page=100`]: "github/commits-15001.json",
  [`${GRAPHQL}#ReviewThreads`]: "github/review-threads-15001-hand-built.json",
  [`${GRAPHQL}#PullRequestFileStats`]: {
    body: JSON.stringify({
      data: {
        repository: {
          pullRequest: { files: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } },
        },
      },
    }),
  },
  [`${API}/pulls/15001 application/vnd.github.diff`]: { body: DIFF },
  [`${GRAPHQL}#PullRequestFilesViewed`]: {
    body: JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            files: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ path: "src/a.ts", viewerViewedState: "UNVIEWED" }],
            },
          },
        },
      },
    }),
  },
  [`${GRAPHQL}#PullRequestId`]: {
    body: JSON.stringify({ data: { repository: { pullRequest: { id: "PR_1" } } } }),
  },
  [`${GRAPHQL}#SetFilesViewed`]: { body: JSON.stringify({ data: {} }) },
  [`PATCH ${API}/pulls/15001`]: { body: "{}" },
  [`POST ${API}/pulls/15001/reviews`]: { body: JSON.stringify({ id: 81, node_id: "PRR_81" }) },
  [`${API}/pulls/15001/reviews/81/comments?per_page=100`]: { body: "[]" },
  [`${GRAPHQL}#EnablePullRequestAutoMerge`]: {
    body: '{"data":{"enablePullRequestAutoMerge":{"pullRequest":{"number":15001}}}}',
  },
  [`${GRAPHQL}#DisablePullRequestAutoMerge`]: {
    body: '{"data":{"disablePullRequestAutoMerge":{"pullRequest":{"number":15001}}}}',
  },
});

/** The viewer's standing as GitHub's GraphQL answers it, `pull` over its pull
 * request and `repository` over its repository. */
export const standing = (
  pull: Record<string, unknown>,
  repository: Record<string, unknown> = {},
) => {
  const answer = JSON.parse(fixture("github/viewer-permissions-hand-built.json"));
  Object.assign(answer.data.repository.pullRequest, pull);
  Object.assign(answer.data.repository, repository);
  return { [`${GRAPHQL}#ViewerPermissions`]: { body: JSON.stringify(answer) } };
};

/** Another's pull request: this viewer may approve it or ask for changes. */
export const anothers = () => standing({ viewerDidAuthor: false });

/** The viewer's own pull request from their fork, its maintainers' edits as `can`. */
export const fromOwnFork = (can: boolean) =>
  standing({
    isCrossRepository: true,
    maintainerCanModify: can,
    headRepository: { viewerPermission: "ADMIN", nameWithOwner: "sam/app" },
  });

/** A pull request still waiting on its checks, in a repository that allows auto-merge. */
export const waitingOnChecks = () => {
  const state = JSON.parse(fixture("github/action-state-15001-hand-built.json"));
  state.data.repository.pullRequest.mergeStateStatus = "BLOCKED";
  return {
    ...standing({}, { autoMergeAllowed: true }),
    [`${GRAPHQL}#PullRequestActionState`]: { body: JSON.stringify(state) },
  };
};

/** 15001's title and its head as a card shows it, short. */
export const TITLE = JSON.parse(fixture("github/pull-15001.json")).title as string;
export const SHORT = PR_HEAD.slice(0, 12);

/** The pull request's head branch, as GitHub's answer names it. */
export const HEAD_BRANCH = JSON.parse(fixture("github/pull-15001.json")).head.ref as string;

/** 15001 closed unmerged, with its branch still on the host at the head read. */
export const closedWithBranch = () => {
  const pull = JSON.parse(fixture("github/pull-15001.json"));
  pull.state = "closed";
  pull.closed_at = pull.updated_at;
  const graphql = (data: unknown) => ({ body: JSON.stringify({ data }) });
  return {
    ...standing({ state: "CLOSED" }),
    [`${API}/pulls/15001`]: { body: JSON.stringify(pull) },
    [`${GRAPHQL}#PullRequestBranchToDelete`]: graphql({
      repository: {
        pullRequest: {
          state: "CLOSED",
          headRefName: HEAD_BRANCH,
          baseRefName: pull.base.ref,
          headRefOid: PR_HEAD,
          headRepository: { id: "R_head", nameWithOwner: "acme/app" },
        },
      },
    }),
    [`${GRAPHQL}#PullRequestSourceBranch`]: graphql({
      node: {
        __typename: "Repository",
        defaultBranchRef: { name: pull.base.ref },
        ref: { target: { oid: PR_HEAD } },
      },
    }),
    [`${GRAPHQL}#DeletePullRequestBranch`]: graphql({ updateRefs: { clientMutationId: null } }),
  };
};

/** 15001 from another's fork, one of its workflow runs waiting for a maintainer. */
export const forkRunWaiting = () => {
  const graphql = (data: unknown) => ({ body: JSON.stringify({ data }) });
  const fork = { isCrossRepository: true, headRepositoryOwner: { login: "kim" } };
  return {
    ...standing({
      viewerDidAuthor: false,
      isCrossRepository: true,
      headRepository: { viewerPermission: "READ", nameWithOwner: "kim/app" },
    }),
    [`${API}/actions/runs?head_sha=${PR_HEAD}&branch=${encodeURIComponent(HEAD_BRANCH)}&event=pull_request&status=action_required&per_page=100&page=1`]:
      {
        body: JSON.stringify({
          total_count: 1,
          workflow_runs: [
            {
              id: 7,
              name: "CI",
              run_number: 12,
              head_branch: HEAD_BRANCH,
              status: "completed",
              conclusion: "action_required",
            },
          ],
        }),
      },
    [`${GRAPHQL}#PullRequestForkHead`]: graphql({
      repository: {
        pullRequest: { state: "OPEN", headRefName: HEAD_BRANCH, headRefOid: PR_HEAD, ...fork },
      },
    }),
    [`${GRAPHQL}#PullRequestHeads`]: graphql({
      repository: {
        pullRequests: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [{ number: 15001, headRefOid: PR_HEAD, ...fork }],
        },
      },
    }),
    [`POST ${API}/actions/runs/7/approve`]: { body: "{}" },
  };
};

/** What changes the host: any request but a read, GraphQL's mutations. */
export const writes = (sent: readonly Sent[]) =>
  sent.filter((each) =>
    each.url.endsWith("/graphql")
      ? String((each.body as { query?: unknown } | null)?.query).startsWith("mutation")
      : each.method !== "GET",
  );
export const said = (each: Sent) => JSON.stringify(each.body);

export type Code = Effect.Success<ReturnType<typeof withPr>>;
export type Own = ReturnType<Code["quark"]["ownAgent"]>;

/** Code with the pull request read in `state`, `permission` on, and the
 * person answering as `decision` says. */
export const started = (
  answers: Record<string, unknown> | undefined,
  state = "open",
  permission: "pull-requests" | "git" = "pull-requests",
) =>
  Effect.gen(function* () {
    const decision = { now: "confirmed" as "confirmed" | "cancelled" };
    const code = yield* withPr({ ...answersOf(), ...answers }, {}, { answer: () => decision.now });
    yield* readUntil(code.quark, (now) => now === state);
    yield* code.quark.permit(permission, true);
    const own = code.quark.ownAgent((yield* threadOf(code.quark, code.at.threadId)).agentKey);
    return { ...code, own, decision };
  });

/** Code as `started` makes it, the person saying yes after `onYes` changes
 * the host's answers: what changes while a card waits. */
export const startedChanging = (
  answers: Record<string, unknown>,
  onYes: (all: Record<string, unknown>) => void,
  state = "open",
  permission: "pull-requests" | "git" = "pull-requests",
) =>
  Effect.gen(function* () {
    const all: Record<string, unknown> = { ...answersOf(), ...answers };
    const code = yield* withPr(
      all as never,
      {},
      {
        answer: () => {
          onYes(all);
          return "confirmed";
        },
      },
    );
    yield* readUntil(code.quark, (now) => now === state);
    yield* code.quark.permit(permission, true);
    const own = code.quark.ownAgent((yield* threadOf(code.quark, code.at.threadId)).agentKey);
    return { ...code, own };
  });

export const RUNS = `${API}/actions/runs?head_sha=${PR_HEAD}&branch=${encodeURIComponent(HEAD_BRANCH)}&event=pull_request&status=action_required&per_page=100&page=1`;
export const runsAnswer = (ids: readonly number[]) => ({
  body: JSON.stringify({
    total_count: ids.length,
    workflow_runs: ids.map((id) => ({
      id,
      name: "CI",
      run_number: id + 5,
      head_branch: HEAD_BRANCH,
      status: "completed",
      conclusion: "action_required",
    })),
  }),
});
