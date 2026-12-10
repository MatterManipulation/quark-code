// Code's threads: the rows (a thread, its memberships, how each worktree's
// last setup ended, a first message on its way) and the copy of them every
// window reads, changed together (`published`). Nothing else writes these
// tables. A subagent's copies are `copies.ts`'s; settling or deleting their
// thread marks or deletes their rows here, in the same write.
import { type QuarkState, State } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { inLane, makeLanes } from "../domain/lanes.ts";
import type { StoreFailed } from "../stored/failures.ts";
import type { MembershipId, RepositoryId, ThreadId } from "../stored/ids.ts";
import { Failure } from "../stored/repositories.ts";
import { checked, published, type Reading, rowJson, Store } from "../stored/store.ts";
import {
  FirstMessage,
  type Held,
  type Membership,
  type Moved,
  type Placement,
  SETTLED_SHOWN,
  SetupEnded,
  type Thread,
  type WorktreeState,
} from "../stored/threads.ts";
import { MembershipNotFound, ThreadNotFound, threadsService } from "./service.ts";

interface ThreadRow {
  id: ThreadId;
  agent_key: string;
  title: string;
  place: Placement["_tag"];
  snoozed_until: number | null;
  snoozed_at: number | null;
  settled_at: number | null;
  settled_reason: "merged" | "idle" | "byHand" | null;
  position: number;
  active_at: number;
}
interface MembershipRow {
  id: MembershipId;
  thread_id: ThreadId;
  repository_id: RepositoryId;
  folder: string;
  worktree: WorktreeState["_tag"];
  branch: string | null;
  base: string | null;
  start_branch: string | null;
  port: number | null;
  settling: "pending" | "kept" | null;
  /** Its setup's end, from `setups`. */
  ended: string | null;
}
interface SendRow {
  thread_id: ThreadId;
  message: string;
  failure: string | null;
}

const setupEnded = rowJson(SetupEnded);
const firstMessage = rowJson(FirstMessage);
const failure = rowJson(Failure);

const placeOf = (row: ThreadRow): Placement =>
  row.place === "snoozed"
    ? { _tag: "snoozed", until: checked(row.snoozed_until), at: checked(row.snoozed_at) }
    : row.place === "settled"
      ? { _tag: "settled", at: checked(row.settled_at), reason: checked(row.settled_reason) }
      : { _tag: row.place };

const worktreeOf = (row: MembershipRow): WorktreeState =>
  row.worktree === "planned"
    ? { _tag: "planned" }
    : row.worktree === "present"
      ? {
          _tag: "present",
          branch: checked(row.branch),
          base: checked(row.base),
          port: checked(row.port),
          ...(row.settling === null ? {} : { settling: row.settling }),
        }
      : { _tag: "removed", branch: checked(row.branch), base: checked(row.base) };

const membershipOf = (row: MembershipRow): Membership => ({
  id: row.id,
  repositoryId: row.repository_id,
  folder: row.folder,
  start: row.start_branch,
  worktree: worktreeOf(row),
  setup: row.ended === null ? null : setupEnded.decode(row.ended),
});

const heldOf = (row: SendRow): Held => ({
  message: firstMessage.decode(row.message),
  failure: row.failure === null ? null : failure.decode(row.failure),
});

const threadOf = (
  row: ThreadRow,
  repositories: readonly Membership[],
  held: Held | null,
): Thread => ({
  id: row.id,
  agentKey: row.agent_key,
  title: row.title,
  place: placeOf(row),
  order: row.position,
  activeAt: row.active_at,
  repositories,
  held,
});

/** A membership about to be kept, its worktree planned, with the folder
 * its worktree will be in, named as it joins (`threads/worktree-folder.ts`). */
export interface NewMembership {
  readonly id: MembershipId;
  readonly repositoryId: RepositoryId;
  readonly folder: string;
  /** The branch on origin its worktree starts from; none: the default branch. */
  readonly start: string | null;
}

