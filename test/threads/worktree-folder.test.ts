// A worktree's folder is named after its repository, as a folder name on
// every system, and never the same as another in its thread.
import { describe, expect, test } from "vitest";
import { FOLDER_MAX, worktreeFolder } from "../../src/threads/worktree-folder.ts";

const free = () => false;

describe("A worktree's folder", () => {
  test("is its repository's title", () => {
    expect(worktreeFolder("bakery", free)).toBe("bakery");
    expect(worktreeFolder("Notes_app.v2", free)).toBe("Notes_app.v2");
  });

  test("has a dash for each character a folder name doesn't take everywhere", () => {
    expect(worktreeFolder("my app: the/new*one?", free)).toBe("my-app--the-new-one-");
    expect(worktreeFolder("café", free)).toBe("caf-");
  });

  test("starts with no dot or dash, and ends with no dot", () => {
    expect(worktreeFolder(".config", free)).toBe("config");
    expect(worktreeFolder("--force", free)).toBe("force");
    expect(worktreeFolder("-.-x", free)).toBe("x");
    expect(worktreeFolder("site.", free)).toBe("site");
  });

  test("is `repository` where nothing of the title is left", () => {
    expect(worktreeFolder("", free)).toBe("repository");
    expect(worktreeFolder("...", free)).toBe("repository");
  });

  test("is never a name Windows keeps for a device, with or without a dot after it", () => {
    for (const [title, folder] of [
      ["con", "con-repo"],
      ["NUL", "NUL-repo"],
      ["aux.js", "aux-repo.js"],
      ["com1", "com1-repo"],
      ["LPT9", "LPT9-repo"],
      ["prn", "prn-repo"],
    ] as const)
      expect(worktreeFolder(title, free)).toBe(folder);
    // Only the whole name before a dot is a device's.
    expect(worktreeFolder("console", free)).toBe("console");
    expect(worktreeFolder("com10", free)).toBe("com10");
  });

  test(`is cut to ${FOLDER_MAX} characters`, () => {
    const folder = worktreeFolder("a".repeat(50), free);
    expect(folder).toBe("a".repeat(FOLDER_MAX));
  });

  test("takes -2, -3 where the thread has the name already or something is at its path", () => {
    const taken = new Set(["bakery", "bakery-2"]);
    expect(worktreeFolder("bakery", (name) => taken.has(name))).toBe("bakery-3");
    // Numbered, it still fits.
    const long = "b".repeat(FOLDER_MAX);
    expect(worktreeFolder(long, (name) => name === long)).toBe(`${"b".repeat(FOLDER_MAX - 2)}-2`);
  });
});
