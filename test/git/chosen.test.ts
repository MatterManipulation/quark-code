// The repository a thread's header acts on stays where the person left it,
// across a restart; only one of the thread's own can be chosen.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { gitService } from "../../src/git/service.ts";
import { threadsService } from "../../src/threads/service.ts";
import {
  cloned,
  originRepo,
  setupEnded,
  startedThread,
  withRepository,
} from "../threads-testing.ts";

describe("The header's chosen repository", () => {
  it.effect("stays where the person left it across a restart, and only the thread's own", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const lib = yield* cloned(quark, yield* originRepo({ "LIB.md": "lib\n" }));
      const { id, membership } = yield* startedThread(quark, repository.id);
      const added = yield* quark.call(threadsService.addRepository, {
        threadId: id,
        repositoryId: lib.id,
      });
      yield* setupEnded(quark, id, added.id);
      yield* quark.call(gitService.choose, { threadId: id, membershipId: added.id });
      assert.deepStrictEqual(yield* quark.read(gitService.chosen), { [id]: added.id });
      yield* quark.restart;
      assert.deepStrictEqual(yield* quark.read(gitService.chosen), { [id]: added.id });
      // Another thread's membership isn't this thread's to choose.
      const other = yield* startedThread(quark, repository.id, "Other");
      const refused = yield* Effect.flip(
        quark.call(gitService.choose, { threadId: id, membershipId: other.membership.id }),
      );
      assert.strictEqual(refused._tag, "MEMBERSHIP_NOT_FOUND");
      yield* quark.call(gitService.choose, { threadId: id, membershipId: membership.id });
      assert.deepStrictEqual(yield* quark.read(gitService.chosen), { [id]: membership.id });
    }),
  );
});
