// Each thread's terminal drawer, as the person left it: whether it is open,
// its height, and the terminal Terminal answered for it with the worktree it
// was opened in. One row a thread whose drawer was touched, gone with the
// thread. Which repository the drawer is in is the header's choice
// (`chosen_repositories`), not kept here. Code keeps only the terminal's id:
// Terminal keeps the terminal, and deleting the thread doesn't close it.
// The window imports this file: no Node here.
import * as Schema from "effect/Schema";
import { type MembershipId, ThreadId } from "./ids.ts";

/** The drawer's height, in pixels: what a drag may leave it at. */
export const DRAWER_HEIGHT = { least: 180, most: 2_000, first: 280 } as const;

export const TERMINALS_SQL = `
CREATE TABLE thread_terminals (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  open INTEGER NOT NULL CHECK (open IN (0, 1)),
  height INTEGER NOT NULL CHECK (height BETWEEN ${DRAWER_HEIGHT.least} AND ${DRAWER_HEIGHT.most}),
  -- The worktree the kept terminal was opened in, written with terminal_id;
  -- NULL when its worktree was removed, or for a scratch thread.
  thread_repository_id TEXT REFERENCES thread_repositories(id) ON DELETE SET NULL,
  -- Terminal's id for the drawer's terminal, as its open answered it.
  terminal_id TEXT CHECK (terminal_id IS NULL OR length(terminal_id) BETWEEN 1 AND 512)
) STRICT;
`;

/** A thread's drawer, as the windows read it. */
export const Drawer = Schema.Struct({
  open: Schema.Boolean,
  height: Schema.Int.check(
    Schema.isBetween({ minimum: DRAWER_HEIGHT.least, maximum: DRAWER_HEIGHT.most }),
  ),
  /** Whether it has a terminal Terminal answered: it is shown again, not opened anew. */
  hasTerminal: Schema.Boolean,
});
export type Drawer = typeof Drawer.Type;

/** Each thread's drawer that was touched; one not listed is closed, at its first height. */
export const Drawers = Schema.Record(ThreadId, Drawer);
export type Drawers = typeof Drawers.Type;

/** A drawer no one touched yet. */
export const NEW_DRAWER: Drawer = {
  open: false,
  height: DRAWER_HEIGHT.first,
  hasTerminal: false,
};

/** Its row, as SQLite gives it. */
export interface TerminalRow {
  readonly thread_id: ThreadId;
  readonly open: 0 | 1;
  readonly height: number;
  readonly thread_repository_id: MembershipId | null;
  readonly terminal_id: string | null;
}
