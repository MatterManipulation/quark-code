// Reading a thread's folder, the one way: what Delete reviews of it and what
// a scratch thread's Files show. A folder lists as empty only when it isn't
// there; one that can't be read fails, so nothing goes unseen. A link is
// never followed. Only a regular file is opened, without following a link
// or waiting, and read only while it is still regular: reading a FIFO waits
// for ever, and a device or a socket misreads.
import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { type FileHandle, lstat, open, readdir, readlink, realpath } from "node:fs/promises";
import { isAbsolute, join, sep } from "node:path";
import * as Effect from "effect/Effect";
import { Caught } from "../domain/coded.ts";
import { BYTES_READ, FILES_READ } from "./read-limits.ts";

const READ_CONCURRENCY = 8;

/** A file that isn't regular or a link, by its kind. */
export const kindOf = (stat: Stats) =>
  stat.isFIFO()
    ? "fifo"
    : stat.isSocket()
      ? "socket"
      : stat.isBlockDevice()
        ? "block device"
        : stat.isCharacterDevice()
          ? "character device"
          : "other";

/** A folder's names; none only when it isn't there. */
export const listed = (folder: string) =>
  Effect.tryPromise({ try: () => readdir(folder), catch: (cause) => new Caught({ cause }) }).pipe(
    Effect.catchIf(
      ({ cause }) => (cause as NodeJS.ErrnoException).code === "ENOENT",
      () => Effect.succeed([] as string[]),
    ),
  );

const readBounded = Effect.fn(function* (handle: FileHandle, limit: number, position: number) {
  if (limit <= 0) return { bytes: Buffer.alloc(0), eof: false };
  const bytes = Buffer.alloc(limit);
  let total = 0;
  let eof = false;
  while (total < limit) {
    const { bytesRead } = yield* Effect.tryPromise({
      try: () => handle.read(bytes, total, limit - total, position + total),
      catch: (cause) => new Caught({ cause }),
    });
    if (bytesRead === 0) {
      eof = true;
      break;
    }
    total += bytesRead;
  }
  return { bytes: total === limit ? bytes : bytes.subarray(0, total), eof };
});

/** A regular file's bytes, at most `limit` of them, or its kind when it
 * isn't one (any more). */
export const regularBytes = Effect.fn(function* (
  full: string,
  limit = Number.POSITIVE_INFINITY,
): Effect.fn.Return<
  { readonly bytes: Buffer; readonly size: number } | { readonly kind: string },
  Caught
> {
  // Keeping the read's Exit makes a close failure take precedence, as finally did.
  const read = yield* Effect.acquireUseRelease(
    Effect.tryPromise({
      try: () =>
        open(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)),
      catch: (cause) => new Caught({ cause }),
    }),
    (handle) =>
      Effect.gen(function* () {
        const now = yield* Effect.tryPromise({
          try: () => handle.stat(),
          catch: (cause) => new Caught({ cause }),
        });
        if (!now.isFile()) return { kind: kindOf(now) };
        if (!Number.isFinite(limit))
          return {
            bytes: yield* Effect.tryPromise({
              try: () => handle.readFile(),
              catch: (cause) => new Caught({ cause }),
            }),
            size: now.size,
          };
        const capped = Math.min(now.size, limit);
        const { bytes } = yield* readBounded(handle, capped, 0);
        return { bytes, size: now.size };
      }).pipe(Effect.exit),
    (handle) =>
      Effect.tryPromise({
        try: () => handle.close(),
        catch: (cause) => new Caught({ cause }),
      }),
  );
  return yield* read;
});

/** Reads the first `sniff` bytes of a regular file and only reads up to
 * `limit` bytes when `isBinary` accepts the sniffed prefix. */
export const sniffedRegularBytes = Effect.fn(function* (
  full: string,
  sniff: number,
  limit: number,
  isBinary: (head: Buffer, size: number, eof: boolean) => boolean,
): Effect.fn.Return<
  | { readonly kind: string }
  | { readonly binary: true; readonly size: number }
  | { readonly binary: false; readonly bytes: Buffer; readonly size: number },
  Caught
> {
  const read = yield* Effect.acquireUseRelease(
    Effect.tryPromise({
      try: () =>
        open(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)),
      catch: (cause) => new Caught({ cause }),
    }),
    (handle) =>
      Effect.gen(function* () {
        const now = yield* Effect.tryPromise({
          try: () => handle.stat(),
          catch: (cause) => new Caught({ cause }),
        });
        if (!now.isFile()) return { kind: kindOf(now) };
        const totalLimit = Math.min(now.size, limit);
        const sniffLen = Math.min(totalLimit, sniff);
        const head = yield* readBounded(handle, sniffLen, 0);
        if (isBinary(head.bytes, now.size, head.eof))
          return { binary: true as const, size: now.size };
        if (head.eof || head.bytes.length >= totalLimit)
          return { binary: false as const, bytes: head.bytes, size: now.size };
        const rest = yield* readBounded(handle, totalLimit - head.bytes.length, head.bytes.length);
        const bytes =
          rest.bytes.length === 0 ? head.bytes : Buffer.concat([head.bytes, rest.bytes]);
        return { binary: false as const, bytes, size: now.size };
      }).pipe(Effect.exit),
    (handle) =>
      Effect.tryPromise({
        try: () => handle.close(),
        catch: (cause) => new Caught({ cause }),
      }),
  );
  return yield* read;
});

/** Past `FILES_READ` or `BYTES_READ`. */
export class TooMuchToRead extends Error {}

type EntryContent =
  | { readonly _tag: "file"; readonly bytes: Buffer }
  | { readonly _tag: "raw"; readonly text: string };

