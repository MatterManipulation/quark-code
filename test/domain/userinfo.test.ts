// What Code shows of a URL: never its userinfo, wherever the URL sits in the text.
import { describe, expect, test } from "vitest";
import { withoutUserinfo } from "../../src/domain/userinfo.ts";

describe("A URL as Code shows it", () => {
  test("loses its user name, password or token, in a setting's name, a value or a command", () => {
    expect(withoutUserinfo("url.https://user:secret@host/.insteadof")).toBe(
      "url.https://host/.insteadof",
    );
    expect(withoutUserinfo('remote.x.url="https://token@host/o/r.git"')).toBe(
      'remote.x.url="https://host/o/r.git"',
    );
    expect(withoutUserinfo("git -C /w push ssh://git:pw@host:22/r HEAD")).toBe(
      "git -C /w push ssh://host:22/r HEAD",
    );
    // A password may hold an `@`; two URLs in one text both lose theirs.
    expect(withoutUserinfo("https://u:p@ss@host/a and HTTP://v@other")).toBe(
      "https://host/a and HTTP://other",
    );
  });

  test("leaves what holds no userinfo as it is", () => {
    for (const plain of [
      "https://host/x@y",
      "git@github.com:owner/name.git",
      // An SSH address's user name is who to sign in as: the address as the person added it.
      "ssh://git@github.com/owner/name.git",
      "/home/someone/repo",
      "user.email",
    ])
      expect(withoutUserinfo(plain)).toBe(plain);
  });
});
