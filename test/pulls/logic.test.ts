// What the Pull requests page works out before it draws, T3's rules over
// Code's shapes: the list asked for, the filter count, the rows in their
// groups and order, the Filters menu's choices, the empty state, and the
// pull requests opened beside the list.
import { describe, expect, it } from "vitest";
import type { ListEntry } from "../../src/domain/prs/list.ts";
import { prKey } from "../../src/domain/prs/model.ts";
import type { ListHost } from "../../src/prs/list-service.ts";
import type { RepositoryId } from "../../src/stored/ids.ts";
import {
  authorChoices,
  checksShown,
  closing,
  codeAt,
  emptyKindOf,
  facetsOf,
  filterCountOf,
  hostsOf,
  labelChoices,
  notConnected,
  opening,
  placeOf,
  quoted,
  scopeOf,
  shownGroups,
  spansHosts,
  together,
  versionOf,
} from "../../ui/pulls/logic.ts";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 18, 0, minute)).toISOString();
const row = (
  number: number,
  over: Partial<ListEntry> = {},
  host: "github.com" | "bitbucket.org" = "github.com",
): ListEntry => ({
  ref: { repo: { host, owner: "acme", name: "app" }, number },
  title: `Change ${number}`,
  author: { id: "ada", name: "ada" },
  headBranch: `code/change-${number}`,
  baseBranch: "main",
  state: "open",
  draft: false,
  mergeability: "mergeable",
  labels: [],
  createdAt: at(number),
  updatedAt: at(number),
  ...over,
});
const hostOf = (
  host: ListHost["host"],
  authored: readonly ListEntry[],
  reviewRequested: readonly ListEntry[] = [],
): ListHost => ({
  host,
  list: { authored, reviewRequested, failures: [], more: false, capped: false },
  readAt: 0,
  failure: null,
});
const numbers = (entries: readonly ListEntry[]) => entries.map((each) => each.ref.number);
const label = (name: string, color: string | null = null) => ({ name, color, description: null });
const REPOSITORY = "r_1" as RepositoryId;

describe("The list asked for", () => {
  it("is open pull requests of every involvement, nothing filtered, from an empty place", () => {
    expect(scopeOf({})).toEqual({ state: "open", involvement: "all", query: "", filters: {} });
  });

  it("puts each label in a group of its own, so every one must match", () => {
    expect(scopeOf({ labels: ["bug", "ui"] }).filters).toEqual({ labels: [["bug"], ["ui"]] });
    expect(scopeOf({ labels: [] }).filters).toEqual({});
  });

  it("carries the menus, the host and the repository as the place has them", () => {
    expect(
      scopeOf({
        state: "merged",
        involvement: "authored",
        query: "login",
        draft: "hide",
        review: "approved",
        checks: "failing",
        author: "ada",
        host: "github.com",
        repositoryId: REPOSITORY,
      }),
    ).toEqual({
      state: "merged",
      involvement: "authored",
      query: "login",
      filters: { draft: "hide", review: "approved", checks: "failing", author: "ada" },
      host: "github.com",
      repositoryId: REPOSITORY,
    });
  });
});

describe("The filter count", () => {
  it("counts nothing for menus at their defaults", () => {
    expect(filterCountOf({ state: "open", involvement: "all", query: "x", sort: "newest" })).toBe(
      0,
    );
  });

  it("counts each menu away from its default, and each label", () => {
    expect(
      filterCountOf({
        state: "closed",
        involvement: "reviewing",
        host: "bitbucket.org",
        repositoryId: REPOSITORY,
        draft: "only",
        review: "none",
        checks: "passing",
        author: "ada",
        labels: ["bug", "ui"],
      }),
    ).toBe(10);
  });
});

