// Restores from the review panel: what Matter's card shows is what is written,
// and anything that differs by the person's yes refuses it.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { PersonAnswer } from "@matter/testing";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { restoreCard } from "../../src/review/restoring.ts";
import { reviewService } from "../../src/review/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import type { Outside } from "../harness.ts";
import {
  type Code,
  folderOf,
  git,
  shownByMatter,
  startedThread,
  threadOf,
  withRepository,
} from "../threads-testing.ts";

const checked = (quark: Code, id: ThreadId, count: number) =>
  quark.until(reviewService.checked, (all) => (all[id] ?? 0) >= count);

/** A thread whose agent wrote `agent.txt` in one turn, taking its point 1. */
const afterOneTurn = (
  answer: () => PersonAnswer | Effect.Effect<PersonAnswer>,
  outside: Outside = {},
) =>
  Effect.gen(function* () {
    const code = yield* withRepository({ "a.txt": "one\n" }, { answer }, outside);
    const { id, membership } = yield* startedThread(code.quark, code.repository.id);
    const { agentKey } = yield* threadOf(code.quark, id);
    const folder = folderOf(code.quark, id, membership);
    yield* code.turn(agentKey, true);
    yield* checked(code.quark, id, 1);
    writeFileSync(join(folder, "agent.txt"), "the agent's\n");
    yield* code.turn(agentKey, false);
    yield* checked(code.quark, id, 2);
    return { ...code, id, folder, agentKey };
  });

