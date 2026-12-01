// The commit Git's answer names, read from free-form output: Git's summary
// line, "[<branch> <abbreviated id>] <subject>", printed after the hooks ran.
import { describe, expect, test } from "vitest";
import { commitNamed } from "../../../src/domain/commit/commit.ts";

describe("The commit Git's answer names", () => {
  test("a branch whose name holds ]", () => {
    expect(commitNamed("[fix]x 1a2b3c4] Fix it\n 1 file changed, 1 insertion(+)\n")).toBe(
      "1a2b3c4",
    );
  });

  test("Git's own line, after a look-alike printed before it", () => {
    expect(commitNamed("[main deadbee] not Git's\n[code/a 1a2b3c4] Fix it\n")).toBe("1a2b3c4");
  });

  test("a subject that itself looks like a summary", () => {
    expect(commitNamed("[code/a 1a2b3c4] [main deadbee] fake\n")).toBe("1a2b3c4");
  });

  test("a commit on a new branch, its first, and on a detached HEAD", () => {
    expect(commitNamed("[code/new 1a2b3c4] Start\n")).toBe("1a2b3c4");
    expect(commitNamed("[code/new (root-commit) 1a2b3c4] First\n")).toBe("1a2b3c4");
    expect(commitNamed("[detached HEAD 1a2b3c4] Loose\n")).toBe("1a2b3c4");
  });

  test("none when Git ended at its deadline, or said nothing like it", () => {
    expect(commitNamed(null)).toBeNull();
    expect(commitNamed("")).toBeNull();
    expect(commitNamed("nothing to commit\n")).toBeNull();
  });
});