describe("The rows", () => {
  it("put each host's groups together, newest first", () => {
    const merged = together([
      hostOf("github.com", [row(1), row(3)], [row(5)]),
      hostOf("bitbucket.org", [row(2, {}, "bitbucket.org")]),
      { host: "github.com", list: null, readAt: null, failure: null },
    ]);
    expect(numbers(merged.authored)).toEqual([3, 2, 1]);
    expect(numbers(merged.reviewRequested)).toEqual([5]);
  });

  it("put the best match to the words searched for first, whatever the sort", () => {
    const list = { hosts: [hostOf("github.com", [row(1, { title: "Fix login" }), row(2)])] };
    expect(numbers(shownGroups(list, "updated", "login", new Map()).authored)).toEqual([1, 2]);
    expect(numbers(shownGroups(list, "updated", "", new Map()).authored)).toEqual([2, 1]);
  });

  it("put the largest first by the lines each changed, where the sort asks", () => {
    const list = { hosts: [hostOf("github.com", [row(1), row(2), row(3)])] };
    const sizes = new Map([
      [prKey(row(1).ref), { additions: 50, deletions: 0 }],
      [prKey(row(2).ref), { additions: 1, deletions: 1 }],
    ]);
    // The largest leads; one whose size wasn't read comes last.
    expect(numbers(shownGroups(list, "largest", "", sizes).authored)).toEqual([1, 2, 3]);
    expect(numbers(shownGroups(list, "smallest", "", sizes).authored)).toEqual([2, 1, 3]);
  });

  it("say their host only when the list spans both", () => {
    expect(spansHosts({ hosts: [hostOf("github.com", [row(1), row(2)])] })).toBe(false);
    expect(
      spansHosts({
        hosts: [
          hostOf("github.com", [row(1)]),
          hostOf("bitbucket.org", [], [row(2, {}, "bitbucket.org")]),
        ],
      }),
    ).toBe(true);
  });
});

describe("The empty state", () => {
  it("is the search's for words searched for, before any filter", () => {
    expect(emptyKindOf({ query: "login", state: "closed" })).toBe("search");
  });

  it("is the filters' for a menu set and no words", () => {
    expect(emptyKindOf({ query: "   ", state: "closed" })).toBe("filtered");
  });

  it("is the plain one with nothing searched or set", () => {
    expect(emptyKindOf({ state: "open" })).toBe("none");
  });

  it("quotes the words searched for up to 48 characters", () => {
    expect(quoted("a".repeat(48))).toBe("a".repeat(48));
    expect(quoted("a".repeat(49))).toBe(`${"a".repeat(48)}…`);
  });
});

describe("The Filters menu", () => {
  it("counts each author and label once a pull request, the most frequent first", () => {
    const one = row(1, { author: { id: "1", name: "Ada" }, labels: [label("bug", "f00")] });
    const facets = facetsOf([
      one,
      // The same pull request in both groups counts once.
      one,
      row(2, { author: { id: "1", name: "ada" }, labels: [label("Bug"), label("ui")] }),
      row(3, { author: { id: "2", name: "bo" }, labels: [label(" ")] }),
      row(4, { author: null }),
    ]);
    expect(facets.authors).toEqual([
      { login: "Ada", name: null, count: 2 },
      { login: "bo", name: null, count: 1 },
    ]);
    expect(facets.labels).toEqual([
      { name: "bug", color: "f00", count: 2 },
      { name: "ui", color: null, count: 1 },
    ]);
  });

  it("offers the rows' authors that match, then the host's others", () => {
    const facets = [
      { login: "ada", name: null, count: 3 },
      { login: "bo", name: null, count: 1 },
    ];
    const hosted = [
      { login: "Ada", name: "Ada L" },
      { login: "adam", name: "Adam" },
    ];
    expect(authorChoices(facets, hosted, "ad").map((each) => each.login)).toEqual(["ada", "adam"]);
  });

  it("offers the host's authors after the rows' first fifteen, thirty at most", () => {
    const facets = Array.from({ length: 40 }, (_, n) => ({
      login: `row${n}`,
      name: null,
      count: 40 - n,
    }));
    const choices = authorChoices(facets, [{ login: "host", name: null }], "");
    expect(choices).toHaveLength(30);
    expect(choices[15]).toEqual({ login: "host", name: null, count: 0 });
    expect(choices[14]?.login).toBe("row14");
  });

  it("offers the rows' labels that match, then the host's others", () => {
    const facets = [
      { name: "bug", color: "f00", count: 2 },
      { name: "ui", color: null, count: 1 },
    ];
    const hosted = [
      { name: "BUG", color: "0f0" },
      { name: "debt", color: null },
    ];
    expect(labelChoices(facets, hosted, "").map((each) => each.name)).toEqual([
      "bug",
      "ui",
      "debt",
    ]);
    expect(labelChoices(facets, hosted, "b").map((each) => each.name)).toEqual(["bug", "debt"]);
  });
});

