// Subagents' own worktrees as Code keeps them: a copy is one subagent's, with
// a worktree in each repository its starter works in, one row each. No Node
// here.
import { PORTS } from "../domain/thread.ts";
import type { CopyId, MembershipId, RepositoryId, ThreadId } from "./ids.ts";
import type { WorktreeState } from "./threads.ts";

/** One worktree of a copy. Its id is of a membership's kind, so a kept one is
 * listed and deleted where a thread's own kept worktrees are. */
export interface CopyWorktree {
  readonly id: MembershipId;
  readonly copy: CopyId;
  /** The subagent it was made for, by Matter's id. */
  readonly helper: string;
  readonly threadId: ThreadId;
  readonly repositoryId: RepositoryId;
  /** The subagent's name, as its starter gave it. */
  readonly name: string;
  /** Its worktree's folder in the copy's. */
  readonly folder: string;
  /** Its branch is taken with the row, so none is ever planned. */
  readonly worktree: Exclude<WorktreeState, { readonly _tag: "planned" }>;
}

/** No cascade: a thread can't go while a row of its copies stays. */
export const COPIES_SQL = `
CREATE TABLE subagent_copies (
  id TEXT PRIMARY KEY, copy TEXT NOT NULL, helper TEXT NOT NULL,
  thread_id TEXT NOT NULL REFERENCES threads(id),
  repository_id TEXT NOT NULL REFERENCES repositories(id),
  name TEXT NOT NULL, folder TEXT NOT NULL COLLATE NOCASE,
  branch TEXT NOT NULL, base TEXT NOT NULL,
  worktree TEXT NOT NULL CHECK (worktree IN ('present','removed')),
  settling TEXT CHECK (worktree = 'present' AND settling IN ('pending','kept') OR settling IS NULL),
  port INTEGER UNIQUE CHECK (port BETWEEN ${PORTS.from} AND ${PORTS.to}),
  CHECK ((worktree = 'present') = (port IS NOT NULL)),
  UNIQUE (helper, repository_id), UNIQUE (copy, folder)
) STRICT;
`;
