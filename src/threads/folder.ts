// Reading a thread's folder, the one way: what Delete reviews of it and what
// a scratch thread's Files show. A folder lists as empty only when it isn't
// there; one that can't be read fails, so nothing goes unseen. A link is
// never followed. Only a regular file is opened, without following a link
// or waiting, and read only while it is still regular: reading a FIFO waits
// for ever, and a device or a socket misreads.
import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, readdir, readlink, realpath } from "node:fs/promises";
import { isAbsolute, join, sep } from "node:path";
import * as Effect from "effect/Effect";
import { Caught } from "../domain/coded.ts";
import { BYTES_READ, FILES_READ } from "./read-limits.ts";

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
        if (now.size <= limit)
          return {
            bytes: yield* Effect.tryPromise({
              try: () => handle.readFile(),
              catch: (cause) => new Caught({ cause }),
            }),
            size: now.size,
          };
        const bytes = Buffer.alloc(limit);
        const { bytesRead } = yield* Effect.tryPromise({
          try: () => handle.read(bytes, 0, limit, 0),
          catch: (cause) => new Caught({ cause }),
        });
        return { bytes: bytes.subarray(0, bytesRead), size: now.size };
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

/** What the digest takes of one file: a regular file's content, a link's
 * target, anything else its kind. */
export const contentOf = Effect.fn(function* (full: string, stat: Stats) {
  if (stat.isSymbolicLink())
    return Buffer.from(
      `link\0${yield* Effect.tryPromise({ try: () => readlink(full), catch: (cause) => new Caught({ cause }) })}`,
    );
  if (!stat.isFile()) return Buffer.from(`kind\0${kindOf(stat)}`);
  const read = yield* regularBytes(full);
  return "kind" in read
    ? Buffer.from(`kind\0${read.kind}`)
    : Buffer.concat([Buffer.from("file\0"), read.bytes]);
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
  const files: { path: string; size: number }[] = [];
  const hash = createHash("sha256");
  let bytes = 0;
  const one = Effect.fn(function* (full: string, path: string): Effect.fn.Return<void, Caught> {
    if (skip.has(full)) return;
    const stat = yield* Effect.tryPromise({
      try: () => lstat(full),
      catch: (cause) => new Caught({ cause }),
    });
    if (stat.isDirectory()) {
      for (const name of (yield* listed(full)).sort())
        yield* one(join(full, name), path === "" ? name : `${path}/${name}`);
      return;
    }
    if (files.length >= FILES_READ || bytes + stat.size > BYTES_READ)
      return yield* new Caught({ cause: new TooMuchToRead() });
    bytes += stat.size;
    files.push({ path, size: stat.size });
    const content = yield* contentOf(full, stat);
    hash.update(`${path}\0${stat.size}\0`).update(content).update("\0");
  });
  for (const start of [...new Set(starts)].sort())
    yield* one(start === "" ? root : join(root, ...start.split("/")), start);
  return { files, digest: hash.digest("hex") };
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
  use: (real: string) => Effect.Effect<A, E, R>,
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
    return real === home || real.startsWith(home + sep) ? real : "outside";
  }).pipe(
    Effect.catchIf(
      ({ cause }) => (cause as NodeJS.ErrnoException).code === "ENOENT",
      () => Effect.succeed("gone" as const),
    ),
  );
  const before = yield* look;
  if (before === "outside" || before === "gone") return before;
  const value = yield* use(before);
  const after = yield* look;
  if (after === "gone") return "gone";
  return after === before ? { real: before, value } : "outside";
});
