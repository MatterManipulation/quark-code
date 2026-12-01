// T3's rules over the Pull requests page's rows: the typed qualifiers (its
// own tests' cases), the filters a host may ignore, the sorts, the text
// ranking and the list cursors.
import { assert, describe, it } from "@effect/vitest";
import {
  cursorAfter,
  givenBefore,
  type ListEntry,
  matchesFilters,
  parseQuery,
  rankMatches,
  scoreMatch,
  sortGroups,
} from "../../../src/domain/prs/list.ts";

const repo = { host: "github.com", owner: "acme", name: "app" } as const;
const row = (number: number, over: Partial<ListEntry> = {}): ListEntry => ({
  ref: { repo, number },
  title: `Change ${number}`,
  author: { id: "1", name: "octocat" },
  headBranch: `code/change-${number}`,
  baseBranch: "main",
  state: "open",
  draft: false,
  mergeability: "mergeable",
  labels: [],
  createdAt: `2026-11-0${number}T00:00:00Z`,
  updatedAt: `2026-11-1${number}T00:00:00Z`,
  ...over,
});
const numbers = (entries: readonly ListEntry[]) => entries.map((entry) => entry.ref.number);

describe("The typed qualifiers", () => {
  it("keep quoted values whole and separate negation", () => {
    assert.deepStrictEqual(parseQuery('label:"needs design" -label:wip Fix the parser'), {
      text: "Fix the parser",
      filters: { labels: [["needs design"]], excludedLabels: ["wip"] },
    });
  });
  it("make each label qualifier a group of its own, the groups an AND", () => {
    assert.deepStrictEqual(parseQuery("label:bug label:a,b").filters.labels, [["bug"], ["a", "b"]]);
  });
  it("read the scalar qualifiers in GitHub's own spelling", () => {
    assert.deepStrictEqual(
      parseQuery("draft:false review:changes_requested status:failure author:@me").filters,
      { author: "@me", draft: "hide", review: "changes-requested", checks: "failing" },
    );
    assert.deepStrictEqual(parseQuery("-draft:true").filters, { draft: "hide" });
  });
  it("leave GitHub's own scope and order to the list", () => {
    assert.deepStrictEqual(parseQuery("is:open repo:acme/app sort:created fix"), {
      text: "fix",
      filters: {},
    });
  });
  it("name no author when the query names two", () => {
    assert.deepStrictEqual(parseQuery("author:alice author:bob").filters, {});
    assert.deepStrictEqual(parseQuery("author:me author:@me").filters, { author: "me" });
  });
  it("read an unknown key as the label it almost always is, and a link as text", () => {
    assert.deepStrictEqual(parseQuery("size:S,XS").filters.labels, [["size:S", "size:XS"]]);
    assert.strictEqual(
      parseQuery("https://github.com/acme/app/pull/1").text,
      "https://github.com/acme/app/pull/1",
    );
  });
});

describe("The filters a host may ignore", () => {
  it("hold on GitHub's rows, and pass Bitbucket's, which say nothing of review or checks", () => {
    const filters = { review: "approved", checks: "passing" } as const;
    assert.isFalse(matchesFilters(row(1), filters, "octocat"));
    assert.isTrue(
      matchesFilters(row(1, { reviewDecision: "approved", checks: "passing" }), filters, "octocat"),
    );
    const bitbucket = row(1, { ref: { repo: { ...repo, host: "bitbucket.org" }, number: 1 } });
    assert.isTrue(matchesFilters(bitbucket, filters, "Ada"));
  });
  it("read me as the viewer, and labels in any case", () => {
    assert.isTrue(matchesFilters(row(1), { author: "@me" }, "OctoCat"));
    assert.isFalse(matchesFilters(row(1), { author: "@me" }, "someone"));
    const labelled = row(1, { labels: [{ name: "Bug", color: null, description: null }] });
    assert.isTrue(matchesFilters(labelled, { labels: [["bug", "wip"]] }, null));
    assert.isFalse(matchesFilters(labelled, { excludedLabels: ["BUG"] }, null));
  });
});

