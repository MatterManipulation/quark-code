// A subagent's own worktrees, as Matter asks for them (its `Copies`): planned
// as the subagent starts, a branch taken in each repository its starter works
// in, and made, or made again, before each of its turns. Made in a job of its
// own, one at a time a copy, never in the thread's lane, so two are made side
// by side and no message to the thread's agent waits behind one.
import { mkdir, rmdir } from "node:fs/promises";
import type { NotListed } from "@matter/sdk";
import { Settings } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Caught, CodedError } from "../domain/coded.ts";
import type { GitFailure } from "../domain/git/failures.ts";
import { Worktree } from "../domain/thread.ts";
import { branchName } from "../domain/worktrees/branch.ts";
import { COMMANDS_PATH } from "../domain/worktrees/commands.ts";
import type { BranchInvalid, PortsExhausted } from "../domain/worktrees/failures.ts";
import {
  type RemovalFailure,
  type Removed,
  type Settled,
  type Taken,
  type WorktreeFailure,
  Worktrees,
} from "../domain/worktrees/worktrees.ts";
import { makeJobs } from "../jobs.ts";
import { Repositories } from "../repositories/repositories.ts";
import { settings } from "../service.ts";
import type { CopyWorktree } from "../stored/copies.ts";
import type { StoreFailed } from "../stored/failures.ts";
import {
  type CopyId,
  type MembershipId,
  newCopyId,
  newMembershipId,
  type RepositoryId,
  type ThreadId,
} from "../stored/ids.ts";
import { exists, Paths } from "../stored/paths.ts";
import type { Repository } from "../stored/repositories.ts";
import { checked, Store } from "../stored/store.ts";
import type { Thread } from "../stored/threads.ts";
import { fallbackName } from "./naming.ts";
import { ThreadNotFound } from "./service.ts";
import { Threads } from "./threads.ts";
import { copyRemovedOf, copyWorktreeOf, worktreeOf } from "./worktree.ts";

export class CopyNoRepository extends CodedError<CopyNoRepository>()("COPY_NO_REPOSITORY", {
  message: "There is no repository's worktree here to make one from.",
  agentGuidance:
    "Once this thread's worktrees are made, try again. A thread with no repository has none: start it without a worktree of its own.",
}) {}

export class CopyNoCommit extends CodedError<CopyNoCommit>()("COPY_NO_COMMIT", {
  fields: { repository: Schema.String },
  message: ({ repository }) => `${repository}'s branch has no commit yet to make a worktree from.`,
  agentGuidance: "Commit first, or start it without a worktree of its own.",
}) {}

export class CopyFolderNotMade extends CodedError<CopyFolderNotMade>()("COPY_FOLDER_NOT_MADE", {
  fields: { cause: Schema.Defect() },
  message: "Code couldn't make the subagent's folder.",
  guidance: "Check that the disk has room, then try again.",
}) {}

export class CopyGone extends CodedError<CopyGone>()("COPY_GONE", {
  message: "That subagent's worktree went with its thread.",
}) {}

/** The end of what a setup printed that its failure says. */
const SAID_TAIL = 2000;

export class CopySetupFailed extends CodedError<CopySetupFailed>()("COPY_SETUP_FAILED", {
  /** `said`: the end of what it printed. */
  fields: { repository: Schema.String, said: Schema.String },
  message: ({ repository, said }) =>
    `${repository}'s setup failed, and its subagents wait for it.${said === "" ? "" : ` It said: ${said}`}`,
  guidance: "The next message goes on without it.",
}) {}

interface CopyRow {
  id: MembershipId;
  copy: CopyId;
  helper: string;
  thread_id: ThreadId;
  repository_id: RepositoryId;
  name: string;
  folder: string;
  branch: string;
  base: string;
  worktree: "present" | "removed";
  settling: "pending" | "kept" | null;
  port: number | null;
}

