// A fetch follows the default branch only in Code's clone. The person's
// source and a thread's worktree are distinct local repositories throughout.
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { repositoriesService } from "../../src/repositories/service.ts";
import { tempDir, write } from "../domain/testing.ts";
import { type Outside, startCode } from "../harness.ts";
import {
  cloned,
  commit,
  folderOf,
  git,
  holding,
  originRepo,
  refetching,
  startedThread,
  withCode,
  withRepository,
} from "../threads-testing.ts";

describe("The clone's files after a fetch", () => {
  it.effect("follow the default branch's new commit, leaving a thread's worktree untouched", () =>
    Effect.gen(function* () {
      const { outside, refetch } = refetching();
      const { quark, repository, origin } = yield* withRepository({}, {}, outside);
      const { id, membership } = yield* startedThread(quark, repository.id, "An existing task");
      const worktree = folderOf(quark, id, membership);
      const before = git(worktree, "rev-parse", "HEAD");
      yield* write(worktree, { "README.md": "thread work\n" });
      yield* commit(origin, { "README.md": "remote moved\n" });
      yield* refetch(quark, repository.id);
      const clone = join(quark.dataDir, "c", repository.id);
      assert.strictEqual(readFileSync(join(clone, "README.md"), "utf8"), "remote moved\n");
      assert.strictEqual(readFileSync(join(worktree, "README.md"), "utf8"), "thread work\n");
      assert.strictEqual(git(worktree, "rev-parse", "HEAD"), before);
      const record = (yield* quark.read(repositoriesService.syncRecords))[repository.id];
      assert.deepStrictEqual(record?.files, {
        defaultBranch: "main",
        commit: git(origin, "rev-parse", "HEAD"),
        files: { _tag: "current" },
        fromOrigin: git(origin, "rev-parse", "HEAD"),
      });
      const listed = (yield* quark.agent.call(repositoriesService.listRepositories, {}))
        .repositories[0];
      assert.strictEqual(listed?.folder, git(clone, "rev-parse", "--show-toplevel"));
      assert.strictEqual(listed?.defaultBranch, "main");
      assert.strictEqual(listed?.commit, git(origin, "rev-parse", "HEAD"));
      assert.deepStrictEqual(listed?.files, { _tag: "current" });
    }),
  );

  it.effect.each([false, true])(
    "leaves changed files alone (staged: %s) and records why they are behind",
    (staged) =>
      Effect.gen(function* () {
        const { outside, refetch } = refetching();
        const { quark, repository, origin } = yield* withRepository({}, {}, outside);
        const clone = join(quark.dataDir, "c", repository.id);
        const head = git(clone, "rev-parse", "HEAD");
        yield* write(clone, { "README.md": "keep this local edit\n" });
        if (staged) git(clone, "add", "README.md");
        yield* commit(origin, { "README.md": "remote changed\n" });
        yield* refetch(quark, repository.id);
        assert.strictEqual(
          readFileSync(join(clone, "README.md"), "utf8"),
          "keep this local edit\n",
        );
        assert.strictEqual(git(clone, "rev-parse", "HEAD"), head);
        const record = (yield* quark.read(repositoriesService.syncRecords))[repository.id];
        assert.isNull(record?.failure);
        assert.strictEqual(record?.files?.files._tag, "behind");
        assert.include(
          record?.files?.files._tag === "behind" ? record.files.files.reason : "",
          "changed or staged",
        );
      }),
  );

  // Each says the guard that kept it: Git's own refusal of a merge would
  // keep the commits and the operation behind too, in Git's words.
  it.effect.each([
    ["branch", "The clone is on investigation; the remote's default branch is main."],
    ["detached", "The clone has no checked-out branch."],
    ["commits", "The clone has commits of its own."],
    ["operation", "The clone has an unfinished merge."],
  ] as const)("leaves a clone with %s of its own alone", ([kind, reason]) =>
    Effect.gen(function* () {
      const { outside, refetch } = refetching();
      const { quark, repository, origin } = yield* withRepository({}, {}, outside);
      const clone = join(quark.dataDir, "c", repository.id);
      if (kind === "branch") git(clone, "switch", "--quiet", "-c", "investigation");
      if (kind === "detached") git(clone, "switch", "--quiet", "--detach");
      if (kind === "commits") yield* commit(clone, { "local.txt": "a commit of its own\n" });
      if (kind === "operation")
        writeFileSync(join(clone, ".git", "MERGE_HEAD"), git(clone, "rev-parse", "HEAD"));
      const before = git(clone, "rev-parse", "HEAD");
      yield* commit(origin, { "README.md": "new remote\n" });
      yield* refetch(quark, repository.id);
      assert.strictEqual(git(clone, "rev-parse", "HEAD"), before);
      assert.strictEqual(readFileSync(join(clone, "README.md"), "utf8"), "hello\n");
      const files = (yield* quark.read(repositoriesService.syncRecords))[repository.id]?.files;
      assert.deepStrictEqual(files?.files, { _tag: "behind", reason });
    }),
  );

  it.effect.each([false, true])(
    "Git preserves a colliding untracked file (ignored: %s)",
    (ignored) =>
      Effect.gen(function* () {
        const { outside, refetch } = refetching();
        const { quark, repository, origin } = yield* withRepository({}, {}, outside);
        const clone = join(quark.dataDir, "c", repository.id);
        yield* write(clone, { "incoming.txt": "keep this\n" });
        if (ignored) writeFileSync(join(clone, ".git", "info", "exclude"), "incoming.txt\n");
        yield* commit(origin, { "incoming.txt": "remote copy\n" });
        yield* refetch(quark, repository.id);
        assert.strictEqual(readFileSync(join(clone, "incoming.txt"), "utf8"), "keep this\n");
        const record = (yield* quark.read(repositoriesService.syncRecords))[repository.id];
        assert.isNull(record?.failure);
        assert.strictEqual(record?.files?.files._tag, "behind");
        assert.include(
          record?.files?.files._tag === "behind" ? record.files.files.reason : "",
          "overwritten",
        );
      }),
  );

  it.effect("a late edit is refused even when the person's Git enables auto-stash", () =>
    Effect.gen(function* () {
      const config = join(yield* tempDir, "gitconfig");
      writeFileSync(config, "[merge]\n  autoStash = true\n");
      let clone: string | undefined;
      const { outside, refetch } = refetching();
      const { quark, repository, origin } = yield* withRepository(
        {},
        {},
        {
          ...outside,
          gitConfig: config,
          gitWaits: (args) =>
            args[0] === "merge" && clone !== undefined
              ? write(clone, { "README.md": "arrived after the safety read\n" })
              : outside.gitWaits?.(args),
        },
      );
      clone = join(quark.dataDir, "c", repository.id);
      yield* commit(origin, { "README.md": "remote moved\n" });
      const before = git(clone, "rev-parse", "HEAD");
      yield* refetch(quark, repository.id);
      assert.strictEqual(git(clone, "rev-parse", "HEAD"), before);
      assert.strictEqual(
        readFileSync(join(clone, "README.md"), "utf8"),
        "arrived after the safety read\n",
      );
      assert.strictEqual(git(clone, "stash", "list"), "");
      assert.strictEqual(
        (yield* quark.read(repositoriesService.syncRecords))[repository.id]?.files?.files._tag,
        "behind",
      );
    }),
  );

  it.effect(
    "the read tool says where the files stood at the last fetch, as the window does; an unfinished clone has no folder and says cloning",
    () =>
      Effect.gen(function* () {
        const { outside, refetch } = refetching();
        const { quark, repository } = yield* withRepository({}, {}, outside);
        const clone = join(quark.dataDir, "c", repository.id);
        const listed = Effect.map(
          quark.agent.call(repositoriesService.listRepositories, {}),
          ({ repositories }) => repositories[0]?.files,
        );
        yield* write(clone, { "README.md": "changed after the last fetch\n" });
        assert.deepStrictEqual(yield* listed, { _tag: "current" });
        yield* refetch(quark, repository.id);
        const behind = {
          _tag: "behind",
          reason: "The clone has changed or staged files.",
        } as const;
        assert.deepStrictEqual(yield* listed, behind);
        assert.deepStrictEqual(
          (yield* quark.read(repositoriesService.syncRecords))[repository.id]?.files?.files,
          behind,
        );
        const release = yield* Deferred.make<void>();
        const { quark: waiting } = yield* startCode({
          gitWaits: (args) => (args[0] === "clone" ? Deferred.await(release) : undefined),
        });
        const source = yield* originRepo();
        const added = yield* waiting.call(repositoriesService.clone, { source });
        yield* waiting.until(repositoriesService.progress, (rows) =>
          rows.some((row) => row.repositoryId === added.id && row.stage._tag !== "waiting"),
        );
        const pending = (yield* waiting.agent.call(repositoriesService.listRepositories, {}))
          .repositories[0];
        assert.isNull(pending?.folder);
        assert.isNull(pending?.files);
        assert.isNull(pending?.defaultBranch);
        assert.isNull(pending?.commit);
        assert.strictEqual(pending?.state._tag, "cloning");
        yield* Deferred.succeed(release, undefined);
      }),
  );
});

