// The Pull requests page's list on GitHub: T3's search query across the
// host, its rows read from GitHub's real answers (the test account's
// private repositories, recorded 2026-11-18), paging on from where a read
// stopped, and the diff stats a list leaves out.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type { Credential } from "../../../src/domain/hosts/api.ts";
import {
  briefsOf,
  searchPrs,
  searchQuery,
  statsOf,
} from "../../../src/domain/hosts/github-list.ts";
import { Http } from "../../../src/domain/hosts/http.ts";
import type { ListAsk } from "../../../src/domain/prs/list.ts";
import { fixture } from "../testing.ts";

const credential: Credential = {
  host: "github.com",
  authorization: Redacted.make("Bearer test"),
  secrets: [Redacted.make("test")],
};
const ME = "pat-example";
const open: ListAsk = { state: "open", involvement: "all", text: "", filters: {} };
const OURS = "pat-example/review-sandbox".toLowerCase();

/** GitHub's GraphQL as recorded, by the search asked and the rows asked for. */
const github = (answers: Readonly<Record<string, string>>) => {
  const asked: { q: string; first: number; after: string | null }[] = [];
  const layer = Layer.succeed(Http, {
    send: (request) =>
      Effect.sync(() => {
        const { variables } = JSON.parse(request.body ?? "{}") as {
          variables: { q: string; first: number; after: string | null };
        };
        asked.push(variables);
        const file = answers[`${variables.q} ${variables.first} ${variables.after ?? ""}`];
        if (file === undefined) throw new Error(`No answer for ${JSON.stringify(variables)}`);
        return { status: 200, headers: {}, text: fixture(`github/${file}`) };
      }),
  });
  return { layer, asked };
};

const AUTHORED = `is:pr is:open author:${ME} sort:updated-desc`;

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
      const { layer, asked } = github({ [`${AUTHORED} 100 `]: "search-authored.json" });
      const read = yield* searchPrs(credential, {
        group: "authored",
        viewer: ME,
        ask: open,
        repo: null,
        cursor: undefined,
        limit: 99,
        keep: () => true,
      }).pipe(Effect.provide(layer));
      assert.lengthOf(asked, 1);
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
      const { layer, asked } = github({
        [`${AUTHORED} 4 `]: "search-authored-p1.json",
        [`is:pr is:open author:${ME} updated:<=${boundary} sort:updated-desc 5 `]:
          "search-authored-next.json",
      });
      const read = (cursor?: { updatedBefore: string; seen: readonly string[] }) =>
        searchPrs(credential, {
          group: "authored",
          viewer: ME,
          ask: open,
          repo: null,
          cursor,
          limit: 3,
          keep: () => true,
        }).pipe(Effect.provide(layer));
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
      assert.deepStrictEqual(
        asked.map((each) => each.first),
        [4, 5],
      );
    }),
  );

  it.effect("drops rows outside Code's repositories, and stops once it has its rows", () =>
    Effect.gen(function* () {
      const { layer, asked } = github({ [`${AUTHORED} 4 `]: "search-authored-p1.json" });
      // Only the first repository's: the second's row is dropped, so a page gives three.
      const read = yield* searchPrs(credential, {
        group: "authored",
        viewer: ME,
        ask: open,
        repo: null,
        cursor: undefined,
        limit: 3,
        keep: (entry) => `${entry.ref.repo.owner}/${entry.ref.repo.name}`.toLowerCase() === OURS,
      }).pipe(Effect.provide(layer));
      assert.deepStrictEqual(
        read.entries.map((entry) => entry.ref.number),
        [11, 8, 6],
      );
      // Three kept at the page's end: the read stops there, its cursor at #6.
      assert.lengthOf(asked, 1);
      assert.strictEqual(read.next?.updatedBefore, "2026-11-18T01:16:59Z");
    }),
  );
});

describe("GitHub's diff stats for listed rows", () => {
  it.effect("reads several in one request and leaves out one GitHub can't find", () =>
    Effect.gen(function* () {
      const bodies: unknown[] = [];
      const layer = Layer.succeed(Http, {
        send: (request) =>
          Effect.sync(() => {
            bodies.push(JSON.parse(request.body ?? "{}"));
            return { status: 200, headers: {}, text: fixture("github/stats-with-missing.json") };
          }),
      });
      const repo = { host: "github.com", owner: ME, name: "review-sandbox" } as const;
      const stats = yield* statsOf(credential, [
        { repo, number: 11 },
        { repo: { ...repo, name: "review-sandbox-2" }, number: 2 },
        { repo, number: 999 },
      ]).pipe(Effect.provide(layer));
      assert.lengthOf(bodies, 1);
      assert.deepStrictEqual(
        stats.map((each) => [each.ref.number, each.additions, each.deletions]),
        [
          [11, 10, 0],
          [2, 1, 0],
        ],
      );
    }),
  );

  it.effect("reads many pull requests' badges in one request, a missing one alone left out", () =>
    Effect.gen(function* () {
      const pull = (change: object) => ({
        pullRequest: {
          title: "One",
          state: "OPEN",
          isDraft: false,
          headRefOid: "abc1234",
          baseRefName: "main",
          mergeable: "MERGEABLE",
          mergeStateStatus: "CLEAN",
          latestOpinionatedReviews: { nodes: [{ state: "APPROVED" }] },
          commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
          ...change,
        },
      });
      const bodies: { query: string; variables: Record<string, unknown> }[] = [];
      let text = JSON.stringify({
        data: {
          p0: pull({}),
          p1: null,
          p2: pull({ state: "MERGED" }),
          p3: pull({
            mergeStateStatus: "BLOCKED",
            isDraft: true,
            latestOpinionatedReviews: {
              nodes: [{ state: "APPROVED" }, { state: "CHANGES_REQUESTED" }],
            },
            commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
          }),
        },
        errors: [{ type: "NOT_FOUND", path: ["p1"], message: "Could not resolve" }],
      });
      const layer = Layer.succeed(Http, {
        send: (request) =>
          Effect.sync(() => {
            bodies.push(JSON.parse(request.body ?? "{}"));
            return { status: 200, headers: {}, text };
          }),
      });
      const odd = { host: "github.com", owner: 'a"b', name: "x){y}" } as const;
      const refs = [1, 2, 3, 4].map((number) => ({ repo: odd, number }));
      const briefs = yield* briefsOf(credential, refs).pipe(Effect.provide(layer));
      assert.lengthOf(bodies, 1);
      // Names go as variables, never into the query.
      assert.notInclude(bodies[0]?.query, odd.name);
      assert.strictEqual(bodies[0]?.variables.n3, odd.name);
      assert.deepStrictEqual(
        briefs.map((each) => each && [each.state, each.checks, each.verdict, each.canMerge]),
        [
          ["open", "passing", "approved", true],
          undefined,
          ["merged", "passing", "approved", false],
          ["draft", null, "changes_requested", false],
        ],
      );
      // Nothing answered at all is the request's failure, not four missing ones.
      text = JSON.stringify({ data: null, errors: [{ message: "Something went wrong" }] });
      const failed = yield* Effect.flip(briefsOf(credential, refs).pipe(Effect.provide(layer)));
      assert.strictEqual(failed._tag, "HOST_REFUSED");
    }),
  );
});
