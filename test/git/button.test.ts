import { assert, describe, it } from "@effect/vitest";
import { type PrBrief, ReadHead } from "../../src/domain/prs/model.ts";
import type { PrLive } from "../../src/git/service.ts";
import type { KeptPr } from "../../src/stored/prs.ts";
import { prWordsOf } from "../../ui/git/button.ts";

const kept: KeptPr = {
  ref: { repo: { host: "github.com", owner: "acme", name: "app" }, number: 1 },
  branch: "fix",
  mergedAt: null,
};
const words = (change: Partial<PrBrief>) => {
  const brief: PrBrief = {
    title: "One",
    state: "open",
    head: ReadHead.make("abc1234"),
    base: "main",
    checks: null,
    verdict: null,
    canMerge: false,
    ...change,
  };
  const live: PrLive = { status: null, readAt: null, failure: null, brief };
  const { word, tone } = prWordsOf(kept, live);
  return [word, tone];
};

describe("A pull request's words from a light read", () => {
  it("say what it said, and nothing of what it left out", () => {
    // Checks GitHub says nothing of are neither passed nor none.
    assert.deepStrictEqual(words({}), ["Open", null]);
    assert.deepStrictEqual(words({ checks: "failing", verdict: "approved" }), [
      "Checks failed",
      "danger",
    ]);
    assert.deepStrictEqual(words({ checks: "pending" }), ["Checks running", "ok"]);
    assert.deepStrictEqual(words({ checks: "passing" }), ["Checks passed", "ok"]);
    assert.deepStrictEqual(words({ verdict: "approved" }), ["Open", null]);
    assert.deepStrictEqual(words({ verdict: "approved", canMerge: true }), [
      "Ready to merge",
      "ok",
    ]);
    assert.deepStrictEqual(words({ state: "merged" }), ["Merged", "ok"]);
  });
});
