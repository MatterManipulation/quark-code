import { assert, describe, it } from "@effect/vitest";
import type { Point } from "../../../src/domain/checkpoints/checkpoints.ts";
import {
  isViewed,
  pointComparisons,
  sinceReview,
  viewedKey,
} from "../../../src/domain/diffs/review.ts";
import type { DiffFile } from "../../../src/domain/diffs/shapes.ts";
import { PORTS, Worktree } from "../../../src/domain/thread.ts";

const worktree = (repository: string) =>
  new Worktree({
    repositoryId: repository,
    repository,
    clone: `/c/${repository}`,
    path: `/t/${repository}`,
    branch: `code/${repository}`,
    base: `${repository === "app" ? "a" : "b"}`.repeat(40),
    start: null,
    port: PORTS.from,
  });
const app = worktree("app");
const api = worktree("api");

const point = (n: number, kind: Point["kind"], ...repos: string[]): Point => ({
  n,
  at: n * 1000,
  kind,
  parts: repos.map((repository) => ({ repository, commit: `${repository}${n}`, tree: `t${n}` })),
});

const timeline = [
  point(1, { kind: "edits" }, "app"),
  point(2, { kind: "turn", agent: "u1" }, "app"),
  point(3, { kind: "edits" }, "app", "api"),
  point(4, { kind: "turn", agent: "u2" }, "app", "api"),
];

describe("pointComparisons", () => {
  it("compares a turn with the point before it, the person's edits left out", () => {
    assert.deepStrictEqual(pointComparisons(timeline, 4, [app, api]), [
      { repository: "app", from: "app3", to: "app4", points: true },
      { repository: "api", from: "api3", to: "api4", points: true },
    ]);
  });

  it("compares a repository's first point with its branch's start", () => {
    assert.deepStrictEqual(pointComparisons(timeline, 3, [api]), [
      { repository: "api", from: api.base, to: "api3" },
    ]);
    assert.deepStrictEqual(pointComparisons(timeline, 9, [app]), []);
  });
});

describe("sinceReview", () => {
  it("compares the reviewed point with the latest, none when nothing came after", () => {
    assert.deepStrictEqual(sinceReview(timeline, 2, [app, api]), [
      { repository: "app", from: "app2", to: "app4" },
      { repository: "api", from: api.base, to: "api4" },
    ]);
    assert.deepStrictEqual(sinceReview(timeline, 4, [app, api]), []);
  });

  it("compares each repository with its own latest point, one away for a while too", () => {
    // api's worktree was removed after point 2 and is back: point 3 holds only app.
    const away = [
      point(1, { kind: "turn", agent: "u1" }, "app", "api"),
      point(2, { kind: "turn", agent: "u1" }, "app", "api"),
      point(3, { kind: "turn", agent: "u1" }, "app"),
    ];
    assert.deepStrictEqual(sinceReview(away, 1, [app, api]), [
      { repository: "app", from: "app1", to: "app3" },
      { repository: "api", from: "api1", to: "api2" },
    ]);
    // Its latest point reviewed already: nothing new there.
    assert.deepStrictEqual(sinceReview(away, 2, [app, api]), [
      { repository: "app", from: "app2", to: "app3" },
    ]);
  });
});

describe("Viewed marks", () => {
  const file = (path: string, pair: string): DiffFile => ({
    path,
    from: null,
    status: "modified",
    kind: "text",
    additions: 1,
    deletions: 0,
    pair,
    test: path.includes("test"),
  });
  it("hold for exactly the pair of sides marked", () => {
    const marks = new Set([viewedKey("app", file("a.ts", "x>y"))]);
    assert.isTrue(isViewed(marks, "app", file("a.ts", "x>y")));
    assert.isFalse(isViewed(marks, "app", file("a.ts", "x>z")));
    assert.isFalse(isViewed(marks, "api", file("a.ts", "x>y")));
  });
});
