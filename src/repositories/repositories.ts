// Code's repositories: the rows, and the copy of them every window reads,
// changed together (`published`). Nothing else writes the table.
import type { QuarkState } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { StoreFailed } from "../stored/failures.ts";
import type { RepositoryId } from "../stored/ids.ts";
import type { Repository, Trust } from "../stored/repositories.ts";
import { checked, isForeignKey, published, type Reading, rowJson, Store } from "../stored/store.ts";
import { RepositoryNotFound, repositoriesService } from "./service.ts";

interface Row {
  id: RepositoryId;
  title: string;
  source: string | null;
  trust: Trust["_tag"];
  commands_hash: string | null;
  trusted_settings: string;
}

const digests = rowJson(Schema.Array(Schema.String));

const repositoryOf = (row: Row): Repository => ({
  id: row.id,
  title: row.title,
  source: row.source === null ? { _tag: "created" } : { _tag: "remote", url: row.source },
  trust:
    row.trust === "commands"
      ? { _tag: "commands", hash: checked(row.commands_hash) }
      : { _tag: row.trust },
  trustedSettings: digests.decode(row.trusted_settings),
});

export class Repositories extends Context.Service<
  Repositories,
  {
    /** Every repository, as the windows read them. */
    readonly state: QuarkState<typeof repositoriesService.repositories>;
    readonly all: Effect.Effect<readonly Repository[], StoreFailed>;
    readonly find: (
      id: RepositoryId,
    ) => Effect.Effect<Repository, RepositoryNotFound | StoreFailed>;
    /** Adds it after every repository there is: the list is in the order added. */
    readonly add: (repository: Repository) => Effect.Effect<void, StoreFailed>;
    readonly setTrust: (id: RepositoryId, trust: Trust) => Effect.Effect<void, StoreFailed>;
    /** The person trusted these settings of its clone's own, each by its
     * digest, in place of the ones they trusted before. */
    readonly trustSettings: (
      id: RepositoryId,
      trusted: readonly string[],
    ) => Effect.Effect<void, StoreFailed>;
    /** Takes it out of Code's records, unless a thread works in it, which
     * the table itself refuses. */
    readonly remove: (id: RepositoryId) => Effect.Effect<"removed" | "inUse", StoreFailed>;
  }
>()("@matter/code/Repositories") {
  static readonly layer = Layer.effect(
    Repositories,
    Effect.gen(function* () {
      const store = yield* Store;
      const every = store.prepare<[], Row>("SELECT * FROM repositories ORDER BY rowid");
      const one = store.prepare<[RepositoryId], Row>("SELECT * FROM repositories WHERE id = ?");
      const insert = store.prepare<[RepositoryId, string, string | null]>(
        "INSERT INTO repositories (id, title, source, trust) VALUES (?, ?, ?, 'untrusted')",
      );
      const trusted = store.prepare<[Trust["_tag"], string | null, RepositoryId]>(
        "UPDATE repositories SET trust = ?, commands_hash = ? WHERE id = ?",
      );
      const settings = store.prepare<[string, RepositoryId]>(
        "UPDATE repositories SET trusted_settings = ? WHERE id = ?",
      );
      const gone = store.prepare<[RepositoryId]>("DELETE FROM repositories WHERE id = ?");

      const rows = (db: Reading) => db.all(every).map(repositoryOf);
      const { state, change } = yield* published(repositoriesService.repositories, rows);

      return Repositories.of({
        state,
        all: store.read(rows),
        // Decoded inside the read: a row that doesn't decode is the store's failure.
        find: (id) =>
          store
            .read((db) => {
              const row = db.get(one, id);
              return row === undefined ? null : repositoryOf(row);
            })
            .pipe(
              Effect.flatMap((found) =>
                found === null ? Effect.fail(new RepositoryNotFound()) : Effect.succeed(found),
              ),
            ),
        add: ({ id, title, source }) =>
          change(
            (db) => void db.run(insert, id, title, source._tag === "remote" ? source.url : null),
          ),
        setTrust: (id, trust) =>
          change(
            (db) =>
              void db.run(trusted, trust._tag, trust._tag === "commands" ? trust.hash : null, id),
          ),
        trustSettings: (id, trusted) =>
          change((db) => void db.run(settings, digests.encode(trusted), id)),
        remove: (id) =>
          change((db) => {
            try {
              db.run(gone, id);
              return "removed";
            } catch (cause) {
              if (isForeignKey(cause)) return "inUse";
              throw cause;
            }
          }),
      });
    }),
  );
}
