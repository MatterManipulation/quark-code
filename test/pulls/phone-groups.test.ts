// On a phone, which group a pull request falls in, and the one state its row
// says in words: the most pressing, or none where all is well.
import { expect, test } from "vitest";
import type { ListEntry } from "../../src/domain/prs/list.ts";
import { phoneGroupsOf, pressingOf } from "../../ui/pulls/logic.ts";

const entry = (number: number, over: Partial<ListEntry> = {}): ListEntry => ({
  ref: { repo: { host: "github.com", owner: "acme", name: "app" }, number },
  title: `#${number}`,
  author: { id: "1", name: "me" },
  headBranch: `code/${number}`,
  baseBranch: "main",
  state: "open",
  draft: false,
  mergeability: "mergeable",
  labels: [],
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  ...over,
});

const numbers = (entries: readonly ListEntry[]) => entries.map((each) => each.ref.number);

test("your own held up and the reviews asked of you wait for you; the rest of yours, then reviews that no longer wait", () => {
  const groups = phoneGroupsOf({
    authored: [
      entry(1),
      entry(2, { checks: "failing" }),
      entry(3, { mergeability: "conflicting" }),
      entry(4, { reviewDecision: "changes-requested" }),
      entry(5, { draft: true }),
      entry(6, { state: "merged", checks: "failing" }),
    ],
    reviewRequested: [entry(7), entry(8, { state: "closed" })],
  });
  expect(numbers(groups.waiting)).toEqual([2, 3, 4, 7]);
  expect(numbers(groups.yours)).toEqual([1, 5, 6]);
  expect(numbers(groups.asked)).toEqual([8]);
});

test("a row says one state, the most pressing, and nothing when all is well", () => {
  const words = (over: Partial<ListEntry>, asked = false) =>
    pressingOf(entry(1, over), asked)?.words ?? null;
  expect(words({})).toBeNull();
  expect(words({ reviewDecision: "review-required", checks: "passing" })).toBeNull();
  expect(words({ checks: "failing", mergeability: "conflicting" })).toBe("Checks failed");
  expect(words({ mergeability: "conflicting", reviewDecision: "changes-requested" })).toBe(
    "Conflicts",
  );
  expect(words({ reviewDecision: "changes-requested", draft: true })).toBe("Changes requested");
  expect(words({ draft: true, reviewDecision: "approved" })).toBe("Draft");
  expect(words({ reviewDecision: "approved", checks: "passing" })).toBe("Ready to merge");
  expect(words({ reviewDecision: "approved", checks: "pending" })).toBeNull();
  expect(words({ checks: "failing" }, true)).toBe("Review");
  expect(words({ state: "merged" }, true)).toBe("Merged");
  expect(words({ state: "closed", checks: "failing" })).toBe("Closed");
});
