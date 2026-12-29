// A subagent's own worktrees as their thread settles and goes: never losing
// uncommitted, detached, rebasing, or active work, and warning before deletion.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { threadListService } from "../src/list/service.ts";
import { repositoriesService } from "../src/repositories/service.ts";
import type { ThreadId } from "../src/stored/ids.ts";
import { threadsService } from "../src/threads/service.ts";
import { copyFolder, copyIn, eventually, opened, planned, rowOf } from "./copies-testing.ts";
import { write } from "./domain/testing.ts";
import {
  type Code,
  commit,
  git,
  inStore,
  settledWorktrees,
  startedThread,
  threadOf,
  withRepository,
} from "./threads-testing.ts";

/** Settles the thread and waits until no copy of it waits to be settled. */
const settledCopies = (quark: Code, id: ThreadId) =>
  Effect.gen(function* () {
    yield* settledWorktrees(quark, id);
    yield* eventually(() =>
      inStore(
        quark,
        (db) =>
          db.prepare("SELECT 1 FROM subagent_copies WHERE settling = 'pending' LIMIT 1").get() ===
          undefined,
      ),
    );
  });

const running = (quark: Code, key: string, now: boolean) =>
  quark.until(threadsService.agents, (agents) => {
    const agent = agents[key];
    return agent?._tag === "open" && agent.running === now;
  });

