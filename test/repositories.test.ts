// Repositories as the window and agents meet them: added by address or made
// here, cloned behind the call, tried again, cloned again, removed, and the
// person's trust in what they let run.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { SYNC_MS } from "../src/domain/sync/sync.ts";
import { threadListService } from "../src/list/service.ts";
import { repositoriesService } from "../src/repositories/service.ts";
import type { RepositoryId } from "../src/stored/ids.ts";
import { threadsService } from "../src/threads/service.ts";
import { tempDir } from "./domain/testing.ts";
import { startCode } from "./harness.ts";
import {
  type Code,
  commit,
  git,
  holding,
  originRepo,
  refetching,
  startedIn,
  unnamed,
  withRepository as withClone,
} from "./threads-testing.ts";

const idle = (quark: Code) =>
  quark.until(repositoriesService.progress, (progress) => progress.length === 0);

/** Waits until the repository's last sync ended well. */
const fetched = (quark: Code, id: RepositoryId) =>
  quark.until(
    repositoriesService.syncRecords,
    (records) => (records[id]?.fetchedAt ?? null) !== null,
  );

describe("Adding a repository", () => {
  it.effect("by its address: listed at once, cloned behind the call, named from the address", () =>
    Effect.gen(function* () {
      const origin = yield* originRepo({ "README.md": "hello\n" });
      const cloning = yield* Deferred.make<void>();
      const { quark } = yield* startCode({
        gitWaits: (args) => (args[0] === "clone" ? Deferred.await(cloning) : undefined),
      });
      const added = yield* quark.call(repositoriesService.clone, { source: ` ${origin} ` });
      assert.deepStrictEqual(added.source, { _tag: "remote", url: origin });
      assert.strictEqual(added.title, basename(origin));
      assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), [added]);
      // The clone shows while it runs, and a second ask waits its turn.
      yield* quark.until(repositoriesService.progress, (progress) =>
        progress.some((each) => each.repositoryId === added.id),
      );
      const busy = yield* Effect.flip(quark.call(repositoriesService.retry, { id: added.id }));
      assert.strictEqual(busy._tag, "REPOSITORY_BUSY");
      yield* Deferred.succeed(cloning, undefined);
      const records = yield* fetched(quark, added.id);
      assert.isNull(records[added.id]?.failure);
      yield* idle(quark);
      const folder = join(quark.dataDir, "c", added.id);
      assert.strictEqual(git(folder, "remote", "get-url", "origin"), origin);
      assert.strictEqual(git(folder, "log", "-1", "--format=%s"), "first");
      // It is all still there after Code starts again.
      yield* quark.restart;
      assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), [added]);
      assert.isNotNull((yield* quark.read(repositoriesService.syncRecords))[added.id]?.fetchedAt);
    }),
  );

  it.effect(
    "a folder on this computer that isn't a repository, or isn't there, is refused in Code's words",
    () =>
      Effect.gen(function* () {
        const { quark } = yield* startCode({});
        const plain = yield* tempDir;
        writeFileSync(join(plain, "notes.txt"), "not a repository\n");
        const missing = join(plain, "nothing-here");
        const notRepository = yield* Effect.flip(
          quark.call(repositoriesService.clone, { source: plain }),
        );
        assert.deepInclude(notRepository, { _tag: "SOURCE_NOT_A_REPOSITORY", path: plain });
        assert.strictEqual(notRepository.message, `${plain} isn't a Git repository.`);
        const nothing = yield* Effect.flip(
          quark.call(repositoriesService.clone, { source: `file://${missing}` }),
        );
        assert.deepInclude(nothing, { _tag: "SOURCE_MISSING", path: missing });
        assert.include(nothing.message, "does not exist");
        // Refused before anything is made: no row to remove.
        assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), []);
      }),
  );

  it.effect(
    "a folder's own Git name and email go with its copy, and nothing else of its settings",
    () =>
      Effect.gen(function* () {
        const origin = yield* originRepo({ "README.md": "hello\n" });
        git(origin, "config", "user.name", "Ada Lovelace");
        git(origin, "config", "user.email", "ada@example.invalid");
        git(origin, "config", "core.hooksPath", "elsewhere");
        const { quark } = yield* startCode();
        const added = yield* quark.call(repositoriesService.clone, { source: origin });
        yield* fetched(quark, added.id);
        yield* idle(quark);
        const folder = join(quark.dataDir, "c", added.id);
        assert.strictEqual(git(folder, "config", "--local", "--get", "user.name"), "Ada Lovelace");
        assert.strictEqual(
          git(folder, "config", "--local", "--get", "user.email"),
          "ada@example.invalid",
        );
        assert.throws(() => git(folder, "config", "--local", "--get", "core.hooksPath"));
        // An address elsewhere, or a folder without its own, gives the copy none.
        const plain = yield* originRepo({ "README.md": "plain\n" });
        const other = yield* quark.call(repositoriesService.clone, { source: plain });
        yield* fetched(quark, other.id);
        yield* idle(quark);
        assert.throws(() =>
          git(join(quark.dataDir, "c", other.id), "config", "--local", "--get", "user.name"),
        );
      }),
  );

  it.effect.skipIf(process.platform === "win32")(
    "a folder inside another repository is looked at without that repository's settings running",
    () =>
      Effect.gen(function* () {
        const parent = yield* originRepo({ "README.md": "parent\n" });
        const marker = join(yield* tempDir, "ran");
        const nested = join(parent, "nested");
        mkdirSync(nested);
        writeFileSync(join(nested, "notes.txt"), "not a repository\n");
        git(parent, "config", "url.ssh://example.invalid/x.insteadOf", nested);
        git(parent, "config", "core.sshCommand", `touch '${marker}'; false`);
        const { quark } = yield* startCode({});
        const refused = yield* Effect.flip(
          quark.call(repositoriesService.clone, { source: nested }),
        );
        assert.strictEqual(refused._tag, "SOURCE_NOT_A_REPOSITORY");
        assert.isFalse(existsSync(marker));
      }),
  );

  it.effect("an address already in Code, or one carrying a password, is refused", () =>
    Effect.gen(function* () {
      const { quark, origin, repository } = yield* withClone();
      const again = yield* Effect.flip(quark.call(repositoriesService.clone, { source: origin }));
      assert.strictEqual(again._tag, "REPOSITORY_EXISTS");
      assert.strictEqual("title" in again && again.title, repository.title);
      const secret = yield* Effect.flip(
        quark.call(repositoriesService.clone, { source: "https://me:secret@example.com/a.git" }),
      );
      assert.strictEqual(secret._tag, "SOURCE_INVALID");
      assert.strictEqual("reason" in secret && secret.reason, "credentials");
      assert.strictEqual((yield* quark.read(repositoriesService.repositories)).length, 1);
    }),
  );

  it.effect("a clone that fails keeps Git's words, and Try again clones it once it is there", () =>
    Effect.gen(function* () {
      const source = yield* originRepo();
      // Its first clone fails as Git says; Try again finds it there.
      let failing = true;
      const { quark } = yield* startCode({
        gitFails: (args) =>
          failing && args[0] === "clone"
            ? `fatal: repository '${source}' does not exist`
            : undefined,
      });
      const added = yield* quark.call(repositoriesService.clone, { source });
      const records = yield* quark.until(
        repositoriesService.syncRecords,
        (now) => now[added.id]?.failure != null,
      );
      const failure = records[added.id]?.failure;
      assert.strictEqual(failure?.code, "GIT_REPO_NOT_FOUND");
      assert.include(failure?.output, "does not exist");
      assert.isNull(records[added.id]?.fetchedAt);
      assert.isFalse(existsSync(join(quark.dataDir, "c", added.id)));
      yield* idle(quark);
      failing = false;
      yield* quark.call(repositoriesService.retry, { id: added.id });
      const fixed = yield* fetched(quark, added.id);
      assert.isNull(fixed[added.id]?.failure);
      assert.isTrue(existsSync(join(quark.dataDir, "c", added.id, ".git")));
      yield* idle(quark);
    }),
  );

  it.effect("one made here has no remote, nothing to fetch, and a thread can start in it", () =>
    Effect.gen(function* () {
      const { quark } = yield* startCode({}, { generate: unnamed });
      const made = yield* quark.call(repositoriesService.create, { title: "Notes" });
      assert.deepStrictEqual(made.source, { _tag: "created" });
      const folder = join(quark.dataDir, "c", made.id);
      assert.strictEqual(git(folder, "symbolic-ref", "HEAD"), "refs/heads/main");
      assert.strictEqual(git(folder, "remote"), "");
      for (const ref of [repositoriesService.retry, repositoriesService.cloneAgain]) {
        const refused = yield* Effect.flip(quark.call(ref, { id: made.id }));
        assert.strictEqual(refused._tag, "NO_REMOTE");
      }
      yield* quark.permit("start-threads", true);
      const [id] = startedIn(
        yield* quark.call(threadListService.startThread, {
          repositoryId: made.id,
          message: "Start notes",
        }),
      );
      const [thread] = yield* quark.until(
        threadsService.threads,
        (rows) => rows[0]?.id === id && rows[0]?.repositories[0]?.setup != null,
      );
      const [membership] = thread?.repositories ?? [];
      assert.strictEqual(membership?.setup?._tag, "done");
      const worktree = join(quark.dataDir, "t", id ?? "", membership?.folder ?? "");
      // Its first commit was made for the thread's branch to start from.
      assert.strictEqual(git(worktree, "rev-parse", "HEAD"), git(folder, "rev-parse", "main"));
    }),
  );
});