describe("A restore", () => {
  it.effect(
    "says so when the branch switched as it wrote, and that the point before brings the files back (C)",
    () =>
      Effect.gen(function* () {
        let armed = false;
        let folder = "";
        const code = yield* afterOneTurn(
          () =>
            Effect.sync(() => {
              armed = true;
              return "confirmed" as const;
            }),
          {
            // After Code's last look, just before the files are written, the branch moves.
            gitWaits: (args) =>
              armed && args.join(" ") === "rev-parse --show-object-format"
                ? Effect.sync(() => {
                    armed = false;
                    git(folder, "switch", "--quiet", "-c", "elsewhere");
                  })
                : undefined,
          },
        );
        folder = code.folder;
        writeFileSync(join(folder, "a.txt"), "mine\n");
        const failure = yield* Effect.flip(
          code.quark.call(reviewService.restore, {
            threadId: code.id,
            target: { kind: "thread", point: 1 },
          }),
        );
        assert.strictEqual(failure._tag, "RESTORE_LANDED_ELSEWHERE");
        assert.include(failure.message, "elsewhere");
        assert.include(failure.guidance ?? "", "point before this restore");
      }),
  );

  it.effect("is refused when the branch moved and a turn began while it took its checkpoint", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<void>();
      let armed = false;
      const code = yield* afterOneTurn(
        () =>
          Effect.sync(() => {
            armed = true;
            return "confirmed" as const;
          }),
        {
          // The checkpoint the restore takes first is held at its commit.
          gitWaits: (args) => {
            if (!armed || args[0] !== "commit-tree") return undefined;
            armed = false;
            return Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(gate));
          },
        },
      );
      writeFileSync(join(code.folder, "later.txt"), "later\n");
      const restoring = yield* Effect.forkChild(
        Effect.exit(
          code.quark.call(reviewService.restore, {
            threadId: code.id,
            target: { kind: "thread", point: 1 },
          }),
        ),
      );
      yield* Deferred.await(reached);
      // Meanwhile the same files go onto another branch, and the agent starts a turn.
      git(code.folder, "switch", "--quiet", "-c", "elsewhere");
      yield* code.turn(code.agentKey, true);
      yield* Deferred.succeed(gate, undefined);
      const restored = yield* Fiber.join(restoring);
      assert.isTrue(existsSync(join(code.folder, "later.txt")));
      assert.match(String(restored), /THREAD_CHANGED|AGENT_WORKING/);
    }),
  );

  it.effect("of one hunk shows on its card the very lines it takes back", () =>
    Effect.gen(function* () {
      const lines = Array.from({ length: 20 }, (_, n) => `line ${n + 1}\n`);
      const code = yield* withRepository(
        { "a.txt": lines.join("") },
        { answer: () => "confirmed" },
      );
      const { id, membership } = yield* startedThread(code.quark, code.repository.id);
      const { agentKey } = yield* threadOf(code.quark, id);
      const folder = folderOf(code.quark, id, membership);
      const changed = [...lines];
      changed[1] = "FIRST\n";
      changed[17] = "SECOND\n";
      yield* code.turn(agentKey, true);
      yield* checked(code.quark, id, 1);
      writeFileSync(join(folder, "a.txt"), changed.join(""));
      yield* code.turn(agentKey, false);
      yield* checked(code.quark, id, 2);
      const [section] = yield* code.quark.call(reviewService.turn, { threadId: id, point: 1 });
      if (section?.shown._tag !== "compared") throw new Error("the turn wasn't compared");
      const { comparison } = section.shown;
      const { files } = yield* code.quark.call(reviewService.files, {
        threadId: id,
        comparison,
        whitespace: "shown",
      });
      const file = files.find((each) => each.path === "a.txt");
      if (file === undefined) throw new Error("a.txt isn't in the turn");
      const diff = yield* code.quark.call(reviewService.file, {
        threadId: id,
        comparison,
        file,
        whitespace: "shown",
      });
      const hunk = diff.kind === "text" ? diff.hunks[1] : undefined;
      if (hunk === undefined) throw new Error("no second hunk");
      yield* code.quark.call(reviewService.restore, {
        threadId: id,
        target: {
          kind: "hunk",
          comparison,
          path: "a.txt",
          renamedFrom: null,
          hunk: hunk.id,
          whitespace: "shown",
        },
      });
      const side = (kind: "add" | "del") =>
        hunk.lines
          .filter((line) => line.kind === "context" || line.kind === kind)
          .map((line) => `${line.text}\n`)
          .join("");
      const [shown] = code.quark.asked.at(-1)?.input.diffs ?? [];
      assert.deepStrictEqual(shown, { path: "a.txt", before: side("add"), after: side("del") });
      // That hunk, not the other: SECOND goes back to line 18, FIRST stays.
      assert.include(shown?.before ?? "", "SECOND\n");
      assert.notInclude(shown?.before ?? "", "FIRST");
      assert.include(shown?.after ?? "", "line 18\n");
      const expected = [...changed];
      expected[17] = "line 18\n";
      assert.strictEqual(readFileSync(join(folder, "a.txt"), "utf8"), expected.join(""));
    }),
  );

  it.effect("writes what Matter's card showed, keeping the files as they were first", () =>
    Effect.gen(function* () {
      const { quark, id, folder, repository } = yield* afterOneTurn(() => "confirmed");
      writeFileSync(join(folder, "a.txt"), "changed since\n");
      writeFileSync(join(folder, "later.txt"), "later\n");

      const done = yield* quark.call(reviewService.restore, {
        threadId: id,
        target: { kind: "thread", point: 1 },
      });

      assert.deepStrictEqual(done.restored, [repository.title]);
      assert.strictEqual(readFileSync(join(folder, "a.txt"), "utf8"), "one\n");
      assert.isFalse(existsSync(join(folder, "later.txt")));
      assert.strictEqual(readFileSync(join(folder, "agent.txt"), "utf8"), "the agent's\n");
      // The turn named in the title, its prompt in a row, then each repository's files.
      const rows = quark.asked.at(-1)?.input.rows ?? [];
      assert.strictEqual(rows[0]?.label, "Turn 1");
      assert.deepStrictEqual(rows.slice(1), [
        { label: repository.title, value: "a.txt changes, later.txt goes" },
      ]);
      assert.strictEqual(quark.asked.at(-1)?.input.title, "Restore this thread’s files to Turn 1?");
      assert.deepStrictEqual(
        (yield* quark.call(reviewService.history, { threadId: id })).map((each) => each.kind),
        ["turn", "before restore"],
      );
    }),
  );

  it.effect("declined, or with a file changed by the yes, writes nothing", () =>
    Effect.gen(function* () {
      let folder = "";
      let answer: () => PersonAnswer | Effect.Effect<PersonAnswer> = () => "cancelled";
      const code = yield* afterOneTurn(() => answer());
      folder = code.folder;
      writeFileSync(join(folder, "a.txt"), "mine\n");
      const target = { kind: "thread", point: 1 } as const;

      const declined = yield* Effect.flip(
        code.quark.call(reviewService.restore, { threadId: code.id, target }),
      );
      assert.strictEqual(declined._tag, "DECLINED");
      // The person edits the file while the card is open, then says yes.
      answer = () =>
        Effect.sync(() => {
          writeFileSync(join(folder, "a.txt"), "mine, edited again\n");
          return "confirmed" as const;
        });
      const drifted = yield* Effect.flip(
        code.quark.call(reviewService.restore, { threadId: code.id, target }),
      );
      assert.strictEqual(drifted._tag, "THREAD_CHANGED");
      assert.strictEqual(readFileSync(join(folder, "a.txt"), "utf8"), "mine, edited again\n");
    }),
  );

  it.effect("is refused while the agent works", () =>
    Effect.gen(function* () {
      const { quark, id, agentKey, turn } = yield* afterOneTurn(() => "confirmed");
      yield* turn(agentKey, true);
      yield* checked(quark, id, 3);
      const refused = yield* Effect.flip(
        quark.call(reviewService.restore, {
          threadId: id,
          target: { kind: "thread", point: 1 },
        }),
      );
      assert.strictEqual(refused._tag, "AGENT_WORKING");
      assert.lengthOf(quark.asked, 0);
    }),
  );
});

