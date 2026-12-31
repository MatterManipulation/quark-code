// A thread's history: a checkpoint at the end of every turn, and a snapshot
// at the start of one when the worktrees differ from the last point (the
// person's own edits, caught without watching files). Each point is a
// private commit of every worktree's tree, kept by a ref in its clone that
// is never pushed; the refs are the history, with nothing stored beside them.
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { GitFailure } from "../git/failures.ts";
import { Git } from "../git/git.ts";
import { inLane, makeLanes } from "../lanes.ts";
import { GitInputInvalid, type Worktree } from "../thread.ts";
import { type Captured, capture } from "./capture.ts";
import type { OperationUnfinished, WorktreeMoved } from "./failures.ts";

/** Worktrees captured at once for points, across every thread: each is a
 * walk of a worktree's files, and several threads' turns end together. */
export const CAPTURES_AT_ONCE = 4;

/** A thread's id as its refs carry it. */
export const ThreadId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/));

/** Why a point was taken. */
export const PointKind = Schema.Union([
  /** A turn of `agent` (its key: a fork's turns are another life's) ended:
   * Matter's `turn` id, which a fork starts from, when it could be read. */
  Schema.Struct({
    kind: Schema.Literal("turn"),
    agent: Schema.String.check(Schema.isMaxLength(200)),
    turn: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))),
  }),
  /** A turn started on worktrees someone else changed since the last point. */
  Schema.Struct({
    kind: Schema.Literal("edits"),
    afterRestore: Schema.optionalKey(Schema.Boolean),
  }),
  /** A restore was about to write: what it changes, as it was. */
  Schema.Struct({ kind: Schema.Literal("before restore"), target: Schema.optionalKey(Schema.Int) }),
]);
export type PointKind = typeof PointKind.Type;

/** What a point's commits say of it: why it was taken, and every repository
 * it holds, so a point some repository never got is known as incomplete. */
const Subject = Schema.Struct({
  point: PointKind,
  repositories: Schema.Array(Schema.String).check(Schema.isMinLength(1)),
});
const decodeSubject = Schema.decodeUnknownExit(Schema.fromJsonString(Subject), {
  onExcessProperty: "error",
});

/** One repository at a point, by its id: titles can repeat. */
export interface PointPart {
  readonly repository: string;
  readonly commit: string;
  readonly tree: string;
}

/** A point of the thread's history: every repository it had then. */
export interface Point {
  /** Its place in the thread's history, from 1. */
  readonly n: number;
  /** When it was taken, in ms (Git keeps seconds). */
  readonly at: number;
  readonly kind: PointKind;
  readonly parts: readonly PointPart[];
}

const SUBJECT = "code checkpoint ";

/** A point's commit subject: what it is and which repositories it spans. */
const subjectOf = (kind: PointKind, worktrees: readonly Worktree[]) =>
  `${SUBJECT}${JSON.stringify({ point: kind, repositories: worktrees.map((each) => each.repositoryId) })}`;
export const refPrefix = (thread: string) => `refs/code/checkpoints/${thread}/`;

/** Points carry Code's name, not the person's: they are never pushed. */
const identity = (seconds: number) => ({
  GIT_AUTHOR_NAME: "Code",
  GIT_AUTHOR_EMAIL: "code@matter.invalid",
  GIT_COMMITTER_NAME: "Code",
  GIT_COMMITTER_EMAIL: "code@matter.invalid",
  GIT_AUTHOR_DATE: `@${seconds} +0000`,
  GIT_COMMITTER_DATE: `@${seconds} +0000`,
});

/**
 * `for-each-ref` over a thread's refs, one listing per repository the thread
 * has, read into points: those each of their repositories still in the
 * thread got, oldest first, and the last number taken, a point left
 * incomplete (a ref update that failed midway) included, so it is never
 * taken again. Refs Code didn't write are skipped.
 */
export function pointsOf(listings: ReadonlyArray<{ repository: string; out: string }>) {
  // A repository that left the thread isn't listed: its absence leaves points whole.
  const present = new Set(listings.map((listing) => listing.repository));
  const byN = new Map<
    number,
    { at: number; kind: PointKind; repositories: readonly string[]; parts: PointPart[] }
  >();
  for (const { repository, out } of listings)
    for (const line of out.split("\n")) {
      const [ref = "", commit = "", tree = "", date = "", subject = ""] = line.split("\0");
      const n = Number(ref.slice(ref.lastIndexOf("/") + 1));
      if (!Number.isInteger(n) || n < 1 || !subject.startsWith(SUBJECT)) continue;
      const said = decodeSubject(subject.slice(SUBJECT.length));
      if (said._tag === "Failure") continue;
      const point = byN.get(n) ?? {
        at: Number(date) * 1000,
        kind: said.value.point,
        repositories: said.value.repositories,
        parts: [],
      };
      point.parts.push({ repository, commit, tree });
      byN.set(n, point);
    }
  const sorted = [...byN.entries()].sort(([a], [b]) => a - b);
  return {
    points: sorted
      .filter(([, point]) =>
        point.repositories.every(
          (name) => !present.has(name) || point.parts.some((part) => part.repository === name),
        ),
      )
      .map(([n, { at, kind, parts }]): Point => ({ n, at, kind, parts })),
    last: sorted.at(-1)?.[0] ?? 0,
  };
}

