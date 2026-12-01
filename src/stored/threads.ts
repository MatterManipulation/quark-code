// Threads as Code keeps them: a thread, the repositories it works in, where
// each one's worktree stands, how its last setup ended, and a first message
// that hasn't reached its agent. What the agent is doing is Matter's to say
// and is never here. No Node here: the window reads these too.
import { type PersonMessage, personMessageSchema } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { ObjectId, PORTS } from "../domain/thread.ts";
import { MembershipId, RepositoryId, ThreadId } from "./ids.ts";
import { Failure } from "./repositories.ts";

export const Port = Schema.Int.check(Schema.isBetween({ minimum: PORTS.from, maximum: PORTS.to }));

/** Where a membership's worktree stands: the one place that says so. */
export const WorktreeState = Schema.Union([
  /** Not made yet: its setup makes it, on a branch named then. */
  Schema.TaggedStruct("planned", {}),
  /** Made: its branch, the commit the branch started from, and the `PORT` it
   * holds while it is there. */
  Schema.TaggedStruct("present", {
    branch: Schema.String,
    base: ObjectId,
    port: Port,
    settling: Schema.optionalKey(Schema.Literals(["pending", "kept"])),
  }),
  /** Removed when its thread settled, or by Delete now. The branch stays in
   * the clone; the port is another's to take. */
  Schema.TaggedStruct("removed", { branch: Schema.String, base: ObjectId }),
]);
export type WorktreeState = typeof WorktreeState.Type;

/** The steps of making a worktree, in order: a failure names the one it stopped at. */
export const SETUP_STEPS = ["fetch", "worktree", "include", "setup"] as const;
export const SetupStep = Schema.Literals(SETUP_STEPS);
export type SetupStep = typeof SetupStep.Type;

/** What the person is told about a setup beside its steps. */
export const SetupNote = Schema.Union([
  /** A file `.worktreeinclude` names couldn't be copied, nor those after it. */
  Schema.TaggedStruct("notCopied", { problem: Schema.String }),
  /** The branch it wanted was taken: it got the next free name. */
  Schema.TaggedStruct("branchTaken", { wanted: Schema.String, branch: Schema.String }),
  /** The worktree had gone missing and was made again at its path. */
  Schema.TaggedStruct("remade", {}),
]);
export type SetupNote = typeof SetupNote.Type;

/** How a worktree's last setup ended, kept so a failure stays on the thread
 * until Try again. One under way is never stored: a setup Code was stopped
 * in has no end, and the thread says so. */
export const SetupEnded = Schema.Union([
  Schema.TaggedStruct("done", {
    /** Whether the repository's setup command ran, or why it didn't; `held`:
     * a commands file asking for something else, not trusted yet. */
    command: Schema.Literals(["ran", "none", "untrusted", "held", "invalid"]),
    notes: Schema.Array(SetupNote),
  }),
  Schema.TaggedStruct("failed", {
    step: SetupStep,
    failure: Failure,
    notes: Schema.Array(SetupNote),
    /** The end of what the setup command printed. */
    output: Schema.String,
    /** Optional setup failed after the worktree had become ready. */
    ready: Schema.optionalKey(Schema.Literal(true)),
  }),
]);
export type SetupEnded = typeof SetupEnded.Type;

/** A thread's membership in one repository: its own branch and worktree. */
export const Membership = Schema.Struct({
  id: MembershipId,
  repositoryId: RepositoryId,
  /** Its worktree's folder in the thread's folder, named when it joined. */
  folder: Schema.String,
  /** The branch on origin its worktree starts from, which its pull request
   * goes into; none: the default branch, as it is when read. Chosen when it
   * joins, changed only while its worktree is planned. */
  start: Schema.NullOr(Schema.String),
  worktree: WorktreeState,
  /** None before its first setup has ended, and none while one runs. */
  setup: Schema.NullOr(SetupEnded),
});
export type Membership = typeof Membership.Type;

/** A value never changed in place. */
type Kept<T> = T extends readonly (infer Item)[]
  ? readonly Kept<Item>[]
  : T extends object
    ? { readonly [Key in keyof T]: Kept<T[Key]> }
    : T;

/** The person's first message, as Matter takes what a person wrote: the
 * same id again is the same message, sent once. Matter's shape, read-only
 * all the way down as a window reads it and `send` takes it (the schema's
 * own type leaves two of its lists writable). */
export const FirstMessage: Schema.Codec<
  Kept<PersonMessage>,
  (typeof personMessageSchema)["Encoded"]
> = personMessageSchema;
export type FirstMessage = typeof FirstMessage.Type;

/** A first message that hasn't reached its agent: waiting for its worktree,
 * or not taken, with why. Gone once the agent has it. */
export const Held = Schema.Struct({
  message: FirstMessage,
  failure: Schema.NullOr(Failure),
});
export type Held = typeof Held.Type;

