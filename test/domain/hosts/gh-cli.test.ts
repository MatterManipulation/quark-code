// What Code reads of the GitHub CLI's own words, on gh 2.88.1's real output
// (fixtures/gh, README there): its version, its one-time code, and why its
// sign-in ended.
import { readFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import * as Option from "effect/Option";
import { deviceCode, ghVersion, signInEnd } from "../../../src/domain/hosts/gh-cli.ts";

const printed = (name: string) =>
  readFileSync(new URL(`../fixtures/gh/${name}`, import.meta.url), "utf8");

describe("gh's words", () => {
  it("its version, from its first line", () => {
    assert.deepStrictEqual(ghVersion(printed("version.txt")), Option.some([2, 88, 1]));
    assert.deepStrictEqual(ghVersion(printed("version-2.16.1.txt")), Option.some([2, 16, 1]));
    assert.isTrue(Option.isNone(ghVersion("gh version DEV\n")));
  });

  it("its one-time code, plain or coloured, and no code before it prints one", () => {
    assert.deepStrictEqual(deviceCode(printed("login-waiting.txt")), Option.some("WXYZ-2468"));
    assert.deepStrictEqual(deviceCode(printed("login-coloured.txt")), Option.some("JKLM-1357"));
    // Cut mid-code, as a read can end: no code yet.
    assert.isTrue(Option.isNone(deviceCode("\n! First copy your one-time code: 3BAA-6")));
    assert.isTrue(Option.isNone(deviceCode(printed("login-offline.txt"))));
  });

  it("why its sign-in ended", () => {
    const after = (ending: string) => printed("login-waiting.txt") + printed(ending);
    assert.strictEqual(signInEnd(after("login-declined.txt")), "declined");
    assert.strictEqual(signInEnd(after("login-expired.txt")), "expired");
    assert.strictEqual(signInEnd(printed("login-offline.txt")), "failed");
  });
});