const copyOf = (row: CopyRow): CopyWorktree => ({
  id: row.id,
  copy: row.copy,
  helper: row.helper,
  threadId: row.thread_id,
  repositoryId: row.repository_id,
  name: row.name,
  folder: row.folder,
  worktree:
    row.worktree === "removed"
      ? { _tag: "removed", branch: row.branch, base: row.base }
      : {
          _tag: "present",
          branch: row.branch,
          base: row.base,
          port: checked(row.port),
          ...(row.settling === null ? {} : { settling: row.settling }),
        },
});

/** Where a subagent's copy starts: one worktree of its starter's. */
interface Source {
  readonly folder: string;
  readonly repository: Repository;
  readonly worktree: Worktree;
}

/** What Matter takes of a label and of what an agent is told, in code points. */
const LABEL_MAX = 256;
const TOLD_MAX = 8_000;

const cut = (words: string, max: number) => {
  const points = [...words];
  return points.length <= max ? words : `${points.slice(0, max - 1).join("")}…`;
};

/** A copy's branches as its subagent's row shows them. */
const labelOf = (branches: readonly string[]) => cut([...new Set(branches)].join(", "), LABEL_MAX);

/** What its starter is told of one worktree: its branch, where it starts,
 * what stayed out of it and how its work is taken. */
const toldLine = (title: string, { branch, base, uncommitted }: Taken) =>
  `${title} on ${branch} from ${base.slice(0, 9)}${
    uncommitted === 0
      ? ""
      : ` (${uncommitted} uncommitted ${uncommitted === 1 ? "file" : "files"} stayed out)`
  }. Take it: git merge ${branch}`;

/** What its starter is told of a copy once merged: cleanup may remove its
 * worktree then (the person's Storage rules). */
const MERGED_GOES = "Its worktree may go once merged into yours; its branch stays.";

/** A setup command as it is named: the one of one line and bounded, whole,
 * since a subagent runs what it reads; another is named by its place. */
const COMMAND_MAX = 300;
const namedSetup = (command: string) =>
  command.length <= COMMAND_MAX && !/[\r\n]/u.test(command)
    ? command
    : `\`setup\` in ${COMMANDS_PATH} on its default branch`;

/** What the subagent is told of where it works. */
const instructionsOf = (
  worktrees: readonly { readonly worktree: Worktree; readonly command: string | null }[],
) =>
  cut(
    [
      "You work in Git worktrees made for you alone, each on a branch of its own. Work inside them, and use Git itself there: Code's own Git tools act on the thread's worktrees, not yours. Commit your work before you end, since the one who started you takes it from your branch; never push. Files Git ignores go with a worktree when it is removed. A worktree's setup may still be running or may have failed: if something you need isn't there and its setup command is named below, run that one yourself in its worktree, with CODE_REPOSITORY (its name), CODE_WORKTREE (its folder) and PORT set.",
      ...worktrees.map(
        ({ worktree: { repository, path, branch, port }, command }) =>
          `- ${repository}: ${path} on ${branch}, PORT ${port}${
            command === null ? "" : `; its setup command: ${namedSetup(command)}`
          }`,
      ),
    ].join("\n"),
    TOLD_MAX,
  );

/** Why a copy isn't there for its subagent's turn. */
export type OpenFailure =
  | WorktreeFailure
  | PortsExhausted
  | CopyGone
  | CopySetupFailed
  | ThreadNotFound
  | StoreFailed;

/** A worktree taken for a copy being planned. */
interface Planned {
  readonly source: Source;
  readonly taken: Taken;
}

