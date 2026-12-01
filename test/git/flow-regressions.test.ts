import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { gitService } from "../../src/git/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { write } from "../domain/testing.ts";
import { commit, refetching, withRepository } from "../threads-testing.ts";
import { looked, openPulls, PULLS, prAnswers, threadIn, withGitHub } from "./git-testing.ts";

describe("Git flow regressions", () => {
  it.effect(
    "changed setup text requires its new trust, even when the previous file was trusted",
    () =>
      Effect.gen(function* () {
        const { outside, refetch } = refetching();
        const { quark, repository, origin } = yield* withRepository(
          { ".matter/code.json": '{"setup":"echo first"}' },
          { answer: () => "confirmed" },
          outside,
        );
        yield* quark.call(repositoriesService.trust, { id: repository.id });
        assert.deepStrictEqual(
          yield* quark.call(repositoriesService.commandsTrust, { id: repository.id }),
          { trusted: true, changed: false },
        );
        yield* commit(origin, { ".matter/code.json": '{"setup":"echo changed"}' });
        yield* refetch(quark, repository.id);
        assert.deepStrictEqual(
          yield* quark.call(repositoriesService.commandsTrust, { id: repository.id }),
          { trusted: false, changed: true },
        );
        yield* quark.call(repositoriesService.trust, { id: repository.id });
        assert.include(quark.asked.at(-1)?.input.title ?? "", "changed commands");
        assert.include(quark.asked.at(-1)?.input.summary ?? "", "changed since you trusted");
        assert.deepStrictEqual(
          yield* quark.call(repositoriesService.commandsTrust, { id: repository.id }),
          { trusted: true, changed: false },
        );
      }),
  );
  it.effect("local refreshes expose a PR for a pushed partial commit without host traffic", () =>
    Effect.gen(function* () {
      const { quark, repository, sent } = yield* withGitHub(
        {},
        {},
        {
          ...prAnswers(),
          [openPulls("code/fix-login")]: { body: "[]" },
          [`POST ${PULLS}`]: "github/pull-15001.json",
        },
      );
      const { at, worktree } = yield* threadIn(quark, repository.id);
      yield* write(worktree, { "a.txt": "committed\n", "scratch.txt": "uncommitted\n" });
      const { shown } = yield* looked(quark, at, ["a.txt"]);
      const made = yield* quark.call(gitService.commit, { ...at, shown, message: "Partial" });
      yield* quark.call(gitService.push, { ...at, head: made.commit });
      const before = sent.length;
      for (let n = 0; n < 3; n++)
        assert.deepInclude(yield* quark.call(gitService.standing, { ...at, localOnly: true }), {
          _tag: "changes",
          pushed: { head: made.commit, branch: "code/fix-login", host: "github.com" },
        });
      assert.strictEqual(sent.length, before);
      yield* quark.call(gitService.createPr, {
        ...at,
        head: made.commit,
        title: "Partial",
        body: "",
        draft: false,
      });
      assert.deepStrictEqual(yield* quark.call(gitService.standing, { ...at, localOnly: true }), {
        _tag: "changes",
        branch: "code/fix-login",
        files: 1,
        unpushed: null,
      });
    }),
  );
  it.effect("a repository without commands or hooks needs no empty trust card to commit", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withGitHub({}, {}, {}, false);
      const { at, worktree } = yield* threadIn(quark, repository.id);
      yield* write(worktree, { "a.txt": "changed\n" });
      const { shown } = yield* looked(quark, at);
      const before = quark.asked.length;
      const made = yield* quark.call(gitService.commit, {
        ...at,
        shown,
        message: "Without commands",
      });
      assert.lengthOf(made.commit, 40);
      assert.strictEqual(quark.asked.length, before);
    }),
  );
});
