// Path arguments in batches: few Git processes, each within Windows' command line.
import { describe, expect, test } from "vitest";
import { pathBatches } from "../../../src/domain/git/paths.ts";

/** Windows' command line, less room for Git's own path and its options. */
const ROOM = 32_767 - 2_000;

describe("Path batches", () => {
  test("300 ordinary files take three commands, every path once and in order", () => {
    const files = Array.from({ length: 300 }, (_, n) => `src/area/part/module-${n}.ts`);
    const batches = pathBatches(files);
    expect(batches.length).toBeLessThanOrEqual(3);
    expect(batches.flat()).toEqual(files);
  });

  test("a batch fits Windows with every character escaped and the longest cache-info", () => {
    const cacheInfo = `--cacheinfo "100644,${"f".repeat(64)}," `.length;
    for (const length of [1, 20, 180, 1000]) {
      const batches = pathBatches(Array.from({ length: 1000 }, () => '"'.repeat(length)));
      const longest = Math.max(...batches.map((some) => some.length * (cacheInfo + length * 2)));
      expect(longest).toBeLessThanOrEqual(ROOM);
    }
  });
});