export class Copies extends Context.Service<
  Copies,
  {
    /** Plans a subagent's copy in the thread of `agent`: a branch taken at
     * what its starter has checked out in each repository (in the copy
     * `starter`, else in the thread's own worktrees), its rows, and its empty
     * folder. */
    readonly plan: (request: {
      readonly agent: string;
      readonly helper: string;
      readonly starter?: string;
      readonly name: string;
    }) => Effect.Effect<
      {
        readonly copy: CopyId;
        readonly folder: string;
        readonly label: string;
        readonly told: string;
      },
      | CopyNoRepository
      | CopyNoCommit
      | CopyFolderNotMade
      | ThreadNotFound
      | GitFailure
      | BranchInvalid
      | NotListed
      | StoreFailed
    >;
    /** Has the copy's worktrees there for its subagent's turn, each made, made
     * again or found as its row says, and answers what the subagent is told.
     * The making goes on when the asker leaves, so nothing is half made. */
    readonly open: (copy: CopyId) => Effect.Effect<string, OpenFailure>;
    /** The worktrees of the thread's copies, in the order they were planned. */
    readonly of: (thread: ThreadId) => Effect.Effect<readonly CopyWorktree[], StoreFailed>;
    /** Every thread's copies' worktrees, as `of` reads one's. */
    readonly all: Effect.Effect<readonly CopyWorktree[], StoreFailed>;
    /** Settles a worktree of a copy by the domain's rule, as a thread's own
     * is, its branch written as Git has it first: one it keeps is marked kept
     * unless `mark` is false (cleanup, while its thread isn't settled). What
     * is at its path must be it. None for one gone missing. */
    readonly settle: (
      row: CopyWorktree,
      repository: Repository,
      mark?: boolean,
    ) => Effect.Effect<Settled | undefined, WorktreeFailure | RemovalFailure | StoreFailed>;
    /** Whether what is at a worktree's path is it, its branch there or gone. */
    readonly holds: (worktree: Worktree) => Effect.Effect<boolean, GitFailure>;
    /** The worktree went: its branch stays, its port is another's to take. */
    readonly removed: (id: MembershipId) => Effect.Effect<void, StoreFailed>;
    /** Runs `work` holding `copies`' turns: none is made and no setup of
     * theirs runs meanwhile. None, and nothing run, while one does. */
    readonly alone: <A, E, R>(
      copies: readonly CopyWorktree[],
      work: Effect.Effect<A, E, R>,
    ) => Effect.Effect<Option.Option<A>, E, R>;
  }
