// The Worktrees list's worktrees, and the one way one of them is removed
// changes and all: Delete now after the person's card, and cleanup's kept
// rule after its own look. Both go through `removeListed`, in the thread's
// lane.

import type { PermissionOff } from "@matter/sdk";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Option from "effect/Option";
import type { Guard } from "../allowed.ts";
import type { OperationUnfinished, WorktreeMoved } from "../domain/checkpoints/failures.ts";
import type { GitFailure } from "../domain/git/failures.ts";
import type { Worktree } from "../domain/thread.ts";
import {
  type FactsChanged,
  FolderTaken,
  type TeardownFailed,
} from "../domain/worktrees/failures.ts";
import {
  type RemovalFailure,
  type WorktreeCounts,
  type WorktreeFacts,
  Worktrees,
} from "../domain/worktrees/worktrees.ts";
import { Repositories } from "../repositories/repositories.ts";
import { atRest } from "../review/restoring.ts";
import type { AgentWorking } from "../review/service.ts";
import type { CopyWorktree } from "../stored/copies.ts";
import type { StoreFailed } from "../stored/failures.ts";
import type { MembershipId } from "../stored/ids.ts";
import { exists, Paths } from "../stored/paths.ts";
import type { Repository } from "../stored/repositories.ts";
import type { Membership, Thread } from "../stored/threads.ts";
import { ThreadAgents } from "./agents.ts";
import { Copies } from "./copies.ts";
import { ProjectScripts } from "./project-scripts.ts";
import { type MembershipNotFound, ThreadChanged, type ThreadNotFound } from "./service.ts";
import { Setups } from "./setups.ts";
import { Threads } from "./threads.ts";
import { copyWorktreeOf, worktreeOf } from "./worktree.ts";

/** A worktree its row says is there: a membership's, or a subagent's own. */
export interface Present {
  readonly thread: Thread;
  readonly membership: Pick<Membership, "id" | "worktree">;
  readonly worktree: Worktree;
  /** The subagent's row, where it is its own. */
  readonly copy?: CopyWorktree;
}

/** A worktree settling kept, or, of a settled thread, any its subagents
 * have: Delete now is for these. */
export const deletable = ({ thread, membership: { worktree }, copy }: Present) =>
  worktree._tag === "present" &&
  (copy === undefined ? worktree.settling === "kept" : thread.place._tag === "settled");

export const settlingOf = ({ membership: { worktree } }: Present) =>
  worktree._tag === "present" ? worktree.settling : undefined;

/** A membership's worktree, when its row says it is there. */
const presentOf = (
  paths: (typeof Paths)["Service"],
  thread: Thread,
  membership: Membership,
  repository: Repository | undefined,
): Present[] =>
  membership.worktree._tag === "present" && repository !== undefined
    ? [
        {
          thread,
          membership,
          worktree: worktreeOf(
            paths,
            thread,
            { ...membership, worktree: membership.worktree },
            repository,
          ),
        },
      ]
    : [];

export class Listed extends Context.Service<
  Listed,
  {
    /** Every worktree whose row says it is there, read from the store alone. */
    readonly rows: Effect.Effect<readonly Present[], StoreFailed>;
    /** Every worktree whose row says it is there and whose folder is. */
    readonly inventory: Effect.Effect<readonly Present[], StoreFailed>;
    /** The worktree of one membership, if its row says it is there. */
    readonly present: (
      id: MembershipId,
    ) => Effect.Effect<Present | undefined, MembershipNotFound | StoreFailed>;
    /** A worktree of the list, by its row's id: a membership's or a copy's. */
    readonly listedAs: (id: MembershipId) => Effect.Effect<Present | undefined, StoreFailed>;
    /** What Git says of a worktree. A subagent's is checked to be it first. */
    readonly factsOf: (
      item: Present,
    ) => Effect.Effect<
      WorktreeFacts,
      GitFailure | WorktreeMoved | OperationUnfinished | FolderTaken
    >;
    /** What the list shows of a worktree: with the revision Delete now is
     * bound to only where it can be deleted now, since that takes a snapshot. */
    readonly shownOf: (
      item: Present,
    ) => Effect.Effect<
      WorktreeCounts & Partial<Pick<WorktreeFacts, "revision">>,
      GitFailure | WorktreeMoved | OperationUnfinished | FolderTaken
    >;
    /** Removes a listed worktree, changes and all, in its thread's lane, if
     * it is still as it was found (`ThreadChanged` otherwise) and its files
     * are still `revision`; none while a setup of it runs. */
    readonly removeListed: (
      found: Present,
      revision: string,
      guard: Guard,
    ) => Effect.Effect<Option.Option<void>, RemoveFailure>;
  }
