// The repository each thread's header acts on, as the person left it: one
// row a thread that has a choice, gone with the thread or the membership.
// The window imports this file: no Node here.
import * as Schema from "effect/Schema";
import { MembershipId, ThreadId } from "./ids.ts";

export const CHOSEN_SQL = `
CREATE TABLE chosen_repositories (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  -- One of the thread's own memberships: Code checks it when it writes it.
  thread_repository_id TEXT NOT NULL REFERENCES thread_repositories(id) ON DELETE CASCADE
) STRICT;
`;

/** Each thread's chosen membership. */
export const ChosenRepositories = Schema.Record(ThreadId, MembershipId);
export type ChosenRepositories = typeof ChosenRepositories.Type;

/** Its row, as SQLite gives it. */
export interface ChosenRow {
  readonly thread_id: ThreadId;
  readonly thread_repository_id: MembershipId;
}
