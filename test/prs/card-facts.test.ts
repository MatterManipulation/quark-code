// What a card shows is what its act checks. Each pull request act that asks
// the person reads its card's facts, and after the yes reads them again and
// compares them whole: here each fact a card shows changes in turn between the
// card and the yes, and the act refuses with that fact's code and writes
// nothing; and what changes only at the host's last read is refused there.
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { gitService } from "../../src/git/service.ts";
import { gitToolsService } from "../../src/git/tools-service.ts";
import { prToolsService } from "../../src/prs/tools-service.ts";
import { failureOf, fixture, offScreen, type Recorded, type Sent } from "../domain/testing.ts";
import { API, PR_HEAD } from "../git/git-testing.ts";
import { threadOf } from "../threads-testing.ts";
import {
  anothers,
  answersOf,
  type Code,
  closedWithBranch,
  forkRunWaiting,
  fromOwnFork,
  GRAPHQL,
  type Own,
  RUNS,
  runsAnswer,
  SHORT,
  standing,
  startedChanging,
  TITLE,
  waitingOnChecks,
  writes,
} from "./asks-testing.ts";
import { eventually, KEY, readUntil, withPr } from "./prs-testing.ts";

const PULL = `${API}/pulls/15001`;
const VIEWER = `${GRAPHQL}#ViewerPermissions`;
const NEW_HEAD = "f".repeat(40);

/** An answer as the host gives it, parsed: a recorded file's or a body's. */
const bodyOf = (answer: unknown) =>
  JSON.parse(
    typeof answer === "string" ? fixture(answer) : (answer as { body: string }).body,
  ) as Record<string, unknown>;

/** Changes the answer at `key` as `change` says, from what it is now. */
const edited =
  (key: string, change: (body: Record<string, unknown>) => void) =>
  (all: Record<string, unknown>) => {
    const body = bodyOf(all[key]);
    change(body);
    all[key] = { body: JSON.stringify(body) };
  };

/** A recorded answer's JSON, changed in place by its keys. */
// biome-ignore lint/suspicious/noExplicitAny: a host's answer, any shape, edited by key
type Loose = Record<string, any>;

/** The pull request's own answer changed; its viewer's standing changed. */
const pull = (change: (pull: Loose) => void) => edited(PULL, change);
const viewer = (change: (pull: Loose) => void) =>
  edited(VIEWER, (body) => change((body.data as Loose).repository.pullRequest));
const repository = (change: (repository: Loose) => void) =>
  edited(VIEWER, (body) => change((body.data as Loose).repository));

/** Both answers an act may read its facts from changed alike: the pull
 * request's own and the viewer's standing, which names it too. */
const both =
  (onPull: (pull: Loose) => void, onViewer: (pull: Loose) => void) =>
  (all: Record<string, unknown>) => {
    pull(onPull)(all);
    viewer(onViewer)(all);
  };

/** A push: the pull request at a new head, its checks there as before. */
const pushed = (all: Record<string, unknown>) => {
  both(
    (each) => {
      each.head.sha = NEW_HEAD;
    },
    (each) => {
      each.headRefOid = NEW_HEAD;
    },
  )(all);
  Object.assign(all, {
    [`${API}/commits/${NEW_HEAD}/check-runs?per_page=100`]: "github/checkruns-15001.json",
    [`${API}/commits/${NEW_HEAD}/status?per_page=100`]: "github/status-15001.json",
    [RUNS.replace(PR_HEAD, NEW_HEAD)]: runsAnswer([7]),
  });
};
const retargeted = both(
  (each) => {
    each.base.ref = "staging";
  },
  (each) => {
    each.baseRefName = "staging";
  },
);
const closed = both(
  (each) => {
    each.state = "closed";
    each.closed_at = each.updated_at;
  },
  (each) => {
    each.state = "CLOSED";
  },
);

/** The requests that read the host, each as its query's name or its path,
 * a commit's id as `<sha>`: what an act read, in order. */
const readsOf = (sent: readonly Sent[]) =>
  sent
    .filter((each) => !writes([each]).length)
    .map((each) => {
      const query = (each.body as { query?: string } | null)?.query;
      const name = query?.match(/^(?:query|mutation) (\w+)/)?.[1];
      return (
        name ?? `${each.method} ${new URL(each.url).pathname.replace(/[0-9a-f]{40}/g, "<sha>")}`
      );
    });