describe("A restore's card", () => {
  it("names a few files per repository, and lists every file when there are more", () => {
    const files = ["a", "b", "c", "d", "e"].map((name) => ({
      path: `${name}.ts`,
      change: "changes" as const,
    }));
    const card = restoreCard(
      { kind: "repository", repository: "r1", point: 2 },
      {
        repositories: [{ repositoryId: "r1", repository: "app", files }],
        untouched: ["api"],
        revision: "x",
      },
    );
    assert.deepStrictEqual(card.rows, [
      { label: "app", value: "a.ts changes, b.ts changes, c.ts changes, d.ts changes, and 1 more" },
      { label: "Left as they are", value: "api" },
    ]);
    assert.include(card.details?.items[0]?.body, "e.ts: changes");
  });

  it("is one Matter shows however many files differ, saying how many it leaves out", () => {
    const cardOf = (files: number, repositories = 1) =>
      restoreCard(
        { kind: "thread", point: 1 },
        {
          repositories: Array.from({ length: repositories }, (_, at) => ({
            repositoryId: `r${at}`,
            repository: `app-${at}`,
            files: Array.from({ length: files }, (_, n) => ({
              path: `src/some/folder/of/the/app/component-${n}.tsx`,
              change: "changes" as const,
            })),
          })),
          untouched: [],
          revision: "x",
        },
      );
    const named = (card: ReturnType<typeof cardOf>) =>
      (card.details?.items ?? []).flatMap(({ body }) => body.match(/: changes$/gm) ?? []).length;
    const whole = cardOf(300);
    assert.isTrue(shownByMatter(whole));
    assert.strictEqual(named(whole), 300);
    const cut = cardOf(20_000);
    assert.isTrue(shownByMatter(cut));
    assert.include(cut.details?.items.at(-1)?.body, `${20_000 - named(cut)} more files`);
    assert.isTrue(shownByMatter(cardOf(3, 60)));
  });

  it("names a file whose name is too long for the title whole in its details", () => {
    const path = `${"folder/".repeat(50)}a.ts`;
    const card = restoreCard({ kind: "file", repository: "r1", path, comparison: {} } as never, {
      repositories: [
        { repositoryId: "r1", repository: "app", files: [{ path, change: "changes" }] },
      ],
      untouched: [],
      revision: "x",
    });
    assert.isTrue(shownByMatter(card));
    assert.strictEqual(card.details?.items[0]?.body, `${path}: changes`);
  });

  it("answers in the words its title asks: Undo for a file or a change, Restore for a point", () => {
    const review = {
      repositories: [{ repositoryId: "r1", repository: "app", files: [] }],
      untouched: [],
      revision: "x",
    };
    const label = (target: Parameters<typeof restoreCard>[0]) =>
      restoreCard(target, review).confirmLabel;
    assert.strictEqual(label({ kind: "thread", point: 2 }), "Restore");
    assert.strictEqual(label({ kind: "repository", repository: "r1", point: 2 }), "Restore");
    assert.strictEqual(
      label({ kind: "file", repository: "r1", path: "a.ts", comparison: {} } as never),
      "Undo",
    );
    assert.strictEqual(
      label({ kind: "hunk", repository: "r1", path: "a.ts", comparison: {} } as never),
      "Undo",
    );
  });
});