describe("A repository being made here", () => {
  it.effect("when a stop arrives is made whole: its folder and its row", () =>
    Effect.gen(function* () {
      const making = yield* Deferred.make<void>();
      const made = yield* Deferred.make<void>();
      const { quark } = yield* startCode({
        gitWaits: (args) =>
          args[0] === "init"
            ? Effect.andThen(Deferred.succeed(making, undefined), Deferred.await(made))
            : undefined,
      });
      const creating = yield* Effect.forkChild(
        quark.call(repositoriesService.create, { title: "Notes" }),
      );
      yield* Deferred.await(making);
      creating.interruptUnsafe();
      yield* Deferred.succeed(made, undefined);
      yield* Fiber.await(creating);
      const [row] = yield* quark.read(repositoriesService.repositories);
      assert.strictEqual(row?.title, "Notes");
      assert.strictEqual(
        git(join(quark.dataDir, "c", row?.id ?? ""), "symbolic-ref", "HEAD"),
        "refs/heads/main",
      );
    }),
  );
});

describe("A repository's folder", () => {
  it.effect("is Code's clone of it, where a worktree's ignored files are copied from", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withClone();
      assert.strictEqual(
        yield* quark.call(repositoriesService.folder, { id: repository.id }),
        join(quark.dataDir, "c", repository.id),
      );
      const gone = yield* Effect.flip(
        quark.call(repositoriesService.folder, { id: "rnothere0000" as RepositoryId }),
      );
      assert.strictEqual(gone._tag, "REPOSITORY_NOT_FOUND");
    }),
  );
});