describe("Settling a thread whose subagents have copies", () => {
  it.effect("removes each or keeps it by the thread's own rule, and lists what it kept", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        {
          ".gitignore": "build/\n",
          ".matter/code.json": JSON.stringify({
            teardown: `node -e "if (require('fs').existsSync('../stuck')) process.exit(3)"`,
          }),
        },
        { answer: () => "confirmed" },
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const { id } = yield* startedThread(quark, repository.id);
      const made = (name: string) =>
        Effect.map(copyIn(quark, id, name), ({ copy }) => ({
          copy,
          folder: copyFolder(quark, copy),
        }));
      // Committed, with an ignored file; then changed, staged, untracked;
      // detached with commits on no branch; its teardown failing.
      const clean = yield* made("Clean");
      git(clean.folder, "switch", "--quiet", "-c", "its-own");
      yield* commit(clean.folder, { "done.txt": "done\n" });
      yield* write(clean.folder, { "build/out.txt": "out\n" });
      const dirty = yield* made("Dirty");
      yield* write(dirty.folder, { "README.md": "changed\n", "new.txt": "new\n" });
      const loose = yield* made("Loose");
      git(loose.folder, "checkout", "--quiet", "--detach");
      yield* commit(loose.folder, { "loose.txt": "loose\n" });
      const stuck = yield* made("Stuck");
      writeFileSync(join(stuck.folder, "..", "stuck"), "");
      const clone = join(quark.dataDir, "c", repository.id);
      yield* settledCopies(quark, id);
      assert.isFalse(existsSync(clean.folder));
      assert.isTrue(existsSync(join(clean.folder, "..")));
      // Where its next turn goes on: the branch it was on.
      assert.deepInclude(rowOf(quark, clean.copy), { branch: "its-own", port: null });
      assert.include(git(clone, "show", "its-own:done.txt"), "done");
      for (const [{ copy, folder }, file] of [
        [dirty, "new.txt"],
        [loose, "loose.txt"],
        [stuck, "README.md"],
      ] as const) {
        assert.deepInclude(rowOf(quark, copy), { worktree: "present", settling: "kept" });
        assert.isTrue(existsSync(join(folder, file)));
      }
      const rows = yield* quark.call(threadsService.worktrees);
      assert.deepStrictEqual(
        rows.map(({ membershipId, kept }) => [membershipId, kept]),
        [dirty, loose, stuck].map(({ copy }) => [rowOf(quark, copy).id, true]),
      );
      const row = rows[0];
      if (row?.facts._tag !== "read") throw new Error("No worktree facts");
      const asked = { membershipId: row.membershipId, revision: row.facts.revision };
      assert.isAbove((yield* quark.call(threadsService.worktreeSize, asked))?.bytes ?? 0, 0);
      // Changed since it was shown: nothing goes.
      yield* write(dirty.folder, { "later.txt": "later\n" });
      const refused = yield* Effect.flip(quark.call(threadsService.removeKeptWorktree, asked));
      assert.strictEqual(refused._tag, "WORKTREE_CHANGED");
      const [again] = yield* quark.call(threadsService.worktrees);
      if (again?.facts._tag !== "read") throw new Error("No worktree facts");
      yield* quark.call(threadsService.removeKeptWorktree, {
        membershipId: again.membershipId,
        revision: again.facts.revision,
      });
      assert.deepInclude(quark.asked.at(-1)?.input.rows ?? [], {
        label: "Subagent",
        value: "Dirty",
      });
      assert.isFalse(existsSync(dirty.folder));
      assert.deepInclude(rowOf(quark, dirty.copy), { worktree: "removed", settling: null });
      assert.include(git(clone, "branch", "--list"), "code/dirty");
    }),
  );

  it.effect("leaves one with a rebase under way, and what isn't it, and settles the rest", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id } = yield* startedThread(quark, repository.id);
      const rebasing = yield* copyIn(quark, id, "Rebasing");
      const folder = copyFolder(quark, rebasing.copy);
      git(folder, "switch", "--quiet", "-c", "other");
      yield* commit(folder, { "README.md": "other\n" });
      git(folder, "switch", "--quiet", "code/rebasing");
      yield* commit(folder, { "README.md": "mine\n" });
      assert.throws(() => git(folder, "rebase", "other"));
      // Another worktree's, with changes: Git reads it there, and it isn't this one.
      const dirty = yield* copyIn(quark, id, "Dirty");
      yield* write(copyFolder(quark, dirty.copy), { "new.txt": "new\n" });
      const foreign = yield* copyIn(quark, id, "Foreign");
      yield* write(copyFolder(quark, foreign.copy), { "theirs.txt": "theirs\n" });
      const link = join(copyFolder(quark, foreign.copy), ".git");
      writeFileSync(link, readFileSync(join(copyFolder(quark, dirty.copy), ".git"), "utf8"));
      const clean = yield* copyIn(quark, id, "Clean");
      const listed = yield* quark.call(threadsService.worktrees);
      const why = ({ copy }: typeof clean) => {
        const facts = listed.find((row) => row.membershipId === rowOf(quark, copy).id)?.facts;
        return facts?._tag === "unread" ? facts.failure.code : facts?._tag;
      };
      assert.deepStrictEqual([rebasing, foreign, clean].map(why), [
        "GIT_OPERATION_UNFINISHED",
        "FOLDER_TAKEN",
        "read",
      ]);
      yield* settledWorktrees(quark, id);
      yield* eventually(() => rowOf(quark, clean.copy).worktree === "removed");
      assert.isTrue(existsSync(join(folder, "README.md")));
      assert.isTrue(existsSync(link));
      for (const { copy } of [rebasing, foreign])
        assert.deepInclude(rowOf(quark, copy), { worktree: "present", settling: "pending" });
    }),
  );
});

