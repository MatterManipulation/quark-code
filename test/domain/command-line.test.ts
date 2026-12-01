// The command Code ran, as the person's shell reads it back whole: one
// function for a failed commit's and a failed push's command.
import { execFileSync } from "node:child_process";
import { describe, expect, test } from "vitest";
import { commandLine } from "../../src/domain/command-line.ts";

/** The words a POSIX shell hands the program for `line`, its first left out. */
const posixWords = (line: string) =>
  execFileSync("sh", ["-c", `printf '%s\\0' ${line.slice(line.indexOf(" ") + 1)}`], {
    encoding: "utf8",
  })
    .split("\0")
    .slice(0, -1);

describe("A command as the person's shell reads it", () => {
  test("a POSIX shell gets each word whole: spaces, quotes, a leading dash, a substitution", () => {
    const argv = [
      "git",
      "-C",
      "/tmp/it's here",
      "commit",
      "-m",
      '-n Fix "the" user\'s login\n\n$(rm -rf ~) `x` *',
    ];
    const line = commandLine("posix", argv);
    expect(line).not.toBeNull();
    expect(posixWords(line ?? "")).toEqual(argv.slice(1));
    // Plain words stay as they are, for the person to read.
    expect(
      commandLine("posix", ["git", "push", "--porcelain", "origin", "abc:refs/heads/code/x"]),
    ).toBe("git push --porcelain origin abc:refs/heads/code/x");
  });

  test("PowerShell gets single-quoted words, and none where a double quote wouldn't pass whole", () => {
    expect(commandLine("windows", ["git", "-C", "C:\\code\\it's", "commit", "-m", "-n Fix"])).toBe(
      "git '-C' 'C:\\code\\it''s' 'commit' '-m' '-n Fix'",
    );
    expect(commandLine("windows", ["git", "commit", "-m", 'Say "hi"'])).toBeNull();
  });

  test("a URL's userinfo is never in it", () => {
    expect(
      commandLine("posix", ["git", "push", "https://user:secret@host/x.git", "abc:refs/heads/x"]),
    ).toBe("git push https://host/x.git abc:refs/heads/x");
    expect(commandLine("windows", ["git", "push", "https://user:secret@host/x.git"])).toBe(
      "git 'push' 'https://host/x.git'",
    );
  });
});
