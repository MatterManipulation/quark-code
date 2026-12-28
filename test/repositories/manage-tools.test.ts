import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { hooksIn } from "../../src/domain/git/hooks.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { trustCard } from "../../src/repositories/trusting.ts";
import { startCode } from "../harness.ts";
import {
  cloned,
  commit,
  git,
  holding,
  originRepo,
  refetching,
  shownByMatter,
  start,
  withRepository,
} from "../threads-testing.ts";

/** Agents are allowed to add and remove repositories: every test here calls an agent's door. */
const allowed = { permissions: { repositories: true } };

/** A release in `clone` that is on no branch, only its tag's. */
const released = (clone: string) =>
  Effect.gen(function* () {
    git(clone, "switch", "--quiet", "--detach");
    yield* commit(clone, { "release.txt": "1\n" }, "release");
    git(clone, "tag", "v1");
    git(clone, "switch", "--quiet", "main");
  });

describe("Repository management tools", () => {
  for (const act of ["remove", "cloneAgain"] as const) {
    it.effect(
      `${act} asks to trust only the clone's settings, saying why, never its commands; decline keeps the clone`,
      () =>
        Effect.gen(function* () {
          let answer: "confirmed" | "cancelled" = "cancelled";
          const { outside, through } = holding("clone");
          const { quark, repository } = yield* withRepository(
            { ".matter/code.json": '{"setup":"echo reviewed"}' },
            { ...allowed, answer: () => answer },
            outside,
          );
          const folder = join(quark.dataDir, "c", repository.id);
          git(folder, "config", "alias.inspect", "status");
          const request =
            act === "remove"
              ? Effect.flip(
                  quark.agent.call(repositoriesService.removeRepository, { id: repository.id }),
                )
              : Effect.flip(
                  quark.agent.call(repositoriesService.cloneRepositoryAgain, { id: repository.id }),
                );
          assert.strictEqual((yield* request)._tag, "DECLINED");
          assert.strictEqual(
            quark.asked[0]?.input.title,
            `Trust ${repository.title}'s Git settings?`,
          );
          assert.include(
            quark.asked[0]?.input.summary ?? "",
            "so Code can read what only its clone holds",
          );
          yield* Effect.flip(quark.call(repositoriesService.trust, { id: repository.id }));
          assert.deepStrictEqual(quark.asked[0]?.input.rows, quark.asked[1]?.input.rows);
          assert.deepStrictEqual(
            (yield* quark.read(repositoriesService.repositories))[0]?.trustedSettings,
            [],
          );
          assert.isTrue(existsSync(folder));
          answer = "confirmed";
          if (act === "cloneAgain")
            yield* through(
              quark,
              repository.id,
              quark.agent.call(repositoriesService.cloneRepositoryAgain, { id: repository.id }),
            );
          else yield* quark.agent.call(repositoriesService.removeRepository, { id: repository.id });
          assert.strictEqual(
            quark.asked[2]?.input.title,
            `Trust ${repository.title}'s Git settings?`,
          );
          // Reading what would be lost runs none of its commands: no card for them.
          assert.strictEqual(
            quark.asked[3]?.input.confirmLabel,
            act === "remove" ? "Remove" : "Clone again",
          );
          assert.lengthOf(quark.asked, 4);
        }),
    );
  }

  it.effect("an agent's Remove with commands untrusted and settings trusted shows one card", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        { ".matter/code.json": '{"setup":"echo reviewed"}' },
        { ...allowed, answer: () => "confirmed" },
      );
      yield* quark.agent.call(repositoriesService.removeRepository, { id: repository.id });
      assert.deepStrictEqual(
        quark.asked.map((asked) => asked.input.title),
        [`Remove ${repository.title}?`],
      );
      assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), []);
    }),
  );

  it.effect(
    "Remove asks the remote for its tags once when its card lists every commit on no branch, and refuses a branch made after it",
    () =>
      Effect.gen(function* () {
        let asks = 0;
        let clone = "";
        const { quark, repository } = yield* withRepository(
          {},
          {
            answer: () => {
              git(clone, "branch", "late");
              return "confirmed";
            },
          },
          {
            gitWaits: (args) => {
              if (args.includes("ls-remote") && args.includes("--tags")) asks += 1;
              return undefined;
            },
          },
        );
        clone = join(quark.dataDir, "c", repository.id);
        yield* released(clone);
        const refused = yield* Effect.flip(
          quark.call(repositoriesService.remove, { id: repository.id }),
        );
        assert.strictEqual(refused._tag, "REPOSITORY_CHANGED");
        assert.deepStrictEqual(quark.asked[0]?.input.rows, [
          { label: "On no branch", value: "1 commit", warn: true },
        ]);
        assert.strictEqual(asks, 1);
        assert.strictEqual(git(clone, "branch", "--list", "late").trim(), "late");
      }),
  );

  for (const [act, during] of [
    ["remove", "the card waited"],
    ["cloneAgain", "the fresh clone downloaded"],
  ] as const)
    it.effect(`${act} keeps a release whose tag its remote dropped while ${during}`, () =>
      Effect.gen(function* () {
        let remote = "";
        const drop = () => git(remote, "tag", "-d", "v1");
        const downloading = yield* Deferred.make<void>();
        const { quark, repository, origin } = yield* withRepository(
          {},
          {
            ...allowed,
            answer: () => {
              if (act === "remove") drop();
              return "confirmed";
            },
          },
          {
            gitWaits: (args) =>
              remote !== "" && args[0] === "clone"
                ? Effect.andThen(Effect.sync(drop), Deferred.succeed(downloading, undefined))
                : undefined,
          },
        );
        remote = origin;
        const clone = join(quark.dataDir, "c", repository.id);
        yield* released(clone);
        git(origin, "fetch", "--quiet", clone, "tag", "v1");
        const { id } = repository;
        if (act === "remove") {
          const refused = yield* Effect.flip(
            quark.agent.call(repositoriesService.removeRepository, { id }),
          );
          assert.strictEqual(refused._tag, "REPOSITORY_CHANGED");
        } else {
          yield* quark.agent.call(repositoriesService.cloneRepositoryAgain, { id });
          yield* Deferred.await(downloading);
          yield* quark.until(repositoriesService.progress, (all) => all.length === 0);
          const records = yield* quark.read(repositoriesService.syncRecords);
          assert.strictEqual(records[id]?.failure?.code, "REPOSITORY_CHANGED");
        }
        // The card had nothing to say of it: the remote held it then.
        assert.deepStrictEqual(quark.asked[0]?.input.rows ?? [], []);
        assert.strictEqual(git(clone, "show", "v1:release.txt"), "1");
      }),
    );

  it.effect(
    "an agent's Remove that waited after the yes deletes nothing once the action is off",
    () =>
      Effect.gen(function* () {
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let reads = 0;
        const { quark, repository } = yield* withRepository(
          {},
          { ...allowed, answer: () => "confirmed" },
          {
            // The clone is read for the card, then again in the sync lane
            // after the yes: the person turns the action off before that read ends.
            gitWaits: (args) =>
              args[0] === "ls-files" && ++reads === 2
                ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release))
                : undefined,
          },
        );
        const removing = yield* Effect.forkChild(
          Effect.flip(
            quark.agent.call(repositoriesService.removeRepository, { id: repository.id }),
          ),
        );
        yield* Deferred.await(reached);
        yield* quark.permit("repositories", false);
        yield* Deferred.succeed(release, undefined);
        assert.strictEqual((yield* Fiber.join(removing))._tag, "PERMISSION_OFF");
        assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), [repository]);
        assert.isTrue(existsSync(join(quark.dataDir, "c", repository.id)));
      }),
  );

  it.effect("an agent's Clone again swaps nothing once the action is off at its last read", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let reads = 0;
      const { quark, repository } = yield* withRepository(
        {},
        { ...allowed, answer: () => "confirmed" },
        {
          // The clone is read for the card, before queueing, as the lane takes
          // it and at last just before the swap: the action goes off there.
          gitWaits: (args) =>
            args[0] === "ls-files" && ++reads === 4
              ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release))
              : undefined,
        },
      );
      const folder = join(quark.dataDir, "c", repository.id);
      writeFileSync(join(folder, "draft.txt"), "keep");
      yield* quark.agent.call(repositoriesService.cloneRepositoryAgain, { id: repository.id });
      yield* Deferred.await(reached);
      yield* quark.permit("repositories", false);
      yield* Deferred.succeed(release, undefined);
      yield* quark.until(repositoriesService.progress, (all) => all.length === 0);
      const records = yield* quark.read(repositoriesService.syncRecords);
      assert.strictEqual(records[repository.id]?.failure?.code, "PERMISSION_OFF");
      assert.strictEqual(readFileSync(join(folder, "draft.txt"), "utf8"), "keep");
    }),
  );

  it.effect(
    "after the remote's branch was rewritten, Clone again's card says so and lists no commit of the remote's as the person's",
    () =>
      Effect.gen(function* () {
        const fetching = refetching();
        const cloning = holding("clone");
        const { quark, repository, origin } = yield* withRepository(
          {},
          { ...allowed, answer: () => "confirmed" },
          {
            gitWaits: (args) =>
              fetching.outside.gitWaits?.(args) ?? cloning.outside.gitWaits?.(args),
          },
        );
        const clone = join(quark.dataDir, "c", repository.id);
        yield* commit(origin, { "README.md": "second\n" }, "second");
        yield* fetching.refetch(quark, repository.id);
        const dropped = git(clone, "rev-parse", "HEAD");
        // The remote drops that commit; a file of the clone's own keeps it there.
        git(origin, "reset", "--quiet", "--hard", "HEAD~1");
        yield* commit(origin, { "README.md": "rewritten\n" }, "rewritten");
        writeFileSync(join(clone, "README.md"), "a local edit\n");
        yield* fetching.refetch(quark, repository.id);
        assert.strictEqual(git(clone, "rev-parse", "HEAD"), dropped);
        yield* cloning.through(
          quark,
          repository.id,
          quark.agent.call(repositoriesService.cloneRepositoryAgain, { id: repository.id }),
        );
        const card = quark.asked[0]?.input;
        assert.strictEqual(
          card?.summary,
          "The remote's branch was rewritten: a fresh clone follows it, and what only this clone holds goes.",
        );
        assert.deepStrictEqual(card?.rows, [
          { label: "Only in the clone", value: '"README.md"', warn: true },
        ]);
        assert.isNull((yield* quark.read(repositoriesService.syncRecords))[repository.id]?.failure);
        assert.strictEqual(git(clone, "rev-parse", "HEAD"), git(origin, "rev-parse", "HEAD"));
      }),
  );

  it.effect("Create makes the window's empty repository, with no question or remote", () =>
    Effect.gen(function* () {
      const { quark } = yield* startCode({}, allowed);
      const made = yield* quark.agent.call(repositoriesService.createRepository, {
        title: "Agent notes",
      });
      const window = yield* quark.call(repositoriesService.create, { title: "Window notes" });
      for (const row of [made, window]) {
        const folder = join(quark.dataDir, "c", row.id);
        assert.strictEqual(git(folder, "symbolic-ref", "HEAD"), "refs/heads/main");
        assert.strictEqual(git(folder, "remote"), "");
        assert.deepStrictEqual(row.source, { _tag: "created" });
        assert.deepStrictEqual(row.trust, { _tag: "untrusted" });
      }
      assert.lengthOf(quark.asked, 0);
    }),
  );

  it.effect("Remove shows the window's exact clone losses and deletes only Code's copy", () =>
    Effect.gen(function* () {
      let answer: "confirmed" | "cancelled" = "cancelled";
      const { quark, repository, origin } = yield* withRepository(
        {},
        { ...allowed, answer: () => answer },
      );
      const folder = join(quark.dataDir, "c", repository.id);
      const head = git(
        folder,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@t",
        "commit-tree",
        "HEAD^{tree}",
        "-p",
        "HEAD",
        "-m",
        "local",
      );
      git(folder, "update-ref", "refs/heads/mine", head);
      writeFileSync(join(folder, "only-here.txt"), "keep me");
      const declined = yield* Effect.flip(
        quark.agent.call(repositoriesService.removeRepository, { id: repository.id }),
      );
      assert.strictEqual(declined._tag, "DECLINED");
      yield* Effect.flip(quark.call(repositoriesService.remove, { id: repository.id }));
      assert.deepStrictEqual(quark.asked[0]?.input, quark.asked[1]?.input);
      assert.deepStrictEqual(quark.asked[0]?.input.rows, [
        { label: "mine", value: "1 commit not on its remote", warn: true },
        { label: "Only in the clone", value: '"only-here.txt"', warn: true },
      ]);
      answer = "confirmed";
      yield* quark.agent.call(repositoriesService.removeRepository, { id: repository.id });
      assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), []);
      assert.deepStrictEqual(yield* quark.read(repositoriesService.syncRecords), {});
      assert.isFalse(existsSync(folder));
      assert.isTrue(existsSync(join(origin, ".git")));
    }),
  );

  for (const act of ["remove", "cloneAgain"] as const) {
    it.effect(`${act} refuses changed files while its card waits`, () =>
      Effect.gen(function* () {
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const { quark, repository } = yield* withRepository(
          {},
          {
            ...allowed,
            answer: () =>
              Effect.as(
                Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release)),
                "confirmed" as const,
              ),
          },
        );
        const folder = join(quark.dataDir, "c", repository.id);
        writeFileSync(join(folder, "only.txt"), "before");
        const pending = yield* Effect.forkChild(
          act === "remove"
            ? Effect.flip(
                quark.agent.call(repositoriesService.removeRepository, { id: repository.id }),
              )
            : Effect.flip(
                quark.agent.call(repositoriesService.cloneRepositoryAgain, { id: repository.id }),
              ),
        );
        yield* Deferred.await(reached);
        writeFileSync(join(folder, "only.txt"), "after");
        yield* Deferred.succeed(release, undefined);
        const refused = yield* Fiber.join(pending);
        assert.strictEqual(refused._tag, "REPOSITORY_CHANGED");
        assert.isNotEmpty(refused.guidance);
        assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), [repository]);
        assert.strictEqual(readFileSync(join(folder, "only.txt"), "utf8"), "after");
      }),
    );
  }

  it.effect(
    "Clone again reviews stashes and ignored files, keeps includes, and replaces the old clone",
    () =>
      Effect.gen(function* () {
        const { outside, through } = holding("clone");
        const { quark, repository } = yield* withRepository(
          {
            ".gitignore": ".env\ncache\n",
            ".worktreeinclude": ".env\n",
          },
          { ...allowed, answer: () => "confirmed" },
          outside,
        );
        const folder = join(quark.dataDir, "c", repository.id);
        writeFileSync(join(folder, ".env"), "local settings");
        writeFileSync(join(folder, "cache"), "discard");
        writeFileSync(join(folder, "README.md"), "stashed");
        git(folder, "-c", "user.name=T", "-c", "user.email=t@t", "stash", "push", "-m", "saved");
        writeFileSync(join(folder, ".git", "old-clone"), "");
        yield* through(
          quark,
          repository.id,
          quark.agent.call(repositoriesService.cloneRepositoryAgain, { id: repository.id }),
        );
        const card = quark.asked[0]?.input;
        assert.strictEqual(card?.title, `Clone ${repository.title} again?`);
        assert.isTrue(card?.danger);
        assert.strictEqual(
          card?.summary,
          "Code replaces its clone with a fresh one, and what only this clone holds goes.",
        );
        // .env goes across (.worktreeinclude): not a loss.
        assert.deepStrictEqual(card?.rows, [
          { label: "Stashes", value: "1 stash", warn: true },
          { label: "Only in the clone", value: '"cache"', warn: true },
        ]);
        yield* quark.until(repositoriesService.progress, (all) => all.length === 0);
        assert.isNull((yield* quark.read(repositoriesService.syncRecords))[repository.id]?.failure);
        assert.isFalse(existsSync(join(folder, ".git", "old-clone")));
        assert.strictEqual(git(folder, "stash", "list"), "");
        assert.isFalse(existsSync(join(folder, "cache")));
        assert.strictEqual(readFileSync(join(folder, ".env"), "utf8"), "local settings");
        assert.isNull((yield* quark.read(repositoriesService.syncRecords))[repository.id]?.failure);
      }),
  );

  it.effect(
    "Clone again refuses a late edit during the network clone and keeps a visible failure",
    () =>
      Effect.gen(function* () {
        let hold = false;
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const { quark, repository } = yield* withRepository(
          {},
          { ...allowed, answer: () => "confirmed" },
          {
            gitWaits: (args) =>
              hold && args[0] === "clone"
                ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release))
                : undefined,
          },
        );
        hold = true;
        const folder = join(quark.dataDir, "c", repository.id);
        yield* quark.agent.call(repositoriesService.cloneRepositoryAgain, { id: repository.id });
        yield* Deferred.await(reached);
        writeFileSync(join(folder, "late.txt"), "keep");
        yield* Deferred.succeed(release, undefined);
        yield* quark.until(repositoriesService.progress, (all) => all.length === 0);
        const records = yield* quark.read(repositoriesService.syncRecords);
        assert.strictEqual(records[repository.id]?.failure?.code, "REPOSITORY_CHANGED");
        assert.include(records[repository.id]?.failure?.output ?? "", "changed");
        yield* quark.until(repositoriesService.progress, (all) => all.length === 0);
        assert.strictEqual(readFileSync(join(folder, "late.txt"), "utf8"), "keep");
      }),
  );

  it.effect("Clone again and Remove refuse a thread's repository before any card", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, allowed);
      yield* start(quark, repository.id);
      for (const call of [
        Effect.flip(
          quark.agent.call(repositoriesService.cloneRepositoryAgain, { id: repository.id }),
        ),
        Effect.flip(quark.agent.call(repositoriesService.removeRepository, { id: repository.id })),
      ]) {
        const refused = yield* call;
        assert.strictEqual(refused._tag, "REPOSITORY_IN_USE");
        assert.isNotEmpty(refused.guidance);
      }
      assert.lengthOf(quark.asked, 0);
    }),
  );

  it.effect("declining Clone again keeps the clone and its stashes", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        {},
        { ...allowed, answer: () => "cancelled" },
      );
      const folder = join(quark.dataDir, "c", repository.id);
      writeFileSync(join(folder, "only.txt"), "keep");
      const refused = yield* Effect.flip(
        quark.agent.call(repositoriesService.cloneRepositoryAgain, { id: repository.id }),
      );
      assert.strictEqual(refused._tag, "DECLINED");
      assert.strictEqual(readFileSync(join(folder, "only.txt"), "utf8"), "keep");
      assert.deepStrictEqual(yield* quark.read(repositoriesService.progress), []);
    }),
  );

  it.effect(
    "Cancel stops a first clone, taking its row and record; a completed clone refuses",
    () =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const { quark } = yield* startCode(
          {
            gitWaits: (args) =>
              args[0] === "clone"
                ? Effect.andThen(Deferred.succeed(entered, undefined), Effect.never)
                : undefined,
          },
          allowed,
        );
        const row = yield* quark.call(repositoriesService.clone, { source: yield* originRepo() });
        yield* Deferred.await(entered);
        yield* quark.agent.call(repositoriesService.cancelRepositoryClone, { id: row.id });
        assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), []);
        assert.deepStrictEqual(yield* quark.read(repositoriesService.syncRecords), {});
        assert.isFalse(existsSync(join(quark.dataDir, "c", row.id)));
        const other = yield* startCode({}, allowed);
        const finished = yield* cloned(other.quark, yield* originRepo());
        const refused = yield* Effect.flip(
          other.quark.agent.call(repositoriesService.cancelRepositoryClone, { id: finished.id }),
        );
        assert.strictEqual(refused._tag, "ALREADY_CLONED");
        assert.include(refused.agentGuidance ?? "", "remove");
        assert.lengthOf(quark.asked, 0);
      }),
  );
});