describe("Delete now on a copy a settle kept", () => {
  /** A kept copy as the Worktrees page shows it, and a card that runs `during`. */
  const keptCopy = Effect.gen(function* () {
    let during: Effect.Effect<unknown> = Effect.void;
    const code = yield* withRepository(
      {},
      {
        answer: () =>
          Effect.as(
            Effect.suspend(() => during),
            "confirmed",
          ),
      },
    );
    const { quark, repository } = code;
    const { id } = yield* startedThread(quark, repository.id);
    const { copy, label } = yield* copyIn(quark, id);
    const folder = copyFolder(quark, copy);
    yield* write(folder, { "new.txt": "new\n" });
    yield* settledCopies(quark, id);
    const row = (yield* quark.call(threadsService.worktrees)).find(
      ({ membershipId }) => membershipId === rowOf(quark, copy).id,
    );
    if (row?.facts._tag !== "read") throw new Error("No worktree facts");
    const asked = { membershipId: row.membershipId, revision: row.facts.revision };
    return {
      ...code,
      id,
      copy,
      label,
      folder,
      remove: quark.call(threadsService.removeKeptWorktree, asked),
      whileAsked: (work: Effect.Effect<unknown>) => {
        during = work;
      },
      stays: () => {
        assert.isTrue(existsSync(join(folder, "new.txt")));
        assert.deepInclude(rowOf(quark, copy), { worktree: "present", settling: "kept" });
      },
    };
  });

  it.effect("is refused when it changed since it was shown, or while the card waited", () =>
    Effect.gen(function* () {
      const { quark, folder, remove, whileAsked, stays } = yield* keptCopy;
      whileAsked(write(folder, { "new.txt": "edited\n" }));
      assert.strictEqual((yield* Effect.flip(remove))._tag, "WORKTREE_CHANGED");
      assert.lengthOf(quark.asked, 1);
      stays();
      assert.strictEqual((yield* Effect.flip(remove))._tag, "WORKTREE_CHANGED");
      // Seen changed before the card, it asks nothing.
      assert.lengthOf(quark.asked, 1);
      stays();
    }),
  );

  it.effect("is refused while its subagent works, or once it took up a turn at the card", () =>
    Effect.gen(function* () {
      const { quark, id, copy, turn, remove, whileAsked, stays } = yield* keptCopy;
      const { agentKey } = yield* threadOf(quark, id);
      const works = Effect.andThen(turn(agentKey, true), running(quark, agentKey, true));
      whileAsked(works);
      assert.strictEqual((yield* Effect.flip(remove))._tag, "AGENT_WORKING");
      stays();
      assert.strictEqual((yield* Effect.flip(remove))._tag, "AGENT_WORKING");
      assert.lengthOf(quark.asked, 1);
      stays();
      yield* turn(agentKey, false);
      yield* running(quark, agentKey, false);
      // A turn that came and went meanwhile made it the subagent's again.
      whileAsked(Effect.orDie(opened(quark, copy)));
      assert.strictEqual((yield* Effect.flip(remove))._tag, "THREAD_CHANGED");
      assert.deepInclude(rowOf(quark, copy), { worktree: "present", settling: null });
    }),
  );
});

describe("Deleting a thread whose subagents have copies", () => {
  it.effect("lists each, and files beside the worktrees, and takes all but the branches", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository({}, { answer: () => "confirmed" });
      const { id } = yield* startedThread(quark, repository.id);
      const { copy, folder } = yield* copyIn(quark, id, "Row icons");
      yield* write(copyFolder(quark, copy), { "README.md": "changed\n", "new.txt": "new\n" });
      yield* write(folder, { "notes.txt": "beside\n" });
      const never = yield* planned(quark, id, "Never made");
      yield* quark.call(threadListService.delete, { threadIds: [id] });
      assert.deepStrictEqual(
        (quark.asked[0]?.input.rows ?? []).filter(({ label }) => label.startsWith("Subagent")),
        [
          {
            label: "Subagent · Row icons",
            value: `${repository.title}, code/row-icons: 1 changed, 1 untracked`,
            warn: true,
          },
          { label: "Subagent · Row icons", value: 'Its folder: "notes.txt"', warn: true },
        ],
      );
      assert.isFalse(existsSync(folder));
      assert.isFalse(existsSync(never.folder));
      assert.deepStrictEqual(
        inStore(quark, (db) => db.prepare("SELECT count(*) AS n FROM subagent_copies").get()),
        { n: 0 },
      );
      const clone = join(quark.dataDir, "c", repository.id);
      for (const { label } of [{ label: "code/row-icons" }, never])
        assert.include(git(clone, "branch", "--list"), label);
      assert.strictEqual(git(clone, "worktree", "list", "--porcelain").split("\n\n").length, 1);
    }),
  );
});
