// Viewed marks Code keeps where the host keeps none: Bitbucket's pull
// request properties are shared, not each reader's (T3's
// `pullRequestViewedFiles.ts`). Each mark is the viewer's, on one pull
// request, with the file's revision when ticked, in `pr_viewed`; a file
// pushed to since reads `dismissed`, T3's "Changed". This module owns the
// table.
import * as Effect from "effect/Effect";
import type { PrFilesViewed } from "../domain/prs/diff.ts";
import type { PrRef } from "../domain/prs/model.ts";
import { hostRepo } from "../git/acts.ts";
import { Repositories } from "../repositories/repositories.ts";
import type { StoreFailed } from "../stored/failures.ts";
import { Store } from "../stored/store.ts";

/** A press as it is kept: its revision, or none where nothing named one. */
export interface MarkPress {
  readonly path: string;
  readonly viewed: boolean;
  readonly revision: string | null;
}

/** A file's mark as kept. */
export interface Mark {
  readonly path: string;
  readonly revision: string | null;
}

/** The marks as one viewer reads them, against the revisions the head has now:
 * `revisions` none where the diff couldn't be read, when each reads viewed. */
export const viewedOf = (
  marks: readonly Mark[],
  revisions: ReadonlyMap<string, string | null> | null,
): PrFilesViewed => ({
  files: marks.map((mark) => {
    const now = revisions?.get(mark.path);
    return {
      path: mark.path,
      state:
        mark.revision === null || now === undefined || now === mark.revision
          ? ("viewed" as const)
          : ("dismissed" as const),
    };
  }),
  truncated: false,
});

export interface ViewedMarkStore {
  readonly read: (ref: PrRef, viewer: string) => Effect.Effect<readonly Mark[], StoreFailed>;
  /** `presses` in order, as one write: a tick keeps its revision, an untick drops the mark. */
  readonly press: (
    ref: PrRef,
    viewer: string,
    presses: readonly MarkPress[],
  ) => Effect.Effect<void, StoreFailed>;
}

export const viewedMarkStore = Effect.gen(function* () {
  const store = yield* Store;
  const repositories = yield* Repositories;
  const select = store.prepare<[string, number, string], Mark>(
    "SELECT path, revision FROM pr_viewed WHERE repository_id = ? AND number = ? AND viewer = ? ORDER BY path",
  );
  const tick = store.prepare<[string, number, string, string, string | null]>(
    "INSERT INTO pr_viewed (repository_id, number, viewer, path, revision) VALUES (?, ?, ?, ?, ?) ON CONFLICT (repository_id, number, viewer, path) DO UPDATE SET revision = excluded.revision",
  );
  const untick = store.prepare<[string, number, string, string]>(
    "DELETE FROM pr_viewed WHERE repository_id = ? AND number = ? AND viewer = ? AND path = ?",
  );
  /** The repository Code has that the pull request is of: a named pull
   * request is always of one. */
  const repositoryOf = (ref: PrRef) =>
    Effect.map(repositories.state.get, (all) => {
      const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();
      return (
        all.find((repository) => {
          const repo = hostRepo(repository);
          return (
            repo !== null &&
            repo.host === ref.repo.host &&
            same(repo.owner, ref.repo.owner) &&
            same(repo.name, ref.repo.name)
          );
        })?.id ?? null
      );
    });
  return {
    read: (ref, viewer) =>
      Effect.flatMap(repositoryOf(ref), (id) =>
        id === null
          ? Effect.succeed([])
          : store.read((db) => db.all(select, id, ref.number, viewer)),
      ),
    press: (ref, viewer, presses) =>
      Effect.flatMap(repositoryOf(ref), (id) =>
        id === null
          ? Effect.void
          : store.write((db) => {
              for (const press of presses)
                if (press.viewed) db.run(tick, id, ref.number, viewer, press.path, press.revision);
                else db.run(untick, id, ref.number, viewer, press.path);
            }),
      ),
  } satisfies ViewedMarkStore;
});