/** The remote's default branch rewritten: its last commit replaced by another. */
const rewrite = (origin: string) =>
  Effect.gen(function* () {
    git(origin, "reset", "--quiet", "--hard", "HEAD~1");
    yield* commit(origin, { "README.md": "rewritten\n" }, "rewritten");
  });

/** Code with a clone at the remote's second commit, which the remote then drops. */
const atRewrite = (outside: Outside = {}) =>
  Effect.gen(function* () {
    const fetching = refetching();
    const cloning = holding("clone");
    const { quark, repository, origin } = yield* withRepository(
      {},
      {},
      {
        ...outside,
        gitWaits: (args) =>
          outside.gitWaits?.(args) ??
          fetching.outside.gitWaits?.(args) ??
          cloning.outside.gitWaits?.(args),
      },
    );
    const clone = join(quark.dataDir, "c", repository.id);
    yield* commit(origin, { "README.md": "second\n" }, "second");
    yield* fetching.refetch(quark, repository.id);
    const dropped = git(origin, "rev-parse", "HEAD");
    assert.strictEqual(git(clone, "rev-parse", "HEAD"), dropped);
    yield* rewrite(origin);
    const files = Effect.map(
      quark.read(repositoriesService.syncRecords),
      (records) => records[repository.id]?.files?.files,
    );
    const failure = Effect.map(
      quark.read(repositoriesService.syncRecords),
      (records) => records[repository.id]?.failure?.code ?? null,
    );
    return {
      quark,
      repository,
      clone,
      origin,
      dropped,
      files,
      failure,
      refetch: fetching.refetch(quark, repository.id),
      cloneAgain: cloning.through(
        quark,
        repository.id,
        quark.call(repositoriesService.cloneAgain, { id: repository.id }),
      ),
    };
  });

