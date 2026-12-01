import { execFileSync } from "node:child_process";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { branchName } from "../../../src/domain/worktrees/branch.ts";

describe("branchName", () => {
  it("makes words into a branch under the prefix", () => {
    assert.strictEqual(
      branchName("code", "Fix the login redirect!"),
      "code/fix-the-login-redirect",
    );
    assert.strictEqual(branchName("team/Sam", "Café menü"), "team/sam/cafe-menu");
    assert.strictEqual(branchName("code", "???"), "code/work");
    assert.strictEqual(branchName("code", "a".repeat(80)), `code/${"a".repeat(48)}`);
  });

  it.effect.prop(
    "always gives a name Git takes",
    [Schema.String, Schema.String],
    ([prefix, words]) =>
      Effect.sync(() => {
        const name = branchName(prefix, words);
        execFileSync("git", ["check-ref-format", "--branch", name], { stdio: "ignore" });
      }),
    { arbitrary: { runs: 50 } },
  );
});
