// A restore as the person asks for it from the review panel: planned, shown
// on Matter's card file by file, then written exactly as shown or refused.
// The card is asked inside the call, so the person's yes and the restore are
// one request, bound to the plan's revision.
import { Call, type Confirmation } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import type { Guard } from "../allowed.ts";
import { FileChanged, NothingToRestore } from "../domain/checkpoints/failures.ts";
import { type RestoreReview, Restores } from "../domain/checkpoints/restore.ts";
import type { RestoreTarget } from "../domain/checkpoints/targets.ts";
import { Diffs } from "../domain/diffs/diffs.ts";
import type { Hunk } from "../domain/diffs/shapes.ts";
import type { Worktree } from "../domain/thread.ts";
import type { Thread } from "../stored/threads.ts";
import { Acts, type Reviewed } from "../threads/acts.ts";
import { ThreadAgents } from "../threads/agents.ts";
import { Points } from "./points.ts";
import { AgentWorking } from "./service.ts";

/** Files a card's row names before it says how many more. */
const NAMED = 4;

const CHANGES = { changes: "changes", "comes back": "comes back", goes: "goes" } as const;

/** A point as a card names it: the turn it ended ("Turn 2"), with that
 * turn's prompt for a row of its own, else its checkpoint's number. */
export const pointWords = Effect.fn("pointWords")(function* (thread: Thread, point: number) {
  const turns = (yield* (yield* Points).turns(thread)).filter(
    (turn) => turn._tag === "taken" || turn.edge === "end",
  );
  const index = turns.findIndex((turn) => turn._tag === "taken" && turn.point === point);
  const turn = turns[index];
  if (turn?._tag !== "taken") return { name: `checkpoint ${point}`, rows: [] };
  const name = `Turn ${index + 1}`;
  return { name, rows: turn.prompt ? [{ label: name, value: turn.prompt }] : [] };
});

const titleOf = (target: RestoreTarget, point: string) => {
  switch (target.kind) {
    case "thread":
      return `Restore this thread’s files to ${point}?`;
    case "repository":
      return `Restore this repository’s files to ${point}?`;
    case "file":
      return `Undo the changes to ${target.path}?`;
    case "hunk":
      return `Undo this change to ${target.path}?`;
  }
};

/** Matter's card for a planned restore: each repository's files and what
 * happens to each, the repositories it leaves as they are, and that the
 * files as they are now are kept first. */
export function restoreCard(
  target: RestoreTarget,
  review: RestoreReview,
  /** How the card names the point a thread or repository goes back to. */
  point = "point" in target ? `checkpoint ${target.point}` : "",
  /** A hunk's lines as they are now and as the Undo leaves them. */
  taken?: { readonly path: string; readonly before: string; readonly after: string },
): Confirmation {
  const rows = review.repositories.map(({ repository, files }) => {
    const named = files.slice(0, NAMED).map(({ path, change }) => `${path} ${CHANGES[change]}`);
    const more = files.length - named.length;
    return {
      label: repository,
      value: more > 0 ? `${named.join(", ")}, and ${more} more` : named.join(", "),
    };
  });
  return {
    title: titleOf(target, point),
    summary: "Code keeps a checkpoint of the files as they are now first, so this can be undone.",
    rows: [
      ...rows,
      ...(review.untouched.length > 0
        ? [{ label: "Left as they are", value: review.untouched.join(", ") }]
        : []),
    ],
    ...(review.repositories.some(({ files }) => files.length > NAMED)
      ? {
          details: {
            label: "Every file",
            items: review.repositories.map(({ repository, files }) => ({
              title: repository,
              body: files.map(({ path, change }) => `${path}: ${CHANGES[change]}`).join("\n"),
              code: true,
            })),
          },
        }
      : {}),
    ...(taken === undefined ? {} : { diffs: [taken] }),
    // The answer in the words the title asks.
    confirmLabel: target.kind === "file" || target.kind === "hunk" ? "Undo" : "Restore",
    danger: true,
  };
}

/** A hunk's lines on one side, as a file's text holds them. */
const sideOf = (hunk: Hunk, side: "old" | "new") => {
  const kept = hunk.lines.filter(
    (line) => line.kind === "context" || line.kind === (side === "old" ? "del" : "add"),
  );
  return kept.map((line) => `${line.text}\n`).join("");
};

