// What Code's one database lets be written, and the ids and folders its rows
// map to. The store is opened as Code opens it, in a folder of the test's.
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, copyFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { assert, describe, it } from "@effect/vitest";
import { Quark } from "@matter/sdk/backend";
import Database from "better-sqlite3";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { COPIES_SQL } from "../src/stored/copies.ts";
import {
  MembershipId,
  newMembershipId,
  newRepositoryId,
  newThreadId,
  RepositoryId,
  ThreadId,
} from "../src/stored/ids.ts";
import { Paths } from "../src/stored/paths.ts";
import { reconcile, STORE_FILE, Store } from "../src/stored/store.ts";
import { tempDir } from "./domain/testing.ts";

/** Matter's word on where the quark keeps its data, and nothing else of it. */
const quarkAt = (dataDir: string) => Layer.succeed(Quark, { dataDir } as Quark["Service"]);

/** Code's store in `dataDir`, opened as Code opens it and closed again. */
const opened = (dataDir: string) =>
  Effect.scoped(Effect.asVoid(Layer.build(Store.layer.pipe(Layer.provide(quarkAt(dataDir))))));

/** The file Code's store wrote in `dataDir`, open until the scope ends, with
 * its foreign keys on as Code's own connection has them. */
const storeIn = (dataDir: string) =>
  Effect.gen(function* () {
    yield* opened(dataDir);
    return yield* Effect.acquireRelease(
      Effect.sync(() => {
        const db = new Database(join(dataDir, STORE_FILE));
        db.pragma("foreign_keys = ON");
        return db;
      }),
      (db) => Effect.sync(() => db.close()),
    );
  });

/** A store with one repository, one thread working in it and one scratch thread. */
const seeded = Effect.gen(function* () {
  const db = yield* storeIn(yield* tempDir);
  db.exec(`
    INSERT INTO repositories (id, title, source, trust)
      VALUES ('r1', 'App', 'https://example.invalid/app.git', 'untrusted');
    INSERT INTO threads (id, agent_key, title, place, position, active_at)
      VALUES ('t1', 'key1', 'Fix login', 'active', 1, 0),
             ('t2', 'key2', 'Scratch', 'active', 2, 0);
    INSERT INTO thread_repositories (id, thread_id, repository_id, folder, worktree, branch, base, port)
      VALUES ('m1', 't1', 'r1', 'app', 'present', 'code/fix-login', 'abc', 4100);
  `);
  return db;
});

/** A store as Code 0.10.0 made it, from that version's own SQL, with a
 * thread in a repository. */
const madeBy0100 = (dir: string) => {
  const db = new Database(join(dir, STORE_FILE));
  db.pragma("journal_mode = WAL");
  db.exec(readFileSync(new URL("./stored-0.10.0.sql", import.meta.url), "utf8"));
  db.pragma("user_version = 1");
  db.exec(`
    INSERT INTO repositories (id, title, source, trust)
      VALUES ('r1', 'App', 'https://example.invalid/app.git', 'untrusted');
    INSERT INTO threads (id, agent_key, title, place, position, active_at)
      VALUES ('t1', 'key1', 'Fix login', 'active', 1, 0);
    INSERT INTO thread_repositories (id, thread_id, repository_id, folder, worktree, branch, base, port)
      VALUES ('m1', 't1', 'r1', 'app', 'present', 'code/fix-login', 'abc', 4100);
    INSERT INTO setups (thread_repository_id, ended) VALUES ('m1', '{}');
  `);
  db.close();
};

