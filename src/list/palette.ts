// Code's threads in Matter's search box (⌘K): each thread a target that opens
// it, found by its title, its repositories and its branches. One index for
// the run, published again whenever the threads or the repositories' titles
// change; Matter sends nothing when it is the same.
import type { PaletteEntry } from "@matter/sdk";
import { Palette } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { views } from "../../ui/views.ts";
import { logged } from "../jobs.ts";
import { Repositories } from "../repositories/repositories.ts";
import type { Repository } from "../stored/repositories.ts";
import type { Thread } from "../stored/threads.ts";
import { Threads } from "../threads/threads.ts";

/** The index: threads not settled first, in the list's order, then settled
 * ones, the last settled first. Matter fits each line and keeps as many as
 * it holds, in this order (`fitPalette`); one with a blank title it drops. */
export const paletteOf = (
  threads: readonly Thread[],
  repositories: readonly Repository[],
): PaletteEntry[] => {
  const settledAt = (thread: Thread) => (thread.place._tag === "settled" ? thread.place.at : 0);
  const ordered = [
    ...threads.filter((thread) => thread.place._tag !== "settled"),
    ...threads
      .filter((thread) => thread.place._tag === "settled")
      .toSorted((a, b) => settledAt(b) - settledAt(a)),
  ];
  const titleById = new Map(repositories.map((row) => [row.id, row.title]));
  return ordered.map((thread) => {
    const titles = thread.repositories.flatMap((each) => titleById.get(each.repositoryId) ?? []);
    const branches = thread.repositories.flatMap(({ worktree }) =>
      worktree._tag === "planned" ? [] : [worktree.branch],
    );
    const keywords = [...new Set(branches)];
    return {
      id: `thread:${thread.id}`,
      title: thread.title.trim() || "Thread",
      kind: thread.place._tag === "settled" ? "Settled thread" : "Thread",
      detail: titles.length === 0 ? "No repository" : titles.join(", "),
      ...(keywords.length === 0 ? {} : { keywords }),
      target: Palette.open(views.thread, { id: thread.id }),
    };
  });
};

/** Keeps Matter's index of Code's threads current, for the run. */
export const publishThreads = Effect.gen(function* () {
  const threads = yield* Threads;
  const repositories = yield* Repositories;
  const palette = yield* Palette;
  yield* Stream.zipLatest(threads.state.changes, repositories.state.changes).pipe(
    // One refused leaves the index as it was; the next change tries again.
    Stream.runForEach(([all, known]) =>
      palette.publish(paletteOf(all, known)).pipe(logged("Matter refused Code's threads' index")),
    ),
  );
});
