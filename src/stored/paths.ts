// The one mapping from what is stored to Code's folders, under its data
// folder: `c/<repository>`, `t/<thread>` and `t/<thread>/<folder>`, a
// membership's folder named when it joined, `s/<copy>` and
// `s/<copy>/<folder>` for a subagent's own worktrees, and `g/<run>` for a
// review guide's writer. No absolute path is stored, so moving the data
// folder moves everything.
import { lstatSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Quark } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Caught } from "../domain/coded.ts";
import { FOLDER_MAX } from "../threads/worktree-folder.ts";
import { DataFolderTooLong } from "./failures.ts";
import type { CopyId, RepositoryId, ThreadId } from "./ids.ts";

/** What a worktree's own folder may take of Windows' 260 characters: the
 * rest is for the files inside it. */
const WORKTREE_PATH_MAX = 200;
const ID_LENGTH = 12;

export class Paths extends Context.Service<
  Paths,
  {
    readonly root: string;
    /** The folder Code's clones are in. */
    readonly clones: string;
    /** Code's clone of a repository. */
    readonly clone: (id: RepositoryId) => string;
    /** A thread's own folder, which its agent works in. */
    readonly thread: (id: ThreadId) => string;
    /** A thread's worktree in one repository, inside its folder: the
     * folder its membership was given when it joined. */
    readonly worktree: (thread: ThreadId, folder: string) => string;
    /** A subagent's own folder, which it works in; its worktrees are inside. */
    readonly copy: (id: CopyId) => string;
    readonly copyWorktree: (copy: CopyId, folder: string) => string;
    /** The review guides' writers' checkouts, `g/<run>`, held by no record:
     * cleared whole as Code starts. */
    readonly guides: string;
  }
>()("@matter/code/Paths") {
  static readonly layer = Layer.effect(
    Paths,
    Effect.gen(function* () {
      const root = resolve((yield* Quark).dataDir);
      const deepest = join(root, "t", "x".repeat(ID_LENGTH), "x".repeat(FOLDER_MAX));
      if (deepest.length > WORKTREE_PATH_MAX) return yield* new DataFolderTooLong();
      return Paths.of({
        root,
        clones: join(root, "c"),
        clone: (id) => join(root, "c", id),
        thread: (id) => join(root, "t", id),
        worktree: (thread, folder) => join(root, "t", thread, folder),
        copy: (id) => join(root, "s", id),
        copyWorktree: (copy, folder) => join(root, "s", copy, folder),
        guides: join(root, "g"),
      });
    }),
  );
}

/** Whether something is at `path` now, as `exists` says it, at once: for a
 * name chosen inside one of the store's writes. */
export const somethingAt = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code !== "ENOENT";
  }
};

/** Whether something is at `path`. What can't be looked at counts as there:
 * whoever uses it next says why it can't. */
export const exists = (path: string) =>
  Effect.tryPromise({ try: () => lstat(path), catch: (cause) => new Caught({ cause }) }).pipe(
    Effect.as(true),
    Effect.catch(({ cause }) => Effect.succeed((cause as NodeJS.ErrnoException).code !== "ENOENT")),
  );