/** One fact a card shows, changed between the card and the yes, and the
 * refusal that names it. */
interface Changed {
  readonly fact: string;
  readonly change: (all: Record<string, unknown>) => void;
  readonly refused: { readonly _tag: string; readonly fact?: string };
}
interface Act {
  readonly name: string;
  readonly answers: Record<string, unknown>;
  readonly state?: string;
  readonly permission?: "pull-requests" | "git";
  readonly call: (own: Own, at: Code["at"]) => Effect.Effect<unknown, unknown>;
  readonly changes: readonly Changed[];
  /** What it reads of the host from its call to its refusal after the yes. */
  readonly reads: readonly string[];
}
/** GitHub's status read of 15001: what a merge card shows comes from it. */
const STATUS_READ = [
  "GET /repos/acme/app/pulls/15001",
  "GET /repos/acme/app/commits/<sha>/check-runs",
  "GET /repos/acme/app/commits/<sha>/status",
  "GET /repos/acme/app/issues/15001/comments",
  "GET /repos/acme/app/pulls/15001/comments",
  "GET /repos/acme/app/pulls/15001/reviews",
];
const STANDING = "ViewerPermissions";
const RUNS_READ = "GET /repos/acme/app/actions/runs";
const moved = { _tag: "PR_HEAD_MOVED" } as const;
const based = { _tag: "PR_BASE_MOVED" } as const;
const changedFact = (fact: string) => ({ _tag: "PR_CHANGED", fact });

const ACTS: readonly Act[] = [
  {
    name: "merge",
    reads: [...STATUS_READ, STANDING, ...STATUS_READ, STANDING],
    answers: { [`PUT ${API}/pulls/15001/merge`]: { body: "{}" } },
    permission: "git",
    call: (own, at) =>
      own.call(gitToolsService.mergePullRequest, { ...at, head: PR_HEAD, method: "merge" }),
    changes: [
      { fact: "head", change: pushed, refused: moved },
      { fact: "base", change: retargeted, refused: based },
      { fact: "state", change: closed, refused: changedFact("state") },
      {
        fact: "merge queue, turned on under a direct merge card",
        change: viewer((each) => {
          each.isMergeQueueEnabled = true;
        }),
        refused: changedFact("merge queue"),
      },
    ],
  },
  {
    name: "auto-merge",
    reads: [STANDING, STANDING],
    answers: waitingOnChecks(),
    call: (own, at) =>
      own.call(prToolsService.enablePullRequestAutoMerge, { ...at, head: PR_HEAD }),
    changes: [
      { fact: "head", change: pushed, refused: moved },
      { fact: "base", change: retargeted, refused: based },
      { fact: "state", change: closed, refused: changedFact("state") },
      {
        fact: "method, the repository's first",
        change: repository((each) => {
          each.mergeCommitAllowed = false;
        }),
        refused: changedFact("merge method"),
      },
      {
        fact: "merge queue",
        change: viewer((each) => {
          each.isMergeQueueEnabled = true;
        }),
        refused: changedFact("merge queue"),
      },
    ],
  },
  {
    name: "maintainers' edits",
    reads: [STANDING, STANDING],
    answers: fromOwnFork(false),
    call: (own, at) =>
      own.call(prToolsService.setPullRequestMaintainerEdits, { ...at, allowed: true }),
    changes: [
      {
        // Closed while the card waited: a fact that changed, not a refusal of the act.
        fact: "state",
        change: viewer((each) => {
          each.state = "CLOSED";
        }),
        refused: changedFact("state"),
      },
      {
        fact: "fork",
        change: viewer((each) => {
          each.headRepository = { viewerPermission: "ADMIN", nameWithOwner: "sam/other" };
        }),
        refused: changedFact("fork"),
      },
      {
        fact: "say over maintainers' edits",
        change: viewer((each) => {
          each.viewerDidAuthor = false;
        }),
        refused: changedFact("say over maintainers' edits"),
      },
    ],
  },
  {
    name: "a fork's workflows",
    reads: [STANDING, RUNS_READ, STANDING, RUNS_READ],
    answers: forkRunWaiting(),
    call: (own, at) =>
      own.call(prToolsService.approvePullRequestWorkflows, { ...at, head: PR_HEAD }),
    changes: [
      { fact: "head", change: pushed, refused: moved },
      {
        fact: "fork",
        change: viewer((each) => {
          each.headRepository = { viewerPermission: "READ", nameWithOwner: "kim/other" };
        }),
        refused: changedFact("fork"),
      },
    ],
  },
  {
    name: "a branch deleted",
    reads: [STANDING, STANDING],
    answers: closedWithBranch(),
    state: "closed",
    call: (own, at) => own.call(prToolsService.deletePullRequestBranch, { ...at, head: PR_HEAD }),
    changes: [
      { fact: "head", change: pushed, refused: moved },
      {
        fact: "state",
        change: both(
          (each) => {
            each.state = "open";
            each.closed_at = null;
          },
          (each) => {
            each.state = "OPEN";
          },
        ),
        refused: changedFact("state"),
      },
      {
        fact: "branch",
        change: both(
          (each) => {
            each.head.ref = "code/other";
          },
          (each) => {
            each.headRefName = "code/other";
          },
        ),
        refused: changedFact("branch"),
      },
      {
        fact: "repository",
        change: viewer((each) => {
          each.isCrossRepository = true;
          each.headRepository = { viewerPermission: "WRITE", nameWithOwner: "kim/app" };
        }),
        refused: changedFact("branch's repository"),
      },
    ],
  },
  {
    name: "a review's verdict",
    reads: [STANDING, STANDING],
    answers: anothers(),
    call: (own, at) =>
      own.call(prToolsService.reviewPullRequest, { ...at, head: PR_HEAD, verdict: "approve" }),
    changes: [
      { fact: "head", change: pushed, refused: moved },
      { fact: "state", change: closed, refused: changedFact("state") },
    ],
  },
  {
    name: "viewed marks",
    reads: [STANDING, "GET /repos/acme/app/pulls/15001", STANDING],
    answers: {},
    call: (own, at) =>
      own.call(prToolsService.markPullRequestFilesViewed, {
        ...at,
        head: PR_HEAD,
        files: ["src/a.ts"],
        viewed: true,
      }),
    changes: [{ fact: "head", change: pushed, refused: moved }],
  },
];

