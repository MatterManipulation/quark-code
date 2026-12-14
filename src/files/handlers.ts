// A thread's Files: one folder's entries, or one file, of the
// thread's folder (`threads/folder.ts` reads them). What is asked for is
// found by its real path, looked at again after the read, and anything
// that leads outside the thread's folder, a link to elsewhere or a `..`, is
// refused by name.
import type { Dirent, Stats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { extname, join } from "node:path";
import { implement } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { Caught } from "../domain/coded.ts";
import { Paths } from "../stored/paths.ts";
import { kindOf, realInside, regularBytes, sniffedRegularBytes } from "../threads/folder.ts";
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

/** Hoisted collator for folder sorting: avoids constructing one per comparison. */
const nameCollator = new Intl.Collator(undefined, { numeric: true });

/** Whether `head` (up to `SNIFF` bytes) looks like a binary file: a NUL among
 * its bytes, or bytes UTF-8 can't read. A prefix cut short of the file's end
 * is read as a stream, so a character its end cuts in two isn't a failure. */
const looksBinary = (head: Buffer, size: number, eof: boolean) => {
  if (head.includes(0)) return true;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(head, {
      stream: !eof && head.length < size,
    });
    return false;
  } catch {
    return true;
  }
};

/** Why the disk refused, as the system names it. */
const reasonOf = (cause: unknown) =>
  (cause as NodeJS.ErrnoException | undefined)?.code ?? String(cause);

const direntKind = (dirent: Dirent): Entry["kind"] | "unknown" =>
  dirent.isDirectory()
    ? "folder"
    : dirent.isFile()
      ? "file"
      : dirent.isSymbolicLink()
        ? "link"
        : dirent.isFIFO() ||
            dirent.isSocket() ||
            dirent.isBlockDevice() ||
            dirent.isCharacterDevice()
          ? "other"
          : "unknown";

const statEntry = (name: string, stat: Stats): Entry =>
  stat.isDirectory()
    ? { name, kind: "folder", size: 0 }
    : stat.isFile()
      ? { name, kind: "file", size: stat.size }
      : stat.isSymbolicLink()
        ? { name, kind: "link", size: 0 }
        : { name, kind: "other", size: 0 };

/** The folder's entries in the order shown: folders, then the rest by name. */
const compareEntries = (
  a: { readonly name: string; readonly kind: Entry["kind"] },
  b: { readonly name: string; readonly kind: Entry["kind"] },
) =>
  Number(b.kind === "folder") - Number(a.kind === "folder") || nameCollator.compare(a.name, b.name);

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
      return yield* inside(
        threadId,
        path,
        Effect.fn(function* (real) {
          const dirents = yield* Effect.tryPromise({
            try: () => readdir(real, { withFileTypes: true }),
            catch: (cause) => new Caught({ cause }),
          }).pipe(
            Effect.catchIf(
              ({ cause }) => (cause as NodeJS.ErrnoException).code === "ENOENT",
              () => Effect.succeed([] as Dirent[]),
            ),
          );
          const visible = dirents.filter((dirent) => hidden || !dirent.name.startsWith("."));
          // Classify from d_type; fall back to lstat only on filesystems reporting DT_UNKNOWN.
          const prelim = yield* Effect.forEach(
            visible,
            Effect.fn(function* (dirent): Effect.fn.Return<
              { readonly name: string; readonly kind: Entry["kind"]; readonly size?: number },
              Caught
            > {
              const kind = direntKind(dirent);
              if (kind !== "unknown") return { name: dirent.name, kind };
              const stat = yield* Effect.tryPromise({
                try: () => lstat(join(real, dirent.name)),
                catch: (cause) => new Caught({ cause }),
              });
              return statEntry(dirent.name, stat);
            }),
            { concurrency: 16 },
          );
          prelim.sort(compareEntries);
          const top = prelim.slice(0, FOLDER_SHOWN);
          const entries = yield* Effect.forEach(
            top,
            Effect.fn(function* (item): Effect.fn.Return<Entry, Caught> {
              if (item.size !== undefined)
                return { name: item.name, kind: item.kind, size: item.size };
              if (item.kind === "folder" || item.kind === "other")
                return { name: item.name, kind: item.kind, size: 0 };
              // Regular files (for size) and symlinks are lstat'd only after slicing to FOLDER_SHOWN.
              const stat = yield* Effect.tryPromise({
                try: () => lstat(join(real, item.name)),
                catch: (cause) => new Caught({ cause }),
              });
              return statEntry(item.name, stat);
            }),
            { concurrency: 16 },
          );
          return {
            entries,
            more: Math.max(0, prelim.length - FOLDER_SHOWN),
          };
        }),
      );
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
          // Sniff SNIFF bytes first; only read up to TEXT_SHOWN * 4 for text files.
          const read = yield* sniffedRegularBytes(real, SNIFF, TEXT_SHOWN * 4, looksBinary);
          if ("kind" in read) return { _tag: "other", kind: read.kind, size: 0 };
          if (read.binary) return { _tag: "other", kind: "binary file", size: read.size };
          const text = read.bytes.toString("utf8");
          const cut = text.length > TEXT_SHOWN || read.size > read.bytes.length;
          return { _tag: "text", text: text.slice(0, TEXT_SHOWN), size: read.size, cut };
        }),
      );
    }),
  });
});