/** What a rewrite of the remote must leave as it was: the clone's branches,
 * tags and stash, what HEAD names, its files and their status. */
const kept = (clone: string) => ({
  refs: git(clone, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/tags"),
  head: git(clone, "symbolic-ref", "HEAD"),
  readme: readFileSync(join(clone, "README.md"), "utf8"),
  status: git(clone, "status", "--porcelain=v1", "--untracked-files=all"),
});

const REWRITTEN = {
  _tag: "behind",
  reason: "The remote's branch was rewritten. Clone again follows it.",
  rewritten: true,
} as const;

describe("The clone's files after the remote's branch was rewritten", () => {
  it.effect("stay exactly as they were, say so, and Clone again lands on the remote's tip", () =>
    Effect.gen(function* () {
      const { quark, clone, origin, files, failure, refetch, cloneAgain } = yield* atRewrite();
      const before = kept(clone);
      yield* refetch;
      assert.deepStrictEqual(kept(clone), before);
      assert.deepStrictEqual(yield* files, REWRITTEN);
      const listed = (yield* quark.agent.call(repositoriesService.listRepositories, {}))
        .repositories[0];
      assert.deepStrictEqual(listed?.files, REWRITTEN);
      yield* cloneAgain;
      assert.isNull(yield* failure);
      assert.strictEqual(git(clone, "rev-parse", "HEAD"), git(origin, "rev-parse", "HEAD"));
      assert.strictEqual(readFileSync(join(clone, "README.md"), "utf8"), "rewritten\n");
      assert.deepStrictEqual(yield* files, { _tag: "current" });
    }),
  );

  it.effect("stay with a commit of their own on top, say so, and Clone again keeps them", () =>
    Effect.gen(function* () {
      const { quark, repository, clone, files, refetch } = yield* atRewrite();
      yield* commit(clone, { "local.txt": "only here\n" }, "mine");
      const mine = git(clone, "rev-parse", "HEAD");
      yield* refetch;
      assert.strictEqual(git(clone, "rev-parse", "HEAD"), mine);
      assert.deepStrictEqual(yield* files, {
        _tag: "behind",
        reason: "The clone has commits of its own.",
      });
      // Refused at the press, before any card: a commit on a branch is never discarded.
      const refused = yield* Effect.flip(
        quark.call(repositoriesService.cloneAgain, { id: repository.id }),
      );
      assert.deepInclude(refused, { _tag: "REPOSITORY_IN_USE", branches: ["main"] });
      assert.lengthOf(quark.asked, 0);
      assert.strictEqual(git(clone, "rev-parse", "HEAD"), mine);
    }),
  );

  it.effect("stay with changed files and say so, then say the rewrite once they are clean", () =>
    Effect.gen(function* () {
      const { clone, files, refetch } = yield* atRewrite();
      yield* write(clone, { "README.md": "a local edit\n" });
      const before = kept(clone);
      yield* refetch;
      assert.deepStrictEqual(kept(clone), before);
      assert.deepStrictEqual(yield* files, {
        _tag: "behind",
        reason: "The clone has changed or staged files.",
      });
      git(clone, "checkout", "--", "README.md");
      yield* refetch;
      assert.deepStrictEqual(yield* files, REWRITTEN);
    }),
  );

  // The names the follow of lane 2 took for its own: a remote's default
  // branch, and the person's own branches, whatever they are called.
  it.effect(
    "leave a default branch named code.following-origin and the person's branches as they are",
    () =>
      Effect.gen(function* () {
        const { outside, refetch } = refetching();
        const { quark } = yield* withCode({}, outside);
        const origin = yield* originRepo();
        git(origin, "branch", "-m", "main", "code.following-origin");
        const repository = yield* cloned(quark, origin);
        const clone = join(quark.dataDir, "c", repository.id);
        git(clone, "branch", "code-following-origin");
        git(clone, "branch", "mine", "HEAD");
        yield* commit(origin, { "README.md": "second\n" }, "second");
        yield* refetch(quark, repository.id);
        git(origin, "reset", "--quiet", "--hard", "HEAD~1");
        yield* commit(origin, { "README.md": "rewritten\n" }, "rewritten");
        const before = kept(clone);
        yield* refetch(quark, repository.id);
        assert.deepStrictEqual(kept(clone), before);
        assert.strictEqual(before.head, "refs/heads/code.following-origin");
        assert.deepStrictEqual(
          (yield* quark.read(repositoriesService.syncRecords))[repository.id]?.files?.files,
          REWRITTEN,
        );
      }),
  );
});

describe("Where a clone came from", () => {
  // The reviewer's reproduction: a local commit grafted under the remote's
  // tip, its files kept behind by a collision, then the graft gone and the
  // remote rewritten. Believed, the commit would read as the remote's.
  it.effect.each(["replace ref", "grafts file"] as const)(
    "a %s that makes a local commit look like the remote's is not believed",
    (kind) =>
      Effect.gen(function* () {
        const { outside, refetch } = refetching();
        const { quark, repository, origin } = yield* withRepository({}, {}, outside);
        const clone = join(quark.dataDir, "c", repository.id);
        yield* commit(clone, { "local.txt": "only here\n" }, "mine");
        const mine = git(clone, "rev-parse", "HEAD");
        yield* commit(origin, { "incoming.txt": "remote\n" }, "second");
        git(clone, "fetch", "--quiet", "origin");
        const tip = git(clone, "rev-parse", "origin/main");
        if (kind === "replace ref") git(clone, "replace", "--graft", tip, mine);
        else writeFileSync(join(clone, ".git", "info", "grafts"), `${tip} ${mine}\n`);
        yield* write(clone, { "incoming.txt": "in the way\n" });
        yield* refetch(quark, repository.id);
        const record = Effect.map(
          quark.read(repositoriesService.syncRecords),
          (records) => records[repository.id]?.files,
        );
        assert.notStrictEqual((yield* record)?.fromOrigin, mine);
        if (kind === "replace ref") git(clone, "replace", "-d", tip);
        else rmSync(join(clone, ".git", "info", "grafts"));
        rmSync(join(clone, "incoming.txt"));
        git(origin, "reset", "--quiet", "--hard", "HEAD~1");
        yield* commit(origin, { "README.md": "rewritten\n" }, "rewritten");
        yield* refetch(quark, repository.id);
        assert.strictEqual(git(clone, "rev-parse", "HEAD"), mine);
        assert.deepStrictEqual((yield* record)?.files, {
          _tag: "behind",
          reason: "The clone has commits of its own.",
        });
      }),
  );

  it.effect("a read that fails keeps it, so a later rewrite still says so", () =>
    Effect.gen(function* () {
      let clone: string | undefined;
      let broken = false;
      let saved: Buffer | undefined;
      const index = (at: string) => join(at, ".git", "index");
      // The index unreadable as the look reads the files, after the fetch.
      const { files, refetch, ...rest } = yield* atRewrite({
        gitWaits: (args) =>
          args[0] === "status" && !broken && clone !== undefined
            ? Effect.sync(() => {
                broken = true;
                saved = readFileSync(index(clone ?? ""));
                writeFileSync(index(clone ?? ""), "not an index");
              })
            : undefined,
      });
      clone = rest.clone;
      yield* refetch;
      assert.strictEqual((yield* files)?._tag, "unread");
      if (saved !== undefined) writeFileSync(index(rest.clone), saved);
      yield* refetch;
      assert.deepStrictEqual(yield* files, REWRITTEN);
    }),
  );
});

describe("Code's moves of a clone", () => {
  it.effect("run none of the clone's hooks on a fast-forward", () =>
    Effect.gen(function* () {
      const marks = join(yield* tempDir, "marks");
      const { outside, refetch } = refetching();
      const { quark, repository, origin } = yield* withRepository({}, {}, outside);
      const clone = join(quark.dataDir, "c", repository.id);
      for (const hook of ["post-merge", "post-checkout", "reference-transaction"]) {
        const file = join(clone, ".git", "hooks", hook);
        writeFileSync(file, `#!/bin/sh\necho ${hook} >> "${marks}"\n`);
        chmodSync(file, 0o755);
      }
      yield* commit(origin, { "README.md": "forward\n" }, "forward");
      yield* refetch(quark, repository.id);
      assert.strictEqual(readFileSync(join(clone, "README.md"), "utf8"), "forward\n");
      assert.isFalse(existsSync(marks));
      // The hooks are live: Git run as a person runs them.
      git(clone, "switch", "--quiet", "-c", "a-person's-branch");
      assert.include(readFileSync(marks, "utf8"), "post-checkout");
    }),
  );
});
