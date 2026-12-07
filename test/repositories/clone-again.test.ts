// The person's Clone again, offered for a clone whose remote's branch was
// rewritten, shows what only the clone holds before anything goes, and binds
// it: the window's press and an agent's call share one review.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { repositoriesService } from "../../src/repositories/service.ts";
import { commit, git, refetching, withRepository } from "../threads-testing.ts";

/** Code with a clean clone the remote's rewrite left behind, Clone again's
 * answer as `answer` says, and its network clone held while `hold` is set. */
const rewritten = (answer: () => "confirmed" | "cancelled") =>
  Effect.gen(function* () {
    const fetching = refetching();
    const release = yield* Deferred.make<void>();
    const reached = yield* Deferred.make<void>();
    const held = { on: false };
    const { quark, repository, origin } = yield* withRepository(
      {},
      { answer },
      {
        gitWaits: (args) =>
          args[0] === "clone" && held.on
            ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release))
            : fetching.outside.gitWaits?.(args),
      },
    );
    const clone = join(quark.dataDir, "c", repository.id);
    yield* commit(origin, { "README.md": "second\n" }, "second");
    yield* fetching.refetch(quark, repository.id);
    const dropped = git(clone, "rev-parse", "HEAD");
    git(origin, "reset", "--quiet", "--hard", "HEAD~1");
    yield* commit(origin, { "README.md": "rewritten\n" }, "rewritten");
    yield* fetching.refetch(quark, repository.id);
    const record = Effect.map(
      quark.read(repositoriesService.syncRecords),
      (records) => records[repository.id],
    );
    assert.strictEqual((yield* record)?.files?.files._tag, "behind");
    /** The person's press, its clone let through and waited to its end. */
    const press = Effect.gen(function* () {
      held.on = true;
      yield* quark.call(repositoriesService.cloneAgain, { id: repository.id });
      yield* Deferred.await(reached);
      held.on = false;
      yield* Deferred.succeed(release, undefined);
      yield* quark.until(repositoriesService.progress, (all) => all.length === 0);
    });
    return { quark, repository, origin, clone, dropped, record, press, release, reached, held };
  });

const SUMMARY =
  "The remote's branch was rewritten: a fresh clone follows it, and what only this clone holds goes.";

/** What the person keeps only in the clone, made there, and the card's row for it. */
const KEPT = {
  "a stash": {
    make: (clone: string) => {
      writeFileSync(join(clone, "README.md"), "put aside\n");
      git(clone, "-c", "user.name=T", "-c", "user.email=t@t", "stash", "push", "--quiet");
    },
    there: (clone: string) => git(clone, "stash", "list") !== "",
    row: { label: "Stashes", value: "1 stash", warn: true },
  },
  "a commit only a tag keeps": {
    make: (clone: string) => {
      git(clone, "switch", "--quiet", "--detach");
      writeFileSync(join(clone, "tagged.txt"), "only here\n");
      git(clone, "add", "tagged.txt");
      git(clone, "-c", "user.name=T", "-c", "user.email=t@t", "commit", "--quiet", "-m", "tagged");
      git(clone, "tag", "kept");
      git(clone, "switch", "--quiet", "main");
    },
    there: (clone: string) => git(clone, "tag", "--list", "kept") === "kept",
    row: { label: "On no branch", value: "1 commit", warn: true },
  },
  "a commit only a ref of the person's own keeps": {
    make: (clone: string) => {
      git(clone, "switch", "--quiet", "--detach");
      git(
        clone,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@t",
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "kept",
      );
      git(clone, "update-ref", "refs/keep/mine", "HEAD");
      git(clone, "switch", "--quiet", "main");
    },
    there: (clone: string) => git(clone, "for-each-ref", "refs/keep/") !== "",
    row: { label: "On no branch", value: "1 commit", warn: true },
  },
  "untracked files": {
    make: (clone: string) => writeFileSync(join(clone, "notes.txt"), "mine\n"),
    there: (clone: string) => {
      try {
        return readFileSync(join(clone, "notes.txt"), "utf8") === "mine\n";
      } catch {
        return false;
      }
    },
    row: { label: "Only in the clone", value: '"notes.txt"', warn: true },
  },
  "an edit made after the fetch": {
    make: (clone: string) => writeFileSync(join(clone, "README.md"), "edited since\n"),
    there: (clone: string) => readFileSync(join(clone, "README.md"), "utf8") === "edited since\n",
    row: { label: "Only in the clone", value: '"README.md"', warn: true },
  },
} as const;

describe("Clone again on a rewritten clone, from the person's press", () => {
  it.effect.each(Object.keys(KEPT) as (keyof typeof KEPT)[])(
    "with %s shows it on the card: a no keeps everything, a yes replaces the clone",
    (kind) =>
      Effect.gen(function* () {
        const { make, there, row } = KEPT[kind];
        let answer: "confirmed" | "cancelled" = "cancelled";
        const { quark, repository, origin, clone, dropped, record, press } = yield* rewritten(
          () => answer,
        );
        make(clone);
        const declined = yield* Effect.flip(
          quark.call(repositoriesService.cloneAgain, { id: repository.id }),
        );
        assert.strictEqual(declined._tag, "DECLINED");
        const card = quark.asked[0]?.input;
        assert.strictEqual(card?.title, `Clone ${repository.title} again?`);
        assert.strictEqual(card?.summary, SUMMARY);
        assert.deepStrictEqual(card?.rows, [row]);
        assert.isTrue(card?.danger);
        assert.isTrue(there(clone));
        assert.strictEqual(git(clone, "rev-parse", "main"), dropped);
        answer = "confirmed";
        yield* press;
        assert.lengthOf(quark.asked, 2);
        assert.isNull((yield* record)?.failure);
        assert.strictEqual(git(clone, "rev-parse", "HEAD"), git(origin, "rev-parse", "HEAD"));
        assert.isFalse(there(clone));
      }),
  );

  it.effect("holding nothing of its own, is replaced on the press with no card", () =>
    Effect.gen(function* () {
      const { quark, origin, clone, record, press } = yield* rewritten(() => "cancelled");
      yield* press;
      assert.lengthOf(quark.asked, 0);
      assert.isNull((yield* record)?.failure);
      assert.strictEqual(git(clone, "rev-parse", "HEAD"), git(origin, "rev-parse", "HEAD"));
    }),
  );

  it.effect("refuses when the clone changes between the card and the swap, keeping it", () =>
    Effect.gen(function* () {
      const { quark, repository, clone, dropped, record, release, reached, held } =
        yield* rewritten(() => "confirmed");
      KEPT["untracked files"].make(clone);
      held.on = true;
      yield* quark.call(repositoriesService.cloneAgain, { id: repository.id });
      yield* Deferred.await(reached);
      // Made while the fresh clone is fetched, after the person's yes.
      writeFileSync(join(clone, "later.txt"), "made meanwhile\n");
      held.on = false;
      yield* Deferred.succeed(release, undefined);
      yield* quark.until(repositoriesService.progress, (all) => all.length === 0);
      assert.strictEqual((yield* record)?.failure?.code, "REPOSITORY_CHANGED");
      assert.strictEqual(readFileSync(join(clone, "later.txt"), "utf8"), "made meanwhile\n");
      assert.isTrue(KEPT["untracked files"].there(clone));
      assert.strictEqual(git(clone, "rev-parse", "main"), dropped);
    }),
  );
});