describe("The card that asks for trust", () => {
  const hook = (name: string, text: string) => ({
    key: `hooks/${name}`,
    shown: `hooks/${name}`,
    digest: name,
    text,
    size: text.length,
    path: `/clone/.git/hooks/${name}`,
  });
  const cardOf = (hooks: readonly ReturnType<typeof hook>[]) =>
    trustCard({ title: "app", clone: "/clone" }, hooks);

  it("shows a long hook whole, and names whatever it can't show as not shown", () => {
    const long = "echo a line of a long hook\n".repeat(1_000);
    const whole = cardOf([hook("pre-commit", long)]);
    assert.isTrue(shownByMatter(whole));
    assert.strictEqual(whole.details?.items.map(({ body }) => body).join(""), long);

    const cut = cardOf([hook("pre-commit", long.repeat(20)), hook("pre-push", "echo push\n")]);
    assert.isTrue(shownByMatter(cut));
    assert.deepStrictEqual(cut.rows?.at(-1), {
      label: "Not shown whole",
      value: `/clone/.git/hooks/pre-commit (${long.length * 20} bytes)`,
      warn: true,
    });
    assert.strictEqual(cut.details?.items.at(-1)?.body, "echo push\n");

    const many = cardOf(Array.from({ length: 60 }, (_, at) => hook(`helper-${at}`, "echo\n")));
    assert.isTrue(shownByMatter(many));
    assert.strictEqual(
      many.rows?.at(-1)?.value,
      Array.from({ length: 10 }, (_, at) => `/clone/.git/hooks/helper-${at + 50} (5 bytes)`).join(
        ", ",
      ),
    );
  });

  it.effect("says a hook isn't text, how many bytes it has and where it is", () =>
    Effect.gen(function* () {
      const folder = yield* Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(join(tmpdir(), "hooks-"))),
        (made) => Effect.sync(() => rmSync(made, { recursive: true })),
      );
      // As Code joins it to the folder Git names, on Windows too.
      const path = `${folder}/pre-commit`;
      writeFileSync(path, Buffer.from([0x7f, 0x45, 0xff, 0x01]));
      const card = trustCard({ title: "app", clone: "/clone" }, yield* hooksIn(folder));
      assert.isTrue(shownByMatter(card));
      assert.deepStrictEqual(card.rows?.at(-1), {
        label: "Not shown whole",
        value: `${path} (not text, 4 bytes)`,
        warn: true,
      });
      assert.isUndefined(card.details);
    }),
  );
});
