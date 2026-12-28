// The hooks the person's own commit and push run (Code's other commands run
// none: `NO_HOOKS`). Whoever can write the hooks folder can run a program as
// the person, and an agent in a worktree can, so each file Git would run from
// is part of what the person trusts, as the clone's own settings are: by the
// digest of its raw bytes, shown by its name. The folder is the one Git says
// it runs hooks from (`rev-parse --git-path hooks`, every form of
// `core.hooksPath` resolved by Git itself), kept as the bytes Git printed:
// a name ending in a space or holding a byte that isn't text is the same
// folder to Code as to Git. One the person set themselves (globally) is
// theirs, and not read here.
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, readlink } from "node:fs/promises";
import * as Effect from "effect/Effect";
import { Caught } from "../coded.ts";
import { GitHooksTooMany, GitHooksUnreadable } from "./failures.ts";
import type { OwnSetting } from "./settings.ts";

/** Past this many files a hooks folder is listed as too large to read. */
const MOST_FILES = 1000;

/** What the person is shown and trusts of one hook file. */
export interface OwnHook extends OwnSetting {
  /** Its text, whole: what of it a card can't show, the card says. */
  readonly text: string;
  /** Where the file is, for the person to read it there. */
  readonly path: string;
}

const KEY = "hooks/";

/** Whether an own setting is a hook file. */
export const isHook = (setting: OwnSetting): setting is OwnHook =>
  setting.key.startsWith(KEY) && "text" in setting;

const loose = new TextDecoder();
const strict = new TextDecoder("utf-8", { fatal: true });

/** Whether the hooks folder is one the person set themselves: the last
 * `core.hookspath` the listing has outside Code's own command line is from
 * their global or system settings. */
export const hooksArePersons = (listing: Uint8Array): boolean => {
  const parts = loose.decode(listing).split("\0");
  let persons = false;
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const scope = parts[at];
    const entry = parts[at + 1] ?? "";
    const cut = entry.indexOf("\n");
    if ((cut === -1 ? entry : entry.slice(0, cut)) !== "core.hookspath") continue;
    if (scope === "local" || scope === "worktree") persons = false;
    else if (scope === "global" || scope === "system") persons = true;
  }
  return persons;
};

const NEWLINE = 0x0a;
const SLASH = Buffer.from("/");

/** The folder Git printed (`rev-parse --git-path`, which prints the path's
 * bytes as they are and one newline after), as a path Node opens exactly:
 * its bytes on a platform whose paths are bytes, else its text, where it is
 * text. None where Code can't use those bytes as a path here. */
export const folderOf = (printed: Uint8Array): Buffer | string | null => {
  if (printed.length < 2 || printed[printed.length - 1] !== NEWLINE) return null;
  const bytes = Buffer.from(printed.subarray(0, printed.length - 1));
  if (bytes.includes(0)) return null;
  if (process.platform !== "win32") return bytes;
  try {
    return strict.decode(bytes);
  } catch {
    return null;
  }
};

/** A path of `folder` as a person reads it, for a failure's words. */
export const shownFolder = (folder: Buffer | string | Uint8Array): string =>
  typeof folder === "string" ? folder : Buffer.from(folder).toString("utf8");

/** One file found under the folder: where it is, and its name below the folder. */
interface Found {
  readonly path: Buffer;
  readonly name: Buffer;
}

/** The error code a failed file system call ended in, if it ended in one. */
const codeOf = (error: unknown): string | undefined =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;

/** Failures that mean nothing is there for Git to run: the only ones that
 * read as "no hook". Every other failure to list or read refuses. */
const ABSENT = new Set(["ENOENT", "ENOTDIR"]);

/** `read`, or `absent` where nothing is there. */
const orAbsent = <A>(read: Effect.Effect<A, Caught>, absent: A) =>
  read.pipe(
    Effect.catchIf(
      ({ cause }) => ABSENT.has(codeOf(cause) ?? ""),
      () => Effect.succeed(absent),
    ),
  );

