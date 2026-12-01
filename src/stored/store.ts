// Code's one database, `store.db` in its data folder: what grows with use
// and what must change together. Each domain's tables are beside its shapes
// (`repositories.ts`, `threads.ts`) and its statements are with its owner;
// this file opens the database and is the one way to run anything on it: a
// statement runs only inside `read` or `write`, which alone hand out what
// runs it.
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { StateRef } from "@matter/sdk";
import { Quark, State } from "@matter/sdk/backend";
import Database from "better-sqlite3";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { CHOSEN_SQL } from "./chosen.ts";
import { COPIES_SQL } from "./copies.ts";
import { StoreFailed, StoreFormatUnknown, StoreUnreadable } from "./failures.ts";
import { GUIDES_SQL } from "./guides.ts";
import { HOLDS_SQL } from "./holds.ts";
import { RowUnreadable } from "./json.ts";
import { PRS_SQL } from "./prs.ts";
import { REPOSITORIES_SQL } from "./repositories.ts";
import { REVIEW_SQL } from "./review.ts";
import { SEARCH_SQL } from "./search.ts";
import { TERMINALS_SQL } from "./terminals.ts";
import { THREADS_SQL } from "./threads.ts";
import { WATCHES_SQL } from "./watches.ts";

export const STORE_FILE = "store.db";
/** Code's one store format. Any other number is refused with its data left
 * as it is, never converted. An empty file or an unnumbered database with no
 * schema objects at all starts as new. */
const FORMAT = 1;

/** A clean header decides the format; a nonempty WAL may hold a newer one.
 * Format 0 needs SQLite's schema check, which may create side files. Reading
 * a WAL may rebuild its SHM index, leaving database and WAL data untouched. */
function readFormat(file: string): number | "new" | undefined {
  if (!statSync(file, { throwIfNoEntry: false })?.size) return "new";
  if (statSync(`${file}-wal`, { throwIfNoEntry: false })?.size) return undefined;
  const fd = openSync(file, "r");
  try {
    const header = Buffer.alloc(100);
    if (
      readSync(fd, header, 0, header.length, 0) !== header.length ||
      header.toString("utf8", 0, 16) !== "SQLite format 3\0"
    )
      throw new Database.SqliteError("file is not a database", "SQLITE_NOTADB");
    return header.readInt32BE(60);
  } finally {
    closeSync(fd);
  }
}

/** Today’s tables, made together for a new store. */
const CURRENT_TABLES = [
  REPOSITORIES_SQL,
  THREADS_SQL,
  PRS_SQL,
  REVIEW_SQL,
  WATCHES_SQL,
  CHOSEN_SQL,
  SEARCH_SQL,
  TERMINALS_SQL,
  HOLDS_SQL,
  GUIDES_SQL,
  COPIES_SQL,
];

/** What a format 1 store made before subagents' copies lacks, the one thing
 * Code adds to a store it finds: an empty table, with nothing that is there
 * read, converted or changed. */
const HAS_COPIES =
  "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'subagent_copies'";

/** What SQLite says when the disk or the file refuses, which the person can
 * fix. Anything else it throws (a constraint, a statement that doesn't
 * parse) is a bug in Code. */
const REFUSED_BY_DISK = /^SQLITE_(FULL|IOERR|BUSY|LOCKED|READONLY|CANTOPEN|CORRUPT|NOTADB|NOMEM)/;
const refusedByDisk = (cause: unknown) =>
  cause instanceof Database.SqliteError && REFUSED_BY_DISK.test(cause.code);

/** Whether a write was refused because another table's row still points at
 * what it would delete. */
export const isForeignKey = (cause: unknown) =>
  cause instanceof Database.SqliteError && cause.code === "SQLITE_CONSTRAINT_FOREIGNKEY";

/** One of an owner's statements, prepared once. It has nothing to run it
 * with: `read` and `write` hand that out. */
class Prepared<Params extends unknown[], Row> {
  readonly #statement: Database.Statement<Params, Row>;
  constructor(statement: Database.Statement<Params, Row>) {
    this.#statement = statement;
  }
  static readonly reading: Reading = {
    get: (prepared, ...params) => prepared.#statement.get(...params),
    all: (prepared, ...params) => prepared.#statement.all(...params),
  };
  static readonly writing: Writing = {
    ...Prepared.reading,
    run: (prepared, ...params) => prepared.#statement.run(...params).changes,
  };
}
export type Statement<Params extends unknown[], Row = unknown> = Prepared<Params, Row>;

/** What a read runs statements with. */
export interface Reading {
  readonly get: <Params extends unknown[], Row>(
    statement: Statement<Params, Row>,
    ...params: Params
  ) => Row | undefined;
  readonly all: <Params extends unknown[], Row>(
    statement: Statement<Params, Row>,
    ...params: Params
  ) => Row[];
}
/** What a write runs statements with: `run` answers how many rows it changed. */
export interface Writing extends Reading {
  readonly run: <Params extends unknown[]>(
    statement: Statement<Params>,
    ...params: Params
  ) => number;
}

