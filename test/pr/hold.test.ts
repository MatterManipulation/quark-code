// What a phone's one line under a pull request's title says: what holds it
// up, the gravest's colour, never that all is well; merged or closed, that.
import { expect, test } from "vitest";
import { holdOf } from "../../ui/pr/logic.ts";

const open = {
  state: "open" as const,
  mergeability: "mergeable" as const,
  behindBy: 0,
  base: "main",
};
const asked = { outcome: null, stale: false, team: false };

test("nothing holds it up: no line, so the page says Details", () => {
  expect(holdOf(open, "passing", [])).toBeNull();
  expect(holdOf(open, null, [{ outcome: "approved", stale: false, team: false }])).toBeNull();
});

test("each thing that holds it up, gravest first in colour", () => {
  expect(holdOf({ ...open, behindBy: 3 }, "passing", [asked, asked])).toEqual({
    words: "Behind main · 2 reviews waiting",
    tone: "warn",
  });
  expect(holdOf(open, "failing", [])).toEqual({ words: "Checks failed", tone: "danger" });
  expect(holdOf({ ...open, mergeability: "conflicting", behindBy: 2 }, null, [])).toEqual({
    words: "Conflicts",
    tone: "danger",
  });
  expect(holdOf({ ...open, state: "draft" }, null, [])).toEqual({ words: "Draft", tone: "quiet" });
  expect(holdOf(open, "pending", [])?.words).toBe("Checks running");
  expect(
    holdOf(open, null, [{ outcome: "changes-requested", stale: false, team: false }])?.words,
  ).toBe("Changes requested");
  // A verdict from before the latest commits holds nothing up.
  expect(
    holdOf(open, null, [{ outcome: "changes-requested", stale: true, team: false }]),
  ).toBeNull();
});

test("merged or closed, that is what it says", () => {
  expect(holdOf({ ...open, state: "merged" }, "failing", [asked])).toEqual({
    words: "Merged",
    tone: "quiet",
  });
  expect(holdOf({ ...open, state: "closed" }, null, [])?.words).toBe("Closed");
});