/** The hunk an Undo names, read as the person was shown it: by its id in
 * the diff read with their whitespace setting. None when the diff no
 * longer has it. */
const hunkShown = (worktree: Worktree, target: Extract<RestoreTarget, { kind: "hunk" }>) =>
  Effect.gen(function* () {
    const diff = yield* (yield* Diffs).file(
      worktree,
      target.comparison,
      // What `file` reads of the file: its path, where it was, and that it is text.
      {
        path: target.path,
        from: target.renamedFrom,
        status: "modified",
        kind: "text",
        additions: 0,
        deletions: 0,
        pair: "",
        test: false,
      },
      target.whitespace,
    );
    return diff.kind === "text" ? diff.hunks.find((each) => each.id === target.hunk) : undefined;
  });

/** Refuses while the thread's agent runs a turn. */
export const atRest = (thread: Thread) =>
  ThreadAgents.use((agents) =>
    Effect.flatMap(agents.state.get, (all) => {
      const agent = all[thread.agentKey];
      return agent?._tag === "open" && agent.running
        ? Effect.fail(new AgentWorking())
        : Effect.void;
    }),
  );

/** Plans the restore, asks the person on Matter's card, and restores what
 * the card showed, as one confirmed act (`Acts.confirmed`): refused while
 * the agent works (unless it is the thread's own agent asking, in its turn),
 * and if the thread or its files differ from what was shown by the time the
 * person answers. */
export const restoreAsked = Effect.fn("restoreAsked")(function* (
  thread: Thread,
  target: RestoreTarget,
  guard: Guard,
) {
  const points = yield* Points;
  const restores = yield* Restores;
  const acts = yield* Acts;
  const agents = yield* ThreadAgents;
  const { ownAgent } = yield* Call;
  /** The thread's own agent restores in its turn, as it edits files in it. */
  const resting = (shown: Thread) =>
    ownAgent === shown.agentKey
      ? Effect.void
      : atRest(shown).pipe(Effect.provideService(ThreadAgents, agents));
  const worktreesOf = (shown: Reviewed) =>
    shown.worktrees.flatMap(({ looked }) => (looked === null ? [] : [looked.worktree]));
  return yield* acts
    .confirmed(
      thread,
      "worktrees",
      (shown) =>
        Effect.gen(function* () {
          yield* resting(shown.thread);
          const review = yield* restores.review(thread.id, worktreesOf(shown), target);
          if (review.repositories.length === 0) return yield* new NothingToRestore();
          if (target.kind === "thread" || target.kind === "repository") {
            const point = yield* pointWords(shown.thread, target.point);
            const card = restoreCard(target, review, point.name);
            return { card: { ...card, rows: [...point.rows, ...(card.rows ?? [])] }, plan: review };
          }
          if (target.kind === "file") return { card: restoreCard(target, review), plan: review };
          // A hunk's card shows the very lines the Undo takes back.
          const worktree = worktreesOf(shown).find(
            (each) => each.repositoryId === target.comparison.repository,
          );
          const hunk = worktree === undefined ? undefined : yield* hunkShown(worktree, target);
          if (hunk === undefined) return yield* new FileChanged({ path: target.path });
          return {
            card: restoreCard(target, review, undefined, {
              path: target.path,
              before: sideOf(hunk, "new"),
              after: sideOf(hunk, "old"),
            }),
            plan: review,
          };
        }),
      // A turn may start while the card is open, or while the point of how
      // things were is taken: checked at the start and again before a write.
      // A turn of the asking agent's own changes the files it was shown, so
      // the revision refuses it there.
      (shown, review, still) =>
        Effect.andThen(
          resting(shown.thread),
          restores.restore(
            thread.id,
            worktreesOf(shown),
            target,
            review.revision,
            // The last look before the first file is written: an agent's grant.
            Effect.andThen(Effect.andThen(resting(shown.thread), still), guard(Effect.void)),
          ),
        ),
    )
    .pipe(Effect.ensuring(points.readAgain(thread.id)));
});
