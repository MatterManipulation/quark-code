// The Pull requests page's list on GitHub: T3's search query across the
// host, its rows read from GitHub's real answers (the test account's
// private repositories, recorded 2026-11-18), paging on from where a read
// stopped, and the diff stats a list leaves out.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  badgesOf,
  searchPrs,
  searchQuery,
  statsOf,
} from "../../../src/domain/hosts/github-list.ts";
import type { ListAsk } from "../../../src/domain/prs/list.ts";
import { githubCredential as credential, replay, type Sent } from "../testing.ts";

const ME = "pat-example";
const open: ListAsk = { state: "open", involvement: "all", text: "", filters: {} };
const OURS = "pat-example/review-sandbox".toLowerCase();

const GRAPHQL = "POST https://api.github.com/graphql";
const SEARCH = `${GRAPHQL}#PullRequestSearch`;
/** The rows each search asked for. */
const sizes = (sent: readonly Sent[]) =>
  sent.map((each) => (each.body as { variables: { first: number } }).variables.first);

const AUTHORED = `is:pr is:open author:${ME} sort:updated-desc`;

/** The viewer's own open ones, but for what a test changes. */
const search = (over: Partial<Parameters<typeof searchPrs>[1]> = {}) =>
  searchPrs(credential, {
    group: "authored",
    viewer: ME,
    ask: open,
    repo: null,
    cursor: undefined,
    limit: 3,
    keep: () => true,
    ...over,
  });

