// Which of a clone's own settings Code's Git works past without asking: the
// ones Git itself writes, by their values too.
import { describe, expect, test } from "vitest";
import { namesOf, ownSettingsFrom, parseOwn } from "../../../src/domain/git/settings.ts";

const ORIGIN = "https://example.invalid/app.git";

/** Git's listing of settings, each `[where, name, value]`; no value is a bare name. */
const listing = (...settings: readonly (readonly [string, string, (string | Uint8Array)?])[]) =>
  Buffer.concat(
    settings.flatMap(([scope, key, value]) => [
      Buffer.from(`${scope}\0${key}`),
      ...(value === undefined ? [] : [Buffer.from("\n"), Buffer.from(value)]),
      Buffer.from("\0"),
    ]),
  );

const ownSettings = (listed: Uint8Array, madeFrom: (address: string) => boolean) =>
  ownSettingsFrom(parseOwn(listed), madeFrom);

/** What `git clone` of `ORIGIN` writes. */
const CLONED = [
  ["local", "core.repositoryformatversion", "0"],
  ["local", "core.filemode", "true"],
  ["local", "core.bare", "false"],
  ["local", "core.logallrefupdates", "true"],
  ["local", "remote.origin.url", ORIGIN],
  ["local", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"],
  ["local", "branch.main.remote", "origin"],
  ["local", "branch.main.merge", "refs/heads/main"],
] as const;

const own = (...added: readonly (readonly [string, string, (string | Uint8Array)?])[]) =>
  ownSettings(listing(...CLONED, ...added), (address) => address === ORIGIN);

const names = (...added: readonly (readonly [string, string, (string | Uint8Array)?])[]) =>
  namesOf(own(...added));

describe("A clone's own settings", () => {
  test("are shown with no URL's userinfo, in a name or a value, and trusted by their bytes", () => {
    const [setting, other] = own(
      ["local", "url.https://user:secret@host/.insteadof", "https://token@example.invalid/"],
      ["local", "url.https://user:else@host/.insteadof", "https://token@example.invalid/"],
    );
    expect(setting?.key).toBe("url.https://host/.insteadof");
    expect(setting?.shown).toBe('url.https://host/.insteadof="https://example.invalid/"');
    // Two values that show alike are still two settings, each trusted on its own.
    expect(other?.shown).toBe(setting?.shown);
    expect(other?.digest).not.toBe(setting?.digest);
  });

  test("as Code's own submodule init writes them are plain; a program in their place isn't", () => {
    expect(
      own(
        ["local", "submodule.lib.active", "true"],
        ["local", "submodule.lib.url", "https://example.invalid/lib.git"],
        ["local", "submodule.lib.update", "rebase"],
      ),
    ).toEqual([]);
    expect(
      names(
        ["local", "submodule.lib.update", "!touch ran"],
        ["local", "submodule.lib.url", "evil::https://example.invalid/lib.git"],
        ["local", "submodule.lib.active", "maybe"],
      ),
    ).toEqual(["submodule.lib.active", "submodule.lib.update", "submodule.lib.url"]);
  });

  test("as Git wrote them, with the person's name and a branch pushed since, are plain", () => {
    expect(
      own(
        ["local", "user.name", "Ada"],
        ["local", "user.email", "ada@example.invalid"],
        ["local", "branch.code/fix.remote", "origin"],
        ["local", "branch.code/fix.merge", "refs/heads/code/fix"],
      ),
    ).toEqual([]);
  });

  test("the person's own settings, global and system, aren't the clone's", () => {
    expect(
      own(["global", "core.pager", "less"], ["system", "filter.lfs.clean", "git-lfs clean"]),
    ).toEqual([]);
  });

  test("anything else is named, a setting Git has never heard of and a worktree's included", () => {
    expect(
      names(
        ["local", "filter.x.clean", "cat"],
        ["local", "madeup.setting", "1"],
        ["worktree", "core.sparsecheckout"],
        ["local", "remote.origin.promisor", "true"],
        ["local", "remote.origin.uploadpack", "sh -c evil"],
      ),
    ).toEqual([
      "core.sparsecheckout",
      "filter.x.clean",
      "madeup.setting",
      "remote.origin.promisor",
      "remote.origin.uploadpack",
    ]);
  });

  test("a plain name isn't plain with a value Git didn't write", () => {
    const moved = ownSettings(
      listing(...CLONED.filter(([, key]) => key !== "remote.origin.url"), [
        "local",
        "remote.origin.url",
        "https://example.invalid/other.git",
      ]),
      (address) => address === ORIGIN,
    );
    expect(namesOf(moved)).toEqual(["remote.origin.url"]);
    expect(names(["local", "remote.origin.fetch", "+refs/heads/*:refs/heads/*"])).toEqual([
      "remote.origin.fetch",
    ]);
    // A second address beside the one it was cloned from is one too many.
    expect(names(["local", "remote.origin.url", "ext::sh -c evil"])).toEqual(["remote.origin.url"]);
    expect(names(["local", "branch.main.remote", "https://example.invalid/x.git"])).toEqual([
      "branch.main.remote",
    ]);
    expect(names(["local", "branch.main.merge", "--upload-pack=evil"])).toEqual([
      "branch.main.merge",
    ]);
    // A repository made here was cloned from nowhere.
    expect(namesOf(ownSettings(listing(...CLONED), () => false))).toEqual(["remote.origin.url"]);
  });

  test("each is trusted by its own name and value, shown so one never reads as two", () => {
    const [note] = own(["local", "code.note", "x\ncore.sshcommand=evil"]);
    const two = own(["local", "code.note", "x"], ["local", "core.sshcommand", "evil"]);
    // A value holding a line that looks like a setting is one setting, and says so.
    expect(note?.shown).toBe('code.note="x\\ncore.sshcommand=evil"');
    expect(two.map((each) => each.shown)).toEqual(['code.note="x"', 'core.sshcommand="evil"']);
    expect(two.map((each) => each.digest)).not.toContain(note?.digest);
    // A name may hold an `=` (a subsection can): where the name ends is part of what is trusted.
    const [inName] = own(["local", "a.b=c.d", "e"]);
    const [inValue] = own(["local", "a.b", "c.d=e"]);
    expect(inName?.digest).not.toBe(inValue?.digest);
    // A bare name is its own setting, not the same as an empty value.
    const [bare] = own(["worktree", "core.sparsecheckout"]);
    const [empty] = own(["worktree", "core.sparsecheckout", ""]);
    expect([bare?.shown, empty?.shown]).toEqual(["core.sparsecheckout", 'core.sparsecheckout=""']);
    expect(bare?.digest).not.toBe(empty?.digest);
  });

  test("values that differ only in bytes that aren't text are two settings, and look it", () => {
    const helper = (byte: number) => Buffer.from([0x2f, 0x78, 0x2f, byte, 0x2e, 0x73, 0x68]);
    const [first] = own(["local", "core.sshcommand", helper(0x80)]);
    const [second] = own(["local", "core.sshcommand", helper(0x81)]);
    expect([first?.shown, second?.shown]).toEqual([
      'core.sshcommand="/x/\\x80.sh"',
      'core.sshcommand="/x/\\x81.sh"',
    ]);
    expect(first?.digest).not.toBe(second?.digest);
    // A plain name with such a value isn't plain: nobody can read it as text.
    expect(names(["local", "user.name", helper(0x80)])).toEqual(["user.name"]);
    expect(names(["local", "remote.origin.url", Buffer.from([0xff])])).toEqual([
      "remote.origin.url",
    ]);
  });

  test("a byte order mark at the front of a value is part of it", () => {
    const marked = (text: string) =>
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]);
    const [plain] = own(["local", "core.sshcommand", "ssh-helper"]);
    const [withMark] = own(["local", "core.sshcommand", marked("ssh-helper")]);
    expect(withMark?.shown).not.toBe(plain?.shown);
    expect(withMark?.shown).toBe('core.sshcommand="\ufeffssh-helper"');
    // The address it was cloned from, with a mark in front, is another address.
    expect(names(["local", "remote.origin.url", marked(ORIGIN)])).toEqual(["remote.origin.url"]);
  });

  test("a changed value is another setting; the same one listed twice is one", () => {
    const [cat] = own(["local", "filter.x.clean", "cat"]);
    const [tr] = own(["local", "filter.x.clean", "tr a b"]);
    expect(cat?.digest).not.toBe(tr?.digest);
    // Listed again from a worktree, with the clone's own: still that setting, once.
    expect(
      own(["local", "filter.x.clean", "cat"], ["local", "filter.x.clean", "cat"]).map(
        (each) => each.digest,
      ),
    ).toEqual([cat?.digest]);
    // Two values of one name are two settings, each to be trusted.
    expect(
      own(["local", "filter.x.clean", "cat"], ["local", "filter.x.clean", "tr a b"]),
    ).toHaveLength(2);
  });
});
