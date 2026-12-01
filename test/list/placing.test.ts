// Where Move up, Move down and a drop put a thread, and where it was, to put
// it back: each one call that says a section and a position among every
// computer's threads, between the rows it lands between.
import { describe, expect, test } from "vitest";
import type { Thread } from "../../src/stored/threads.ts";
import { between, dropAt, spotOf, stepsOf } from "../../ui/list/placing.ts";

const thread = (
  id: string,
  order: number,
  place: Thread["place"] = { _tag: "active" },
): Thread => ({
  id: `t${id.padEnd(11, "0")}` as Thread["id"],
  agentKey: id,
  title: id,
  place,
  order,
  activeAt: 0,
  repositories: [],
  held: null,
});

describe("Placing a thread in the list", () => {
  // As two computers' rows interleave: a and c on one, b on the other.
  const [a, b, c] = [thread("a", -30), thread("b", -20), thread("c", 4)];
  const section = [a, b, c];

  test("a position is halfway between two rows, one past an end, or the thread's own alone", () => {
    expect(between(a, b, c)).toBe(-25);
    expect(between(c, undefined, a)).toBe(5);
    expect(between(undefined, a, c)).toBe(-31);
    expect(between(undefined, undefined, c)).toBe(4);
  });

  test("Move up goes between the two rows above; Move down between the two below", () => {
    expect(stepsOf(section, 0, "active")).toEqual({
      up: null,
      down: { to: "active", position: -8 },
    });
    expect(stepsOf(section, 1, "active")).toEqual({
      up: { to: "active", position: -31 },
      down: { to: "active", position: 5 },
    });
    expect(stepsOf(section, 2, "pinned")).toEqual({
      up: { to: "pinned", position: -25 },
      down: null,
    });
  });

  test("a drop goes between the rows it lands between, whichever computers they are on", () => {
    const moved = thread("m", 100);
    expect(dropAt(section, 1, moved, "active")).toEqual({ to: "active", position: -25 });
    expect(dropAt(section, 0, moved, "pinned")).toEqual({ to: "pinned", position: -31 });
    expect(dropAt(section, 3, moved, "active")).toEqual({ to: "active", position: 5 });
    expect(dropAt([], 0, moved, "pinned")).toEqual({ to: "pinned", position: 100 });
    expect(dropAt(section, 1, moved, "settled")).toEqual({ to: "settled", position: null });
  });

  test("where a thread was is its section and its position, or its snooze", () => {
    expect(spotOf(thread("p", 7, { _tag: "pinned" }))).toEqual({ to: "pinned", position: 7 });
    expect(spotOf(a)).toEqual({ to: "active", position: -30 });
    expect(spotOf(thread("s", 1, { _tag: "snoozed", until: 42, at: 1 }))).toEqual({ snoozed: 42 });
    expect(spotOf(thread("x", 1, { _tag: "settled", at: 1, reason: "byHand" }))).toEqual({
      to: "settled",
      position: null,
    });
  });
});