/** Each file under `folder` but Git's samples, in byte order of its
 * path, or `null` past what Code can check. A folder that isn't there has
 * none; one Code can't list fails. */
const listed = Effect.fn(function* (folder: Buffer) {
  const files: Found[] = [];
  const walk = Effect.fn(function* (
    at: Buffer,
    below: Buffer | null,
  ): Effect.fn.Return<void, Caught> {
    const entries = yield* orAbsent(
      Effect.tryPromise({
        try: () => readdir(at, { withFileTypes: true, encoding: "buffer" }),
        catch: (cause) => new Caught({ cause }),
      }),
      [],
    );
    for (const entry of entries.sort((a, b) => Buffer.compare(a.name, b.name))) {
      if (files.length > MOST_FILES) return;
      const path = Buffer.concat([at, SLASH, entry.name]);
      const name = below === null ? entry.name : Buffer.concat([below, SLASH, entry.name]);
      if (entry.isDirectory()) yield* walk(path, name);
      else if (!entry.name.toString("latin1").endsWith(".sample")) files.push({ path, name });
    }
  });
  yield* walk(folder, null);
  return files.length > MOST_FILES ? null : files;
});

/** Each hook file under `folder`, as `listed` finds it, digested. A link
 * counts by where it points and what is there. The paths stay bytes, never
 * decoded and written again, so each is the file Git opens. Only absence
 * reads as no hook: a folder or file Code can't list or read is refused
 * (Git may run what Code can't see), and so is more than Code can check,
 * never trusted as a whole. */
export const hooksIn = (
  folder: Buffer | string,
): Effect.Effect<readonly OwnHook[], GitHooksTooMany | GitHooksUnreadable> => {
  const shown = shownFolder(folder);
  return Effect.gen(function* () {
    const files = yield* listed(Buffer.from(folder));
    if (files === null) return yield* new GitHooksTooMany({ folder: shown, most: MOST_FILES });
    return yield* digested(files);
  }).pipe(
    Effect.catchTag("Caught", ({ cause }) =>
      // A file system failure is this refusal; anything else is a defect.
      codeOf(cause) === undefined
        ? Effect.die(cause)
        : Effect.fail(new GitHooksUnreadable({ folder: shown })),
    ),
  );
};

/** Each found file digested: one gone since it was listed is gone; one Code
 * can't read fails. A link's target that isn't there, or is a folder, is
 * nothing Git can run: it counts by where it points. */
const digested = Effect.fn(function* (files: readonly Found[]) {
  const hooks = yield* Effect.forEach(
    files,
    Effect.fn(function* ({ path, name }): Effect.fn.Return<OwnHook | null, Caught> {
      const stat = yield* orAbsent(
        Effect.tryPromise({ try: () => lstat(path), catch: (cause) => new Caught({ cause }) }),
        null,
      );
      if (stat === null) return null;
      const link = stat.isSymbolicLink()
        ? yield* Effect.tryPromise({
            try: () => readlink(path, { encoding: "buffer" }),
            catch: (cause) => new Caught({ cause }),
          })
        : null;
      const bytes = yield* Effect.tryPromise({
        try: () => readFile(path),
        catch: (cause) => new Caught({ cause }),
      }).pipe(
        Effect.catchIf(
          ({ cause }) =>
            link !== null && (ABSENT.has(codeOf(cause) ?? "") || codeOf(cause) === "EISDIR"),
          () => Effect.succeed(Buffer.alloc(0)),
        ),
      );
      const digest = createHash("sha256")
        .update("hooks\0")
        .update(name)
        .update("\0")
        .update(link ?? "")
        .update("\0")
        .update(bytes)
        .digest("hex");
      const key = `${KEY}${name.toString("utf8")}`;
      return {
        key,
        shown: link === null ? key : `${key} → ${link.toString("utf8")}`,
        digest,
        text: bytes.toString("utf8"),
        path: shownFolder(path),
      };
    }),
    { concurrency: MOST_FILES },
  );
  return hooks.filter((each) => each !== null);
});