/** Where a thread is in the list. Working is never here: Matter says it. */
export const Placement = Schema.Union([
  Schema.TaggedStruct("pinned", {}),
  Schema.TaggedStruct("active", {}),
  Schema.TaggedStruct("snoozed", {
    until: Schema.Finite,
    /** When it was snoozed (`snoozed_at`): what its agent asked before then
     * doesn't wake it (T3's `snoozedAt`). */
    at: Schema.Finite,
  }),
  Schema.TaggedStruct("settled", {
    at: Schema.Finite,
    reason: Schema.Literals(["merged", "idle", "byHand"]),
  }),
]);
export type Placement = typeof Placement.Type;

/** Where a thread that isn't settled can be put by hand: pinned, back among
 * the active, or snoozed until a time. */
export const Moved = Schema.Union([
  Schema.TaggedStruct("pinned", {}),
  Schema.TaggedStruct("active", {}),
  Schema.TaggedStruct("snoozed", { until: Schema.Finite }),
]);
export type Moved = typeof Moved.Type;

/** Settled threads the windows' copy holds, the last settled first; older
 * ones are found by search. */
export const SETTLED_SHOWN = 50;

export const Thread = Schema.Struct({
  id: ThreadId,
  /** Its Matter agent, and that agent's life: a fork takes a new key. */
  agentKey: Schema.String,
  title: Schema.String,
  place: Placement,
  order: Schema.Finite,
  /** When something last happened in it (`active_at`: made, a turn began
   * or ended, a commit, a push, moved back from Settled): its row's time. */
  activeAt: Schema.Finite,
  /** The repositories it works in, in the order added; none is a scratch thread. */
  repositories: Schema.Array(Membership),
  held: Schema.NullOr(Held),
});
export type Thread = typeof Thread.Type;

/** A thread's content is its membership rows: none is a scratch thread, and
 * a repository with a membership can't be deleted from under it. The CHECKs
 * hold a membership's row to its `worktree`: no branch or base before it was
 * made, a port exactly while it is there. Whatever is keyed by a thread or a
 * membership is a table that goes with its row. */
export const THREADS_SQL = `
CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  agent_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  place TEXT NOT NULL CHECK (place IN ('pinned', 'active', 'snoozed', 'settled')),
  snoozed_until INTEGER,
  -- When it was snoozed: a need older than this doesn't wake it (T3's rule).
  snoozed_at INTEGER,
  settled_at INTEGER,
  settled_reason TEXT CHECK (settled_reason IN ('merged', 'idle', 'byHand')),
  position REAL NOT NULL,
  -- When something last happened in it: made, a turn began or ended, a Git
  -- act, moved back from Settled. Seven days past it, it settles, idle.
  active_at INTEGER NOT NULL,
  CHECK ((place = 'snoozed') = (snoozed_until IS NOT NULL)),
  CHECK ((place = 'snoozed') = (snoozed_at IS NOT NULL)),
  CHECK ((place = 'settled') = (settled_at IS NOT NULL)),
  CHECK ((place = 'settled') = (settled_reason IS NOT NULL))
) STRICT;
CREATE TABLE thread_repositories (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id),
  -- Its worktree's folder in the thread's: named after the repository when
  -- it joined (\`threads/worktree-folder.ts\`), one name once in a thread,
  -- whatever its case, as a Mac's or a Windows disk sees it.
  folder TEXT NOT NULL COLLATE NOCASE,
  worktree TEXT NOT NULL CHECK (worktree IN ('planned', 'present', 'removed')),
  branch TEXT,
  base TEXT,
  -- The branch on origin its worktree starts from; NULL: the default branch.
  start_branch TEXT,
  settling TEXT CHECK (worktree = 'present' AND settling IN ('pending', 'kept') OR settling IS NULL),
  port INTEGER UNIQUE CHECK (port BETWEEN ${PORTS.from} AND ${PORTS.to}),
  CHECK ((worktree = 'planned') = (branch IS NULL)),
  CHECK ((branch IS NULL) = (base IS NULL)),
  CHECK ((worktree = 'present') = (port IS NOT NULL)),
  UNIQUE (thread_id, repository_id),
  UNIQUE (thread_id, folder),
  UNIQUE (id, thread_id)
) STRICT;
-- How a worktree's last setup ended (a SetupEnded, as JSON): never one under way.
CREATE TABLE setups (
  thread_repository_id TEXT PRIMARY KEY REFERENCES thread_repositories(id) ON DELETE CASCADE,
  ended TEXT NOT NULL CHECK (json_valid(ended))
) STRICT;
-- A thread's agents before Edit from here moved it to a new one: kept for as
-- long as the thread, so its earlier conversations go with it.
CREATE TABLE earlier_agents (
  agent_key TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  replaced_at INTEGER NOT NULL
) STRICT;
-- A thread's first message that hasn't reached its agent, written with the thread.
CREATE TABLE sends (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  -- A FirstMessage (Matter's PersonMessage), as JSON.
  message TEXT NOT NULL CHECK (json_valid(message)),
  -- Why it wasn't taken (a Failure, as JSON); NULL while it waits for its worktree.
  failure TEXT CHECK (failure IS NULL OR json_valid(failure))
) STRICT;
`;
