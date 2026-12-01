// How Code signs in to GitHub and Bitbucket: at most one connection a host,
// each the one way the person chose. A token lives in Matter's secrets under
// its connection's id and never passes a window; the host is asked who the
// connection is when it is made and on Check again, and the answer or the
// failure is kept on it.
import type { MatterFailure } from "@matter/sdk";
import { type QuarkState, Secrets } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { TokenUnreadable } from "../domain/hosts/failures.ts";
import { Credentials } from "../domain/hosts/hosts.ts";
import type { Host } from "../domain/hosts/repo.ts";
import type { StoreFailed } from "../stored/failures.ts";
import type { ConnectionId } from "../stored/ids.ts";
import { Account, type Connection, hasToken, hostOf } from "../stored/repositories.ts";
import { checked, published, rowJson, Store } from "../stored/store.ts";
import { ConnectionNotFound, connectionsService } from "./service.ts";

interface Row {
  id: ConnectionId;
  host: Host;
  credential: "gh" | "token";
  email: string | null;
  account: string;
}

const account = rowJson(Account);

const connectionOf = (row: Row): Connection => ({
  id: row.id,
  authentication:
    row.host === "github.com"
      ? { _tag: "github", credential: row.credential }
      : { _tag: "bitbucket", email: checked(row.email) },
  account: account.decode(row.account),
});

export const tokenKey = (connection: ConnectionId) => `token:${connection}` as const;

export class Connections extends Context.Service<
  Connections,
  {
    readonly state: QuarkState<typeof connectionsService.connections>;
    readonly find: (
      id: ConnectionId,
    ) => Effect.Effect<Connection, ConnectionNotFound | StoreFailed>;
    readonly of: (host: Host) => Effect.Effect<Option.Option<Connection>, StoreFailed>;
    /** Puts `connection` in its host's place: the one before it, if any, is answered. */
    readonly connect: (
      connection: Connection,
    ) => Effect.Effect<Option.Option<Connection>, StoreFailed>;
    readonly setAccount: (id: ConnectionId, account: Account) => Effect.Effect<void, StoreFailed>;
    readonly disconnect: (id: ConnectionId) => Effect.Effect<void, StoreFailed>;
  }
>()("@matter/code/Connections") {
  static readonly layer = Layer.effect(
    Connections,
    Effect.gen(function* () {
      const store = yield* Store;
      const every = store.prepare<[], Row>("SELECT * FROM connections ORDER BY host");
      const one = store.prepare<[ConnectionId], Row>("SELECT * FROM connections WHERE id = ?");
      const onHost = store.prepare<[Host], Row>("SELECT * FROM connections WHERE host = ?");
      const drop = store.prepare<[ConnectionId]>("DELETE FROM connections WHERE id = ?");
      const insert = store.prepare<[ConnectionId, Host, Row["credential"], string | null, string]>(
        "INSERT INTO connections (id, host, credential, email, account) VALUES (?, ?, ?, ?, ?)",
      );
      const setAccount = store.prepare<[string, ConnectionId]>(
        "UPDATE connections SET account = ? WHERE id = ?",
      );

      const { state, change } = yield* published(connectionsService.connections, (db) =>
        db.all(every).map(connectionOf),
      );
      const found = (row: Row | undefined) =>
        row === undefined ? Option.none() : Option.some(connectionOf(row));

      return Connections.of({
        state,
        // Decoded inside the read: a row that doesn't decode is the store's failure.
        find: (id) =>
          store
            .read((db) => found(db.get(one, id)))
            .pipe(
              Effect.flatMap(
                Option.match({
                  onNone: () => Effect.fail(new ConnectionNotFound()),
                  onSome: (connection) => Effect.succeed(connection),
                }),
              ),
            ),
        of: (host) => store.read((db) => found(db.get(onHost, host))),
        connect: (connection) =>
          change((db) => {
            const host = hostOf(connection);
            const before = found(db.get(onHost, host));
            if (Option.isSome(before)) db.run(drop, before.value.id);
            const { authentication } = connection;
            db.run(
              insert,
              connection.id,
              host,
              authentication._tag === "github" ? authentication.credential : "token",
              authentication._tag === "bitbucket" ? authentication.email : null,
              account.encode(connection.account),
            );
            return before;
          }),
        setAccount: (id, value) =>
          change((db) => void db.run(setAccount, account.encode(value), id)),
        disconnect: (id) => change((db) => void db.run(drop, id)),
      });
    }),
  );

  /** Each host's sign-in as its connection has it now, for the hosts' door. */
  static readonly credentials = Layer.effect(
    Credentials,
    Effect.gen(function* () {
      const connections = yield* Connections;
      const secrets = yield* Secrets;
      const unreadable = (host: Host) => (cause: StoreFailed | MatterFailure) =>
        new TokenUnreadable({ host, cause });
      return Credentials.of({
        of: Effect.fn("Credentials.of")(function* (host) {
          const connection = yield* connections.of(host).pipe(Effect.mapError(unreadable(host)));
          if (Option.isNone(connection)) return Option.none();
          const { id, authentication } = connection.value;
          if (!hasToken(connection.value)) return Option.some({ kind: "gh" as const });
          const token = yield* secrets.get(tokenKey(id)).pipe(Effect.mapError(unreadable(host)));
          return Option.map(token, (value) =>
            authentication._tag === "bitbucket"
              ? { kind: "basic" as const, email: authentication.email, token: value }
              : { kind: "token" as const, token: value },
          );
        }),
      });
    }),
  );
}
