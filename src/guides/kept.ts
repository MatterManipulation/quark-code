// The kept review guides, one per pull request with the head it was written
// at: the one reader and writer of `pull_request_guides` (`stored/guides.ts`).
// No window reads the rows; a shown guide hears of a new one through `changes`.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { StoreFailed } from "../stored/failures.ts";
import type { RepositoryId } from "../stored/ids.ts";
import { rowJson } from "../stored/json.ts";
import { Store } from "../stored/store.ts";
import { Guide } from "./shapes.ts";

/** A pull request by Code's repository and its number. */
export interface GuideAt {
  readonly repositoryId: RepositoryId;
  readonly number: number;
}

const stored = rowJson(Guide);

export class KeptGuides extends Context.Service<
  KeptGuides,
  {
    /** The guide kept for the pull request, if any. */
    readonly get: (at: GuideAt) => Effect.Effect<Guide | null, StoreFailed>;
    /** The guide kept for the pull request now and as it changes. */
    readonly changes: (at: GuideAt) => Stream.Stream<Guide | null, StoreFailed>;
    /** Keeps `guide` for the pull request in place of the one it had. */
    readonly put: (at: GuideAt, guide: Guide) => Effect.Effect<void, StoreFailed>;
  }
>()("@matter/code/KeptGuides") {
  static readonly layer = Layer.effect(
    KeptGuides,
    Effect.gen(function* () {
      const store = yield* Store;
      const one = store.prepare<[RepositoryId, number], { readonly guide: string }>(
        "SELECT guide FROM pull_request_guides WHERE repository_id = ? AND number = ?",
      );
      const keep = store.prepare<[RepositoryId, number, string, string]>(
        `INSERT INTO pull_request_guides (repository_id, number, head, guide) VALUES (?, ?, ?, ?)
         ON CONFLICT (repository_id, number) DO UPDATE SET head = excluded.head, guide = excluded.guide`,
      );
      const guideKey = (at: GuideAt) => `${at.repositoryId}:${at.number}`;
      /** Per-PR write revision so a guide write wakes only subscribers for that PR. */
      const revisions = yield* SubscriptionRef.make<ReadonlyMap<string, number>>(new Map());
      const get = (at: GuideAt) =>
        store.read((db) => {
          const row = db.get(one, at.repositoryId, at.number);
          return row === undefined ? null : stored.decode(row.guide);
        });
      return KeptGuides.of({
        get,
        changes: (at) => {
          const key = guideKey(at);
          return SubscriptionRef.changes(revisions).pipe(
            Stream.map((all) => all.get(key) ?? 0),
            Stream.changes,
            Stream.mapEffect(() => get(at)),
          );
        },
        put: (at, guide) =>
          store
            .write((db) => {
              db.run(keep, at.repositoryId, at.number, guide.headSha, stored.encode(guide));
            })
            .pipe(
              Effect.andThen(
                SubscriptionRef.update(revisions, (all) => {
                  const key = guideKey(at);
                  const next = new Map(all);
                  next.set(key, (all.get(key) ?? 0) + 1);
                  return next;
                }),
              ),
            ),
      });
    }),
  );
}