describe("A repository threads work in", () => {
  it.effect(
    "isn't cloned again or removed while a thread works in it, its worktree made or only planned",
    () =>
      Effect.gen(function* () {
        const making = yield* Deferred.make<void>();
        const { quark, repository } = yield* withClone(
          {},
          { answer: () => "confirmed" },
          {
            gitWaits: (args) =>
              args[0] === "worktree" && args[1] === "add" ? Deferred.await(making) : undefined,
          },
        );
        yield* quark.permit("start-threads", true);
        const [id] = startedIn(
          yield* quark.call(threadListService.startThread, {
            repositoryId: repository.id,
            message: "Fix the login page",
          }),
        );
        const refusals = Effect.all([
          Effect.flip(quark.call(repositoriesService.cloneAgain, { id: repository.id })),
          Effect.flip(quark.call(repositoriesService.remove, { id: repository.id })),
        ]);
        const planned = yield* quark.read(threadsService.threads);
        assert.strictEqual(planned[0]?.repositories[0]?.worktree._tag, "planned");
        for (const refused of yield* refusals) {
          assert.strictEqual(refused._tag, "REPOSITORY_IN_USE");
          assert.deepStrictEqual("threads" in refused && refused.threads, ["Fix the login page"]);
        }
        yield* Deferred.succeed(making, undefined);
        yield* quark.until(
          threadsService.threads,
          (rows) => rows.find((row) => row.id === id)?.repositories[0]?.setup != null,
        );
        for (const refused of yield* refusals)
          assert.strictEqual(refused._tag, "REPOSITORY_IN_USE");
        // Nothing was asked, and the clone is as it was.
        assert.strictEqual(quark.asked.length, 0);
        assert.strictEqual((yield* quark.read(repositoriesService.repositories)).length, 1);
        assert.isTrue(existsSync(join(quark.dataDir, "c", repository.id, ".git")));
      }),
  );

  it.effect("unused, Clone again puts a fresh clone in the old one's place", () =>
    Effect.gen(function* () {
      const { outside, through } = holding("clone");
      const { quark, repository } = yield* withClone({}, {}, outside);
      const folder = join(quark.dataDir, "c", repository.id);
      const marker = join(folder, ".git", "old-clone");
      writeFileSync(marker, "");
      yield* through(
        quark,
        repository.id,
        quark.call(repositoriesService.cloneAgain, { id: repository.id }),
      );
      assert.isFalse(existsSync(marker));
      assert.strictEqual(git(folder, "log", "-1", "--format=%s"), "first");
    }),
  );
});