const readEntryContent = Effect.fn(function* (
  full: string,
  stat: Stats,
): Effect.fn.Return<EntryContent, Caught> {
  if (stat.isSymbolicLink())
    return {
      _tag: "raw",
      text: `link\0${yield* Effect.tryPromise({ try: () => readlink(full), catch: (cause) => new Caught({ cause }) })}`,
    };
  if (!stat.isFile()) return { _tag: "raw", text: `kind\0${kindOf(stat)}` };
  const read = yield* regularBytes(full);
  return "kind" in read
    ? { _tag: "raw", text: `kind\0${read.kind}` }
    : { _tag: "file", bytes: read.bytes };
});

/** What the digest takes of one file: a regular file's content, a link's
 * target, anything else its kind. */
export const contentOf = Effect.fn(function* (full: string, stat: Stats) {
  const entry = yield* readEntryContent(full, stat);
  return entry._tag === "raw"
    ? Buffer.from(entry.text)
    : Buffer.concat([Buffer.from("file\0"), entry.bytes]);
});

/** Every file under each of `starts` (paths from `root`, "" for `root`
 * itself; a folder is read whole), links not followed, each by its path and
 * size, and all of them by one digest of names, sizes and content. A folder
 * in `skip` (a full path) isn't read. Past the bounds it fails with
 * `Caught` carrying `TooMuchToRead`; a folder that can't be read, or a path gone, fails. */
export const filesRead = Effect.fn(function* (
  root: string,
  starts: readonly string[],
  skip: ReadonlySet<string> = new Set(),
) {
  const collected: { readonly full: string; readonly path: string; readonly stat: Stats }[] = [];
  let bytes = 0;
  const walk = Effect.fn(function* (
    items: readonly { readonly full: string; readonly path: string }[],
  ): Effect.fn.Return<void, Caught> {
    const eligible = items.filter(({ full }) => !skip.has(full));
    const stats = yield* Effect.forEach(
      eligible,
      ({ full, path }) =>
        Effect.tryPromise({
          try: () => lstat(full),
          catch: (cause) => new Caught({ cause }),
        }).pipe(Effect.map((stat) => ({ full, path, stat }))),
      { concurrency: READ_CONCURRENCY },
    );
    for (const entry of stats) {
      if (entry.stat.isDirectory()) {
        const names = (yield* listed(entry.full)).sort();
        if (names.length > 0)
          yield* walk(
            names.map((name) => ({
              full: join(entry.full, name),
              path: entry.path === "" ? name : `${entry.path}/${name}`,
            })),
          );
        continue;
      }
      if (collected.length >= FILES_READ || bytes + entry.stat.size > BYTES_READ)
        return yield* new Caught({ cause: new TooMuchToRead() });
      bytes += entry.stat.size;
      collected.push(entry);
    }
  });
  yield* walk(
    [...new Set(starts)].sort().map((start) => ({
      full: start === "" ? root : join(root, ...start.split("/")),
      path: start,
    })),
  );
  const hash = createHash("sha256");
  for (let start = 0; start < collected.length; start += READ_CONCURRENCY) {
    const batch = collected.slice(start, start + READ_CONCURRENCY);
    const contents = yield* Effect.forEach(
      batch,
      ({ full, stat }) => readEntryContent(full, stat),
      { concurrency: READ_CONCURRENCY },
    );
    for (let i = 0; i < batch.length; i += 1) {
      const entry = batch[i];
      const content = contents[i];
      if (entry === undefined || content === undefined) continue;
      hash.update(`${entry.path}\0${entry.stat.size}\0`);
      if (content._tag === "file") hash.update("file\0").update(content.bytes);
      else hash.update(content.text);
      hash.update("\0");
    }
  }
  return {
    files: collected.map(({ path, stat }) => ({ path, size: stat.size })),
    digest: hash.digest("hex"),
  };
});

/** Where `path` (from `root`, "/" between its parts) really is, then `use`
 * on it: the one inside-the-folder rule, by real path, for whatever reads or
 * opens a thread's file. It is checked before `use` and again after, not
 * bound: a parent swapped for a link in between refuses what `use` read,
 * and one swapped and back again before the second look isn't seen.
 * "outside" when it, or a link on its way, leads out of `root`; "gone" when
 * it isn't there. Any other refusal of the disk, or of `use`, fails. */
export const realInside = Effect.fn(function* <A, E, R>(
  root: string,
  path: string,
  use: (real: string, home: string) => Effect.Effect<A, E, R>,
): Effect.fn.Return<
  { readonly real: string; readonly value: A } | "outside" | "gone",
  E | Caught,
  R
> {
  const parts = path.split(/[\\/]/u).filter((part) => part !== "" && part !== ".");
  if (path.includes("\0") || parts.includes("..") || isAbsolute(path)) return "outside";
  const look = Effect.gen(function* () {
    const [home, real] = yield* Effect.all(
      [
        Effect.tryPromise({ try: () => realpath(root), catch: (cause) => new Caught({ cause }) }),
        Effect.tryPromise({
          try: () => realpath(join(root, ...parts)),
          catch: (cause) => new Caught({ cause }),
        }),
      ],
      { concurrency: 2 },
    );
    return real === home || real.startsWith(home + sep) ? ({ home, real } as const) : "outside";
  }).pipe(
    Effect.catchIf(
      ({ cause }) => (cause as NodeJS.ErrnoException).code === "ENOENT",
      () => Effect.succeed("gone" as const),
    ),
  );
  const before = yield* look;
  if (before === "outside" || before === "gone") return before;
  const value = yield* use(before.real, before.home);
  const after = yield* look;
  if (after === "gone") return "gone";
  if (after === "outside") return "outside";
  return after.real === before.real ? { real: before.real, value } : "outside";
});