/** What `read` answers of the store in `dir`, which it leaves as it is. */
const readingOf = <A>(dir: string, read: (db: Database.Database) => A): A => {
  const db = new Database(join(dir, STORE_FILE), { readonly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
};
const schemaOf = (dir: string) =>
  readingOf(dir, (db) =>
    db.prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY type, name").all(),
  );
/** Every row of every table, by its table. */
const rowsOf = (dir: string): Record<string, unknown[]> =>
  readingOf(dir, (db) =>
    Object.fromEntries(
      db
        .prepare<[], { name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table'")
        .all()
        .map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]),
    ),
  );
/** A folder with a store today's Code made. */
const storeMade = Effect.gen(function* () {
  const dir = yield* tempDir;
  yield* opened(dir);
  return dir;
});

const refused = (db: Database.Database, sql: string) =>
  assert.throws(() => db.exec(sql), /constraint failed/, sql);

const count = (db: Database.Database, table: string) =>
  (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

describe("The stored shape", () => {
  it.effect(
    "a membership's folder is there, and one name once in its thread, whatever its case",
    () =>
      Effect.gen(function* () {
        const db = yield* seeded;
        db.exec(
          "INSERT INTO repositories (id, title, source, trust) VALUES ('r2', 'Docs', NULL, 'untrusted')",
        );
        const member = (id: string, thread: string, folder: string) =>
          `INSERT INTO thread_repositories (id, thread_id, repository_id, folder, worktree)
           VALUES ('${id}', '${thread}', 'r2', ${folder}, 'planned')`;
        refused(db, member("m2", "t1", "NULL"));
        refused(db, member("m2", "t1", "'APP'"));
        // Another thread's folder of that name is its own.
        db.exec(member("m2", "t2", "'app'"));
      }),
  );

  it.effect("a membership's row says one thing about its worktree", () =>
    Effect.gen(function* () {
      const db = yield* seeded;
      const member = (id: string, rest: string) =>
        `INSERT INTO thread_repositories (id, thread_id, repository_id, folder, worktree, branch, base, port)
           VALUES ('${id}', 't2', 'r1', '${id}', ${rest})`;
      // Planned: nothing of a worktree yet.
      refused(db, member("a", "'planned', 'code/a', 'abc', NULL"));
      refused(db, member("a", "'planned', NULL, NULL, 4101"));
      // Present: its branch, its base and its port, all of them.
      refused(db, member("a", "'present', NULL, NULL, 4101"));
      refused(db, member("a", "'present', 'code/a', NULL, 4101"));
      refused(db, member("a", "'present', 'code/a', 'abc', NULL"));
      // Removed: its branch and base stay, its port is given back.
      refused(db, member("a", "'removed', 'code/a', 'abc', 4101"));
      refused(db, member("a", "'removed', 'code/a', NULL, NULL"));
      refused(db, member("a", "'made', 'code/a', 'abc', 4101"));
      // Ports are Code's range, and never shared.
      refused(db, member("a", "'present', 'code/a', 'abc', 4099"));
      refused(db, member("a", "'present', 'code/a', 'abc', 5000"));
      refused(db, member("a", "'present', 'code/a', 'abc', 4100"));
      // Each of the three, told whole, is taken.
      db.exec(member("a", "'planned', NULL, NULL, NULL"));
      db.exec(
        "UPDATE thread_repositories SET worktree = 'present', branch = 'code/a', base = 'abc', port = 4999 WHERE id = 'a'",
      );
      db.exec("UPDATE thread_repositories SET worktree = 'removed', port = NULL WHERE id = 'a'");
    }),
  );

  it.effect("a removed worktree can't take a port back", () =>
    Effect.gen(function* () {
      const db = yield* seeded;
      db.exec("UPDATE thread_repositories SET worktree = 'removed', port = NULL WHERE id = 'm1'");
      refused(db, "UPDATE thread_repositories SET port = 4100 WHERE id = 'm1'");
    }),
  );

  it.effect(
    "a copy's row says one thing about its worktree, and keeps its thread and repository",
    () =>
      Effect.gen(function* () {
        const db = yield* seeded;
        const copy = (id: string, rest: string, helper = id, folder = "app") =>
          `INSERT INTO subagent_copies (id, copy, helper, thread_id, repository_id, name, folder, branch, base, worktree, settling, port)
           VALUES ('${id}', 's1', '${helper}', 't2', 'r1', 'Icons', '${folder}', 'code/icons', 'abc', ${rest})`;
        refused(db, copy("a", "'planned', NULL, NULL"));
        refused(db, copy("a", "'present', NULL, NULL"));
        refused(db, copy("a", "'removed', NULL, 4101"));
        refused(db, copy("a", "'removed', 'pending', NULL"));
        refused(db, copy("a", "'present', NULL, 4099"));
        db.exec(copy("a", "'removed', NULL, NULL"));
        // One a subagent in a repository, one folder a copy whatever its case.
        refused(db, copy("b", "'removed', NULL, NULL", "a", "other"));
        refused(db, copy("b", "'removed', NULL, NULL", "b", "APP"));
        db.exec("UPDATE subagent_copies SET worktree = 'present', port = 4101 WHERE id = 'a'");
        db.exec("UPDATE subagent_copies SET settling = 'pending' WHERE id = 'a'");
        refused(db, "UPDATE subagent_copies SET worktree = 'removed', port = NULL WHERE id = 'a'");
        refused(db, "DELETE FROM threads WHERE id = 't2'");
        db.exec("DELETE FROM threads WHERE id = 't1'");
        refused(db, "DELETE FROM repositories WHERE id = 'r1'");
      }),
  );

  it.effect("a store Code 0.10.0 made opens, its rows as they were, with the copies' table", () =>
    Effect.gen(function* () {
      const dir = yield* tempDir;
      madeBy0100(dir);
      const before = rowsOf(dir);
      assert.strictEqual(before.threads?.length, 1);
      assert.notProperty(before, "subagent_copies");
      // Opened, and opened again.
      for (let time = 0; time < 2; time++) {
        yield* opened(dir);
        const after = rowsOf(dir);
        assert.deepStrictEqual(after, { ...before, subagent_copies: [] });
      }
      // The table is today's, and the rest of the schema is 0.10.0's.
      assert.deepStrictEqual(schemaOf(dir), schemaOf(yield* storeMade));
    }),
  );

  it.effect("two that open a store of 0.10.0's at once both open it, the table made once", () =>
    Effect.gen(function* () {
      const dir = yield* tempDir;
      madeBy0100(dir);
      const file = join(dir, STORE_FILE);
      // The other has made the table and not yet said so: this one sees none.
      const made = new Int32Array(new SharedArrayBuffer(8));
      const other = new Worker(
        `const { workerData: { file, sql, made, sqlite } } = require("node:worker_threads");
         const db = new (require(sqlite))(file);
         db.exec("BEGIN IMMEDIATE;" + sql);
         Atomics.store(made, 0, 1); Atomics.notify(made, 0);
         Atomics.wait(made, 1, 0, 300);
         db.exec("COMMIT"); db.close();`,
        {
          eval: true,
          workerData: {
            file,
            sql: COPIES_SQL,
            made,
            sqlite: createRequire(import.meta.url).resolve("better-sqlite3"),
          },
        },
      );
      const ended = once(other, "exit");
      Atomics.wait(made, 0, 0, 5000);
      assert.strictEqual(made[0], 1);
      yield* opened(dir);
      yield* Effect.promise(() => ended);
      assert.strictEqual(rowsOf(dir).subagent_copies?.length, 0);
    }),
  );

  it.effect("a store of 0.10.0's that can't be written says so, and is left as it was", () =>
    Effect.gen(function* () {
      const dir = yield* tempDir;
      madeBy0100(dir);
      const file = join(dir, STORE_FILE);
      const bytes = readFileSync(file);
      chmodSync(file, 0o444);
      const failure = yield* Effect.flip(opened(dir));
      assert.strictEqual(failure._tag, "STORE_UNREADABLE");
      assert.deepStrictEqual(readFileSync(file), bytes);
    }),
  );

  it.effect("a thread's place carries exactly the facts of that place", () =>
    Effect.gen(function* () {
      const db = yield* seeded;
      refused(db, "UPDATE threads SET place = 'working' WHERE id = 't1'");
      refused(db, "UPDATE threads SET place = 'snoozed' WHERE id = 't1'");
      refused(db, "UPDATE threads SET snoozed_until = 5 WHERE id = 't1'");
      refused(db, "UPDATE threads SET place = 'snoozed', snoozed_until = 5 WHERE id = 't1'");
      refused(db, "UPDATE threads SET snoozed_at = 4 WHERE id = 't1'");
      refused(db, "UPDATE threads SET place = 'settled', settled_at = 5 WHERE id = 't1'");
      refused(db, "UPDATE threads SET place = 'settled', settled_reason = 'idle' WHERE id = 't1'");
      refused(
        db,
        "UPDATE threads SET place = 'settled', settled_at = 5, settled_reason = 'gone' WHERE id = 't1'",
      );
      db.exec(
        "UPDATE threads SET place = 'snoozed', snoozed_until = 5, snoozed_at = 4 WHERE id = 't1'",
      );
      db.exec(
        "UPDATE threads SET place = 'settled', snoozed_until = NULL, snoozed_at = NULL, settled_at = 5, settled_reason = 'merged' WHERE id = 't1'",
      );
    }),
  );

  it.effect(
    "deleting a thread takes its memberships, their setups and pull requests, its held message, its missed points, its earlier agents, its Viewed marks, its review, its Watch, its line conversations and its drawer's hold on a terminal; a repository in use stays",
    () =>
      Effect.gen(function* () {
        const db = yield* seeded;
        db.exec(`
          INSERT INTO setups (thread_repository_id, ended) VALUES ('m1', '{}');
          INSERT INTO sends (thread_id, message) VALUES ('t1', '{"id":"s1","text":"Go"}');
          INSERT INTO pull_requests (thread_repository_id, host, owner, name, number, branch)
            VALUES ('m1', 'github.com', 'acme', 'app', 7, 'code/fix-login');
          INSERT INTO missed_points (thread_id, at, edge, failure) VALUES ('t1', 1, 'end', '{}');
          INSERT INTO earlier_agents (agent_key, thread_id, replaced_at) VALUES ('key0', 't1', 1);
          INSERT INTO watches (thread_id, state) VALUES ('t1', '{"_tag":"Off"}');
          INSERT INTO viewed (thread_id, repository_id, path, pair) VALUES ('t1', 'r1', 'a.txt', 'p');
          INSERT INTO reviewed (thread_id, point, at) VALUES ('t1', 1, 1);
          INSERT INTO line_threads (id, thread_id, repository_id, path, pair, side, from_line, to_line, quoted, at)
            VALUES ('l1', 't1', 'r1', 'src/a.ts', 'a:100644>b:100644', 'new', 3, 4, 'x\ny', 1);
          INSERT INTO line_messages (line_thread_id, n, id, author, text, at)
            VALUES ('l1', 1, 'msg1', 'person', 'Why?', 1), ('l1', 2, 'call1', 'agent', 'Because.', 2);
          INSERT INTO thread_terminals (thread_id, open, height, thread_repository_id, terminal_id)
            VALUES ('t1', 1, 280, 'm1', 'term0001');
        `);
        // Only on a host Code knows, and a real number.
        refused(
          db,
          "INSERT INTO pull_requests (thread_repository_id, host, owner, name, number, branch, merged_at) VALUES ('m1', 'gitlab.com', 'acme', 'app', 8, 'code/x', NULL)",
        );
        refused(
          db,
          "INSERT INTO pull_requests (thread_repository_id, host, owner, name, number, branch, merged_at) VALUES ('m1', 'github.com', 'acme', 'app', 0, 'code/x', NULL)",
        );
        refused(db, "DELETE FROM repositories WHERE id = 'r1'");
        db.exec("DELETE FROM threads WHERE id = 't1'");
        for (const table of [
          "thread_repositories",
          "setups",
          "sends",
          "pull_requests",
          "missed_points",
          "earlier_agents",
          "watches",
          "viewed",
          "reviewed",
          "line_threads",
          "line_messages",
          "thread_terminals",
        ])
          assert.strictEqual(count(db, table), 0, table);
        // Nothing works in it now, so it goes.
        db.exec("DELETE FROM repositories WHERE id = 'r1'");
        assert.strictEqual(count(db, "repositories"), 0);
      }),
  );

  it.effect("a line conversation holds its lines in order, and each message once", () =>
    Effect.gen(function* () {
      const db = yield* seeded;
      db.exec(`
        INSERT INTO line_threads (id, thread_id, repository_id, path, pair, side, from_line, to_line, quoted, at)
          VALUES ('l1', 't1', 'r1', 'src/a.ts', 'p', 'new', 3, 4, 'x', 1);
        INSERT INTO line_messages (line_thread_id, n, id, author, text, at)
          VALUES ('l1', 1, 'msg1', 'person', 'Why?', 1);
      `);
      refused(
        db,
        "INSERT INTO line_threads VALUES ('l2', 't1', 'r1', 'a', 'p', 'new', 5, 4, 'x', 1, NULL)",
      );
      refused(
        db,
        "INSERT INTO line_threads VALUES ('l3', 't1', 'r1', 'a', 'p', 'both', 1, 1, 'x', 1, NULL)",
      );
      refused(db, "INSERT INTO line_messages VALUES ('l1', 2, 'msg1', 'person', NULL, 'Again', 2)");
      refused(db, "INSERT INTO line_messages VALUES ('l1', 3, 'm3', 'someone', NULL, 'Hi', 3)");
      refused(db, "INSERT INTO line_messages VALUES ('lgone', 1, 'm', 'person', NULL, 'Hi', 3)");
      // Another agent's message says who; no one else's does.
      refused(db, "INSERT INTO line_messages VALUES ('l1', 4, 'm4', 'caller', NULL, 'Hi', 4)");
      refused(
        db,
        `INSERT INTO line_messages VALUES ('l1', 5, 'm5', 'agent', '{"_tag":"matter"}', 'Hi', 5)`,
      );
    }),
  );

  it.effect(
    "a drawer keeps its height in bounds, and forgets a worktree gone from its thread",
    () =>
      Effect.gen(function* () {
        const db = yield* seeded;
        db.exec(`
        INSERT INTO thread_terminals (thread_id, open, height, thread_repository_id, terminal_id)
          VALUES ('t1', 0, 180, 'm1', 'term0001'), ('t2', 1, 2000, NULL, NULL);
      `);
        refused(db, "UPDATE thread_terminals SET height = 179 WHERE thread_id = 't1'");
        refused(db, "UPDATE thread_terminals SET height = 2001 WHERE thread_id = 't1'");
        refused(db, "UPDATE thread_terminals SET open = 2 WHERE thread_id = 't1'");
        refused(db, "UPDATE thread_terminals SET terminal_id = '' WHERE thread_id = 't1'");
        refused(db, "INSERT INTO thread_terminals VALUES ('tgone', 0, 280, NULL, NULL)");
        db.exec("DELETE FROM thread_repositories WHERE id = 'm1'");
        assert.deepStrictEqual(
          db
            .prepare(
              "SELECT thread_repository_id, terminal_id FROM thread_terminals WHERE thread_id = 't1'",
            )
            .get(),
          { thread_repository_id: null, terminal_id: "term0001" },
        );
      }),
  );

  it.effect("a pull request keeps one guide, gone with its repository", () =>
    Effect.gen(function* () {
      const db = yield* storeIn(yield* tempDir);
      db.exec(`
        INSERT INTO repositories (id, title, source, trust)
          VALUES ('r1', 'App', 'https://example.invalid/app.git', 'untrusted');
        INSERT INTO pull_request_guides VALUES ('r1', 12, 'abc', '{}');
      `);
      refused(db, "INSERT INTO pull_request_guides VALUES ('r1', 12, 'def', '{}')");
      refused(db, "INSERT INTO pull_request_guides VALUES ('r1', 0, 'def', '{}')");
      refused(db, "INSERT INTO pull_request_guides VALUES ('rgone', 13, 'def', '{}')");
      db.exec("DELETE FROM repositories WHERE id = 'r1'");
      assert.deepStrictEqual(db.prepare("SELECT * FROM pull_request_guides").all(), []);
    }),
  );

  it.effect("Code keeps twenty-one tables and the search index over one, and no others", () =>
    Effect.gen(function* () {
      const db = yield* storeIn(yield* tempDir);
      const tables = db
        .prepare(
          // The search index's own tables are FTS5's, named after it.
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'line_search_%' ORDER BY name",
        )
        .all() as { name: string }[];
      assert.deepStrictEqual(
        tables.map((row) => row.name),
        [
          "chosen_repositories",
          "connections",
          "earlier_agents",
          "line_messages",
          "line_search",
          "line_threads",
          "lines",
          "missed_points",
          "pr_viewed",
          "pull_request_guides",
          "pull_requests",
          "repositories",
          "reviewed",
          "sends",
          "setups",
          "subagent_copies",
          "thread_holds",
          "thread_repositories",
          "thread_terminals",
          "threads",
          "viewed",
          "watches",
        ],
      );
    }),
  );

  it.effect("a store of another format is refused and preserves the database file bytes", () =>
    Effect.gen(function* () {
      for (const format of [2, 9]) {
        const dir = yield* tempDir;
        const newer = new Database(join(dir, STORE_FILE));
        newer.pragma(`user_version = ${format}`);
        newer.exec("CREATE TABLE theirs (x TEXT)");
        newer.close();
        const before = readFileSync(join(dir, STORE_FILE));
        const failure = yield* Effect.flip(opened(dir));
        assert.strictEqual(failure._tag, "STORE_FORMAT_UNKNOWN");
        assert.deepStrictEqual(readFileSync(join(dir, STORE_FILE)), before);
        const after = new Database(join(dir, STORE_FILE), { readonly: true });
        assert.strictEqual(after.pragma("user_version", { simple: true }), format);
        assert.deepStrictEqual(
          after.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all(),
          [{ name: "theirs" }],
        );
        after.close();
      }
    }),
  );

  it.effect("a store Code wrote opens again as it is", () =>
    Effect.gen(function* () {
      const dir = yield* tempDir;
      yield* Effect.scoped(
        Effect.map(storeIn(dir), (db) =>
          db.exec(
            "INSERT INTO repositories (id, title, source, trust) VALUES ('r1', 'App', NULL, 'untrusted')",
          ),
        ),
      );
      yield* opened(dir);
      const db = yield* storeIn(dir);
      assert.strictEqual(count(db, "repositories"), 1);
    }),
  );
});

describe("Ids and folders", () => {
  it("each id schema takes only its own kind", () => {
    assert.isTrue(Schema.is(ThreadId)(newThreadId()));
    assert.isFalse(Schema.is(ThreadId)(newMembershipId()));
    assert.isFalse(Schema.is(ThreadId)(newRepositoryId()));
    assert.isTrue(Schema.is(MembershipId)(newMembershipId()));
    assert.isFalse(Schema.is(MembershipId)(newThreadId()));
    assert.isTrue(Schema.is(RepositoryId)(newRepositoryId()));
    // Twelve characters, lowercase letters and digits: what a folder is named.
    assert.isFalse(Schema.is(ThreadId)("tabc"));
    assert.isFalse(Schema.is(ThreadId)("tABCDEFGHIJK"));
    assert.isFalse(Schema.is(ThreadId)("t../../etc/x"));
  });

  it.effect("a worktree's folder is inside its thread's, by the name it was given", () =>
    Effect.gen(function* () {
      const root = yield* tempDir;
      const paths = yield* Effect.provide(
        Effect.service(Paths),
        Paths.layer.pipe(Layer.provide(quarkAt(root))),
      );
      const thread = newThreadId();
      const repository = newRepositoryId();
      assert.strictEqual(paths.thread(thread), join(root, "t", thread));
      assert.strictEqual(paths.worktree(thread, "bakery"), join(root, "t", thread, "bakery"));
      assert.strictEqual(paths.clone(repository), join(root, "c", repository));
    }),
  );

  it.effect("a data folder too deep for worktrees is refused", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        Effect.provide(
          Effect.service(Paths),
          Paths.layer.pipe(Layer.provide(quarkAt(`/${"deep/".repeat(40)}code`))),
        ),
      );
      assert.strictEqual(failure._tag, "DATA_FOLDER_TOO_LONG");
      // Reckoned with a folder name of its longest: 160 characters leave too
      // few for one of 32 under a thread's, though enough for an id of 12.
      const near = yield* Effect.flip(
        Effect.provide(
          Effect.service(Paths),
          Paths.layer.pipe(Layer.provide(quarkAt(`/${"d".repeat(159)}`))),
        ),
      );
      assert.strictEqual(near._tag, "DATA_FOLDER_TOO_LONG");
    }),
  );
});