/** Where `placeAt` puts a thread: before a thread of this computer (none:
 * after every one), or at a position in the list of every computer's
 * threads (none: where it is). */
export type PlaceWhere =
  | { readonly before: ThreadId | null }
  | { readonly position: number | null };

/** A thread about to be made: active, ahead of every other, in the
 * repository it starts in, if any, with its first message held. */
export interface NewThread {
  readonly id: ThreadId;
  readonly agentKey: string;
  readonly title: string;
  readonly membership: NewMembership | null;
  readonly message: FirstMessage;
  /** When it is made: its first activity. */
  readonly at: number;
}

const MEMBERSHIPS = `SELECT m.*, s.ended FROM thread_repositories m
  LEFT JOIN setups s ON s.thread_repository_id = m.id`;

export class Threads extends Context.Service<
  Threads,
  {
    /** Every thread, as the windows read them. */
    readonly state: QuarkState<typeof threadsService.threads>;
    readonly deleted: QuarkState<typeof threadsService.deleted>;
    readonly all: Effect.Effect<readonly Thread[], StoreFailed>;
    readonly find: (id: ThreadId) => Effect.Effect<Thread, ThreadNotFound | StoreFailed>;
    readonly findByAgentKey: (agentKey: string) => Effect.Effect<Thread | undefined, StoreFailed>;
    /** A membership, with the thread it is of. */
    readonly membership: (
      id: MembershipId,
    ) => Effect.Effect<
      { readonly thread: Thread; readonly membership: Membership },
      MembershipNotFound | StoreFailed
    >;
    /** The thread, its membership and its first message: all or none. None
     * when its repository is no longer Code's. */
    readonly create: (thread: NewThread) => Effect.Effect<"made" | "gone", StoreFailed>;
    /** Adds a membership, its worktree planned: a scratch thread's first is
     * its whole change into a repository thread. Answers why it didn't: the
     * thread already works in that repository, or one of the two is gone.
     * Its caller holds the thread's lane. */
    readonly join: (
      thread: ThreadId,
      membership: NewMembership,
    ) => Effect.Effect<"joined" | "inThread" | "gone", StoreFailed>;
    /** Runs `work` in the thread's one lane: whatever changes what a thread
     * is (a membership joined, a worktree made, made again or removed, its
     * agent replaced, its files restored, the thread deleted) runs in it, one
     * at a time, and a confirmed act reads the thread again inside it
     * (`acts.ts`). One thread's lane never waits for another's. Lanes don't
     * nest: work in a lane never asks for one. */
    readonly lane: (
      id: ThreadId,
    ) => <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    /** The ports worktrees hold now, subagents' own among them. */
    readonly heldPorts: Effect.Effect<ReadonlySet<number>, StoreFailed>;
    /** The worktree is there: made on the branch Git gave it, from `base`,
     * holding `port`. One write says all of it; `gone` when the membership
     * is no more, so nothing was written. */
    readonly worktreeMade: (
      id: MembershipId,
      made: { readonly branch: string; readonly base: string; readonly port: number },
    ) => Effect.Effect<"kept" | "gone", StoreFailed>;
    /** The branch on origin a planned worktree starts from (none: the
     * default branch). A worktree made already keeps its start. Its caller
     * holds the thread's lane, with no setup of it running. */
    readonly startChosen: (
      id: MembershipId,
      start: string | null,
    ) => Effect.Effect<void, StoreFailed>;
    /** The branch Git says the worktree is on now, where it moved since it
     * was made: written only by where the branch's standing is read
     * (`git/standing.ts`). A removed worktree keeps the last. */
    readonly branchMoved: (id: MembershipId, branch: string) => Effect.Effect<void, StoreFailed>;
    /** The worktree went: its port is another's to take. */
    readonly worktreeSettling: (
      id: MembershipId,
      state: "kept" | null,
    ) => Effect.Effect<void, StoreFailed>;
    readonly worktreeRemoved: (id: MembershipId) => Effect.Effect<void, StoreFailed>;
    /** A setup starts: how the one before it ended no longer says how it stands. */
    readonly setupBegan: (id: MembershipId) => Effect.Effect<void, StoreFailed>;
    /** Keeps how the membership's setup ended; a membership that is no more
     * has nothing to keep it on. */
    readonly setupEnded: (id: MembershipId, ended: SetupEnded) => Effect.Effect<void, StoreFailed>;
    /** Names the thread, unless it was renamed since `from` was its title. */
    readonly retitle: (id: ThreadId, from: string, to: string) => Effect.Effect<void, StoreFailed>;
    /** Its agent has the first message. */
    readonly sent: (id: ThreadId) => Effect.Effect<void, StoreFailed>;
    /** Its agent didn't take the first message: it stays, with why. */
    readonly sendFailed: (id: ThreadId, why: Failure) => Effect.Effect<void, StoreFailed>;
    /** Settles the thread at `at`: `already` when it is. As `merged`, only while
     * every pull request it has merged, read in the same write (`open`
     * otherwise), so one kept meanwhile keeps it where it is. */
    readonly settle: (
      id: ThreadId,
      at: number,
      reason: "byHand" | "merged" | "idle",
    ) => Effect.Effect<"settled" | "already" | "gone" | "open", StoreFailed>;
    /** Moves a settled thread back to Active, ahead of every other, or, when
     * it was settled at `since` or later (its Undo), where it was: `already`
     * when it wasn't settled. */
    readonly unsettle: (
      id: ThreadId,
      since: number,
      at: number,
    ) => Effect.Effect<"unsettled" | "already" | "gone", StoreFailed>;
    /** Deletes the thread's row and its subagents' copies': its memberships,
     * setups' ends and held message go with it. */
    readonly remove: (id: ThreadId) => Effect.Effect<void, StoreFailed>;
    /** Pins, unpins, snoozes or wakes a thread that isn't settled, keeping its
     * place in the order: `settled` when it is, and nothing changed. */
    readonly move: (
      id: ThreadId,
      to: Moved,
    ) => Effect.Effect<"moved" | "settled" | "gone", StoreFailed>;
    /** Moves the thread to the agent `to`, keeping `from` among its earlier
     * agents, if `from` is its agent still: `moved`, or `changed`. Its caller
     * holds the thread's lane. */
    readonly relife: (
      id: ThreadId,
      from: string,
      to: string,
      at: number,
    ) => Effect.Effect<"moved" | "changed", StoreFailed>;
    /** The agents the thread had before, by key: a deleted thread's go with it. */
    readonly earlierAgents: (id: ThreadId) => Effect.Effect<readonly string[], StoreFailed>;
    /** Something happened in the thread at `at` (a turn began or ended, by
     * its agent's key; a Git act or Unsettle, by its id): its row's time
     * at rest, so the windows' copy is published. With `returnToTop`, an
     * active or snoozed thread by agent key also moves to the top in the same write. */
    readonly touched: (
      who: { readonly thread: ThreadId } | { readonly agent: string },
      at: number,
      returnToTop?: boolean,
    ) => Effect.Effect<void, StoreFailed>;
    /** The thread of agent `agentKey` came back to the person (a turn of it
     * ended, or it waits on them): it goes ahead of every other in their
     * list at `at`, as a new thread does. A pinned or settled one keeps its
     * place. */
    readonly returned: (agentKey: string, at: number) => Effect.Effect<void, StoreFailed>;
    /** Puts a thread that isn't settled in Pinned or among the active (a
     * snoozed one wakes) where `where` says: an agent's `move_thread` names
     * a thread, the window a position. `settled` when it is, and nothing
     * changed. */
    readonly placeAt: (
      id: ThreadId,
      to: "pinned" | "active",
      where: PlaceWhere,
    ) => Effect.Effect<"placed" | "settled" | "gone", StoreFailed>;
    /** The threads not settled in which nothing happened since `before`. */
    readonly quietSince: (before: number) => Effect.Effect<readonly ThreadId[], StoreFailed>;
  }