describe("Several clones at once", () => {
  it.effect(
    "four run and show, the fifth waits last; one cancelled makes way; another repository is removed meanwhile",
    () =>
      Effect.gen(function* () {
        const cloning = yield* Deferred.make<void>();
        let hold = false;
        const { quark, repository } = yield* withClone(
          {},
          { answer: () => "confirmed" },
          {
            gitWaits: (args) => (hold && args[0] === "clone" ? Deferred.await(cloning) : undefined),
          },
        );
        hold = true;
        const added = yield* Effect.forEach(["a", "b", "c", "d", "e"], (name) =>
          Effect.flatMap(originRepo({ [name]: name }), (source) =>
            quark.call(repositoriesService.clone, { source }),
          ),
        );
        const ids = added.map(({ id }) => id);
        /** Waits until these run and those wait, shown in this order. */
        const shown = (running: readonly RepositoryId[], waiting: readonly RepositoryId[]) =>
          quark.until(
            repositoriesService.progress,
            (all) =>
              all.map((each) => each.repositoryId).join() === [...running, ...waiting].join() &&
              all.every(
                (each) => (each.stage._tag === "waiting") === waiting.includes(each.repositoryId),
              ),
          );
        yield* shown(ids.slice(0, 4), ids.slice(4));
        yield* quark.call(repositoriesService.cancelClone, { id: added[1]?.id ?? repository.id });
        const left = ids.filter((_, at) => at !== 1);
        yield* shown(left, []);
        // Four run: the removal has its turn once one of them has made way.
        const removing = yield* Effect.forkChild(
          quark.call(repositoriesService.remove, { id: repository.id }),
        );
        yield* quark.call(repositoriesService.cancelClone, { id: added[2]?.id ?? repository.id });
        yield* Fiber.join(removing);
        assert.isFalse(existsSync(join(quark.dataDir, "c", repository.id)));
        yield* Deferred.succeed(cloning, undefined);
        yield* idle(quark);
        const kept = left.filter((id) => id !== added[2]?.id);
        assert.deepStrictEqual(
          (yield* quark.read(repositoriesService.repositories)).map(({ id }) => id),
          kept,
        );
        for (const id of kept) assert.isTrue(existsSync(join(quark.dataDir, "c", id, ".git")));
      }),
  );
});