describe("The sorts", () => {
  const ready = row(1, { checks: "passing", reviewDecision: "approved" });
  const passing = row(2, { checks: "passing" });
  const draft = row(3, { draft: true, checks: "passing", reviewDecision: "approved" });
  const conflicting = row(4, { mergeability: "conflicting", checks: "passing" });
  const groups = { authored: [conflicting, draft, passing, ready], reviewRequested: [] };

  it("order each group by merge readiness, conflicts last", () => {
    assert.deepStrictEqual(numbers(sortGroups(groups, "ready", "").authored), [1, 2, 3, 4]);
  });
  it("keep the host's order while words are searched for", () => {
    assert.deepStrictEqual(numbers(sortGroups(groups, "ready", "fix").authored), [4, 3, 2, 1]);
  });
  it("put what blocks the author first, and the reviewer's open ones first", () => {
    const failing = row(5, { checks: "failing" });
    const closed = row(6, { state: "closed" });
    const sorted = sortGroups(
      { authored: [ready, failing, conflicting], reviewRequested: [closed, row(7)] },
      "blocked",
      "",
    );
    assert.deepStrictEqual(numbers(sorted.authored), [4, 5, 1]);
    assert.deepStrictEqual(numbers(sorted.reviewRequested), [7, 6]);
  });
  it("order the rows shown by when they were made", () => {
    assert.deepStrictEqual(numbers(sortGroups(groups, "newest", "").authored), [4, 3, 2, 1]);
    assert.deepStrictEqual(numbers(sortGroups(groups, "oldest", "").authored), [1, 2, 3, 4]);
  });
  it("order by size once rows are measured, the unmeasured last", () => {
    const sizes = new Map([
      [2, 50],
      [3, 5],
    ]);
    const sized = (entry: ListEntry) => ({
      additions: sizes.get(entry.ref.number) ?? 0,
      deletions: 0,
    });
    assert.deepStrictEqual(
      numbers(sortGroups(groups, "largest", "", sized).authored),
      [2, 3, 4, 1],
    );
    assert.deepStrictEqual(
      numbers(sortGroups(groups, "smallest", "", sized).authored),
      [3, 2, 4, 1],
    );
  });
});

describe("The text ranking", () => {
  it("puts the number first, then the title, the branch and the author", () => {
    const login = row(1, { title: "Fix the login form" });
    const branch = row(2, { headBranch: "fix-login" });
    assert.strictEqual(scoreMatch(login, "#1"), 100);
    assert.strictEqual(scoreMatch(login, "login form"), 80);
    assert.strictEqual(scoreMatch(branch, "fix-login"), 60);
    assert.deepStrictEqual(numbers(rankMatches([branch, login], "login")), [1, 2]);
  });
});

describe("The list cursors", () => {
  it("go on from the last row taken, leaving out those given at its instant", () => {
    const at = "2026-11-18T01:46:21Z";
    const taken = [row(1), row(2, { updatedAt: at }), row(3, { updatedAt: at })];
    const cursor = cursorAfter(undefined, taken);
    assert.deepStrictEqual(cursor, { updatedBefore: at, seen: ["acme/app#2", "acme/app#3"] });
    assert.isTrue(givenBefore(cursor ?? undefined, row(3, { updatedAt: at })));
    assert.isFalse(givenBefore(cursor ?? undefined, row(4, { updatedAt: at })));
    // A read that takes more at the same instant keeps those given before.
    const again = cursorAfter(cursor ?? undefined, [row(4, { updatedAt: at })]);
    assert.deepStrictEqual(again?.seen, ["acme/app#2", "acme/app#3", "acme/app#4"]);
  });
  it("make no cursor at a time that isn't an instant, so no query carries it", () => {
    assert.isNull(cursorAfter(undefined, [row(1, { updatedAt: "2026-11-18 OR repo:x" })]));
    assert.isNull(cursorAfter(undefined, [row(1, { updatedAt: "yesterday" })]));
  });
});