it.effect.each(["missing", "zero-length", "unnumbered empty"])(
  "a %s store opens in today's format and opens again",
  (file) =>
    Effect.gen(function* () {
      const dir = yield* tempDir;
      if (file === "zero-length") writeFileSync(join(dir, STORE_FILE), "");
      if (file === "unnumbered empty") {
        const empty = new Database(join(dir, STORE_FILE));
        empty.pragma("user_version = 0");
        empty.close();
      }
      yield* Effect.scoped(
        Effect.gen(function* () {
          const db = yield* storeIn(dir);
          assert.strictEqual(db.pragma("user_version", { simple: true }), 1);
        }),
      );
      yield* opened(dir);
    }),
);

it.effect.each(
  [-1, 0, 2, 6].flatMap((format) =>
    ["closed", "empty WAL", "WAL and SHM", "WAL only"].map((files) => ({ format, files })),
  ),
)(
  "refuses format $format with $files, preserving data and closed numbered stores",
  ({ format, files }) =>
    Effect.gen(function* () {
      const source = yield* tempDir;
      const dir = yield* tempDir;
      const file = join(source, STORE_FILE);
      const db = new Database(file);
      try {
        db.pragma("journal_mode = WAL");
        db.exec("CREATE TABLE kept(value TEXT); INSERT INTO kept VALUES ('keep this')");
        db.pragma(`user_version = ${format}`);
        assert.strictEqual(db.pragma("user_version", { simple: true }), format);
        if (files === "closed" || files === "empty WAL") db.close();
        for (const name of readdirSync(source)) {
          if (files !== "WAL only" || !name.endsWith("-shm"))
            copyFileSync(join(source, name), join(dir, name));
        }
        if (files === "empty WAL") writeFileSync(join(dir, `${STORE_FILE}-wal`), "");
        if (files === "closed" || files === "empty WAL")
          assert.strictEqual(readFileSync(join(dir, STORE_FILE)).readInt32BE(60), format);
        const inventory = () =>
          readdirSync(dir)
            .sort()
            .map((name) => ({
              name,
              hash: createHash("sha256")
                .update(readFileSync(join(dir, name)))
                .digest("hex"),
            }));
        const before = inventory();
        const failure = yield* Effect.flip(opened(dir));
        assert.strictEqual(failure._tag, "STORE_FORMAT_UNKNOWN");
        assert.propertyVal(failure, "format", format);
        if (format !== 0 && (files === "closed" || files === "empty WAL"))
          assert.deepStrictEqual(inventory(), before);
        else {
          const after = inventory();
          for (const row of before.filter((row) => !row.name.endsWith("-shm")))
            assert.deepStrictEqual(
              after.find((each) => each.name === row.name),
              row,
            );
        }
      } finally {
        if (db.open) db.close();
      }
    }),
);