>()("@matter/code/Listed") {
  static readonly layer = Layer.effect(
    Listed,
    Effect.gen(function* () {
      const threads = yield* Threads;
      const repositories = yield* Repositories;
      const paths = yield* Paths;
      const agents = yield* ThreadAgents;
      const setups = yield* Setups;
      const worktrees = yield* Worktrees;
      const copies = yield* Copies;
      const scripts = yield* ProjectScripts;

      const present = (id: MembershipId) =>
        Effect.gen(function* () {
          const { thread, membership } = yield* threads.membership(id);
          const repository = (yield* repositories.all).find(
            (each) => each.id === membership.repositoryId,
          );
          return presentOf(paths, thread, membership, repository)[0];
        });

      const listedAs = (id: MembershipId) =>
        present(id).pipe(
          Effect.catchTag("MEMBERSHIP_NOT_FOUND", () =>
            Effect.gen(function* () {
              const copy = (yield* copies.all).find((each) => each.id === id);
              if (copy === undefined) return undefined;
              const thread = yield* threads
                .find(copy.threadId)
                .pipe(Effect.catchTag("THREAD_NOT_FOUND", () => Effect.succeed(undefined)));
              if (thread === undefined) return undefined;
              const repository = (yield* repositories.all).find(
                (each) => each.id === copy.repositoryId,
              );
              const worktree =
                repository === undefined ? undefined : copyWorktreeOf(paths, copy, repository);
              return worktree === undefined
                ? undefined
                : { thread, membership: copy, worktree, copy };
            }),
          ),
        );

      const rows = Effect.gen(function* () {
        const [copyRows, all, known] = yield* Effect.all([
          copies.all,
          threads.all,
          repositories.all,
        ]);
        const repoById = new Map(known.map((each) => [each.id, each]));
        const threadById = new Map(all.map((each) => [each.id, each]));
        const copyPresents = copyRows.flatMap((copy): Present[] => {
          const thread = threadById.get(copy.threadId);
          const repository = repoById.get(copy.repositoryId);
          const worktree =
            repository === undefined ? undefined : copyWorktreeOf(paths, copy, repository);
          return thread === undefined || worktree === undefined
            ? []
            : [{ thread, membership: copy, worktree, copy }];
        });
        return [
          ...all.flatMap((thread) =>
            thread.repositories.flatMap((membership) =>
              presentOf(paths, thread, membership, repoById.get(membership.repositoryId)),
            ),
          ),
          ...copyPresents,
        ];
      });

      const inventory = Effect.flatMap(rows, (all) =>
        Effect.filter(all, ({ worktree }) => exists(worktree.path), { concurrency: 8 }),
      );

      const held = ({ worktree, copy }: Present) =>
        Effect.gen(function* () {
          if (copy !== undefined && !(yield* copies.holds(worktree)))
            return yield* new FolderTaken({ path: worktree.path });
          return worktree;
        });
      const factsOf = (item: Present) => Effect.flatMap(held(item), worktrees.facts);
      const shownOf = (item: Present) =>
        deletable(item) ? factsOf(item) : Effect.flatMap(held(item), worktrees.counts);

      const removeListed = (found: Present, revision: string, guard: Guard) =>
        threads.lane(found.thread.id)(
          Effect.gen(function* () {
            const id = found.membership.id;
            const current = yield* threads.find(found.thread.id);
            const now = yield* listedAs(id);
            if (
              now === undefined ||
              !deletable(now) ||
              // A message since took a copy back from its settle.
              (settlingOf(found) !== undefined && settlingOf(now) === undefined) ||
              current.agentKey !== found.thread.agentKey
            )
              return yield* new ThreadChanged();
            yield* atRest(current).pipe(Effect.provideService(ThreadAgents, agents));
            if (now.copy !== undefined && !(yield* copies.holds(found.worktree)))
              return yield* new FolderTaken({ path: found.worktree.path });
            const remove = guard(
              worktrees.deleteNow(
                found.worktree,
                revision,
                now.copy === undefined ? threads.worktreeRemoved(id) : copies.removed(id),
                guard(Effect.void),
                guard(scripts.stop(id)),
              ),
            );
            return yield* now.copy === undefined
              ? setups.alone(id, remove)
              : copies.alone([now.copy], remove);
          }),
        );

      return Listed.of({ rows, inventory, present, listedAs, factsOf, shownOf, removeListed });
    }),
  );
}

/** Why `removeListed` refused or failed. */
export type RemoveFailure =
  | ThreadChanged
  | ThreadNotFound
  | FolderTaken
  | AgentWorking
  | StoreFailed
  | RemovalFailure
  | FactsChanged
  | TeardownFailed
  | PermissionOff;
