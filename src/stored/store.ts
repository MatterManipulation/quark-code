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
          db.pragma("busy_timeout = 5000");
          db.pragma("journal_mode = WAL");
          db.pragma("foreign_keys = ON");
          db.pragma("synchronous = NORMAL");
          db.pragma("temp_store = MEMORY");
          db.pragma("cache_size = -16000");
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
          if (header === FORMAT) return "checkCopies";
          if (header !== undefined && header !== 0)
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
      if (lacks === "copies" || lacks === "checkCopies")
        yield* Effect.try({
          try: () => {
            if (db.prepare(HAS_COPIES).get()) return;
            db.transaction(() => {
              if (!db.prepare(HAS_COPIES).get()) db.exec(COPIES_SQL);
            }).immediate();
          },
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

/** An owner's statements, prepared once for each store. */
export const preparedOnce = <Statements>(
  prepare: (store: (typeof Store)["Service"]) => Statements,
) => {
  const made = new WeakMap<(typeof Store)["Service"], Statements>();
  return (store: (typeof Store)["Service"]): Statements => {
    const cached = made.get(store) ?? prepare(store);
    made.set(store, cached);
    return cached;
  };
};

// biome-ignore lint/suspicious/noExplicitAny: a state of any value, as the SDK's own `State.memory` takes one
type AnyStateRef = StateRef<any>;
type ValueOf<Ref> = Ref extends StateRef<infer A> ? A : never;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Structural equality for JSON state values (and Matter draft proxies). */
export const jsonEqual = (left: unknown, right: unknown): boolean => {
  if (left === right) return true;
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null)
    return false;
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) if (!jsonEqual(left[i], right[i])) return false;
    return true;
  }
  if (Array.isArray(right)) return false;
  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;
  const keys = Object.keys(leftObj);
  if (keys.length !== Object.keys(rightObj).length) return false;
  for (const key of keys)
    if (!Object.hasOwn(rightObj, key) || !jsonEqual(leftObj[key], rightObj[key])) return false;
  return true;
};

const uniqueIds = (items: readonly unknown[]): Map<string, number> | null => {
  const ids = new Map<string, number>();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!isPlainObject(item) || typeof item.id !== "string" || ids.has(item.id)) return null;
    ids.set(item.id, i);
  }
  return ids;
};

const reconcileObject = (draft: Record<string, unknown>, next: Record<string, unknown>): void => {
  for (const key of Object.keys(draft)) {
    if (!Object.hasOwn(next, key) || next[key] === undefined) delete draft[key];
  }
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined) continue;
    if (!Object.hasOwn(draft, key)) {
      draft[key] = value;
      continue;
    }
    const cur = draft[key];
    if (Object.is(cur, value)) continue;
    if (isPlainObject(cur) && isPlainObject(value) && cur._tag === value._tag)
      reconcileObject(cur, value);
    else if (Array.isArray(cur) && Array.isArray(value)) reconcileArray(cur, value);
    else draft[key] = value;
  }
};

const reconcileArray = (draft: unknown[], next: readonly unknown[]): void => {
  const draftIds = uniqueIds(draft);
  const nextIds = uniqueIds(next);
  if (draftIds !== null && nextIds !== null) {
    if (
      draft.length === next.length &&
      draft.every((item, i) => (item as { id: string }).id === (next[i] as { id: string }).id)
    ) {
      for (let i = 0; i < next.length; i++) {
        const cur = draft[i] as Record<string, unknown>;
        const item = next[i] as Record<string, unknown>;
        if (Object.is(cur, item)) continue;
        if (cur._tag === item._tag) reconcileObject(cur, item);
        else draft[i] = item;
      }
      return;
    }
    for (let i = draft.length - 1; i >= 0; i--) {
      if (!nextIds.has((draft[i] as { id: string }).id)) draft.splice(i, 1);
    }
    let inOrder = true;
    let prevRank = -1;
    for (let i = 0; i < draft.length; i++) {
      const rank = nextIds.get((draft[i] as { id: string }).id) ?? -1;
      if (rank < prevRank) {
        inOrder = false;
        break;
      }
      prevRank = rank;
    }
    if (!inOrder)
      draft.sort(
        (a, b) =>
          (nextIds.get((a as { id: string }).id) ?? 0) -
          (nextIds.get((b as { id: string }).id) ?? 0),
      );
    for (let i = 0; i < next.length; i++) {
      const item = next[i] as Record<string, unknown>;
      if (i >= draft.length || (draft[i] as { id: string }).id !== item.id) {
        draft.splice(i, 0, item);
      } else {
        const cur = draft[i] as Record<string, unknown>;
        if (Object.is(cur, item)) continue;
        if (cur._tag === item._tag) reconcileObject(cur, item);
        else draft[i] = item;
      }
    }
    return;
  }
  const shared = Math.min(draft.length, next.length);
  for (let i = 0; i < shared; i++) {
    const cur = draft[i];
    const item = next[i];
    if (Object.is(cur, item)) continue;
    if (isPlainObject(cur) && isPlainObject(item) && cur._tag === item._tag)
      reconcileObject(cur, item);
    else if (Array.isArray(cur) && Array.isArray(item)) reconcileArray(cur, item);
    else draft[i] = item;
  }
  if (draft.length > next.length) draft.splice(next.length, draft.length - next.length);
  else if (draft.length < next.length) draft.push(...next.slice(draft.length));
};

/** Reconciles a Matter state draft to `next` in place so only changed entries
 * and fields travel as delta ops and untouched entries keep object identity. */
export const reconcile = (draft: unknown, next: unknown): void => {
  if (Array.isArray(draft) && Array.isArray(next)) reconcileArray(draft, next);
  else if (isPlainObject(draft) && isPlainObject(next)) reconcileObject(draft, next);
};

/** Rows of the store with the copy of them every window reads, which never
 * part: `change` runs one transaction, reads the rows it left and reconciles
 * the copy via delta ops, as one step that an interruption can't split.
 * Whoever calls this for a table is its one owner: nothing else writes it. */
export const published = <Ref extends AnyStateRef>(ref: Ref, rows: (db: Reading) => ValueOf<Ref>) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const state = yield* State.memory(ref, yield* store.read(rows));
    const publish = (left: ValueOf<Ref>) =>
      typeof left === "object" && left !== null
        ? state.change((draft) => {
            reconcile(draft, left);
          })
        : Effect.flatMap(state.get, (current) =>
            Object.is(current, left) ? Effect.void : state.set(left),
          );
    const changeIf = <Answer>(
      work: (db: Writing) => { readonly changed: boolean; readonly answer: Answer },
    ) =>
      store
        .write((db) => {
          const { changed, answer } = work(db);
          return changed
            ? { changed: true as const, answer, left: rows(db) }
            : { changed: false as const, answer };
        })
        .pipe(
          Effect.flatMap((result) =>
            result.changed
              ? Effect.as(publish(result.left), result.answer)
              : Effect.succeed(result.answer),
          ),
          Effect.uninterruptible,
        );
    const change = <Answer>(work: (db: Writing) => Answer) =>
      changeIf((db) => ({ changed: true, answer: work(db) }));
    const sync = store.read(rows).pipe(Effect.flatMap(publish), Effect.uninterruptible);
    return { state, change, changeIf, sync };
  });

/** A column its table's CHECKs say is there. */
export const checked = <A>(value: A | null): A => {
  if (value === null) throw new Error("A row of Code's records broke its table's CHECK");
  return value;
};
