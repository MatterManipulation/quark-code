// A thread's terminal drawer: the terminal is opened through Terminal only
// when the person asks to see it, in the worktree they chose, with
// Terminal's window left as it is; shown again while Terminal has it, opened
// anew once it doesn't; and Terminal missing says so, keeping nothing.
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { DependencyUnavailable } from "@matter/sdk";
import type { terminal } from "@matter/terminal/terminal";
import Database from "better-sqlite3";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { drawerService } from "../../src/around/drawer-service.ts";
import { gitService } from "../../src/git/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import { STORE_FILE } from "../../src/stored/store.ts";
import { threadsService } from "../../src/threads/service.ts";
import {
  type Code,
  cloned,
  folderOf,
  originRepo,
  setupEnded,
  start,
  startedThread,
  withRepository,
} from "../threads-testing.ts";

type Opened = { readonly cwd: string; readonly name?: string; readonly show?: boolean };

/** A Terminal that opens what it's asked, each terminal numbered, and
 * remembers what it was asked; `gone` holds the ids it no longer has, and
 * `held`, while set, is waited on before an open answers. */
const standIn = () => {
  const opened: Opened[] = [];
  const gone = new Set<string>();
  const holding: { held?: Effect.Effect<void> } = {};
  const service: (typeof terminal.v1)["Service"] = {
    availability: Stream.make("connected"),
    open: (input) =>
      Effect.map(
        Effect.suspend(() => holding.held ?? Effect.void),
        () => {
          opened.push(input);
          return { id: `term${opened.length}` };
        },
      ),
  };
  // What Matter knows of Terminal's terminals: a title, or gone.
  const gluons = {
    terminal: {
      title: "Terminal",
      kinds: { terminal: (id: string) => (gone.has(id) ? { gone: true as const } : { title: id }) },
    },
  };
  return { opened, gone, holding, outside: { terminal: service, gluons } };
};

const shown = (quark: Code, threadId: ThreadId) =>
  Effect.map(quark.call(drawerService.showTerminal, { threadId }), ({ gluon }) => gluon.id);

