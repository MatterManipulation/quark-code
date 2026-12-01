import type { MadeHere } from "../domain/thread.ts";
import { Worktree } from "../domain/thread.ts";
import type { Removed } from "../domain/worktrees/worktrees.ts";
import type { CopyWorktree } from "../stored/copies.ts";
import type { Paths } from "../stored/paths.ts";
import type { Repository } from "../stored/repositories.ts";
import type { Membership, Thread, WorktreeState } from "../stored/threads.ts";

type PathsService = (typeof Paths)["Service"];

/** A membership whose worktree has been made: there now, or removed since. */
type Made<Tag extends "present" | "removed"> = Membership & {
  readonly worktree: Extract<WorktreeState, { readonly _tag: Tag }>;
};

/** A removed worktree, as the domain makes it again. */
export const removedOf = (
  paths: PathsService,
  thread: Thread,
  membership: Made<"present" | "removed">,
  repository: Repository,
): Removed => ({
  repositoryId: repository.id,
  repository: repository.title,
  clone: paths.clone(repository.id),
  path: paths.worktree(thread.id, membership.folder),
  branch: membership.worktree.branch,
  base: membership.worktree.base,
  start: membership.start,
});

/** A membership's worktree that is there, as the domain works on it. */
export const worktreeOf = (
  paths: PathsService,
  thread: Thread,
  membership: Made<"present">,
  repository: Repository,
): Worktree =>
  new Worktree({
    ...removedOf(paths, thread, membership, repository),
    port: membership.worktree.port,
  });

/** A subagent's worktree, there or not, as the domain makes it again. */
export const copyRemovedOf = (
  paths: PathsService,
  row: CopyWorktree,
  repository: Repository,
): Removed => ({
  repositoryId: repository.id,
  repository: repository.title,
  clone: paths.clone(repository.id),
  path: paths.copyWorktree(row.copy, row.folder),
  branch: row.worktree.branch,
  base: row.worktree.base,
  start: null,
});

/** A subagent's worktree its row says is there, as the domain works on it;
 * none otherwise. */
export const copyWorktreeOf = (
  paths: PathsService,
  row: CopyWorktree,
  repository: Repository,
): Worktree | undefined =>
  row.worktree._tag === "present"
    ? new Worktree({ ...copyRemovedOf(paths, row, repository), port: row.worktree.port })
    : undefined;

/** A repository made here, as the domain makes worktrees from it. */
export const madeHereOf = (paths: PathsService, repository: Repository): MadeHere => ({
  id: repository.id,
  name: repository.title,
  source: null,
  clone: paths.clone(repository.id),
});
