// Paths on a card: each quoted, so a name holding a line break or ", and 3
// more" can't pass for the card's own words; past a few, how many more.
import { describe, expect, test } from "vitest";
import { pathsNamed } from "../src/paths-named.ts";

describe("Paths on a card", () => {
  test("are each quoted, a line break shown as one", () => {
    expect(pathsNamed([".env", "notes/a\nb.md"])).toBe('".env", "notes/a\\nb.md"');
  });

  test("keep a name's own words inside its quotes", () => {
    expect(pathsNamed(["x, and 3 more"])).toBe('"x, and 3 more"');
  });

  test("name the first eight, then say how many more", () => {
    const many = Array.from({ length: 11 }, (_, n) => `f${n}`);
    expect(pathsNamed(many)).toBe('"f0", "f1", "f2", "f3", "f4", "f5", "f6", "f7", and 3 more');
  });
});