describe("Removing a repository", () => {
  /** A commit only the clone has, on a branch of its own. */
  const onlyInClone = (clone: string, branch: string) => {
    const made = git(
      clone,
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@t",
      "commit-tree",
      "HEAD^{tree}",
      "-p",
      "HEAD",
      "-m",
      "mine",
    );
    git(clone, "update-ref", `refs/heads/${branch}`, made);
  };

  it.effect("whose first clone failed says on its card that nothing is deleted", () =>
    Effect.gen(function* () {
      const source = yield* originRepo();
      const { quark } = yield* startCode(
        {
          gitFails: (args) =>
            args[0] === "clone" ? `fatal: repository '${source}' does not exist` : undefined,
        },
        { answer: () => "confirmed" },
      );
      const added = yield* quark.call(repositoriesService.clone, { source });
      yield* quark.until(
        repositoriesService.syncRecords,
        (records) => records[added.id]?.failure != null,
      );
      yield* idle(quark);
      yield* quark.call(repositoriesService.remove, { id: added.id });
      assert.strictEqual(
        quark.asked[0]?.input.summary,
        "Code has no clone of it: it only leaves Code's list.",
      );
      assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), []);
    }),
  );

  it.effect("names on its card each branch with commits its remote doesn't have", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withClone({}, { answer: () => "cancelled" });
      const clone = join(quark.dataDir, "c", repository.id);
      onlyInClone(clone, "mine");
      yield* Effect.flip(quark.call(repositoriesService.remove, { id: repository.id }));
      assert.deepStrictEqual(quark.asked[0]?.input.rows, [
        { label: "mine", value: "1 commit not on its remote", warn: true },
      ]);
    }),
  );

  it.effect("names a file only its clone has, and is refused when it changed on the card", () =>
    Effect.gen(function* () {
      let clone = "";
      let answer: () => Effect.Effect<"confirmed" | "cancelled"> = () =>
        Effect.succeed("cancelled");
      const { quark, repository } = yield* withClone({}, { answer: () => answer() });
      clone = join(quark.dataDir, "c", repository.id);
      // An ignored .env the worktrees copy: on no remote.
      writeFileSync(join(clone, ".git", "info", "exclude"), ".env\n");
      writeFileSync(join(clone, ".env"), "TOKEN=mine\n");
      yield* Effect.flip(quark.call(repositoriesService.remove, { id: repository.id }));
      assert.deepStrictEqual(quark.asked[0]?.input.rows, [
        { label: "Only in the clone", value: '".env"', warn: true },
      ]);
      answer = () =>
        Effect.sync(() => {
          writeFileSync(join(clone, ".env"), "TOKEN=changed\n");
          return "confirmed" as const;
        });
      const refused = yield* Effect.flip(
        quark.call(repositoriesService.remove, { id: repository.id }),
      );
      assert.strictEqual(refused._tag, "REPOSITORY_CHANGED");
      assert.strictEqual(readFileSync(join(clone, ".env"), "utf8"), "TOKEN=changed\n");
    }),
  );

  it.effect("refuses rather than remove more of the clone's own files than it reads", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withClone({}, { answer: () => "confirmed" });
      const clone = join(quark.dataDir, "c", repository.id);
      mkdirSync(join(clone, "notes"));
      for (let n = 0; n <= 2_000; n += 1) writeFileSync(join(clone, "notes", `${n}.md`), "");
      const refused = yield* Effect.flip(
        quark.call(repositoriesService.remove, { id: repository.id }),
      );
      assert.strictEqual(refused._tag, "CLONE_TOO_LARGE");
      assert.isTrue(existsSync(join(clone, "notes", "2000.md")));
      assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), [repository]);
    }),
  );

  it.effect("is refused when a commit was made in its clone while the card was open", () =>
    Effect.gen(function* () {
      let clone = "";
      const { quark, repository } = yield* withClone(
        {},
        {
          answer: () =>
            Effect.sync(() => {
              onlyInClone(clone, "late");
              return "confirmed" as const;
            }),
        },
      );
      clone = join(quark.dataDir, "c", repository.id);
      const refused = yield* Effect.flip(
        quark.call(repositoriesService.remove, { id: repository.id }),
      );
      assert.strictEqual(refused._tag, "REPOSITORY_CHANGED");
      assert.isNotEmpty(git(clone, "rev-parse", "refs/heads/late"));
      assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), [repository]);
    }),
  );

  it.effect(
    "asks by its name; yes deletes its row, its sync record and its clone, no keeps them",
    () =>
      Effect.gen(function* () {
        let answer: "confirmed" | "cancelled" = "cancelled";
        const { quark, origin, repository } = yield* withClone({}, { answer: () => answer });
        const folder = join(quark.dataDir, "c", repository.id);
        const declined = yield* Effect.flip(
          quark.call(repositoriesService.remove, { id: repository.id }),
        );
        assert.strictEqual(declined._tag, "DECLINED");
        assert.strictEqual(quark.asked[0]?.input.title, `Remove ${repository.title}?`);
        assert.isTrue(existsSync(join(folder, ".git")));
        assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), [repository]);
        assert.isDefined((yield* quark.read(repositoriesService.syncRecords))[repository.id]);
        answer = "confirmed";
        yield* quark.call(repositoriesService.remove, { id: repository.id });
        assert.isFalse(existsSync(folder));
        assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), []);
        assert.deepStrictEqual(yield* quark.read(repositoriesService.syncRecords), {});
        // The origin is nobody's to delete, and the repository stays gone after a restart.
        assert.isTrue(existsSync(join(origin, ".git")));
        yield* quark.restart;
        assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), []);
        const gone = yield* Effect.flip(
          quark.call(repositoriesService.retry, { id: repository.id }),
        );
        assert.strictEqual(gone._tag, "REPOSITORY_NOT_FOUND");
      }),
  );

  it.effect(
    "what a removal couldn't finish deleting goes when Code starts; a clone with no row never does",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withClone();
        yield* quark.stop;
        const clones = join(quark.dataDir, "c");
        // A removal renames the clone before it deletes it; a row can be lost where commits aren't.
        mkdirSync(join(clones, ".removed-rleftover001", ".git"), { recursive: true });
        mkdirSync(join(clones, "rnorowatall1", ".git"), { recursive: true });
        yield* quark.restart;
        assert.deepStrictEqual(readdirSync(clones).sort(), ["rnorowatall1", repository.id].sort());
      }),
  );

  it.effect(
    "waits for a background fetch of it to end, and leaves no record and no clone behind it",
    () =>
      Effect.gen(function* () {
        const fetching = yield* Deferred.make<void>();
        const ended = yield* Deferred.make<void>();
        const answered = yield* Deferred.make<void>();
        let background = false;
        const { quark, repository } = yield* withClone(
          {},
          { answer: () => Effect.as(Deferred.succeed(answered, undefined), "confirmed" as const) },
          {
            gitWaits: (args) =>
              background && args[0] === "fetch"
                ? Effect.andThen(Deferred.succeed(fetching, undefined), Deferred.await(ended))
                : undefined,
          },
        );
        const folder = join(quark.dataDir, "c", repository.id);
        // Old enough for the background to fetch it, which nobody asked for.
        background = true;
        yield* TestClock.adjust(SYNC_MS);
        yield* Deferred.await(fetching);
        const removing = yield* Effect.forkChild(
          quark.call(repositoriesService.remove, { id: repository.id }),
        );
        // Asked at once; after the yes, the clone is read again in the sync
        // lane, so nothing goes until the fetch in it ends.
        yield* Deferred.await(answered);
        assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), [repository]);
        assert.isTrue(existsSync(join(folder, ".git")));
        yield* Deferred.succeed(ended, undefined);
        yield* Fiber.join(removing);
        yield* idle(quark);
        assert.isFalse(existsSync(folder));
        assert.deepStrictEqual(yield* quark.read(repositoriesService.syncRecords), {});
      }),
  );
});

