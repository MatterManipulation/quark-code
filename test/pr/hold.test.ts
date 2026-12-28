// What a phone's one line under a pull request's title says: what holds it
// up, coloured only where it is wrong, never that all is well; with
// auto-merge on, that first; merged or closed, that.
import { expect, test } from "vitest";
import { holdOf } from "../../ui/pr/logic.ts";

const open = {
  state: "open" as const,
  mergeability: "mergeable" as const,
  behindBy: 0,
  base: "main",
  autoMerge: { _tag: "off" as const },
};
const asked = { outcome: null, stale: false, team: false };
const said = (...args: Parameters<typeof holdOf>) =>
  holdOf(...args)?.map((part) => `${part.words}:${part.tone}`) ?? null;

test("nothing holds it up: no line, so the page says Details", () => {
  expect(holdOf(open, "passing", [])).toBeNull();
  expect(holdOf(open, null, [{ outcome: "approved", stale: false, team: false }])).toBeNull();
});

test("each thing that holds it up; only what is wrong has a colour", () => {
  expect(said({ ...open, behindBy: 3 }, "passing", [asked, asked])).toEqual([
    "Behind main:warn",
    "2 reviews waiting:quiet",
  ]);
  expect(said(open, "failing", [asked])).toEqual([
    "Checks failed:danger",
    "1 review waiting:quiet",
  ]);
  expect(said({ ...open, mergeability: "conflicting", behindBy: 2 }, null, [])).toEqual([
    "Conflicts:danger",
  ]);
  expect(said({ ...open, state: "draft" }, null, [])).toEqual(["Draft:quiet"]);
  expect(said(open, "pending", [])).toEqual(["Checks running:quiet"]);
  expect(said(open, null, [{ outcome: "changes-requested", stale: false, team: false }])).toEqual([
    "Changes requested:warn",
  ]);
  // A verdict from before the latest commits holds nothing up.
  expect(
    holdOf(open, null, [{ outcome: "changes-requested", stale: true, team: false }]),
  ).toBeNull();
});

test("with auto-merge on it says so first, quietly, then what it waits for", () => {
  const armed = { ...open, autoMerge: { _tag: "on" as const, method: "squash" as const } };
  expect(said(armed, "pending", [asked])).toEqual([
    "Auto-merge enabled:quiet",
    "Checks running:quiet",
    "1 review waiting:quiet",
  ]);
});

test("merged or closed, that is what it says", () => {
  expect(said({ ...open, state: "merged" }, "failing", [asked])).toEqual(["Merged:quiet"]);
  expect(said({ ...open, state: "closed" }, null, [])).toEqual(["Closed:quiet"]);
});