describe("The pull requests opened beside the list", () => {
  const A = "https://github.com/acme/app/pull/1";
  const B = "https://github.com/acme/app/pull/2";
  const C = "https://github.com/acme/app/pull/3";

  it("open one at the end of the strip and show it, its tab and commit let go", () => {
    expect(opening({ opened: [A], active: A, tab: "code", commit: "abcdef1" }, B)).toEqual({
      opened: [A, B],
      active: B,
    });
  });

  it("show one opened already without opening it twice", () => {
    expect(opening({ opened: [A, B], active: B }, A)).toEqual({ opened: [A, B], active: A });
  });

  it("keep the twenty last opened", () => {
    const twenty = Array.from(
      { length: 20 },
      (_, n) => `https://github.com/acme/app/pull/${n + 10}`,
    );
    const next = opening({ opened: twenty }, A);
    expect(next.opened).toHaveLength(20);
    expect(next.opened?.[19]).toBe(A);
    expect(next.opened?.[0]).toBe(twenty[1]);
  });

  it("show the one beside a shown one that closes", () => {
    expect(closing({ opened: [A, B, C], active: B }, B)).toEqual({ opened: [A, C], active: C });
    expect(closing({ opened: [A, B, C], active: C }, C)).toEqual({ opened: [A, B], active: B });
  });

  it("keep the shown one when another closes", () => {
    expect(closing({ opened: [A, B], active: A, tab: "code" }, B)).toEqual({
      opened: [A],
      active: A,
    });
  });

  it("put the detail away, maximised or not, once the last closes", () => {
    expect(closing({ opened: [A], active: A, maximised: true, state: "closed" }, A)).toEqual({
      state: "closed",
    });
    expect(closing({ opened: [A, B], active: A, maximised: true }, A)).toEqual({
      opened: [B],
      active: B,
      maximised: true,
    });
  });
});

describe("The page's place", () => {
  it("leaves out each value at its default", () => {
    expect(
      placeOf({
        state: "open",
        involvement: "all",
        sort: "ready",
        query: "",
        labels: [],
        opened: [],
        author: "ada",
      }),
    ).toEqual({ author: "ada" });
  });

  it("keeps each value away from its default", () => {
    const place = { state: "merged", involvement: "authored", sort: "newest", query: "x" } as const;
    expect(placeOf(place)).toEqual(place);
  });
});

describe("The hosts not connected", () => {
  it("are those Code has repositories on and no connection to", () => {
    const hosts = [hostOf("github.com", []), hostOf("bitbucket.org", [])];
    expect(notConnected(hosts, new Set(["github.com"]))).toEqual(["bitbucket.org"]);
    expect(notConnected(hosts, new Set(["github.com", "bitbucket.org"]))).toEqual([]);
  });
});

describe("the fixes after review", () => {
  it("offers every host Code's repositories are on, whichever one the list is narrowed to", () => {
    const remote = (url: string) => ({ source: { _tag: "remote" as const, url } });
    expect(
      hostsOf([
        remote("https://github.com/acme/app"),
        remote("https://bitbucket.org/acme/api"),
        remote("https://github.com/acme/web"),
        { source: { _tag: "created" as const } },
      ]),
    ).toEqual(["bitbucket.org", "github.com"]);
  });

  it("reads a row's lines again once a push has moved its update", () => {
    expect(versionOf(row(7, { updatedAt: at(1) }))).not.toBe(
      versionOf(row(7, { updatedAt: at(2) })),
    );
    expect(versionOf(row(7, { updatedAt: at(1) }))).toBe(versionOf(row(7, { updatedAt: at(1) })));
  });

  it("opens the Code tab on a Timeline commit in one change, which a link without one clears", () => {
    const place = placeOf({
      ...{ opened: ["u"], active: "u", commit: "abc1234" },
      ...codeAt("def5678"),
    });
    expect(place).toEqual({ opened: ["u"], active: "u", tab: "code", commit: "def5678" });
    expect(placeOf({ ...place, ...codeAt(undefined) })).toEqual({
      opened: ["u"],
      active: "u",
      tab: "code",
    });
  });

  it("shows every check when all have finished, and folds finished ones only beside others", () => {
    const passed = { name: "lint", state: "passed" };
    const failed = { name: "test", state: "failed" };
    expect(checksShown([passed, { name: "build", state: "passed" }], false)).toHaveLength(2);
    expect(checksShown([failed, passed], false)).toEqual([failed]);
    expect(checksShown([failed, passed], true)).toEqual([failed, passed]);
  });
});
