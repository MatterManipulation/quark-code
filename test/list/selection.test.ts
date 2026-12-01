// Picking threads to act on together, worked out without a window: each
// press's move, as T3 Code's selection makes it.
import { describe, expect, test } from "vitest";
import type { ThreadId } from "../../src/stored/ids.ts";
import {
  NOTHING_PICKED,
  pickedIn,
  pressed,
  pressOf,
  type Selection,
} from "../../ui/list/selection.ts";

const [a, b, c, d, e] = ["ta", "tb", "tc", "td", "te"] as ThreadId[] as [
  ThreadId,
  ThreadId,
  ThreadId,
  ThreadId,
  ThreadId,
];
const order = [a, b, c, d, e];
const ids = (selection: Selection) => [...selection.picked].toSorted();

describe("A press on a row", () => {
  test("is read from the keys held: Cmd or Ctrl picks, Shift ranges, none opens", () => {
    const keys = { metaKey: false, ctrlKey: false, shiftKey: false };
    expect(pressOf(keys)).toBe("alone");
    expect(pressOf({ ...keys, metaKey: true })).toBe("toggle");
    expect(pressOf({ ...keys, ctrlKey: true, shiftKey: true })).toBe("toggle");
    expect(pressOf({ ...keys, shiftKey: true })).toBe("range");
  });

  test("with Cmd or Ctrl adds a row or lets it go; letting go keeps where a range starts", () => {
    const one = pressed(NOTHING_PICKED, b, "toggle", order, undefined);
    const two = pressed(one, d, "toggle", order, undefined);
    expect([ids(two), two.anchor]).toEqual([[b, d], d]);
    const back = pressed(two, b, "toggle", order, undefined);
    expect([ids(back), back.anchor]).toEqual([[d], d]);
  });

  test("with Shift picks every row between it and the last picked, keeping what was picked", () => {
    const start = pressed(
      pressed(NOTHING_PICKED, e, "toggle", order, undefined),
      b,
      "toggle",
      order,
      undefined,
    );
    const range = pressed(start, d, "range", order, undefined);
    expect([ids(range), range.anchor]).toEqual([[b, c, d, e], b]);
    // Upward too, from the same start.
    expect(ids(pressed(start, a, "range", order, undefined))).toEqual([a, b, e]);
  });

  test("with Shift and nothing pressed yet starts at the open thread, or picks the row alone", () => {
    expect(ids(pressed(NOTHING_PICKED, d, "range", order, b))).toEqual([b, c, d]);
    expect(ids(pressed(NOTHING_PICKED, d, "range", order, undefined))).toEqual([d]);
    // A start no longer drawn (folded away): the row alone, and the range starts there.
    const gone = { picked: new Set<ThreadId>(), anchor: "tz" as ThreadId };
    expect(pressed(gone, c, "range", order, undefined)).toEqual({
      picked: new Set([c]),
      anchor: c,
    });
  });

  test("alone lets every row go and starts the next range there", () => {
    const some = pressed(
      pressed(NOTHING_PICKED, a, "toggle", order, undefined),
      b,
      "toggle",
      order,
      undefined,
    );
    expect(pressed(some, d, "alone", order, undefined)).toEqual({ picked: new Set(), anchor: d });
  });
});

test("only the picked rows still drawn are acted on, in the list's order", () => {
  const selection = { picked: new Set([d, a, "tz" as ThreadId]), anchor: a };
  expect(
    pickedIn(
      selection,
      order.map((id) => ({ id })),
    ).map((row) => row.id),
  ).toEqual([a, d]);
});