describe("GitHub's search for the list", () => {
  it("is T3's query across the whole host, one for each group", () => {
    const base = { viewer: ME, ask: open, repo: null, cursor: undefined };
    assert.strictEqual(searchQuery({ ...base, group: "authored" }), AUTHORED);
    assert.strictEqual(
      searchQuery({ ...base, group: "reviewing" }),
      `is:pr is:open review-requested:${ME} sort:updated-desc`,
    );
    assert.strictEqual(
      searchQuery({
        ...base,
        group: "authored",
        ask: {
          state: "closed",
          involvement: "all",
          text: 'say "hi"',
          filters: {
            labels: [["bug", 'a" repo:x']],
            excludedLabels: ["wip"],
            author: "@me",
            draft: "hide",
            review: "changes-requested",
            checks: "failing",
          },
        },
        repo: { host: "github.com", owner: ME, name: "review-sandbox" },
        cursor: { updatedBefore: "2026-11-18T01:46:21Z", seen: [] },
      }),
      `is:pr is:closed is:unmerged author:${ME} "say \\"hi\\"" updated:<=2026-11-18T01:46:21Z label:"bug","a repo:x" -label:"wip" draft:false review:changes_requested status:failure sort:updated-desc repo:${ME}/review-sandbox`,
    );
  });

  it("leaves another author out of the authored search, which GitHub would OR in", () => {
    const ask: ListAsk = { ...open, filters: { author: "someone" } };
    const base = { viewer: ME, ask, repo: null, cursor: undefined };
    assert.strictEqual(searchQuery({ ...base, group: "authored" }), AUTHORED);
    assert.strictEqual(
      searchQuery({ ...base, group: "reviewing" }),
      `is:pr is:open review-requested:${ME} author:"someone" sort:updated-desc`,
    );
  });

  it("asks nothing from a boundary that isn't an instant", () => {
    assert.isNull(
      searchQuery({
        viewer: ME,
        ask: open,
        repo: null,
        cursor: { updatedBefore: "2026-11-18 repo:other/repo", seen: [] },
        group: "authored",
      }),
    );
  });

  it("asks nothing for a login GitHub's search can't take as it is", () => {
    assert.isNull(
      searchQuery({ viewer: "a b", ask: open, repo: null, cursor: undefined, group: "authored" }),
    );
  });

  it.effect("reads every row of a group in one request, as GitHub answered them", () =>
    Effect.gen(function* () {
      const { layer, sent } = replay({ [`${SEARCH} ${AUTHORED}`]: "github/search-authored.json" });
      const read = yield* search({ limit: 99 }).pipe(Effect.provide(layer));
      assert.deepStrictEqual(sizes(sent), [100]);
      assert.isNull(read.next);
      assert.deepStrictEqual(
        read.entries.map((entry) => `${entry.ref.repo.name}#${entry.ref.number}`).slice(0, 3),
        ["review-sandbox#11", "review-sandbox-2#2", "review-sandbox#8"],
      );
      const [passing, , failing] = read.entries;
      assert.strictEqual(passing?.checks, "passing");
      assert.strictEqual(failing?.checks, "failing");
      assert.deepStrictEqual(
        failing?.labels.map((label) => label.name),
        ["bug", "documentation", "enhancement"],
      );
      assert.strictEqual(passing?.author?.name, ME);
      assert.strictEqual(passing?.mergeability, "mergeable");
      // No check reported on the head: the row says none.
      assert.isUndefined(read.entries[1]?.checks);
    }),
  );

  it.effect("goes on from the last row it took, leaving out those it gave at that instant", () =>
    Effect.gen(function* () {
      const boundary = "2026-11-18T01:46:21Z";
      const { layer, sent } = replay({
        [`${SEARCH} ${AUTHORED}`]: "github/search-authored-p1.json",
        [`${SEARCH} is:pr is:open author:${ME} updated:<=${boundary} sort:updated-desc`]:
          "github/search-authored-next.json",
      });
      const read = (cursor?: { updatedBefore: string; seen: readonly string[] }) =>
        search({ cursor }).pipe(Effect.provide(layer));
      const first = yield* read();
      assert.deepStrictEqual(
        first.entries.map((entry) => entry.ref.number),
        [11, 2, 8],
      );
      assert.deepStrictEqual(first.next, {
        updatedBefore: boundary,
        seen: ["pat-example/review-sandbox#8"],
      });
      const second = yield* read(first.next ?? undefined);
      // #8 comes back at the boundary and is left out; #7 is past the limit.
      assert.deepStrictEqual(
        second.entries.map((entry) => entry.ref.number),
        [6, 10, 9],
      );
      assert.strictEqual(second.next?.updatedBefore, "2026-11-18T01:02:25Z");
      assert.deepStrictEqual(sizes(sent), [4, 5]);
    }),
  );

  it.effect("drops rows outside Code's repositories, and stops once it has its rows", () =>
    Effect.gen(function* () {
      const { layer, sent } = replay({
        [`${SEARCH} ${AUTHORED}`]: "github/search-authored-p1.json",
      });
      // Only the first repository's: the second's row is dropped, so a page gives three.
      const read = yield* search({
        keep: (entry) => `${entry.ref.repo.owner}/${entry.ref.repo.name}`.toLowerCase() === OURS,
      }).pipe(Effect.provide(layer));
      assert.deepStrictEqual(
        read.entries.map((entry) => entry.ref.number),
        [11, 8, 6],
      );
      // Three kept at the page's end: the read stops there, its cursor at #6.
      assert.deepStrictEqual(sizes(sent), [4]);
      assert.strictEqual(read.next?.updatedBefore, "2026-11-18T01:16:59Z");
    }),
  );
});

describe("GitHub's diff stats for listed rows", () => {
  it.effect("reads several in one request and leaves out one GitHub can't find", () =>
    Effect.gen(function* () {
      const { layer, sent } = replay({ [GRAPHQL]: "github/stats-with-missing.json" });
      const repo = { host: "github.com", owner: ME, name: "review-sandbox" } as const;
      const stats = yield* statsOf(credential, [
        { repo, number: 11 },
        { repo: { ...repo, name: "review-sandbox-2" }, number: 2 },
        { repo, number: 999 },
      ]).pipe(Effect.provide(layer));
      assert.lengthOf(sent, 1);
      assert.deepStrictEqual(
        stats.map((each) => [each.ref.number, each.additions, each.deletions]),
        [
          [11, 10, 0],
          [2, 1, 0],
        ],
      );
    }),
  );
});