>()("@matter/code/Threads") {
  static readonly layer = Layer.effect(
    Threads,
    Effect.gen(function* () {
      const store = yield* Store;
      const threadRows = store.prepare<[], ThreadRow>(
        "SELECT * FROM threads ORDER BY position, id",
      );
      const SHOWN_IDS = `SELECT id FROM threads WHERE place != 'settled' OR id IN
         (SELECT id FROM threads WHERE place = 'settled' ORDER BY settled_at DESC, id LIMIT ?)`;
      const shownRows = store.prepare<[number], ThreadRow>(
        `SELECT * FROM threads WHERE id IN (${SHOWN_IDS}) ORDER BY position, id`,
      );
      const threadRow = store.prepare<[ThreadId], ThreadRow>("SELECT * FROM threads WHERE id = ?");
      const threadByAgent = store.prepare<[string], ThreadRow>(
        "SELECT * FROM threads WHERE agent_key = ?",
      );
      const membershipRows = store.prepare<[], MembershipRow>(`${MEMBERSHIPS} ORDER BY m.rowid`);
      const shownMembershipRows = store.prepare<[number], MembershipRow>(
        `${MEMBERSHIPS} WHERE m.thread_id IN (${SHOWN_IDS}) ORDER BY m.rowid`,
      );
      const membershipsOf = store.prepare<[ThreadId], MembershipRow>(
        `${MEMBERSHIPS} WHERE m.thread_id = ? ORDER BY m.rowid`,
      );
      const membershipRow = store.prepare<[MembershipId], MembershipRow>(
        `${MEMBERSHIPS} WHERE m.id = ?`,
      );
      const sendRows = store.prepare<[], SendRow>("SELECT * FROM sends");
      const shownSendRows = store.prepare<[number], SendRow>(
        `SELECT * FROM sends WHERE thread_id IN (${SHOWN_IDS})`,
      );
      const sendRow = store.prepare<[ThreadId], SendRow>("SELECT * FROM sends WHERE thread_id = ?");
      // A thread made, back with the person or unsettled goes ahead of every
      // other: before this computer's first, and no later than the clock's
      // negative, so in a list of several computers' threads it is first too.
      const first = store.prepare<[], { position: number | null }>(
        "SELECT min(position) AS position FROM threads",
      );
      const insertThread = store.prepare<[ThreadId, string, string, number, number]>(
        "INSERT INTO threads (id, agent_key, title, place, position, active_at) VALUES (?, ?, ?, 'active', ?, ?)",
      );
      const touchThread = store.prepare<[number, ThreadId, number]>(
        "UPDATE threads SET active_at = ? WHERE id = ? AND active_at < ?",
      );
      const touchAgent = store.prepare<[number, string, number]>(
        "UPDATE threads SET active_at = ? WHERE agent_key = ? AND active_at < ?",
      );
      const lift = store.prepare<[number, string]>(
        "UPDATE threads SET position = min(?, (SELECT min(position) FROM threads) - 1) WHERE agent_key = ? AND place IN ('active', 'snoozed')",
      );
      const positionOf = store.prepare<[ThreadId], { position: number }>(
        "SELECT position FROM threads WHERE id = ?",
      );
      const justBefore = store.prepare<[number, ThreadId], { position: number | null }>(
        "SELECT max(position) AS position FROM threads WHERE position < ? AND id != ?",
      );
      const last = store.prepare<[ThreadId], { position: number | null }>(
        "SELECT max(position) AS position FROM threads WHERE id != ?",
      );
      const placed = store.prepare<["pinned" | "active", number | null, ThreadId]>(
        "UPDATE threads SET place = ?, snoozed_until = NULL, snoozed_at = NULL, position = coalesce(?, position) WHERE id = ? AND place != 'settled'",
      );
      const quietRows = store.prepare<[number], { id: ThreadId }>(
        "SELECT id FROM threads WHERE place != 'settled' AND active_at <= ? ORDER BY id",
      );
      const insertMembership = store.prepare<
        [MembershipId, ThreadId, RepositoryId, string, string | null]
      >(
        "INSERT INTO thread_repositories (id, thread_id, repository_id, folder, start_branch, worktree) VALUES (?, ?, ?, ?, ?, 'planned')",
      );
      const repositoryThere = store.prepare<[RepositoryId], { id: RepositoryId }>(
        "SELECT id FROM repositories WHERE id = ?",
      );

      const memberOf = store.prepare<[ThreadId, RepositoryId], { id: MembershipId }>(
        "SELECT id FROM thread_repositories WHERE thread_id = ? AND repository_id = ?",
      );
      const insertSend = store.prepare<[ThreadId, string]>(
        "INSERT INTO sends (thread_id, message) VALUES (?, ?)",
      );
      const ports = store.prepare<[], { port: number }>(
        `SELECT port FROM thread_repositories WHERE port IS NOT NULL
         UNION ALL SELECT port FROM subagent_copies WHERE port IS NOT NULL`,
      );
      const made = store.prepare<[string, string, number, MembershipId]>(
        "UPDATE thread_repositories SET worktree = 'present', branch = ?, base = ?, port = ?, settling = NULL WHERE id = ?",
      );
      const restarted = store.prepare<[string | null, MembershipId, string | null]>(
        "UPDATE thread_repositories SET start_branch = ? WHERE id = ? AND worktree = 'planned' AND start_branch IS NOT ?",
      );
      const moved = store.prepare<[string, MembershipId, string]>(
        "UPDATE thread_repositories SET branch = ? WHERE id = ? AND worktree = 'present' AND branch != ?",
      );
      const removed = store.prepare<[MembershipId]>(
        "UPDATE thread_repositories SET worktree = 'removed', port = NULL, settling = NULL WHERE id = ? AND worktree = 'present'",
      );
      const worktreeSettling = store.prepare<["kept" | null, MembershipId, "kept" | null]>(
        "UPDATE thread_repositories SET settling = ? WHERE id = ? AND worktree = 'present' AND settling IS NOT ?",
      );
      const markSettling = store.prepare<["pending" | null, ThreadId]>(
        "UPDATE thread_repositories SET settling = ? WHERE thread_id = ? AND worktree = 'present'",
      );
      const markCopies = store.prepare<["pending" | null, ThreadId]>(
        "UPDATE subagent_copies SET settling = ? WHERE thread_id = ? AND worktree = 'present'",
      );
      const deleteCopies = store.prepare<[ThreadId]>(
        "DELETE FROM subagent_copies WHERE thread_id = ?",
      );
      const forgetSetup = store.prepare<[MembershipId]>(
        "DELETE FROM setups WHERE thread_repository_id = ?",
      );
      const endSetup = store.prepare<[string, MembershipId]>(
        "INSERT OR REPLACE INTO setups (thread_repository_id, ended) SELECT id, ? FROM thread_repositories WHERE id = ?",
      );
      const title = store.prepare<[string, ThreadId, string]>(
        "UPDATE threads SET title = ? WHERE id = ? AND title = ?",
      );
      const dropSend = store.prepare<[ThreadId]>("DELETE FROM sends WHERE thread_id = ?");
      const failSend = store.prepare<[string, ThreadId]>(
        "UPDATE sends SET failure = ? WHERE thread_id = ?",
      );
      const settle = store.prepare<[number, "byHand" | "merged" | "idle", ThreadId]>(
        "UPDATE threads SET place = 'settled', snoozed_until = NULL, snoozed_at = NULL, settled_at = ?, settled_reason = ? WHERE id = ? AND place != 'settled'",
      );
      const settleMerged = store.prepare<[number, ThreadId]>(
        `UPDATE threads SET place = 'settled', snoozed_until = NULL, snoozed_at = NULL, settled_at = ?,
           settled_reason = 'merged'
         WHERE id = ? AND place != 'settled'
           AND EXISTS (SELECT 1 FROM pull_requests JOIN thread_repositories m
             ON m.id = pull_requests.thread_repository_id WHERE m.thread_id = threads.id)
           AND NOT EXISTS (SELECT 1 FROM pull_requests JOIN thread_repositories m
             ON m.id = pull_requests.thread_repository_id
             WHERE m.thread_id = threads.id AND pull_requests.merged_at IS NULL)`,
      );
      const unsettle = store.prepare<[number, number, ThreadId]>(
        `UPDATE threads SET place = 'active', settled_at = NULL, settled_reason = NULL,
           position = CASE WHEN settled_at >= ? THEN position
             ELSE min(?, (SELECT min(position) FROM threads) - 1) END
         WHERE id = ? AND place = 'settled'`,
      );
      const move = store.prepare<[Moved["_tag"], number | null, number | null, ThreadId]>(
        "UPDATE threads SET place = ?, snoozed_until = ?, snoozed_at = ? WHERE id = ? AND place != 'settled'",
      );
      const deleteThread = store.prepare<[ThreadId]>("DELETE FROM threads WHERE id = ?");
      const moveAgent = store.prepare<[string, ThreadId, string]>(
        "UPDATE threads SET agent_key = ? WHERE id = ? AND agent_key = ?",
      );
      const keepEarlier = store.prepare<[string, ThreadId, number]>(
        "INSERT INTO earlier_agents (agent_key, thread_id, replaced_at) VALUES (?, ?, ?)",
      );
      const earlierRows = store.prepare<[ThreadId], { agent_key: string }>(
        "SELECT agent_key FROM earlier_agents WHERE thread_id = ? ORDER BY replaced_at",
      );

      const assemble = (
        rows: readonly ThreadRow[],
        allMemberships: readonly MembershipRow[],
        allSends: readonly SendRow[],
      ): Thread[] => {
        const members = new Map<ThreadId, Membership[]>();
        for (const row of allMemberships) {
          let list = members.get(row.thread_id);
          if (list === undefined) {
            list = [];
            members.set(row.thread_id, list);
          }
          list.push(membershipOf(row));
        }
        const held = new Map<ThreadId, Held>();
        for (const row of allSends) held.set(row.thread_id, heldOf(row));
        return rows.map((row) =>
          threadOf(row, members.get(row.id) ?? [], held.get(row.id) ?? null),
        );
      };
      const readAll = (db: Reading): Thread[] => {
        const rows = db.all(threadRows);
        return rows.length === 0 ? [] : assemble(rows, db.all(membershipRows), db.all(sendRows));
      };
      /** What the windows' copy holds: every thread not settled, and the
       * last `SETTLED_SHOWN` settled; older ones are found by search. */
      const readShown = (db: Reading): Thread[] => {
        const rows = db.all(shownRows, SETTLED_SHOWN);
        return rows.length === 0
          ? []
          : assemble(
              rows,
              db.all(shownMembershipRows, SETTLED_SHOWN),
              db.all(shownSendRows, SETTLED_SHOWN),
            );
      };
      const readRow = (db: Reading, row: ThreadRow | undefined): Thread | undefined => {
        if (row === undefined) return undefined;
        const send = db.get(sendRow, row.id);
        return threadOf(
          row,
          db.all(membershipsOf, row.id).map(membershipOf),
          send === undefined ? null : heldOf(send),
        );
      };
      const readOne = (db: Reading, id: ThreadId): Thread | undefined =>
        readRow(db, db.get(threadRow, id));
      const readByAgent = (db: Reading, agentKey: string): Thread | undefined =>
        readRow(db, db.get(threadByAgent, agentKey));

      const { state, changeIf } = yield* published(threadsService.threads, readShown);
      const deleted = yield* State.memory(threadsService.deleted, []);
      /** Each thread's lane, while something holds or waits for it. */
      const lanes = yield* makeLanes<ThreadId>();

      return Threads.of({
        state,
        deleted,
        all: store.read(readAll),
        find: (id) =>
          store
            .read((db) => readOne(db, id))
            .pipe(
              Effect.flatMap((thread) =>
                thread === undefined ? Effect.fail(new ThreadNotFound()) : Effect.succeed(thread),
              ),
            ),
        findByAgentKey: (agentKey) => store.read((db) => readByAgent(db, agentKey)),
        membership: (id) =>
          store
            .read((db) => {
              const row = db.get(membershipRow, id);
              const thread = row === undefined ? undefined : readOne(db, row.thread_id);
              return row === undefined || thread === undefined
                ? undefined
                : { thread, membership: membershipOf(row) };
            })
            .pipe(
              Effect.flatMap((found) =>
                found === undefined ? Effect.fail(new MembershipNotFound()) : Effect.succeed(found),
              ),
            ),
        create: (thread) =>
          changeIf((db) => {
            const { membership } = thread;
            if (
              membership !== null &&
              db.get(repositoryThere, membership.repositoryId) === undefined
            )
              return { changed: false, answer: "gone" as const };
            const ahead = Math.min(-thread.at, (db.get(first)?.position ?? 1) - 1);
            db.run(insertThread, thread.id, thread.agentKey, thread.title, ahead, thread.at);
            db.run(insertSend, thread.id, firstMessage.encode(thread.message));
            if (membership !== null)
              db.run(
                insertMembership,
                membership.id,
                thread.id,
                membership.repositoryId,
                membership.folder,
                membership.start,
              );
            return { changed: true, answer: "made" as const };
          }),
        lane: (id) => inLane(lanes, id),
        join: (thread, { id, repositoryId, folder, start }) =>
          changeIf((db) => {
            if (
              db.get(threadRow, thread) === undefined ||
              db.get(repositoryThere, repositoryId) === undefined
            )
              return { changed: false, answer: "gone" as const };
            if (db.get(memberOf, thread, repositoryId) !== undefined)
              return { changed: false, answer: "inThread" as const };
            db.run(insertMembership, id, thread, repositoryId, folder, start);
            return { changed: true, answer: "joined" as const };
          }),
        heldPorts: store.read((db) => new Set(db.all(ports).map((row) => row.port))),
        worktreeMade: (id, { branch, base, port }) =>
          changeIf((db) => {
            const changed = db.run(made, branch, base, port, id) === 1;
            return { changed, answer: changed ? ("kept" as const) : ("gone" as const) };
          }),
        startChosen: (id, start) =>
          changeIf((db) => ({
            changed: db.run(restarted, start, id, start) > 0,
            answer: undefined,
          })),
        branchMoved: (id, branch) =>
          changeIf((db) => ({ changed: db.run(moved, branch, id, branch) > 0, answer: undefined })),
        worktreeSettling: (id, state) =>
          changeIf((db) => ({
            changed: db.run(worktreeSettling, state, id, state) > 0,
            answer: undefined,
          })),
        worktreeRemoved: (id) =>
          changeIf((db) => ({ changed: db.run(removed, id) > 0, answer: undefined })),
        setupBegan: (id) =>
          changeIf((db) => ({ changed: db.run(forgetSetup, id) > 0, answer: undefined })),
        setupEnded: (id, ended) =>
          changeIf((db) => ({
            changed: db.run(endSetup, setupEnded.encode(ended), id) > 0,
            answer: undefined,
          })),
        retitle: (id, from, to) =>
          from === to
            ? Effect.void
            : changeIf((db) => ({ changed: db.run(title, to, id, from) > 0, answer: undefined })),
        sent: (id) => changeIf((db) => ({ changed: db.run(dropSend, id) > 0, answer: undefined })),
        sendFailed: (id, why) =>
          changeIf((db) => ({
            changed: db.run(failSend, failure.encode(why), id) > 0,
            answer: undefined,
          })),
        settle: (id, at, reason) =>
          changeIf((db) => {
            const changed =
              reason === "merged" ? db.run(settleMerged, at, id) : db.run(settle, at, reason, id);
            if (changed === 1) {
              db.run(markSettling, "pending", id);
              db.run(markCopies, "pending", id);
              return { changed: true, answer: "settled" as const };
            }
            const row = db.get(threadRow, id);
            if (row === undefined) return { changed: false, answer: "gone" as const };
            return {
              changed: false,
              answer:
                reason === "merged" && row.place !== "settled"
                  ? ("open" as const)
                  : ("already" as const),
            };
          }),
        unsettle: (id, since, at) =>
          changeIf((db) => {
            if (db.run(unsettle, since, -at, id) === 1) {
              db.run(markSettling, null, id);
              db.run(markCopies, null, id);
              return { changed: true, answer: "unsettled" as const };
            }
            return {
              changed: false,
              answer:
                db.get(threadRow, id) === undefined ? ("gone" as const) : ("already" as const),
            };
          }),
        remove: (id) =>
          changeIf((db) => {
            db.run(deleteCopies, id);
            const removedCount = db.run(deleteThread, id);
            return { changed: removedCount > 0, answer: removedCount };
          }).pipe(
            Effect.flatMap((removedCount) =>
              removedCount === 0
                ? Effect.void
                : deleted.change((ids) => {
                    ids.push(id);
                    if (ids.length > 64) ids.shift();
                  }),
            ),
            Effect.uninterruptible,
          ),
        move: (id, to) =>
          Effect.flatMap(Clock.currentTimeMillis, (now) =>
            changeIf((db) => {
              const snoozed = to._tag === "snoozed";
              if (db.run(move, to._tag, snoozed ? to.until : null, snoozed ? now : null, id) !== 1)
                return {
                  changed: false,
                  answer:
                    db.get(threadRow, id) === undefined ? ("gone" as const) : ("settled" as const),
                };
              return { changed: true, answer: "moved" as const };
            }),
          ),
        relife: (id, from, to, at) =>
          changeIf((db) => {
            if (db.run(moveAgent, to, id, from) === 0)
              return { changed: false, answer: "changed" as const };
            db.run(keepEarlier, from, id, at);
            return { changed: true, answer: "moved" as const };
          }),
        earlierAgents: (id) =>
          store.read((db) => db.all(earlierRows, id).map((row) => row.agent_key)),
        touched: (who, at, returnToTop = false) =>
          changeIf((db) => {
            let count =
              "thread" in who
                ? db.run(touchThread, at, who.thread, at)
                : db.run(touchAgent, at, who.agent, at);
            if (returnToTop && "agent" in who) count += db.run(lift, -at, who.agent);
            return { changed: count > 0, answer: undefined };
          }),
        returned: (agentKey, at) =>
          changeIf((db) => ({ changed: db.run(lift, -at, agentKey) > 0, answer: undefined })),
        placeAt: (id, to, where) =>
          changeIf((db) => {
            if (db.get(threadRow, id) === undefined)
              return { changed: false, answer: "gone" as const };
            if ("position" in where) {
              const changed = db.run(placed, to, where.position, id) === 1;
              return { changed, answer: changed ? ("placed" as const) : ("settled" as const) };
            }
            const { before } = where;
            const next = before === null ? undefined : db.get(positionOf, before)?.position;
            // Halfway between `before` and the thread now just ahead of it; with
            // no `before`, one past the last.
            const position =
              next === undefined
                ? (db.get(last, id)?.position ?? 0) + 1
                : (() => {
                    const ahead = db.get(justBefore, next, id)?.position ?? null;
                    return ahead === null ? next - 1 : (ahead + next) / 2;
                  })();
            const changed = db.run(placed, to, position, id) === 1;
            return { changed, answer: changed ? ("placed" as const) : ("settled" as const) };
          }),
        quietSince: (before) => store.read((db) => db.all(quietRows, before).map((row) => row.id)),
      });
    }),
  );
}