>()("@matter/code/Copies") {
  static readonly layer = Layer.effect(
    Copies,
    Effect.gen(function* () {
      const store = yield* Store;
      const threads = yield* Threads;
      const repositories = yield* Repositories;
      const paths = yield* Paths;
      const worktrees = yield* Worktrees;
      const prefix = Settings.get(settings.branchPrefix).pipe(
        Effect.provideService(Settings, yield* Settings),
      );

      const threadThere = store.prepare<[ThreadId], { id: ThreadId }>(
        "SELECT id FROM threads WHERE id = ?",
      );
      const ofThread = store.prepare<[ThreadId], CopyRow>(
        "SELECT * FROM subagent_copies WHERE thread_id = ? ORDER BY rowid",
      );
      const ofCopy = store.prepare<[CopyId], CopyRow>(
        "SELECT * FROM subagent_copies WHERE copy = ? ORDER BY rowid",
      );
      const everyRow = store.prepare<[], CopyRow>("SELECT * FROM subagent_copies ORDER BY rowid");
      const insert = store.prepare<
        [
          ...[MembershipId, CopyId, string, ThreadId, RepositoryId],
          ...[name: string, folder: string, branch: string, base: string],
        ]
      >(
        `INSERT INTO subagent_copies
           (id, copy, helper, thread_id, repository_id, name, folder, branch, base, worktree)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'removed')`,
      );
      const made = store.prepare<[string, string, number, MembershipId]>(
        "UPDATE subagent_copies SET worktree = 'present', branch = ?, base = ?, port = ?, settling = NULL WHERE id = ?",
      );
      const moved = store.prepare<[string, MembershipId]>(
        "UPDATE subagent_copies SET branch = ? WHERE id = ? AND worktree = 'present'",
      );
      const gone = store.prepare<[MembershipId]>(
        "UPDATE subagent_copies SET worktree = 'removed', port = NULL, settling = NULL WHERE id = ? AND worktree = 'present'",
      );
      const kept = store.prepare<[MembershipId]>(
        "UPDATE subagent_copies SET settling = 'kept' WHERE id = ? AND worktree = 'present'",
      );
      const unsettled = store.prepare<[CopyId]>(
        "UPDATE subagent_copies SET settling = NULL WHERE copy = ?",
      );

      const making = yield* makeJobs<CopyId>("A subagent's worktrees weren't made");
      const settingUp = yield* makeJobs<MembershipId>("A subagent's worktree wasn't set up");
      /** How each making under way ends, for whoever asks meanwhile. */
      const opening = yield* Ref.make<ReadonlyMap<CopyId, Deferred.Deferred<string, OpenFailure>>>(
        new Map(),
      );

      const of = (thread: ThreadId) => store.read((db) => db.all(ofThread, thread).map(copyOf));
      const rowsOf = (copy: CopyId) =>
        Effect.flatMap(
          store.read((db) => db.all(ofCopy, copy).map(copyOf)),
          (rows) => {
            const [first] = rows;
            return first === undefined
              ? Effect.fail(new CopyGone())
              : Effect.succeed({ threadId: first.threadId, rows });
          },
        );

      /** What a subagent started by `starter` in the thread starts from. */
      const sourcesOf = Effect.fn("Copies.sourcesOf")(function* (
        thread: Thread,
        starter: string | undefined,
      ) {
        const known = new Map((yield* repositories.all).map((each) => [each.id, each]));
        const from =
          starter === undefined
            ? thread.repositories
            : (yield* of(thread.id)).filter((row) => row.copy === starter);
        const sources = from.flatMap((each): Source[] => {
          const repository = known.get(each.repositoryId);
          if (repository === undefined || each.worktree._tag !== "present") return [];
          const worktree =
            "copy" in each
              ? copyWorktreeOf(paths, each, repository)
              : worktreeOf(paths, thread, { ...each, worktree: each.worktree }, repository);
          return worktree === undefined ? [] : [{ folder: each.folder, repository, worktree }];
        });
        return yield* Effect.filter(sources, ({ worktree }) => exists(worktree.path));
      });

      /** What a planning took goes back: each branch unless it has changed
       * since, and the folder only while it is empty. */
      const undone = (taken: Ref.Ref<readonly Planned[]>, folder: string) =>
        Effect.gen(function* () {
          const all = yield* Ref.get(taken);
          if (all.length === 0) return;
          for (const { source, taken: branch } of all)
            yield* worktrees.untake(source.worktree, branch);
          yield* Effect.ignore(
            Effect.tryPromise({
              try: () => rmdir(folder),
              catch: (cause) => new Caught({ cause }),
            }),
          );
        });

      const plan = Effect.fn("Copies.plan")(function* ({
        agent,
        helper,
        starter,
        name,
      }: Parameters<(typeof Copies)["Service"]["plan"]>[0]) {
        const thread = (yield* threads.all).find((each) => each.agentKey === agent);
        if (thread === undefined) return yield* new ThreadNotFound();
        const sources = yield* sourcesOf(thread, starter);
        if (sources.length === 0) return yield* new CopyNoRepository();
        const wish = branchName(yield* prefix, fallbackName(name).branch);
        // One line: cards name it, and an agent wrote it.
        const line = name.replace(/\s+/gu, " ").trim();
        const copy = newCopyId();
        const folder = paths.copy(copy);
        /** Taken and kept by no row yet. */
        const taken = yield* Ref.make<readonly Planned[]>([]);
        const planned = yield* Effect.gen(function* () {
          // An act of its thread under way ends first: it starts from that commit.
          yield* threads.lane(thread.id)(Effect.void);
          for (const source of sources) {
            const took = yield* worktrees.take(source.worktree, wish, (branch) =>
              Ref.update(taken, (all) => [...all, { source, taken: branch }]),
            );
            if (!took) return yield* new CopyNoCommit({ repository: source.repository.title });
          }
          yield* Effect.tryPromise({
            try: () => mkdir(folder, { recursive: true }),
            catch: (cause) => new CopyFolderNotMade({ cause }),
          });
          // In the thread's lane: never into a thread being deleted.
          return yield* threads.lane(thread.id)(
            Effect.gen(function* () {
              const all = yield* Ref.get(taken);
              const written = yield* store.write((db) => {
                if (db.get(threadThere, thread.id) === undefined) return false;
                for (const { source, taken: branch } of all)
                  db.run(
                    insert,
                    newMembershipId(),
                    copy,
                    helper,
                    thread.id,
                    source.repository.id,
                    line,
                    source.folder,
                    branch.branch,
                    branch.base,
                  );
                return true;
              });
              if (!written) return yield* new ThreadNotFound();
              yield* Ref.set(taken, []);
              return all;
            }).pipe(Effect.uninterruptible),
          );
        }).pipe(Effect.onError(() => undone(taken, folder)));
        return {
          copy,
          folder,
          label: labelOf(planned.map((each) => each.taken.branch)),
          told: cut(
            [
              ...planned.map(({ source, taken: branch }) =>
                toldLine(source.repository.title, branch),
              ),
              MERGED_GOES,
            ].join("\n"),
            TOLD_MAX,
          ),
        };
      });

      /** Runs the repository's setup in a worktree just made. */
      const setUp = (worktree: Worktree) =>
        worktrees.setup(worktree).pipe(
          Stream.runFold(
            () => ({ code: 0 as number | null, said: "" }),
            (so, event) =>
              event.kind === "output"
                ? { ...so, said: (so.said + event.text).slice(-SAID_TAIL) }
                : event.kind === "setup ended"
                  ? { ...so, code: event.code }
                  : so,
          ),
          Effect.flatMap(({ code, said }) =>
            code === 0
              ? Effect.void
              : Effect.fail(
                  new CopySetupFailed({ repository: worktree.repository, said: said.trim() }),
                ),
          ),
        );

      /** Whether a worktree its row says is there is: checked, never trusted
       * (`Worktrees.standing`). The branch is Git's: a subagent may have moved
       * to another of its own, which its row follows. */
      const follows = Effect.fn("Copies.follows")(function* (row: CopyWorktree, at: Removed) {
        const now = yield* worktrees.standing(at);
        if (Option.isNone(now)) return false;
        const { branch } = now.value;
        if (branch !== null && branch !== row.worktree.branch)
          yield* store.write((db) => db.run(moved, branch, row.id));
        return true;
      });

      /** One worktree of a copy, there: none when it was already, else as it
       * was just made. */
      const there = Effect.fn("Copies.there")(function* (
        row: CopyWorktree,
        repository: Repository,
      ) {
        const { worktree: stands } = row;
        const removed = copyRemovedOf(paths, row, repository);
        if (stands._tag === "removed") {
          const { worktree } = yield* worktrees.restore<StoreFailed | CopyGone>(removed, {
            heldPorts: threads.heldPorts,
            keep: ({ branch, base, port }) =>
              Effect.flatMap(
                store.write((db) => db.run(made, branch, base, port, row.id)),
                (kept) => (kept === 1 ? Effect.void : Effect.fail(new CopyGone())),
              ),
          });
          return Option.some(worktree);
        }
        if (yield* follows(row, removed)) return Option.none();
        const worktree = new Worktree({ ...removed, port: stands.port });
        return Option.as(yield* worktrees.ensure(worktree), worktree);
      });

      /** A copy's worktrees, all there, and what its subagent is told. One
       * made is set up: waited for only where its repository says so, and
       * never again by a later message. */
      const make = Effect.fn("Copies.make")(function* (copy: CopyId) {
        const known = new Map((yield* repositories.all).map((each) => [each.id, each]));
        const repositoryOf = (row: CopyWorktree) =>
          Effect.fromNullishOr(known.get(row.repositoryId)).pipe(
            Effect.mapError(() => new CopyGone()),
          );
        const setupInfo = new Map<
          RepositoryId,
          { readonly waits: boolean; readonly command: string | null }
        >();
        const ends = yield* Effect.forEach(
          (yield* rowsOf(copy)).rows,
          (row) =>
            // One that fails never leaves another half made.
            Effect.exit(
              Effect.gen(function* () {
                const worktree = yield* there(row, yield* repositoryOf(row));
                if (Option.isNone(worktree)) return;
                const info = yield* worktrees.setupOf(worktree.value);
                setupInfo.set(row.repositoryId, info);
                // `restore`/`ensure` already prepared submodules; skip `setup` when there is no command.
                if (info.command === null) return;
                if (info.waits) yield* setUp(worktree.value);
                else yield* settingUp.start(row.id, setUp(worktree.value));
              }),
            ),
          { concurrency: "unbounded" },
        );
        for (const end of ends) yield* end;
        const told = yield* Effect.forEach(
          (yield* rowsOf(copy)).rows,
          (row) =>
            Effect.gen(function* () {
              const worktree = copyWorktreeOf(paths, row, yield* repositoryOf(row));
              if (worktree === undefined) return [];
              const cached = setupInfo.get(row.repositoryId);
              // Words alone: one that can't be read names no command.
              const command =
                cached !== undefined
                  ? cached.command
                  : (yield* worktrees
                      .setupOf(worktree)
                      .pipe(Effect.orElseSucceed(() => ({ command: null })))).command;
              return [{ worktree, command }];
            }),
          { concurrency: 4 },
        );
        return instructionsOf(told.flat());
      });

      /** Starts the copy's making in its thread's lane, between its thread's
       * acts, or joins the one under way: how it will end. */
      const started = (copy: CopyId, thread: ThreadId) =>
        threads.lane(thread)(
          Effect.gen(function* () {
            yield* rowsOf(copy);
            yield* store.write((db) => db.run(unsettled, copy));
            const live = (yield* Ref.get(opening)).get(copy);
            if (live !== undefined) return live;
            // One that just ended clears its turn; no act holds it outside the lane.
            yield* making.ended(copy);
            const ready = yield* Deferred.make<string, OpenFailure>();
            const change = (set: (all: Map<CopyId, typeof ready>) => void) =>
              Ref.update(opening, (before) => {
                const all = new Map(before);
                set(all);
                return all;
              });
            const starts = yield* making.start(
              copy,
              make(copy).pipe(
                // Joined no more once it answers: the next ask looks again.
                Effect.onExit((end) =>
                  Effect.andThen(
                    change((all) => void all.delete(copy)),
                    Deferred.done(ready, end),
                  ),
                ),
                // Whoever asked says why it failed.
                Effect.catch(() => Effect.void),
                Effect.asVoid,
              ),
              change((all) => void all.set(copy, ready)),
            );
            return starts ? ready : yield* Effect.die(new Error("A copy's turn was held"));
          }),
        );

      const removed = (id: MembershipId) => Effect.asVoid(store.write((db) => db.run(gone, id)));

      const settle = Effect.fn("Copies.settle")(function* (
        row: CopyWorktree,
        repository: Repository,
        mark = true,
      ) {
        const worktree = copyWorktreeOf(paths, row, repository);
        // One gone missing has nothing to remove; its next turn makes it.
        if (worktree === undefined || !(yield* follows(row, worktree))) return undefined;
        const settled = yield* worktrees.settle(worktree, removed(row.id));
        if (settled.kind === "kept" && mark) yield* store.write((db) => db.run(kept, row.id));
        return settled;
      });

      const alone = <A, E, R>(
        copies: readonly CopyWorktree[],
        work: Effect.Effect<A, E, R>,
      ): Effect.Effect<Option.Option<A>, E, R> => {
        type Held = Effect.Effect<Option.Option<A>, E, R>;
        const ids = [...new Set(copies.map((row) => row.copy))];
        const rows = copies.reduce<Held>(
          (inner, row) => Effect.map(settingUp.alone(row.id, inner), Option.flatten),
          Effect.asSome(work),
        );
        return ids.reduce<Held>(
          (inner, id) => Effect.map(making.alone(id, inner), Option.flatten),
          rows,
        );
      };

      return Copies.of({
        plan,
        open: (copy) =>
          Effect.gen(function* () {
            const { threadId } = yield* rowsOf(copy);
            return yield* Deferred.await(yield* started(copy, threadId));
          }),
        of,
        all: store.read((db) => db.all(everyRow).map(copyOf)),
        settle,
        holds: (worktree) =>
          worktrees.standing(worktree).pipe(
            Effect.as(true),
            // Its branch went; what it holds is there all the same.
            Effect.catchTag("BRANCH_GONE", () => Effect.succeed(true)),
            Effect.catchTag("FOLDER_TAKEN", () => Effect.succeed(false)),
          ),
        removed,
        alone,
      });
    }),
  );
}