describe("Trusting a repository", () => {
  const SETUP = "echo set up > set-up.txt";
  const TEXT = JSON.stringify({ setup: SETUP, teardown: "echo bye" });

  it.effect("shows its commands and trusts exactly that text on yes", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withClone(
        { ".matter/code.json": TEXT },
        { answer: () => "confirmed" },
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const [asked] = quark.asked;
      assert.strictEqual(asked?.input.title, `Trust ${repository.title}?`);
      assert.deepStrictEqual(
        asked?.input.rows?.map((row) => [row.label, row.value]),
        [
          ["Setup, in each new worktree", SETUP],
          ["Teardown, before one is removed", "echo bye"],
        ],
      );
      assert.deepStrictEqual(asked?.input.details?.items[0]?.body, TEXT);
      const [row] = yield* quark.read(repositoriesService.repositories);
      assert.deepStrictEqual(row?.trust, {
        _tag: "commands",
        hash: createHash("sha256").update(TEXT).digest("hex"),
      });
      // What is trusted already is answered without asking.
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      assert.strictEqual(quark.asked.length, 1);
    }),
  );

  it.effect("a changed commands file is untrusted again: its setup waits for a new yes", () =>
    Effect.gen(function* () {
      const { outside, refetch } = refetching();
      const { quark, origin, repository } = yield* withClone(
        { ".matter/code.json": TEXT },
        { answer: () => "confirmed" },
        outside,
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const changed = JSON.stringify({ setup: "echo changed > set-up.txt" });
      yield* commit(origin, { ".matter/code.json": changed });
      yield* refetch(quark, repository.id);
      yield* quark.permit("start-threads", true);
      const [id] = startedIn(
        yield* quark.call(threadListService.startThread, {
          repositoryId: repository.id,
          message: "Go",
        }),
      );
      const [thread] = yield* quark.until(
        threadsService.threads,
        (rows) => rows[0]?.repositories[0]?.setup != null,
      );
      const membership = thread?.repositories[0];
      assert.deepStrictEqual(membership?.setup, { _tag: "done", command: "untrusted", notes: [] });
      const marker = join(quark.dataDir, "t", id ?? "", membership?.folder ?? "", "set-up.txt");
      assert.isFalse(existsSync(marker));
      // Asked again, with the new text, the setup runs.
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      assert.strictEqual(quark.asked.length, 2);
      assert.strictEqual(quark.asked[1]?.input.rows?.[0]?.value, "echo changed > set-up.txt");
      yield* quark.call(threadsService.runSetup, { membershipId: membership?.id ?? ("" as never) });
      yield* quark.until(threadsService.threads, (rows) => {
        const setup = rows[0]?.repositories[0]?.setup;
        return setup?._tag === "done" && setup.command === "ran";
      });
      assert.strictEqual(readFileSync(marker, "utf8").trim(), "changed");
    }),
  );

  it.effect("no keeps it untrusted, and stores nothing", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withClone(
        { ".matter/code.json": TEXT },
        { answer: () => "cancelled" },
      );
      const declined = yield* Effect.flip(
        quark.call(repositoriesService.trust, { id: repository.id }),
      );
      assert.strictEqual(declined._tag, "DECLINED");
      const [row] = yield* quark.read(repositoriesService.repositories);
      assert.deepStrictEqual(row?.trust, { _tag: "untrusted" });
      yield* quark.restart;
      assert.deepStrictEqual((yield* quark.read(repositoriesService.repositories))[0]?.trust, {
        _tag: "untrusted",
      });
    }),
  );

  it.effect("with no commands or hooks, trust records it without asking an empty card", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withClone({}, { answer: () => "confirmed" });
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      assert.lengthOf(quark.asked, 0);
      const [row] = yield* quark.read(repositoriesService.repositories);
      assert.deepStrictEqual(row?.trust, { _tag: "repository" });
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      assert.strictEqual(quark.asked.length, 0);
    }),
  );
});

