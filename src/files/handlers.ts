// A thread's Files: one folder's entries, or one file, of the
// thread's folder (`threads/folder.ts` reads them). What is asked for is
// found by its real path, looked at again after the read, and anything
// that leads outside the thread's folder, a link to elsewhere or a `..`, is
// refused by name.
import { lstat } from "node:fs/promises";
import { extname, join } from "node:path";
import { implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { Caught } from "../domain/coded.ts";
import { Paths } from "../stored/paths.ts";
import { kindOf, listed, realInside, regularBytes } from "../threads/folder.ts";
import { Threads } from "../threads/threads.ts";
import {
  type Entry,
  FileGone,
  FileOutside,
  FileUnreadable,
  FOLDER_SHOWN,
  filesService,
  IMAGE_SHOWN,
  type Shown,
  TEXT_SHOWN,
} from "./service.ts";

/** Images the panel draws, by their name's ending. */
const IMAGES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

/** Bytes read to tell text from binary. */
const SNIFF = 8000;

/** Whether `bytes` are a binary file's: a NUL among their first, or bytes
 * UTF-8 can't read. A window cut short of the end is read as a stream, so a
 * character its end cuts in two isn't a failure. */
const looksBinary = (bytes: Buffer) => {
  const sniff = bytes.subarray(0, SNIFF);
  if (sniff.includes(0)) return true;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(sniff, {
      stream: sniff.length < bytes.length,
    });
    return false;
  } catch {
    return true;
  }
};

/** Why the disk refused, as the system names it. */
const reasonOf = (cause: unknown) =>
  (cause as NodeJS.ErrnoException | undefined)?.code ?? String(cause);

/** The folder's entries in the order shown: folders, then the rest by name. */
const ordered = (entries: readonly Entry[]) =>
  [...entries].sort(
    (a, b) =>
      Number(b.kind === "folder") - Number(a.kind === "folder") ||
      a.name.localeCompare(b.name, undefined, { numeric: true }),
  );

export const filesHandlers = Effect.gen(function* () {
  const threads = yield* Threads;
  const paths = yield* Paths;

  /** `use` on where `path` really is, refused when it leads outside the
   * thread's folder, before the read or after it. */
  const inside = <A>(
    threadId: Parameters<typeof threads.find>[0],
    path: string,
    use: (real: string) => Effect.Effect<A, Caught>,
  ) =>
    Effect.gen(function* () {
      yield* threads.find(threadId);
      const found = yield* realInside(paths.thread(threadId), path, use).pipe(
        Effect.mapError(({ cause }) =>
          reasonOf(cause) === "ENOENT"
            ? new FileGone({ path })
            : new FileUnreadable({ path, reason: reasonOf(cause) }),
        ),
      );
      if (found === "outside") return yield* new FileOutside({ path });
      if (found === "gone") return yield* new FileGone({ path });
      return found.value;
    });

  return implement(filesService, {
    folder: Effect.fn(function* ({ threadId, path, hidden }) {
      const entries = yield* inside(
        threadId,
        path,
        Effect.fn(function* (real) {
          const names = (yield* listed(real)).filter((name) => hidden || !name.startsWith("."));
          return yield* Effect.forEach(
            names,
            Effect.fn(function* (name): Effect.fn.Return<Entry, Caught> {
              // Not followed: a link is listed as one.
              const stat = yield* Effect.tryPromise({
                try: () => lstat(join(real, name)),
                catch: (cause) => new Caught({ cause }),
              });
              return stat.isDirectory()
                ? { name, kind: "folder", size: 0 }
                : stat.isFile()
                  ? { name, kind: "file", size: stat.size }
                  : stat.isSymbolicLink()
                    ? { name, kind: "link", size: 0 }
                    : { name, kind: "other", size: 0 };
            }),
            { concurrency: 16 },
          );
        }),
      );
      const shown = ordered(entries);
      return {
        entries: shown.slice(0, FOLDER_SHOWN),
        more: Math.max(0, shown.length - FOLDER_SHOWN),
      };
    }),
    file: Effect.fn(function* ({ threadId, path }) {
      return yield* inside(
        threadId,
        path,
        Effect.fn(function* (real): Effect.fn.Return<Shown, Caught> {
          const stat = yield* Effect.tryPromise({
            try: () => lstat(real),
            catch: (cause) => new Caught({ cause }),
          });
          if (stat.isDirectory()) return { _tag: "other", kind: "folder", size: 0 };
          if (!stat.isFile()) return { _tag: "other", kind: kindOf(stat), size: 0 };
          const image = IMAGES[extname(real).toLowerCase()];
          if (image !== undefined) {
            if (stat.size > IMAGE_SHOWN)
              return { _tag: "other", kind: "image too large to show", size: stat.size };
            const read = yield* regularBytes(real, IMAGE_SHOWN);
            return "kind" in read
              ? { _tag: "other", kind: read.kind, size: 0 }
              : {
                  _tag: "image",
                  mediaType: image,
                  data: read.bytes.toString("base64"),
                  size: read.size,
                };
          }
          // UTF-8 takes at most four bytes a character: enough for what is shown.
          const read = yield* regularBytes(real, TEXT_SHOWN * 4);
          if ("kind" in read) return { _tag: "other", kind: read.kind, size: 0 };
          if (looksBinary(read.bytes))
            return { _tag: "other", kind: "binary file", size: read.size };
          const text = read.bytes.toString("utf8");
          const cut = text.length > TEXT_SHOWN || read.size > read.bytes.length;
          return { _tag: "text", text: text.slice(0, TEXT_SHOWN), size: read.size, cut };
        }),
      );
    }),
  });
});
