// A subagent's own worktrees as Matter asks for them: planned as it starts,
// and made, found or made again before each of its turns, on real Git.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { repositoriesService } from "../src/repositories/service.ts";
import { threadsService } from "../src/threads/service.ts";
import {
  copyFolder,
  copyIn,
  eventually,
  opened,
  planned,
  rowOf,
  rowsOf,
} from "./copies-testing.ts";
import { write } from "./domain/testing.ts";
import type { Outside } from "./harness.ts";
import {
  cloned,
  commit,
  folderOf,
  git,
  originRepo,
  portOf,
  setupEnded,
  start,
  startedThread,
  withRepository,
} from "./threads-testing.ts";

const setup = (file: Record<string, unknown>) => ({ ".matter/code.json": JSON.stringify(file) });
/** A setup that notes each of its runs. */
const COUNTS = "echo ran >> ../setup-runs.txt";
const runs = (folder: string) => {
  const file = join(folder, "..", "setup-runs.txt");
  return existsSync(file) ? readFileSync(file, "utf8").trim().split(/\s+/).length : 0;
};

/** Git's `worktree add` held until `release`, once the test says so. */
const adding = () => {
  let gate: { at: Deferred.Deferred<void>; go: Deferred.Deferred<void> } | undefined;
  const outside: Outside = {
    gitWaits: (args) =>
      args[0] === "worktree" && args[1] === "add" && gate !== undefined
        ? Effect.andThen(Deferred.succeed(gate.at, undefined), Deferred.await(gate.go))
        : undefined,
  };
  const held = Effect.gen(function* () {
    const at = yield* Deferred.make<void>();
    const go = yield* Deferred.make<void>();
    gate = { at, go };
    return {
      reached: Deferred.await(at),
      release: Effect.suspend(() => {
        gate = undefined;
        return Deferred.succeed(go, undefined);
      }),
    };
  });
  return { outside, held };
};

describe("Planning a subagent's copy", () => {
  it.effect("takes a branch at its starter's HEAD, with its folder empty and its row removed", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id);
      const folder = folderOf(quark, id, membership);
      yield* commit(folder, { "lead.txt": "lead\n" }, "lead's");
      yield* write(folder, { "README.md": "changed\n", "new.txt": "new\n" });
      const head = git(folder, "rev-parse", "HEAD");
      const plan = yield* planned(quark, id, "Row icons");
      assert.strictEqual(plan.label, "code/row-icons");
      assert.strictEqual(
        plan.told,
        `${repository.title} on code/row-icons from ${head.slice(0, 9)} (2 uncommitted files stayed out). Take it: git merge code/row-icons\nIts worktree may go once merged into yours; its branch stays.`,
      );
      assert.strictEqual(plan.folder, join(quark.dataDir, "s", plan.copy));
      assert.deepStrictEqual(readdirSync(plan.folder), []);
      assert.strictEqual(git(folder, "rev-parse", "code/row-icons"), head);
      const row = rowOf(quark, plan.copy);
      assert.deepInclude(row, {
        branch: "code/row-icons",
        base: head,
        worktree: "removed",
        port: null,
        folder: membership.folder,
      });
      // Another of the same name has a branch of its own.
      assert.strictEqual((yield* planned(quark, id, "Row icons")).label, "code/row-icons-2");
    }),
  );

  it.effect("starts from the copy its starter works in, not the thread's worktrees", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id } = yield* startedThread(quark, repository.id);
      const first = yield* copyIn(quark, id, "First");
      const folder = copyFolder(quark, first.copy);
      yield* commit(folder, { "first.txt": "first\n" }, "first's");
      const nested = yield* planned(quark, id, "Nested", first.copy);
      assert.strictEqual(rowOf(quark, nested.copy).base, git(folder, "rev-parse", "HEAD"));
    }),
  );

  it.effect("is refused with no repository, and for an agent that is no thread's", () =>
    Effect.gen(function* () {
      const { quark } = yield* withRepository();
      const id = yield* start(quark, null);
      const refused = yield* Effect.flip(planned(quark, id));
      assert.strictEqual(refused._tag as string, "COPY_NO_REPOSITORY");
      assert.isFalse(existsSync(join(quark.dataDir, "s")));
    }),
  );

  it.effect("that can't take every branch takes none, and leaves no folder", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id);
      const lib = yield* cloned(quark, yield* originRepo({ "LIB.md": "lib\n" }));
      const added = yield* quark.call(threadsService.addRepository, {
        threadId: id,
        repositoryId: lib.id,
      });
      yield* setupEnded(quark, id, added.id);
      git(folderOf(quark, id, added), "switch", "--quiet", "--orphan", "bare");
      const refused = yield* Effect.flip(planned(quark, id));
      assert.strictEqual(refused._tag as string, "COPY_NO_COMMIT");
      assert.strictEqual(
        git(folderOf(quark, id, membership), "branch", "--list", "code/row-icons"),
        "",
      );
      assert.isFalse(existsSync(join(quark.dataDir, "s")));
    }),
  );
});

