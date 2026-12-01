// Repositories and the hosts' connections, as Code keeps them. No Node here:
// the window reads these too.
import * as Schema from "effect/Schema";
import { ConnectionId, RepositoryId } from "./ids.ts";

/** Why something failed, as it is kept beside what failed: the failure's
 * code and its own words. */
export const Failure = Schema.Struct({
  code: Schema.String,
  reason: Schema.String,
  /** Its next step, as the failure said it when it happened. */
  guidance: Schema.optionalKey(Schema.String),
  /** What the sign-in lacks, where the host refused it for that: the
   * connection fixes it, never a retry. */
  needs: Schema.optionalKey(Schema.String),
  at: Schema.Finite,
});
export type Failure = typeof Failure.Type;

/** Where a repository's commits come from: a remote, by the address exactly
 * as the person gave it; or nowhere, for one made here (New repository).
 * Whether a remote's clone has been made yet is the disk's to say (its
 * folder is there only once it is whole) and its sync record's. */
export const Source = Schema.Union([
  Schema.TaggedStruct("remote", { url: Schema.String }),
  Schema.TaggedStruct("created", {}),
]);
export type Source = typeof Source.Type;

/** Whether the repository's commands may run: not yet; yes, for one with no
 * commands file; or yes for exactly the commands text with this hash, so a
 * changed file is asked about again. */
export const Trust = Schema.Union([
  Schema.TaggedStruct("untrusted", {}),
  Schema.TaggedStruct("repository", {}),
  Schema.TaggedStruct("commands", { hash: Schema.String }),
]);
export type Trust = typeof Trust.Type;

/** One of Code's own clones. How its last fetch went is its sync record's
 * (`sync.json`), never a second copy here. */
export const Repository = Schema.Struct({
  id: RepositoryId,
  title: Schema.String,
  source: Source,
  trust: Trust,
  /** The settings of its clone's own that the person trusted: the digest
   * of each one they were shown, name and value. A setting added or changed
   * since isn't among them, and is asked about. */
  trustedSettings: Schema.Array(Schema.String),
});
export type Repository = typeof Repository.Type;

export const Account = Schema.Union([
  Schema.TaggedStruct("unverified", {}),
  Schema.TaggedStruct("verified", { id: Schema.String, title: Schema.String }),
  Schema.TaggedStruct("failed", { failure: Failure }),
]);
export type Account = typeof Account.Type;

/** How Code signs in to a host, as the person chose: never a second
 * credential tried behind the first. At most one connection per host. */
export const Authentication = Schema.Union([
  Schema.TaggedStruct("github", { credential: Schema.Literals(["gh", "token"]) }),
  Schema.TaggedStruct("bitbucket", {
    /** The Atlassian account's email, which its API token signs in with. */
    email: Schema.String,
  }),
]);
export type Authentication = typeof Authentication.Type;

export const Connection = Schema.Struct({
  id: ConnectionId,
  authentication: Authentication,
  account: Account,
});
export type Connection = typeof Connection.Type;

export const hostOf = (connection: Connection) =>
  connection.authentication._tag === "github" ? "github.com" : "bitbucket.org";

/** Whether its secret is a token in Matter's secrets (`gh` keeps its own). */
export const hasToken = (connection: Connection) =>
  connection.authentication._tag === "bitbucket" ||
  connection.authentication.credential === "token";

export const REPOSITORIES_SQL = `
CREATE TABLE repositories (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  -- NULL for a repository made here, which has no remote.
  source TEXT,
  trust TEXT NOT NULL CHECK (trust IN ('untrusted', 'repository', 'commands')),
  commands_hash TEXT,
  -- The digests of the clone's own Git settings the person trusted, as a JSON array.
  trusted_settings TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(trusted_settings)),
  CHECK ((trust = 'commands') = (commands_hash IS NOT NULL))
) STRICT;
CREATE TABLE connections (
  id TEXT PRIMARY KEY,
  host TEXT NOT NULL UNIQUE CHECK (host IN ('github.com', 'bitbucket.org')),
  credential TEXT NOT NULL CHECK (credential IN ('gh', 'token')),
  -- Bitbucket's Atlassian account, exactly when the host is Bitbucket.
  email TEXT,
  -- An Account, as JSON.
  account TEXT NOT NULL CHECK (json_valid(account)),
  CHECK (host = 'github.com' OR credential = 'token'),
  CHECK ((host = 'bitbucket.org') = (email IS NOT NULL))
) STRICT;
`;