describe("A clone's own Git settings", () => {
  /** A setting's digest, as its trust is kept: of the bytes Git lists for it. */
  const digestOf = (key: string, value: string) =>
    createHash("sha256").update(`${key}\n${value}`).digest("hex");

  it.effect(
    "beyond the ones Git writes are asked about first, by name and value, and trusted exactly as shown",
    () =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withClone({}, { answer: () => "confirmed" });
        const folder = join(quark.dataDir, "c", repository.id);
        git(folder, "config", "filter.x.clean", "cat");
        yield* quark.call(repositoriesService.trust, { id: repository.id });
        const [settings] = quark.asked;
        assert.strictEqual(settings?.input.title, `Trust ${repository.title}'s Git settings?`);
        assert.deepStrictEqual(
          settings?.input.rows?.map((row) => [row.label, row.value]),
          [["Settings", "filter.x.clean"]],
        );
        assert.strictEqual(settings?.input.details?.items[0]?.body, 'filter.x.clean="cat"');
        // No empty card follows for a repository without commands.
        const [row] = yield* quark.read(repositoriesService.repositories);
        assert.deepStrictEqual(row?.trustedSettings, [digestOf("filter.x.clean", "cat")]);
        yield* quark.call(repositoriesService.trust, { id: repository.id });
        assert.strictEqual(quark.asked.length, 1);
        // Changed since, they are asked about again, and only they.
        git(folder, "config", "filter.x.clean", "tr a b");
        yield* quark.call(repositoriesService.trust, { id: repository.id });
        assert.strictEqual(quark.asked.length, 2);
        assert.strictEqual(
          quark.asked[1]?.input.details?.items[0]?.body,
          'filter.x.clean="tr a b"',
        );
        // The value trusted before is trusted no longer.
        assert.deepStrictEqual(
          (yield* quark.read(repositoriesService.repositories))[0]?.trustedSettings,
          [digestOf("filter.x.clean", "tr a b")],
        );
      }),
  );

  it.effect("are asked about with no URL's userinfo, in a name or a value", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withClone({}, { answer: () => "confirmed" });
      const folder = join(quark.dataDir, "c", repository.id);
      git(
        folder,
        "config",
        "url.https://user:secret@example.invalid/.insteadOf",
        "https://token@example.invalid/x/",
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const [settings] = quark.asked;
      assert.deepStrictEqual(
        settings?.input.rows?.map((row) => [row.label, row.value]),
        [["Settings", "url.https://example.invalid/.insteadof"]],
      );
      assert.strictEqual(
        settings?.input.details?.items[0]?.body,
        'url.https://example.invalid/.insteadof="https://example.invalid/x/"',
      );
      assert.notInclude(JSON.stringify(settings?.input), "secret");
      assert.notInclude(JSON.stringify(settings?.input), "token@");
    }),
  );

  it.effect("the person declines stay untrusted, and its commands are never read", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withClone(
        { ".matter/code.json": JSON.stringify({ setup: "make" }) },
        { answer: () => "cancelled" },
      );
      git(join(quark.dataDir, "c", repository.id), "config", "core.pager", "less");
      const declined = yield* Effect.flip(
        quark.call(repositoriesService.trust, { id: repository.id }),
      );
      assert.strictEqual(declined._tag, "DECLINED");
      // One question, about the settings: the commands weren't reached.
      assert.deepStrictEqual(
        quark.asked.map((asked) => asked.input.title),
        [`Trust ${repository.title}'s Git settings?`],
      );
      assert.deepStrictEqual(
        (yield* quark.read(repositoriesService.repositories))[0]?.trustedSettings,
        [],
      );
    }),
  );

  /** Asks for a fetch Git refuses, and answers the refusal once it is on the record. */
  const refusedFetch = (quark: Code, id: RepositoryId) =>
    Effect.gen(function* () {
      yield* quark.call(repositoriesService.retry, { id });
      const records = yield* quark.until(
        repositoriesService.syncRecords,
        (all) => all[id]?.failure != null,
      );
      return records[id]?.failure;
    });

  it.effect(
    "stop Code's Git there until they are trusted: a fetch is refused by name, then goes through",
    () =>
      Effect.gen(function* () {
        const { outside, refetch } = refetching();
        const { quark, origin, repository } = yield* withClone(
          {},
          { answer: () => "confirmed" },
          outside,
        );
        const folder = join(quark.dataDir, "c", repository.id);
        git(folder, "config", "madeup.setting", "1");
        yield* commit(origin, { "later.txt": "later\n" });
        const before = git(folder, "rev-parse", "origin/main");
        const refused = yield* refusedFetch(quark, repository.id);
        assert.strictEqual(refused?.code, "GIT_SETTINGS_UNTRUSTED");
        assert.strictEqual(git(folder, "rev-parse", "origin/main"), before);
        yield* quark.call(repositoriesService.trust, { id: repository.id });
        yield* refetch(quark, repository.id);
        assert.isNull((yield* quark.read(repositoriesService.syncRecords))[repository.id]?.failure);
        assert.notStrictEqual(git(folder, "rev-parse", "origin/main"), before);
      }),
  );

  it.effect.each([
    ["pointed at another address", "remote.origin.url", "elsewhere"],
    ["told to fetch over its local branches", "remote.origin.fetch", "+refs/heads/*:refs/heads/*"],
  ] as const)("a clone %s is refused its fetch", ([, key, value]) =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withClone();
      const elsewhere = yield* originRepo({ "OTHER.md": "other\n" });
      const folder = join(quark.dataDir, "c", repository.id);
      const mine = git(folder, "rev-parse", "origin/main");
      git(folder, "config", key, value === "elsewhere" ? elsewhere : value);
      const refused = yield* refusedFetch(quark, repository.id);
      assert.strictEqual(refused?.code, "GIT_SETTINGS_UNTRUSTED");
      assert.strictEqual(git(folder, "rev-parse", "origin/main"), mine);
      assert.strictEqual(git(folder, "rev-parse", "main"), mine);
    }),
  );
});

