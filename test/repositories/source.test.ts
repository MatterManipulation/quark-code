import { homedir } from "node:os";
import { join, relative } from "node:path";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { repositoriesService } from "../../src/repositories/service.ts";
import { parseSource } from "../../src/repositories/source.ts";
import { isAddress } from "../../src/repositories/title.ts";
import { startCode } from "../harness.ts";
import { originRepo } from "../threads-testing.ts";

it.effect("expands only a home shorthand, including a folder path with spaces", () =>
  Effect.gen(function* () {
    assert.strictEqual(yield* parseSource("~"), homedir());
    assert.strictEqual(yield* parseSource("~/a b/repo"), join(homedir(), "a b/repo"));
    assert.isTrue(isAddress("~"));
    if (process.platform === "win32")
      assert.strictEqual(yield* parseSource("~\\a b\\repo"), join(homedir(), "a b/repo"));
    assert.strictEqual((yield* Effect.flip(parseSource("~user/x")))._tag, "SOURCE_INVALID");
    assert.strictEqual((yield* Effect.flip(parseSource("$HOME/x")))._tag, "SOURCE_INVALID");
    const address = "git@host.invalid:owner/~repo.git";
    assert.strictEqual(yield* parseSource(address), address);
  }),
);

it.effect(
  "the window and bulk tool keep the expanded absolute source and review that exact path",
  () =>
    Effect.gen(function* () {
      // The repository is under the test's own temporary folder. Computing a home
      // relative spelling touches nothing in the person's home.
      const source = yield* originRepo();
      const shorthand = `~/${relative(homedir(), source)}`;
      const { quark } = yield* startCode({}, { answer: () => "confirmed" });
      yield* quark.permit("repositories", true);
      const added = yield* quark.agent.call(repositoriesService.add, { sources: [shorthand] });
      assert.strictEqual(added[0]?._tag, "added");
      const row = (yield* quark.read(repositoriesService.repositories))[0];
      assert.deepStrictEqual(row?.source, { _tag: "remote", url: source });
      assert.strictEqual(quark.asked[0]?.input.rows?.[0]?.value, source);
      const { quark: window } = yield* startCode();
      const cloned = yield* window.call(repositoriesService.clone, { source: shorthand });
      assert.deepStrictEqual(cloned.source, { _tag: "remote", url: source });
    }),
);

it.effect(
  "an unknown source explains both Git addresses and repository folders to people and agents",
  () =>
    Effect.gen(function* () {
      const { quark } = yield* startCode();
      const failure = yield* Effect.flip(
        quark.call(repositoriesService.clone, { source: "relative/folder" }),
      );
      assert.strictEqual(failure._tag, "SOURCE_INVALID");
      assert.include(failure.message, "Git address");
      assert.include(failure.message, "folder");
      assert.include(failure.guidance ?? "", "full path");
      assert.strictEqual(failure.agentGuidance, failure.guidance);
    }),
);