it.effect.each([
  { kind: "wrong magic", bytes: "not a database".repeat(20) },
  { kind: "short header", bytes: "SQLite format 3\0" },
])("a $kind fails as unreadable without changing files", ({ bytes }) =>
  Effect.gen(function* () {
    const dir = yield* tempDir;
    const file = join(dir, STORE_FILE);
    writeFileSync(file, bytes);
    const failure = yield* Effect.flip(opened(dir));
    assert.strictEqual(failure._tag, "STORE_UNREADABLE");
    assert.strictEqual(readFileSync(file, "utf8"), bytes);
    assert.deepStrictEqual(readdirSync(dir), [STORE_FILE]);
  }),
);

it.effect("opens the current format from WAL when the header holds another one", () =>
  Effect.gen(function* () {
    const source = yield* tempDir;
    const dir = yield* tempDir;
    yield* opened(source);
    const file = join(source, STORE_FILE);
    const closed = new Database(file);
    closed.pragma("user_version = 2");
    closed.close();
    const writer = new Database(file);
    try {
      writer.pragma("journal_mode = WAL");
      writer.pragma("user_version = 1");
      writer.exec(
        "INSERT INTO repositories (id, title, source, trust) VALUES ('r1', 'Kept in WAL', NULL, 'untrusted')",
      );
      assert.strictEqual(readFileSync(file).readInt32BE(60), 2);
      assert.strictEqual(writer.pragma("user_version", { simple: true }), 1);
      for (const name of [STORE_FILE, `${STORE_FILE}-wal`])
        copyFileSync(join(source, name), join(dir, name));
      yield* opened(dir);
      const db = yield* storeIn(dir);
      assert.deepStrictEqual(db.prepare("SELECT title FROM repositories").all(), [
        { title: "Kept in WAL" },
      ]);
    } finally {
      writer.close();
    }
  }),
);

it("reconcile updates keyed arrays and nested objects in place while preserving untouched entries", () => {
  const untouched = { id: "a", title: "Alpha", nested: { count: 1 } };
  const updated = { id: "b", title: "Beta", nested: { count: 2 } };
  const draft = [untouched, updated];
  reconcile(draft, [
    { id: "b", title: "Beta edited", nested: { count: 2 } },
    { id: "a", title: "Alpha", nested: { count: 1 } },
    { id: "c", title: "Gamma", nested: { count: 3 } },
  ]);
  assert.deepStrictEqual(draft, [
    { id: "b", title: "Beta edited", nested: { count: 2 } },
    { id: "a", title: "Alpha", nested: { count: 1 } },
    { id: "c", title: "Gamma", nested: { count: 3 } },
  ]);
  assert.strictEqual(draft[1], untouched);
  assert.strictEqual(draft[0], updated);
});