describe("A worktree's own Git settings", () => {
  it.effect("are asked about with the clone's, and trusted, let Git work in that worktree", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withClone({}, { answer: () => "confirmed" });
      yield* quark.permit("start-threads", true);
      const [id] = startedIn(
        yield* quark.call(threadListService.startThread, {
          repositoryId: repository.id,
          message: "Go",
        }),
      );
      const [thread] = yield* quark.until(
        threadsService.threads,
        (rows) => rows[0]?.repositories[0]?.setup != null,
      );
      const membership = thread?.repositories[0];
      const worktree = join(quark.dataDir, "t", id ?? "", membership?.folder ?? "");
      // Settings of the worktree alone, as sparse checkout writes them.
      git(join(quark.dataDir, "c", repository.id), "config", "extensions.worktreeConfig", "true");
      git(worktree, "config", "--worktree", "core.sparseCheckout", "true");
      const factsOf = Effect.map(
        quark.call(threadsService.worktrees),
        (rows) => rows.find((row) => row.membershipId === membership?.id)?.facts,
      );
      const refused = yield* factsOf;
      assert.strictEqual(
        refused?._tag === "unread" && refused.failure.code,
        "GIT_SETTINGS_UNTRUSTED",
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      assert.deepStrictEqual(
        quark.asked[0]?.input.rows?.map((row) => row.value),
        ["core.sparsecheckout, extensions.worktreeconfig"],
      );
      assert.strictEqual((yield* factsOf)?._tag, "read");
    }),
  );
});

describe("A repository's commands", () => {
  it.effect("a commands file that doesn't fit is refused, with nothing asked", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withClone(
        { ".matter/code.json": JSON.stringify({ setup: "make", extra: true }) },
        { answer: () => "confirmed" },
      );
      const refused = yield* Effect.flip(
        quark.call(repositoriesService.trust, { id: repository.id }),
      );
      assert.strictEqual(refused._tag, "COMMANDS_INVALID");
      assert.strictEqual(quark.asked.length, 0);
      assert.deepStrictEqual((yield* quark.read(repositoriesService.repositories))[0]?.trust, {
        _tag: "untrusted",
      });
    }),
  );
});