describe("Opening a subagent's copy", () => {
  it.effect("makes each repository's worktree on its branch, with a port of its own", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id);
      const lib = yield* cloned(quark, yield* originRepo({ "LIB.md": "lib\n" }));
      const added = yield* quark.call(threadsService.addRepository, {
        threadId: id,
        repositoryId: lib.id,
      });
      const second = yield* setupEnded(quark, id, added.id);
      const plan = yield* planned(quark, id);
      const { instructions } = yield* opened(quark, plan.copy);
      const rows = rowsOf(quark, plan.copy);
      assert.strictEqual(rows.length, 2);
      for (const [index, row] of rows.entries()) {
        const folder = copyFolder(quark, plan.copy, index);
        assert.strictEqual(row.worktree, "present");
        assert.strictEqual(git(folder, "branch", "--show-current"), row.branch);
        assert.include(instructions, `${folder} on ${row.branch}, PORT ${row.port}`);
      }
      const ports = [portOf(membership), portOf(second), ...rows.map((row) => row.port)];
      assert.strictEqual(new Set(ports).size, 4);
      // A thread's next worktree takes none of them either.
      const { membership: later } = yield* startedThread(quark, repository.id, "Later");
      assert.notInclude(ports, portOf(later));
      // A shared child of it, or its next message: the same again.
      assert.strictEqual((yield* opened(quark, plan.copy)).instructions, instructions);
    }),
  );

  it.effect("never holds its thread's lane while it makes, and two are asked side by side", () =>
    Effect.gen(function* () {
      const { outside, held } = adding();
      const { quark, repository } = yield* withRepository({}, {}, outside);
      const { id, membership } = yield* startedThread(quark, repository.id);
      const [one, two] = [yield* planned(quark, id, "One"), yield* planned(quark, id, "Two")];
      const gate = yield* held;
      const asks = yield* Effect.forEach([one, two], ({ copy }) =>
        Effect.forkChild(opened(quark, copy)),
      );
      yield* gate.reached;
      // An act in the lane goes on meanwhile.
      yield* quark.call(threadsService.runSetup, { membershipId: membership.id });
      assert.strictEqual(rowOf(quark, one.copy).worktree, "removed");
      yield* gate.release;
      yield* Fiber.joinAll(asks);
      for (const { copy } of [one, two]) assert.strictEqual(rowOf(quark, copy).worktree, "present");
    }),
  );

  it.effect("remakes one that went missing, and follows a branch its subagent moved to", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id } = yield* startedThread(quark, repository.id);
      const { copy } = yield* copyIn(quark, id);
      const folder = copyFolder(quark, copy);
      git(folder, "switch", "--quiet", "-c", "its-own");
      yield* commit(folder, { "work.txt": "work\n" });
      yield* opened(quark, copy);
      assert.strictEqual(rowOf(quark, copy).branch, "its-own");
      rmSync(folder, { recursive: true });
      yield* opened(quark, copy);
      assert.strictEqual(readFileSync(join(folder, "work.txt"), "utf8"), "work\n");
      // Detached, as a rebase leaves it, it is its own still.
      git(folder, "checkout", "--quiet", "--detach");
      yield* opened(quark, copy);
      assert.strictEqual(rowOf(quark, copy).branch, "its-own");
    }),
  );

  it.effect("cleared by its lead once merged, is made again by its next message", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        setup({ setup: COUNTS, waitForSetup: true }),
        { answer: () => "confirmed" },
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const { id, membership } = yield* startedThread(quark, repository.id);
      const lead = folderOf(quark, id, membership);
      const { copy, label } = yield* copyIn(quark, id);
      const folder = copyFolder(quark, copy);
      yield* commit(folder, { "work.txt": "work\n" });
      git(lead, "merge", "--quiet", label);
      git(lead, "worktree", "remove", folder);
      assert.isFalse(existsSync(folder));
      const { port } = rowOf(quark, copy);
      const { instructions } = yield* opened(quark, copy);
      assert.include(instructions, "setup may still be running or may have failed");
      assert.strictEqual(readFileSync(join(folder, "work.txt"), "utf8"), "work\n");
      assert.strictEqual(git(folder, "branch", "--show-current"), label);
      assert.deepInclude(rowOf(quark, copy), { worktree: "present", port });
      assert.strictEqual(runs(folder), 2);
    }),
  );

  it.effect("fails once its branch is gone, made or not, and touches nothing", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id);
      const thread = folderOf(quark, id, membership);
      const never = yield* planned(quark, id, "Never made");
      git(thread, "branch", "-D", never.label);
      assert.strictEqual(
        (yield* Effect.flip(opened(quark, never.copy)))._tag as string,
        "BRANCH_GONE",
      );
      assert.deepStrictEqual(readdirSync(never.folder), []);
      const made = yield* copyIn(quark, id, "Made");
      yield* write(copyFolder(quark, made.copy), { "mine.txt": "mine\n" });
      git(thread, "update-ref", "-d", `refs/heads/${made.label}`);
      assert.strictEqual(
        (yield* Effect.flip(opened(quark, made.copy)))._tag as string,
        "BRANCH_GONE",
      );
      assert.isTrue(existsSync(join(copyFolder(quark, made.copy), "mine.txt")));
    }),
  );

  it.effect("refuses anything else at its path, made or not, and leaves it alone", () =>
    Effect.gen(function* () {
      const { quark, repository, origin } = yield* withRepository();
      const { id } = yield* startedThread(quark, repository.id);
      const taken = (copy: string) =>
        Effect.map(Effect.flip(opened(quark, copy)), (failure) =>
          assert.strictEqual(failure._tag as string, "FOLDER_TAKEN"),
        );
      const never = yield* planned(quark, id, "Never made");
      yield* write(copyFolder(quark, never.copy), { "theirs.txt": "theirs\n" });
      yield* taken(never.copy);
      assert.deepStrictEqual(readdirSync(copyFolder(quark, never.copy)), ["theirs.txt"]);
      // Moved away, it is made.
      rmSync(copyFolder(quark, never.copy), { recursive: true });
      yield* opened(quark, never.copy);

      const { copy } = yield* copyIn(quark, id, "Made");
      const folder = copyFolder(quark, copy);
      const aside = `${folder}-aside`;
      renameSync(folder, aside);
      // A plain folder, another repository's clone, and another worktree's link to this clone.
      mkdirSync(folder);
      writeFileSync(join(folder, "theirs.txt"), "theirs\n");
      yield* taken(copy);
      rmSync(folder, { recursive: true });
      git(quark.dataDir, "clone", "--quiet", origin, folder);
      yield* taken(copy);
      rmSync(folder, { recursive: true });
      const link = readFileSync(join(copyFolder(quark, never.copy), ".git"), "utf8");
      mkdirSync(folder);
      writeFileSync(join(folder, ".git"), link);
      yield* taken(copy);
      assert.strictEqual(readFileSync(join(folder, ".git"), "utf8"), link);
      rmSync(folder, { recursive: true });
      renameSync(aside, folder);
      yield* opened(quark, copy);
      assert.strictEqual(
        realpathSync(git(folder, "rev-parse", "--show-toplevel")),
        realpathSync(folder),
      );
    }),
  );

  it.effect("after Code was killed while making finds what was kept, and refuses what wasn't", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id);
      // Before its row was kept: the worktree is there, and no row says so.
      const before = yield* planned(quark, id, "Before");
      const folder = copyFolder(quark, before.copy);
      git(folderOf(quark, id, membership), "worktree", "add", "--quiet", folder, before.label);
      yield* write(folder, { "half.txt": "half\n" });
      yield* quark.restart;
      const refused = yield* Effect.flip(opened(quark, before.copy));
      assert.strictEqual(refused._tag as string, "FOLDER_TAKEN");
      assert.isTrue(existsSync(join(folder, "half.txt")));
      // After it was: found as it is.
      const after = yield* copyIn(quark, id, "After");
      yield* write(copyFolder(quark, after.copy), { "kept.txt": "kept\n" });
      yield* quark.restart;
      yield* opened(quark, after.copy);
      assert.isTrue(existsSync(join(copyFolder(quark, after.copy), "kept.txt")));
    }),
  );

  it.effect("a stop of Code while Git adds the worktree takes back its own alone", () =>
    Effect.gen(function* () {
      const { outside, held } = adding();
      const { quark, repository } = yield* withRepository({}, {}, outside);
      const { id, membership } = yield* startedThread(quark, repository.id);
      const plan = yield* planned(quark, id);
      const gate = yield* held;
      yield* Effect.forkChild(Effect.exit(opened(quark, plan.copy)));
      yield* gate.reached;
      yield* quark.restart;
      yield* gate.release;
      assert.strictEqual(rowOf(quark, plan.copy).worktree, "removed");
      assert.isFalse(existsSync(copyFolder(quark, plan.copy)));
      assert.strictEqual(
        git(
          folderOf(quark, id, membership),
          "branch",
          "--list",
          "--format=%(refname:short)",
          plan.label,
        ),
        plan.label,
      );
      yield* opened(quark, plan.copy);
      assert.isTrue(existsSync(copyFolder(quark, plan.copy)));
    }),
  );

  it.effect("goes on when its asker stops, so nothing is half made and the branch stays", () =>
    Effect.gen(function* () {
      const { outside, held } = adding();
      // A setup that says it began, and ends once the test lets it.
      const waits = `"${process.execPath}" -e "const f = require('fs'); f.writeFileSync('../began', ''); const t = setInterval(() => { if (f.existsSync('../go')) { clearInterval(t); f.appendFileSync('../setup-runs.txt', 'ran '); } }, 10)"`;
      const { quark, repository } = yield* withRepository(
        setup({ setup: waits, waitForSetup: true }),
        { answer: () => "confirmed" },
        outside,
      );
      // Trusted once the thread's own worktree is made, whose setup this would hold too.
      const { id } = yield* startedThread(quark, repository.id);
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const plan = yield* planned(quark, id);
      const gate = yield* held;
      const folder = copyFolder(quark, plan.copy);
      const ask = yield* Effect.forkChild(opened(quark, plan.copy));
      yield* gate.reached;
      yield* Fiber.interrupt(ask);
      yield* gate.release;
      yield* eventually(() => existsSync(join(folder, "..", "began")));
      // Stopped again while its setup runs.
      const again = yield* Effect.forkChild(opened(quark, plan.copy));
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(again);
      writeFileSync(join(folder, "..", "go"), "");
      // The next message joins or finds it: made once, set up once.
      yield* opened(quark, plan.copy);
      yield* eventually(() => runs(folder) > 0);
      assert.strictEqual(git(folder, "branch", "--show-current"), plan.label);
      assert.strictEqual(runs(folder), 1);
    }),
  );
});

