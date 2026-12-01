// One of the thread's branch commits in the review panel: the list is the
// branch's own work, and a commit it doesn't hold is refused.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { reviewService } from "../../src/review/service.ts";
import { commit, folderOf, git, startedThread, withRepository } from "../threads-testing.ts";

describe("One commit", () => {
  it.effect("lists the branch's own commits and shows one, never another of the clone", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id);
      const folder = folderOf(quark, id, membership);
      const base = git(folder, "rev-parse", "HEAD");
      yield* commit(folder, { "first.txt": "1\n" }, "Add the first file");
      yield* commit(folder, { "second.txt": "2\n" }, "Add the second file");

      const [listed] = yield* quark.call(reviewService.commits, { threadId: id });
      if (listed?.listed._tag !== "listed") throw new Error("not listed");
      assert.deepStrictEqual(
        listed.listed.commits.map((each) => each.subject),
        ["Add the second file", "Add the first file"],
      );
      const older = listed.listed.commits[1]?.sha ?? "";
      const section = yield* quark.call(reviewService.commit, {
        threadId: id,
        membershipId: membership.id,
        sha: older,
      });
      if (section.shown._tag !== "compared") throw new Error(`it is ${section.shown._tag}`);
      const { files } = yield* quark.call(reviewService.files, {
        threadId: id,
        comparison: section.shown.comparison,
        whitespace: "hidden",
      });
      assert.deepStrictEqual(
        files.map((file) => file.path),
        ["first.txt"],
      );
      // The default branch's commit is the clone's, not the thread's.
      const refused = yield* Effect.flip(
        quark.call(reviewService.commit, { threadId: id, membershipId: membership.id, sha: base }),
      );
      assert.strictEqual(refused._tag, "GIT_INPUT_INVALID");
    }),
  );
});