export { rowJson } from "./json.ts";

const attempt = <A>(work: () => A): Effect.Effect<A, StoreFailed> =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(work());
    } catch (cause) {
      if (refusedByDisk(cause)) return Effect.fail(new StoreFailed({ reason: "disk", cause }));
      if (cause instanceof RowUnreadable)
        return Effect.fail(new StoreFailed({ reason: "unreadable", cause }));
      return Effect.die(cause);
    }
  });

const open = (dataDir: string) =>
  Effect.acquireRelease(
    Effect.try({
      try: () => {
        const db = new Database(join(dataDir, STORE_FILE));
        try {
          db.pragma("journal_mode = WAL");
          db.pragma("foreign_keys = ON");
          return db;
        } catch (cause) {
          db.close();
          throw cause;
        }
      },
      catch: (cause) => new StoreUnreadable({ cause }),
    }),
    (db) => Effect.sync(() => db.close()),
  );

export class Store extends Context.Service<
  Store,
  {
    readonly prepare: <Params extends unknown[] = [], Row = unknown>(
      sql: string,
    ) => Statement<Params, Row>;
    readonly read: <A>(work: (db: Reading) => A) => Effect.Effect<A, StoreFailed>;
    /** Runs `work` as one transaction: all of its writes, or none. */
    readonly write: <A>(work: (db: Writing) => A) => Effect.Effect<A, StoreFailed>;
  }
>()("@matter/code/Store") {
  /** Opens today's database, written whole when new, with the copies' table
   * added where it is all that is missing; another format is refused. */
  static readonly layer = Layer.effect(
    Store,
    Effect.gen(function* () {
      const dataDir = (yield* Quark).dataDir;
      const unreadable = (cause: unknown) => new StoreUnreadable({ cause });
      // Check before write access: even changing journal mode rewrites the file.
      const lacks = yield* Effect.try({
        try: () => {
          const file = join(dataDir, STORE_FILE);
          const header = readFormat(file);
          if (header === "new") return "everything";
          if (header !== undefined && header !== 0 && header !== FORMAT)
            throw new StoreFormatUnknown({ format: header });
          const check = new Database(file, { readonly: true, fileMustExist: true });
          try {
            const format = check.pragma("user_version", { simple: true }) as number;
            if (format === FORMAT) return check.prepare(HAS_COPIES).get() ? "nothing" : "copies";
            if (format === 0 && !check.prepare("SELECT name FROM sqlite_schema LIMIT 1").get())
              return "everything";
            throw new StoreFormatUnknown({ format });
          } finally {
            check.close();
          }
        },
        catch: (cause) => (cause instanceof StoreFormatUnknown ? cause : unreadable(cause)),
      });
      const db = yield* open(dataDir);
      if (lacks === "everything")
        yield* Effect.try({
          try: db.transaction(() => {
            for (const tables of CURRENT_TABLES) db.exec(tables);
            db.pragma(`user_version = ${FORMAT}`);
          }),
          catch: unreadable,
        });
      // Another that opens it at once may have made it since the check.
      if (lacks === "copies")
        yield* Effect.try({
          try: db.transaction(() => {
            if (!db.prepare(HAS_COPIES).get()) db.exec(COPIES_SQL);
          }).immediate,
          catch: unreadable,
        });
      return Store.of({
        prepare: (sql) => new Prepared(db.prepare(sql)),
        read: (work) => attempt(() => work(Prepared.reading)),
        write: (work) => attempt(db.transaction(() => work(Prepared.writing))),
      });
    }),
  );
}

// biome-ignore lint/suspicious/noExplicitAny: a state of any value, as the SDK's own `State.memory` takes one
type AnyStateRef = StateRef<any>;
type ValueOf<Ref> = Ref extends StateRef<infer A> ? A : never;

/** Rows of the store with the copy of them every window reads, which never
 * part: `change` runs one transaction, reads the rows it left and sets the
 * copy, as one step that an interruption can't split. Whoever calls this for
 * a table is its one owner: nothing else writes it. */
export const published = <Ref extends AnyStateRef>(ref: Ref, rows: (db: Reading) => ValueOf<Ref>) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const state = yield* State.memory(ref, yield* store.read(rows));
    const change = <Answer>(work: (db: Writing) => Answer) =>
      store
        .write((db) => ({ answer: work(db), left: rows(db) }))
        .pipe(
          Effect.flatMap(({ answer, left }) => Effect.as(state.set(left), answer)),
          Effect.uninterruptible,
        );
    return { state, change };
  });

/** A column its table's CHECKs say is there. */
export const checked = <A>(value: A | null): A => {
  if (value === null) throw new Error("A row of Code's records broke its table's CHECK");
  return value;
};