describe("GitHub's badges for the background's light read", () => {
  it.effect("reads each state in one request, each at its place, null for one it can't find", () =>
    Effect.gen(function* () {
      const pull = (state: string, isDraft = false) => ({
        pullRequest: {
          title: `${state} one`,
          state,
          isDraft,
          updatedAt: "2026-11-18T10:00:00Z",
          commits: { nodes: [{ commit: { oid: "abc1234", statusCheckRollup: null } }] },
        },
      });
      const data = {
        p0: pull("OPEN"),
        p1: null,
        p2: pull("OPEN", true),
        p3: pull("MERGED"),
        p4: pull("CLOSED", true),
      };
      const errors = [{ type: "NOT_FOUND", path: ["p1"], message: "Could not resolve" }];
      const { layer, sent } = replay({ [GRAPHQL]: { body: JSON.stringify({ data, errors }) } });
      const repo = { host: "github.com", owner: ME, name: "review-sandbox" } as const;
      const badges = yield* badgesOf(
        credential,
        [1, 2, 3, 4, 5].map((number) => ({ repo, number })),
      ).pipe(Effect.provide(layer));
      const shown = badges.map((said) => said && { title: said.title, state: said.state });
      assert.deepStrictEqual(shown, [
        { title: "OPEN one", state: "open" },
        null,
        { title: "OPEN one", state: "draft" },
        { title: "MERGED one", state: "merged" },
        { title: "CLOSED one", state: "closed" },
      ]);
      assert.lengthOf(sent, 1);
      assert.include(
        JSON.stringify(sent[0]?.body),
        "{title state isDraft updatedAt commits(last:1){nodes{commit{oid statusCheckRollup{state contexts{checkRunCountsByState{state count} statusContextCountsByState{state count}}}}}}}",
      );
    }),
  );

  it.effect("marks a change of its checks, head, state or time, and the end of a failed run", () =>
    Effect.gen(function* () {
      const counts = (states: Record<string, number>) =>
        Object.entries(states).map(([state, count]) => ({ state, count }));
      const markOf = (
        over: object = {},
        state = "PENDING",
        runs: Record<string, number> = { IN_PROGRESS: 2, SUCCESS: 1 },
        statuses: Record<string, number> | null = null,
        oid = "abc1234",
      ) => {
        const rollup = {
          state,
          contexts: {
            checkRunCountsByState: counts(runs),
            statusContextCountsByState: statuses && counts(statuses),
          },
        };
        const pullRequest = {
          title: "One",
          state: "OPEN",
          isDraft: false,
          updatedAt: "2026-11-18T10:00:00Z",
          commits: { nodes: [{ commit: { oid, statusCheckRollup: rollup } }] },
          ...over,
        };
        const { layer } = replay({
          [GRAPHQL]: { body: JSON.stringify({ data: { p0: { pullRequest } } }) },
        });
        const repo = { host: "github.com", owner: ME, name: "review-sandbox" } as const;
        return badgesOf(credential, [{ repo, number: 1 }]).pipe(
          Effect.map(([said]) => said?.mark),
          Effect.provide(layer),
        );
      };
      const running = yield* markOf();
      // One more job of many passing is no news: a long run buys no read a minute.
      assert.strictEqual(yield* markOf({}, "PENDING", { IN_PROGRESS: 1, SUCCESS: 2 }), running);
      // GitHub says failed at the first failure; the run's end is another mark still.
      const failing = yield* markOf({}, "FAILURE", { QUEUED: 1, FAILURE: 1 });
      const reported = yield* markOf({}, "FAILURE", { FAILURE: 1 }, { PENDING: 1 });
      const failed = yield* markOf({}, "FAILURE", { QUEUED: 0, FAILURE: 1, SUCCESS: 1 });
      assert.strictEqual(reported, failing);
      // Each state GitHub has for a check or status not ended yet.
      for (const waits of ["IN_PROGRESS", "PENDING", "WAITING"])
        assert.strictEqual(yield* markOf({}, "FAILURE", { [waits]: 1, FAILURE: 1 }), failing);
      for (const waits of ["EXPECTED", "PENDING"])
        assert.strictEqual(yield* markOf({}, "FAILURE", { FAILURE: 1 }, { [waits]: 1 }), failing);
      const marks = [
        running,
        failing,
        failed,
        yield* markOf({ updatedAt: "2026-11-18T10:01:00Z" }),
        yield* markOf({ isDraft: true }),
        yield* markOf({ state: "MERGED" }),
        yield* markOf({}, "PENDING", undefined, null, "def5678"),
        yield* markOf({ commits: { nodes: [{ commit: { oid: "a", statusCheckRollup: null } }] } }),
      ];
      assert.strictEqual(new Set(marks).size, marks.length);
    }),
  );
});