describe("A fact a card shows, changed before the yes", () => {
  for (const act of ACTS)
    for (const changed of act.changes)
      it.effect(`${act.name}: its ${changed.fact} refuses it, nothing written`, () =>
        Effect.gen(function* () {
          const { at, sent, own } = yield* startedChanging(
            act.answers,
            changed.change,
            act.state,
            act.permission,
          );
          const written = writes(sent).length;
          const before = sent.length;
          const refused = yield* Effect.exit(act.call(own, at));
          assert.deepInclude(failureOf(refused), changed.refused);
          assert.deepStrictEqual(writes(sent).slice(written), []);
          // One narrow read of its facts before the card, one after the yes.
          assert.deepStrictEqual(readsOf(sent.slice(before)), act.reads);
        }),
      );
});

describe("The changes the tester named", () => {
  it.effect("a queue turned off under an Add to queue card refuses, merging nothing", () =>
    Effect.gen(function* () {
      const queued = JSON.parse(fixture("github/action-state-15001-hand-built.json"));
      queued.data.repository.pullRequest.isMergeQueueEnabled = true;
      const { at, sent, own, quark } = yield* startedChanging(
        {
          ...standing({ isMergeQueueEnabled: true }),
          [`${GRAPHQL}#PullRequestActionState`]: { body: JSON.stringify(queued) },
          [`${GRAPHQL}#EnqueuePullRequest`]: {
            body: '{"data":{"enqueuePullRequest":{"mergeQueueEntry":{"id":"MQE_1"}}}}',
          },
          [`PUT ${API}/pulls/15001/merge`]: { body: "{}" },
        },
        viewer((each) => {
          each.isMergeQueueEnabled = false;
        }),
        "open",
        "git",
      );
      const written = writes(sent).length;
      const refused = yield* Effect.exit(
        own.call(gitToolsService.mergePullRequest, { ...at, head: PR_HEAD, method: "squash" }),
      );
      assert.strictEqual(quark.asked.at(-1)?.input.title, "Add #15001 to its merge queue?");
      assert.deepInclude(failureOf(refused), changedFact("merge queue"));
      assert.deepStrictEqual(writes(sent).slice(written), []);
    }),
  );

  it.effect("a rate-limited maintainers' edit whose retry meets a changed fork is not sent", () =>
    Effect.gen(function* () {
      const held: Recorded = {
        status: 429,
        headers: { "retry-after": "50" },
        body: "{}",
        after: { body: "{}" },
      };
      const { at, sent, own } = yield* startedChanging(
        { ...fromOwnFork(false), [`PATCH ${API}/pulls/15001`]: held },
        (all) => {
          // The first attempt reads the facts as shown; its retry, a fork changed.
          const same = bodyOf(all[VIEWER]);
          const changed = bodyOf(all[VIEWER]);
          (changed.data as Loose).repository.pullRequest.headRepository = {
            viewerPermission: "ADMIN",
            nameWithOwner: "sam/other",
          };
          all[VIEWER] = {
            body: JSON.stringify(same),
            after: { body: JSON.stringify(changed) },
          };
        },
      );
      const patches = () => sent.filter((each) => each.method === "PATCH").length;
      const call = yield* Effect.forkChild(
        Effect.exit(
          own.call(prToolsService.setPullRequestMaintainerEdits, { ...at, allowed: true }),
        ),
      );
      yield* eventually(() => patches() === 1, "It was never sent");
      yield* Effect.promise(() => new Promise((done) => setTimeout(done, 100)));
      yield* TestClock.adjust("50 seconds");
      const refused = yield* Fiber.join(call);
      assert.deepInclude(failureOf(refused), changedFact("fork"));
      // The one PATCH the host refused for its limit; none after the fork changed.
      assert.strictEqual(patches(), 1);
    }),
  );

  it.effect("a title changed under a maintainers' card doesn't refuse it: titles are shown", () =>
    Effect.gen(function* () {
      const { at, sent, own } = yield* startedChanging(
        fromOwnFork(false),
        viewer((each) => {
          each.title = "Something else";
        }),
      );
      const written = writes(sent).length;
      yield* own.call(prToolsService.setPullRequestMaintainerEdits, { ...at, allowed: true });
      assert.deepStrictEqual(
        writes(sent)
          .slice(written)
          .map((each) => each.method),
        ["PATCH"],
      );
    }),
  );

  /** 15001's checks, each as `conclusions` says: null while it runs. */
  const checksOf = (conclusions: readonly (string | null)[]) => {
    const recorded = JSON.parse(fixture("github/checkruns-15001.json"));
    const [first] = recorded.check_runs;
    return {
      body: JSON.stringify({
        total_count: conclusions.length,
        check_runs: conclusions.map((conclusion, at) => ({
          ...first,
          id: at + 1,
          name: `check ${at}`,
          status: conclusion === null ? "in_progress" : "completed",
          conclusion,
        })),
      }),
    };
  };
  const CHECKS = `${API}/commits/${PR_HEAD}/check-runs?per_page=100`;
  const merging = { [`PUT ${API}/pulls/15001/merge`]: { body: "{}" } };
  const merges = (sent: readonly Sent[], written: number) =>
    writes(sent)
      .slice(written)
      .map((each) => `${each.method} ${new URL(each.url).pathname}`);

  it.effect("checks pending then passing under a merge card: it merges, with one write", () =>
    Effect.gen(function* () {
      const answers: Record<string, unknown> = {
        ...answersOf(),
        ...merging,
        [CHECKS]: checksOf([null, "success"]),
        // A check still running: GitHub is asked which checks are required.
        [`${GRAPHQL}#RequiredChecks`]: {
          body: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  commits: {
                    nodes: [
                      {
                        commit: {
                          oid: PR_HEAD,
                          statusCheckRollup: {
                            contexts: {
                              nodes: [
                                { name: "check 0", isRequired: true },
                                { name: "check 1", isRequired: true },
                              ],
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          }),
        },
      };
      // Nothing of Code on screen: only the person's Refresh reads it before
      // the card, and the act's own reads after the yes.
      const code = yield* withPr(
        answers as never,
        { poller: offScreen },
        {
          answer: () => {
            Object.assign(answers, { [CHECKS]: checksOf(["success", "success"]) });
            return "confirmed";
          },
        },
      );
      yield* TestClock.adjust("1 minute");
      yield* code.quark.call(gitService.refreshPr, code.at);
      yield* code.quark.permit("git", true);
      const own = code.quark.ownAgent((yield* threadOf(code.quark, code.at.threadId)).agentKey);
      const written = writes(code.sent).length;
      const merged = (yield* own.call(gitToolsService.mergePullRequest, {
        ...code.at,
        head: PR_HEAD,
        method: "merge",
      })) as { merged: boolean };
      assert.isTrue(merged.merged);
      // Its card showed them running, as read then.
      assert.deepInclude(code.quark.asked.at(-1)?.input.rows ?? [], {
        label: "Checks",
        value: "Checks running",
        warn: true,
      });
      assert.deepStrictEqual(merges(code.sent, written), ["PUT /repos/acme/app/pulls/15001/merge"]);
    }),
  );

  it.effect("a check that fails under a card that showed all green refuses it, naming it", () =>
    Effect.gen(function* () {
      const { at, sent, own } = yield* startedChanging(
        { ...merging, [CHECKS]: checksOf(["success", "success"]) },
        (all) => Object.assign(all, { [CHECKS]: checksOf(["success", "failure"]) }),
        "open",
        "git",
      );
      const written = writes(sent).length;
      const refused = yield* Effect.exit(
        own.call(gitToolsService.mergePullRequest, { ...at, head: PR_HEAD, method: "merge" }),
      );
      assert.deepInclude(failureOf(refused), {
        _tag: "PR_CHANGED",
        fact: "warnings",
        which: "check 1 failed",
      });
      assert.deepStrictEqual(merges(sent, written), []);
    }),
  );

  it.effect("mergeability recalculated while a merge card waits: it merges", () =>
    Effect.gen(function* () {
      const { at, sent, own } = yield* startedChanging(
        {
          ...merging,
          ...(() => {
            const unknown = JSON.parse(fixture("github/pull-15001.json"));
            unknown.mergeable = null;
            unknown.mergeable_state = "unknown";
            return { [PULL]: { body: JSON.stringify(unknown) } };
          })(),
        },
        pull((each) => {
          each.mergeable = true;
          each.mergeable_state = "clean";
        }),
        "open",
        "git",
      );
      const written = writes(sent).length;
      yield* own.call(gitToolsService.mergePullRequest, { ...at, head: PR_HEAD, method: "merge" });
      assert.deepStrictEqual(merges(sent, written), ["PUT /repos/acme/app/pulls/15001/merge"]);
    }),
  );

  it.effect("moved to draft under an auto-merge card: refused, naming its state", () =>
    Effect.gen(function* () {
      const { at, sent, own } = yield* startedChanging(
        waitingOnChecks(),
        both(
          (each) => {
            each.draft = true;
          },
          (each) => {
            each.isDraft = true;
          },
        ),
      );
      const written = writes(sent).length;
      const refused = yield* Effect.exit(
        own.call(prToolsService.enablePullRequestAutoMerge, { ...at, head: PR_HEAD }),
      );
      assert.deepInclude(failureOf(refused), {
        _tag: "PR_CHANGED",
        fact: "state",
        which: "open then, draft now",
      });
      assert.deepStrictEqual(writes(sent).slice(written), []);
    }),
  );

  it.effect("a new run starts under a workflow card: the shown runs are approved, not it", () =>
    Effect.gen(function* () {
      const { at, sent, own } = yield* startedChanging(forkRunWaiting(), (all) =>
        Object.assign(all, {
          [RUNS]: runsAnswer([7, 8]),
          [`POST ${API}/actions/runs/8/approve`]: { body: "{}" },
        }),
      );
      const written = writes(sent).length;
      yield* own.call(prToolsService.approvePullRequestWorkflows, { ...at, head: PR_HEAD });
      assert.deepStrictEqual(
        writes(sent)
          .slice(written)
          .map((each) => each.url),
        [`${API}/actions/runs/7/approve`],
      );
    }),
  );

  it.effect("a shown run approved elsewhere is skipped and said; the rest are approved", () =>
    Effect.gen(function* () {
      const { at, sent, own } = yield* startedChanging(
        {
          ...forkRunWaiting(),
          [RUNS]: runsAnswer([7, 8]),
          [`POST ${API}/actions/runs/8/approve`]: { body: "{}" },
        },
        (all) => Object.assign(all, { [RUNS]: runsAnswer([8]) }),
      );
      const written = writes(sent).length;
      const answer = (yield* own.call(prToolsService.approvePullRequestWorkflows, {
        ...at,
        head: PR_HEAD,
      })) as { nextStep: string };
      assert.deepStrictEqual(
        writes(sent)
          .slice(written)
          .map((each) => each.url),
        [`${API}/actions/runs/8/approve`],
      );
      assert.include(answer.nextStep, "CI #12 no longer waited, so it was skipped");
    }),
  );

  it.effect("no shown run still waiting refuses the approval, naming them", () =>
    Effect.gen(function* () {
      const { at, sent, own } = yield* startedChanging(forkRunWaiting(), (all) =>
        Object.assign(all, { [RUNS]: runsAnswer([9]) }),
      );
      const written = writes(sent).length;
      const refused = yield* Effect.exit(
        own.call(prToolsService.approvePullRequestWorkflows, { ...at, head: PR_HEAD }),
      );
      assert.deepInclude(failureOf(refused), {
        _tag: "PR_CHANGED",
        fact: "waiting workflow runs",
        which: "CI #12 no longer waits",
      });
      assert.deepStrictEqual(writes(sent).slice(written), []);
    }),
  );

  it.effect("a retarget the lane sees first, while the card waits, is PR_BASE_MOVED", () =>
    Effect.gen(function* () {
      const shown = yield* Deferred.make<void>();
      const yes = yield* Deferred.make<void>();
      const answers: Record<string, unknown> = {
        ...answersOf(),
        [`PUT ${API}/pulls/15001/merge`]: { body: "{}" },
      };
      const code = yield* withPr(
        answers as never,
        {},
        {
          answer: (asked) =>
            asked.title.startsWith("Merge pull request")
              ? Effect.andThen(Deferred.succeed(shown, undefined), Deferred.await(yes)).pipe(
                  Effect.as("confirmed" as const),
                )
              : "confirmed",
        },
      );
      yield* readUntil(code.quark, (now) => now === "open");
      yield* code.quark.permit("git", true);
      const own = code.quark.ownAgent((yield* threadOf(code.quark, code.at.threadId)).agentKey);
      const merging = yield* Effect.forkScoped(
        Effect.exit(
          own.call(gitToolsService.mergePullRequest, {
            ...code.at,
            head: PR_HEAD,
            method: "merge",
          }),
        ),
      );
      yield* Deferred.await(shown);
      retargeted(answers);
      // The lane reads it on its pace while the card waits, and sees the new base first.
      const seen = Effect.map(
        code.quark.read(gitService.prStatuses),
        (all) => all[KEY]?.status?.base === "staging",
      );
      for (let steps = 0; steps < 12 && !(yield* seen); steps += 1) {
        yield* TestClock.adjust("10 seconds");
        yield* Effect.promise(() => new Promise((done) => setTimeout(done, 20)));
      }
      assert.isTrue(yield* seen);
      const written = writes(code.sent).length;
      yield* Deferred.succeed(yes, undefined);
      const refused = yield* Fiber.join(merging);
      assert.deepInclude(failureOf(refused), based);
      assert.deepStrictEqual(writes(code.sent).slice(written), []);
    }),
  );
});

describe("What changes while a card waits", () => {
  /** The action state GitHub answers just before a merge, retargeted. */
  const retargeted = () => {
    const state = JSON.parse(fixture("github/action-state-15001-hand-built.json"));
    state.data.repository.pullRequest.baseRefName = "staging";
    return { [`${GRAPHQL}#PullRequestActionState`]: { body: JSON.stringify(state) } };
  };

  it.effect("a retarget refuses the merge into a base the card didn't show", () =>
    Effect.gen(function* () {
      const { at, sent, own } = yield* startedChanging(
        { [`PUT ${API}/pulls/15001/merge`]: { body: "{}" } },
        (all) => Object.assign(all, retargeted()),
        "open",
        "git",
      );
      const written = writes(sent).length;
      const refused = yield* Effect.exit(
        own.call(gitToolsService.mergePullRequest, { ...at, head: PR_HEAD, method: "merge" }),
      );
      assert.strictEqual(failureOf(refused)._tag, "PR_BASE_MOVED");
      assert.lengthOf(writes(sent), written);
    }),
  );

  it.effect("a retarget refuses the auto-merge into a base the card didn't show", () =>
    Effect.gen(function* () {
      const { at, sent, own } = yield* startedChanging(waitingOnChecks(), (all) =>
        Object.assign(all, {
          [`${GRAPHQL}#PullRequestActionState`]: (() => {
            const state = JSON.parse(fixture("github/action-state-15001-hand-built.json"));
            state.data.repository.pullRequest.mergeStateStatus = "BLOCKED";
            state.data.repository.pullRequest.baseRefName = "staging";
            return { body: JSON.stringify(state) };
          })(),
        }),
      );
      const written = writes(sent).length;
      const refused = yield* Effect.exit(
        own.call(prToolsService.enablePullRequestAutoMerge, { ...at, head: PR_HEAD }),
      );
      assert.strictEqual(failureOf(refused)._tag, "PR_BASE_MOVED");
      assert.lengthOf(writes(sent), written);
    }),
  );

  it.effect("a queue's auto-merge card promises no method, and none is sent", () =>
    Effect.gen(function* () {
      const queued = waitingOnChecks();
      const state = JSON.parse(fixture("github/action-state-15001-hand-built.json"));
      state.data.repository.pullRequest.mergeStateStatus = "BLOCKED";
      state.data.repository.pullRequest.isMergeQueueEnabled = true;
      const { quark, at, sent, own } = yield* startedChanging(
        {
          ...queued,
          ...standing({ isMergeQueueEnabled: true }, { autoMergeAllowed: true }),
          [`${GRAPHQL}#PullRequestActionState`]: { body: JSON.stringify(state) },
        },
        () => {},
      );
      const written = writes(sent).length;
      yield* own.call(prToolsService.enablePullRequestAutoMerge, { ...at, head: PR_HEAD });
      assert.deepStrictEqual(quark.asked.at(-1)?.input, {
        title: "Merge #15001 on its own once it may?",
        summary: `${TITLE} → trunk. Once checks and reviews pass, GitHub adds it to its base's merge queue, which merges it by the queue's own method, including commits pushed after auto-merge is turned on.`,
        rows: [{ label: "Commit", value: SHORT }],
        confirmLabel: "Turn on auto-merge",
        danger: true,
      });
      const after = writes(sent).slice(written);
      assert.lengthOf(after, 1);
      assert.deepStrictEqual(
        (after[0] as Sent & { body: { variables: { input: unknown } } }).body.variables.input,
        { pullRequestId: "PR_kwDODKw3uc6Acme", expectedHeadOid: PR_HEAD },
      );
    }),
  );

  it.effect("a branch other than the card named is not deleted", () =>
    Effect.gen(function* () {
      const { at, sent, own } = yield* startedChanging(
        closedWithBranch(),
        (all) => {
          const pull = JSON.parse(fixture("github/pull-15001.json"));
          Object.assign(all, {
            [`${GRAPHQL}#PullRequestBranchToDelete`]: {
              body: JSON.stringify({
                data: {
                  repository: {
                    pullRequest: {
                      state: "CLOSED",
                      headRefName: "code/other",
                      baseRefName: pull.base.ref,
                      headRefOid: PR_HEAD,
                      headRepository: { id: "R_head", nameWithOwner: "acme/app" },
                    },
                  },
                },
              }),
            },
          });
        },
        "closed",
      );
      const written = writes(sent).length;
      const refused = yield* Effect.exit(
        own.call(prToolsService.deletePullRequestBranch, { ...at, head: PR_HEAD }),
      );
      assert.strictEqual(failureOf(refused)._tag, "PR_HOST_REFUSED");
      assert.lengthOf(writes(sent), written);
    }),
  );
});