describe("The terminal drawer", () => {
  it.effect(
    "opens the thread's terminal in its worktree on the first ask, and shows the same one after",
    () =>
      Effect.gen(function* () {
        const terminal = standIn();
        const { quark, repository } = yield* withRepository({}, {}, terminal.outside);
        const { id, membership } = yield* startedThread(quark, repository.id, "Fix the login");
        assert.deepStrictEqual(yield* quark.read(drawerService.drawers), {});
        assert.strictEqual(yield* shown(quark, id), "term1");
        assert.deepStrictEqual(terminal.opened, [
          { cwd: folderOf(quark, id, membership), name: "Fix the login", show: false },
        ]);
        assert.strictEqual((yield* quark.read(drawerService.drawers))[id]?.hasTerminal, true);
        // Shown again, across a restart too: no second terminal.
        yield* quark.restart;
        assert.strictEqual(yield* shown(quark, id), "term1");
        assert.lengthOf(terminal.opened, 1);
      }),
  );

  it.effect("opens a terminal anew once Terminal no longer has the one it held", () =>
    Effect.gen(function* () {
      const terminal = standIn();
      const { quark, repository } = yield* withRepository({}, {}, terminal.outside);
      const { id } = yield* startedThread(quark, repository.id);
      yield* shown(quark, id);
      terminal.gone.add("term1");
      assert.strictEqual(yield* shown(quark, id), "term2");
      assert.strictEqual(yield* shown(quark, id), "term2");
      assert.lengthOf(terminal.opened, 2);
    }),
  );

  it.effect("says Terminal isn't there, or is starting, and keeps nothing", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id } = yield* startedThread(quark, repository.id);
      // Matter says Terminal isn't there before anyone asks.
      yield* quark.until(drawerService.terminal, (now) => now === "unavailable");
      const refused = yield* Effect.flip(shown(quark, id));
      assert.strictEqual(refused._tag, "DEPENDENCY_UNAVAILABLE");
      assert.deepStrictEqual(yield* quark.read(drawerService.drawers), {});
      // Terminal starting says it is starting.
      const starting = standIn();
      const { quark: second, repository: again } = yield* withRepository(
        {},
        {},
        {
          ...starting.outside,
          terminal: {
            availability: Stream.make("connecting"),
            open: () =>
              Effect.fail(new DependencyUnavailable({ provider: "terminal", state: "connecting" })),
          },
        },
      );
      yield* second.until(drawerService.terminal, (now) => now === "connecting");
      const other = yield* startedThread(second, again.id);
      const waiting = yield* Effect.flip(shown(second, other.id));
      assert.deepStrictEqual(
        [waiting._tag, "state" in waiting && waiting.state],
        ["DEPENDENCY_UNAVAILABLE", "connecting"],
      );
    }),
  );

  it.effect(
    "opens in the header's chosen repository, and back on one shows the terminal it kept there",
    () =>
      Effect.gen(function* () {
        const terminal = standIn();
        const { quark, repository } = yield* withRepository({}, {}, terminal.outside);
        const lib = yield* cloned(quark, yield* originRepo({ "LIB.md": "lib\n" }));
        const { id, membership } = yield* startedThread(quark, repository.id);
        const added = yield* quark.call(threadsService.addRepository, {
          threadId: id,
          repositoryId: lib.id,
        });
        yield* setupEnded(quark, id, added.id);
        const choose = (membershipId: typeof added.id) =>
          quark.call(gitService.choose, { threadId: id, membershipId });
        // None chosen: the first worktree's.
        assert.strictEqual(yield* shown(quark, id), "term1");
        assert.strictEqual(terminal.opened[0]?.cwd, folderOf(quark, id, membership));
        // The header's repository is the drawer's.
        yield* choose(added.id);
        assert.strictEqual(yield* shown(quark, id), "term2");
        assert.strictEqual(terminal.opened[1]?.cwd, folderOf(quark, id, added));
        // Back and forth: each worktree's terminal again, none opened anew,
        // none closed (Terminal keeps each, running).
        yield* choose(membership.id);
        assert.strictEqual(yield* shown(quark, id), "term1");
        yield* choose(added.id);
        assert.strictEqual(yield* shown(quark, id), "term2");
        assert.lengthOf(terminal.opened, 2);
        // A thread with no repository opens in its own folder.
        const scratch = yield* start(quark, null, "Just talk");
        yield* shown(quark, scratch);
        assert.strictEqual(terminal.opened.at(-1)?.cwd, join(quark.dataDir, "t", scratch));
      }),
  );

  it.effect(
    "a repository chosen while the terminal opens gets a terminal of its own, not that one",
    () =>
      Effect.gen(function* () {
        const terminal = standIn();
        const { quark, repository } = yield* withRepository({}, {}, terminal.outside);
        const lib = yield* cloned(quark, yield* originRepo({ "LIB.md": "lib\n" }));
        const { id, membership } = yield* startedThread(quark, repository.id);
        const added = yield* quark.call(threadsService.addRepository, {
          threadId: id,
          repositoryId: lib.id,
        });
        yield* setupEnded(quark, id, added.id);
        const reached = yield* Deferred.make<void>();
        const go = yield* Deferred.make<void>();
        terminal.holding.held = Effect.andThen(
          Deferred.succeed(reached, undefined),
          Deferred.await(go),
        );
        const first = yield* Effect.forkChild(shown(quark, id));
        yield* Deferred.await(reached);
        terminal.holding.held = undefined;
        yield* quark.call(gitService.choose, { threadId: id, membershipId: added.id });
        yield* Deferred.succeed(go, undefined);
        // The first answers its own worktree's terminal, for the drawer that asked.
        assert.strictEqual(yield* Fiber.join(first), "term1");
        assert.strictEqual(terminal.opened[0]?.cwd, folderOf(quark, id, membership));
        // The chosen repository's is opened in it, never the one before handed over.
        assert.strictEqual(yield* shown(quark, id), "term2");
        assert.strictEqual(terminal.opened[1]?.cwd, folderOf(quark, id, added));
      }),
  );

  it.effect("a terminal kept before Code noted its worktree is the first worktree's", () =>
    Effect.gen(function* () {
      const terminal = standIn();
      const { quark, repository } = yield* withRepository({}, {}, terminal.outside);
      const { id } = yield* startedThread(quark, repository.id);
      assert.strictEqual(yield* shown(quark, id), "term1");
      // As a store made before kept it: the terminal, and no worktree for it.
      yield* Effect.sync(() => {
        const db = new Database(join(quark.dataDir, STORE_FILE));
        try {
          db.prepare("UPDATE thread_terminals SET thread_repository_id = NULL").run();
        } finally {
          db.close();
        }
      });
      assert.strictEqual(yield* shown(quark, id), "term1");
      assert.lengthOf(terminal.opened, 1);
    }),
  );

  it.effect("keeps whether the drawer is open and its height, across a restart", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id } = yield* startedThread(quark, repository.id);
      yield* quark.call(drawerService.setDrawer, { threadId: id, open: true });
      yield* quark.call(drawerService.setDrawer, { threadId: id, height: 420 });
      yield* quark.restart;
      assert.deepStrictEqual((yield* quark.read(drawerService.drawers))[id], {
        open: true,
        height: 420,
        hasTerminal: false,
      });
    }),
  );
});