const validThread = (thread: string) =>
  Schema.decodeUnknownEffect(ThreadId)(thread).pipe(Effect.mapError(() => new GitInputInvalid()));
export type CheckpointFailure = GitFailure | GitInputInvalid | WorktreeMoved | OperationUnfinished;

export class Checkpoints extends Context.Service<
  Checkpoints,
  {
    /** The thread's points, oldest first, read from each clone's refs. */
    readonly timeline: (
      thread: string,
      clones: readonly Pick<Worktree, "clone" | "repositoryId">[],
    ) => Effect.Effect<readonly Point[], GitFailure | GitInputInvalid>;
    /** Takes a point of every worktree the thread has, `kind` saying why:
     * every point holds every repository the thread had then. */
    readonly take: (
      thread: string,
      worktrees: readonly Worktree[],
      kind: PointKind,
    ) => Effect.Effect<Point, CheckpointFailure>;
    /** Before a turn: a point of the person's edits, when the worktrees
     * differ from the last point (or, for a repository no point holds yet,
     * from where its branch started); none when they don't. */
    readonly turnStarts: (
      thread: string,
      worktrees: readonly Worktree[],
    ) => Effect.Effect<Point | null, CheckpointFailure>;
    /** Holds this thread's checkpoint lane through file writes. Only the
     * supplied take is used inside; the public take already acquires this lane. */
    readonly changing: <A, E, R>(
      thread: string,
      work: (
        take: (
          worktrees: readonly Worktree[],
          kind: PointKind,
        ) => Effect.Effect<Point, CheckpointFailure>,
      ) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | GitInputInvalid, R>;
    /** Drops the thread's history: its refs in each clone, which are all
     * of it; Git collects what only they kept. */
    readonly forget: (
      thread: string,
      clones: readonly Pick<Worktree, "clone" | "repositoryId">[],
    ) => Effect.Effect<void, GitFailure | GitInputInvalid>;
  }
>()("@matter/code/Checkpoints") {
  static readonly layer = Layer.effect(
    Checkpoints,
    Effect.gen(function* () {
      const git = yield* Git;
      const context = yield* Effect.context<Git>();
      /** One point at a time per thread: each takes the next number. */
      const lanes = yield* makeLanes<string>();
      const lane = (thread: string) => inLane(lanes, thread);
      const captures = yield* Semaphore.make(CAPTURES_AT_ONCE);

      const listed = Effect.fn("Checkpoints.listed")(function* (
        thread: string,
        worktrees: readonly Pick<Worktree, "clone" | "repositoryId">[],
      ) {
        yield* validThread(thread);
        const listings = yield* git.inLook(
          Effect.forEach(
            worktrees,
            (worktree) =>
              git
                .read(
                  [
                    "for-each-ref",
                    "--format=%(refname)%00%(objectname)%00%(tree)%00%(committerdate:unix)%00%(contents:subject)",
                    refPrefix(thread),
                  ],
                  { cwd: worktree.clone, repository: worktree.repositoryId },
                )
                .pipe(Effect.map((out) => ({ repository: worktree.repositoryId, out }))),
            { concurrency: 4 },
          ),
        );
        return pointsOf(listings);
      });

      const timeline = (
        thread: string,
        worktrees: readonly Pick<Worktree, "clone" | "repositoryId">[],
      ) => listed(thread, worktrees).pipe(Effect.map(({ points }) => points));

      /** Every worktree captured; `capped`, within `CAPTURES_AT_ONCE`. */
      const captureAll = (worktrees: readonly Worktree[], capped: boolean) =>
        Effect.forEach(
          worktrees,
          (worktree) => {
            const now = capture(worktree.path, worktree.repositoryId);
            return capped ? Semaphore.withPermit(captures, now) : now;
          },
          { concurrency: CAPTURES_AT_ONCE },
        );

      const write = (
        thread: string,
        n: number,
        kind: PointKind,
        worktrees: readonly Worktree[],
        captured: readonly Captured[],
      ) =>
        Effect.gen(function* () {
          const seconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
          const parts = yield* Effect.forEach(
            worktrees,
            (worktree, index) =>
              git.inLook(
                Effect.gen(function* () {
                  const { head, tree } = captured[index] as (typeof captured)[number];
                  // HEAD is the parent, so a point says where the branch was.
                  const commit = (yield* git.read(
                    [
                      "commit-tree",
                      tree,
                      ...(head ? ["-p", head] : []),
                      "-m",
                      subjectOf(kind, worktrees),
                    ],
                    {
                      cwd: worktree.path,
                      repository: worktree.repositoryId,
                      kind: "write",
                      env: identity(seconds),
                    },
                  )).trim();
                  // Made only where nothing is, and never through a ref an agent made symbolic.
                  yield* git.run(
                    ["update-ref", "--no-deref", `${refPrefix(thread)}${n}`, commit, ""],
                    {
                      cwd: worktree.clone,
                      repository: worktree.repositoryId,
                      kind: "write",
                    },
                  );
                  return { repository: worktree.repositoryId, commit, tree };
                }),
              ),
            { concurrency: 4 },
          );
          return { n, at: seconds * 1000, kind, parts } satisfies Point;
        });

      const takeInLane = (thread: string, worktrees: readonly Worktree[], kind: PointKind) =>
        Effect.gen(function* () {
          const { last } = yield* listed(thread, worktrees);
          const captured = yield* captureAll(worktrees, true);
          return yield* write(thread, last + 1, kind, worktrees, captured);
        }).pipe(Effect.provide(context));
      const take = (thread: string, worktrees: readonly Worktree[], kind: PointKind) =>
        lane(thread)(takeInLane(thread, worktrees, kind));

      /** A repository's tree at the thread's last point, or where its branch
       * started when no point holds it yet. */
      const lastTree = (points: readonly Point[], worktree: Worktree) => {
        const tree = points
          .findLast((point) =>
            point.parts.some((part) => part.repository === worktree.repositoryId),
          )
          ?.parts.find((part) => part.repository === worktree.repositoryId)?.tree;
        return tree !== undefined
          ? Effect.succeed(tree)
          : git
              .read(["rev-parse", "--verify", "--end-of-options", `${worktree.base}^{tree}`], {
                cwd: worktree.path,
                repository: worktree.repositoryId,
              })
              .pipe(Effect.map((out) => out.trim()));
      };

      const turnStarts = Effect.fn("Checkpoints.turnStarts")(function* (
        thread: string,
        worktrees: readonly Worktree[],
      ) {
        return yield* lane(thread)(
          Effect.gen(function* () {
            const { points, last } = yield* listed(thread, worktrees);
            // Never behind other threads' points: Matter already says the
            // agent runs, so what it writes while this waits would count as
            // the person's, out of its turn.
            const now = yield* captureAll(worktrees, false);
            const changed = yield* git.inLook(
              Effect.forEach(
                worktrees,
                (worktree, index) =>
                  Effect.map(lastTree(points, worktree), (tree) => tree !== now[index]?.tree),
                { concurrency: 4 },
              ),
            );
            if (!changed.includes(true)) return null;
            return yield* write(
              thread,
              last + 1,
              {
                kind: "edits",
                ...(points.at(-1)?.kind.kind === "before restore" ? { afterRestore: true } : {}),
              },
              worktrees,
              now,
            );
          }),
        );
      }, Effect.provide(context));

      const forget = Effect.fn("Checkpoints.forget")(function* (
        thread: string,
        clones: readonly Pick<Worktree, "clone" | "repositoryId">[],
      ) {
        yield* validThread(thread);
        yield* lane(thread)(
          Effect.forEach(
            clones,
            (worktree) =>
              git.inLook(
                Effect.gen(function* () {
                  const call = { cwd: worktree.clone, repository: worktree.repositoryId };
                  const listed = yield* git.read(
                    ["for-each-ref", "--format=%(refname)", refPrefix(thread)],
                    call,
                  );
                  const refs = listed.split("\n").filter(Boolean);
                  if (refs.length === 0) return;
                  // A ref an agent made symbolic goes itself, never what it points at.
                  const drop = (args: readonly string[], input?: string) =>
                    git.run(["update-ref", "--no-deref", ...args], {
                      ...call,
                      kind: "write",
                      ...(input === undefined ? {} : { input }),
                    });
                  yield* drop(["--stdin"], refs.map((ref) => `delete ${ref}\n`).join("")).pipe(
                    // All or none: where another Git holds one, those before it still go.
                    Effect.catch(() =>
                      Effect.forEach(refs, (ref) => drop(["-d", ref]), { discard: true }),
                    ),
                  );
                }),
              ),
            { concurrency: 4, discard: true },
          ),
        );
      });

      return Checkpoints.of({
        timeline,
        take,
        turnStarts,
        forget,
        changing: (thread, work) =>
          Effect.andThen(
            validThread(thread),
            lane(thread)(work((worktrees, kind) => takeInLane(thread, worktrees, kind))),
          ),
      });
    }),
  );
}