describe("A copy's setup", () => {
  it.effect("runs when it is made or remade, never on another message", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        setup({ setup: COUNTS, waitForSetup: true }),
        { answer: () => "confirmed" },
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const { id } = yield* startedThread(quark, repository.id);
      const { copy } = yield* copyIn(quark, id);
      const folder = copyFolder(quark, copy);
      assert.strictEqual(runs(folder), 1);
      yield* opened(quark, copy);
      assert.strictEqual(runs(folder), 1);
      rmSync(folder, { recursive: true });
      yield* opened(quark, copy);
      assert.strictEqual(runs(folder), 2);
    }),
  );

  it.effect("that fails where it is waited for fails that turn, and the next goes on without", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        setup({ setup: `${COUNTS} && echo no luck && exit 7`, waitForSetup: true }),
        { answer: () => "confirmed" },
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const { id } = yield* startedThread(quark, repository.id);
      const plan = yield* planned(quark, id);
      const refused = yield* Effect.flip(opened(quark, plan.copy));
      assert.strictEqual(refused._tag as string, "COPY_SETUP_FAILED");
      assert.include(refused.message, "no luck");
      yield* opened(quark, plan.copy);
      assert.strictEqual(runs(copyFolder(quark, plan.copy)), 1);
    }),
  );

  it.effect.each([
    { says: "a short one", setup: "echo one", named: "echo one" },
    {
      says: "one of several lines",
      setup: "echo one\necho two",
      named: "`setup` in .matter/code.json on its default branch",
    },
    {
      says: "a long one",
      setup: `echo ${"x".repeat(1000)}`,
      named: "`setup` in .matter/code.json on its default branch",
    },
  ])(
    "is named to its subagent once trusted, whole or by its place: $says",
    ({ setup: command, named }) =>
      Effect.gen(function* () {
        const { quark, repository } = yield* withRepository(setup({ setup: command }), {
          answer: () => "confirmed",
        });
        const { id } = yield* startedThread(quark, repository.id);
        const { copy } = yield* copyIn(quark, id);
        const { instructions: before } = yield* opened(quark, copy);
        assert.notInclude(before, "its setup command: ");
        yield* quark.call(repositoriesService.trust, { id: repository.id });
        const { instructions } = yield* opened(quark, copy);
        const line = instructions.split("\n").at(-1) ?? "";
        assert.isTrue(line.endsWith(`; its setup command: ${named}`), line);
      }),
  );

  it.effect("that isn't waited for holds no message, nor the next", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        setup({ setup: `${COUNTS} && node -e "setTimeout(() => {}, 600000)"` }),
        { answer: () => "confirmed" },
      );
      const { id } = yield* startedThread(quark, repository.id);
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const { copy } = yield* copyIn(quark, id);
      yield* opened(quark, copy);
      assert.strictEqual(rowOf(quark, copy).worktree, "present");
    }),
  );
});
