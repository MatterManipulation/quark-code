// What Code's backend offers of repositories (its own clones, kept current)
// and of the two hosts' connections. The window imports this file: no Node here.
import { CodedError, defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";
import {
  FolderMissing,
  GitAuth,
  GitDiskFull,
  GitFailed,
  GitHooksPathUnusable,
  GitHooksTooMany,
  GitHooksUnreadable,
  GitHostKey,
  GitIdentity,
  GitLocked,
  GitNetwork,
  GitNotStarted,
  GitOutputTooLarge,
  GitRefNotFound,
  GitRepoNotFound,
  GitSettingsUntrusted,
  GitTimeout,
  GitUnavailable,
} from "../domain/git/failures.ts";
import { hostFailures } from "../domain/hosts/failures.ts";
import { GhSignInBusy, GhSignInFailed } from "../domain/hosts/gh-cli.ts";
import { Host } from "../domain/hosts/repo.ts";
import { CloneFiles, RepositoryInUse, SyncRecords } from "../domain/sync/records.ts";
import { NoRemote } from "../domain/thread.ts";
import { StoreFailed } from "../stored/failures.ts";
import { ConnectionId, RepositoryId } from "../stored/ids.ts";
import { Connection, Failure, Repository } from "../stored/repositories.ts";
import { READ_LIMITS } from "../threads/read-limits.ts";

export class RepositoryNotFound extends CodedError<RepositoryNotFound>()("REPOSITORY_NOT_FOUND", {
  message: "That repository isn't in Code any more.",
  agentGuidance: "Use list_repositories to choose a repository that is still in Code.",
}) {}

const sourceGuidance =
  "Enter a Git address or the full path of a folder holding a repository; ~ names your home. Leave passwords and tokens out of Git addresses.";

export class SourceInvalid extends CodedError<SourceInvalid>()("SOURCE_INVALID", {
  fields: { reason: Schema.Literals(["unknown", "transport", "credentials"]) },
  message: ({ reason }) =>
    reason === "credentials"
      ? "That address carries a user name, password or token."
      : reason === "transport"
        ? "That address names a transport Code doesn't use."
        : "That isn’t a Git address or the full path of a folder holding a repository.",
  guidance: sourceGuidance,
  agentGuidance: sourceGuidance,
}) {}

export class SourceMissing extends CodedError<SourceMissing>()("SOURCE_MISSING", {
  fields: { path: Schema.String },
  message: ({ path }) => `The folder ${path} does not exist.`,
  guidance: "Check the path, or give the repository's address.",
}) {}

export class SourceNotRepository extends CodedError<SourceNotRepository>()(
  "SOURCE_NOT_A_REPOSITORY",
  {
    fields: { path: Schema.String },
    message: ({ path }) => `${path} isn't a Git repository.`,
    guidance: "Give the folder a Git repository is in, or the repository's address.",
  },
) {}

export class RepositoryExists extends CodedError<RepositoryExists>()("REPOSITORY_EXISTS", {
  fields: { title: Schema.String },
  message: ({ title }) => `That repository is already in Code, as ${title}.`,
}) {}

export class RepositoryBusy extends CodedError<RepositoryBusy>()("REPOSITORY_BUSY", {
  message: "Code is still working on that repository.",
  guidance: "Wait for it to finish, then try again.",
}) {}

export class RepositoryNotMade extends CodedError<RepositoryNotMade>()("REPOSITORY_NOT_MADE", {
  fields: { cause: Schema.Defect() },
  message: "Code couldn't make the repository's folder.",
}) {}

export class AlreadyCloned extends CodedError<AlreadyCloned>()("ALREADY_CLONED", {
  fields: { title: Schema.String },
  message: ({ title }) => `${title} is cloned already, so there is no clone to cancel.`,
  guidance: "Remove it on the Repositories page if you don't want it.",
  agentGuidance:
    "Use remove_repository to remove a completed clone after the person's confirmation.",
}) {}

export class CloneTooLarge extends CodedError<CloneTooLarge>()("CLONE_TOO_LARGE", {
  fields: { folder: Schema.String },
  message: ({ folder }) =>
    `This clone holds more files of its own than Code reads before removing or replacing it, in ${folder}.`,
  guidance:
    "Move what you want to keep out of that folder and delete what can be made again (a node_modules, a build's output), then try again.",
  agentGuidance: `Of the files only the clone has (changed, untracked or ignored), Remove and Clone again read at most ${READ_LIMITS} to show and check what goes; \`folder\` is the clone.`,
}) {}

export class RepositoryChanged extends CodedError<RepositoryChanged>()("REPOSITORY_CHANGED", {
  message: "This repository's clone changed after its review, so it was kept.",
  guidance: "Try the action again to see what it holds now.",
  agentGuidance:
    "Read list_repositories, then request remove_repository or clone_repository_again again for a fresh review.",
}) {}

export class RepositoryNotRemoved extends CodedError<RepositoryNotRemoved>()(
  "REPOSITORY_NOT_REMOVED",
  {
    fields: { left: Schema.String, cause: Schema.Defect() },
    message: ({ left }) =>
      `Code removed the repository, but couldn't delete all of its clone's folder: ${left}.`,
    guidance: "Close anything that has files open in it, then delete that folder.",
  },
) {}

export class ConnectionNotFound extends CodedError<ConnectionNotFound>()("CONNECTION_NOT_FOUND", {
  message: "That connection isn't in Code any more.",
  agentGuidance: "Use read_connections to choose the host's current connection.",
}) {}

export class ConnectionBusy extends CodedError<ConnectionBusy>()("CONNECTION_BUSY", {
  message: "Code is still checking that connection.",
  guidance: "Wait for the check to finish, then try again.",
  agentGuidance: "read_connections shows checking and the account or failure when it ends.",
}) {}

export class ConnectionChanged extends CodedError<ConnectionChanged>()("CONNECTION_CHANGED", {
  message: "The connection changed after its review, so it was kept.",
  guidance: "Try the action again to review the current connection.",
  agentGuidance:
    "Use read_connections, then request connect_host or disconnect_host again for the current connection.",
}) {}

export class CommandsInvalid extends CodedError<CommandsInvalid>()("COMMANDS_INVALID", {
  fields: { reason: Schema.String },
  message: ({ reason }) => `This repository's commands can't be read: ${reason}.`,
  guidance: "Fix the file on its default branch, then try again.",
}) {}

export const gitFailures = [
  GitUnavailable,
  GitNotStarted,
  GitAuth,
  GitHostKey,
  GitRepoNotFound,
  GitRefNotFound,
  GitNetwork,
  GitDiskFull,
  GitLocked,
  GitIdentity,
  GitTimeout,
  GitOutputTooLarge,
  GitFailed,
  FolderMissing,
  GitSettingsUntrusted,
  GitHooksTooMany,
  GitHooksPathUnusable,
  GitHooksUnreadable,
] as const;

/** A clone or fetch under way, for this run only: waiting for the lane's
 * turn, or as far as Git says it has got. */
export const RepositoryProgress = Schema.Struct({
  repositoryId: RepositoryId,
  stage: Schema.Union([
    Schema.TaggedStruct("waiting", {}),
    Schema.TaggedStruct("working", {}),
    Schema.TaggedStruct("cloning", {
      step: Schema.String,
      completed: Schema.Finite,
      total: Schema.Finite,
    }),
  ]),
});
export type RepositoryProgress = typeof RepositoryProgress.Type;

/** A list is reviewed once; another add during that review needs a new card. */
export class RepositoriesChanged extends CodedError<RepositoriesChanged>()("REPOSITORIES_CHANGED", {
  message: "The repositories changed while you were deciding, so this list wasn't added.",
  guidance: "Add the list again to review it as it is now.",
}) {}

/** An agent waited on a first clone that was cancelled: its repository goes with it. */
export class FirstCloneCancelled extends CodedError<FirstCloneCancelled>()(
  "FIRST_CLONE_CANCELLED",
  { message: "Its clone was cancelled, so it isn't in Code any more." },
) {}

export const RepositoryListed = Schema.Struct({
  id: RepositoryId,
  title: Schema.String,
  source: Schema.NullOr(Schema.String),
  folder: Schema.NullOr(Schema.String),
  fetchedAt: Schema.NullOr(Schema.Finite),
  defaultBranch: CloneFiles.fields.defaultBranch,
  commit: CloneFiles.fields.commit,
  files: Schema.NullOr(CloneFiles.fields.files),
  state: Schema.Union([
    Schema.TaggedStruct("cloned", {}),
    Schema.TaggedStruct("fetching", { progress: RepositoryProgress.fields.stage }),
    Schema.TaggedStruct("queued", {
      position: Schema.NullOr(Schema.Int).annotate({
        description:
          "Its place in line, the repositories being worked on first; null: waiting to resume after a restart.",
      }),
    }),
    Schema.TaggedStruct("cloning", { progress: RepositoryProgress.fields.stage }),
    Schema.TaggedStruct("failed", { code: Schema.String, reason: Schema.String }),
  ]),
});
export type RepositoryListed = typeof RepositoryListed.Type;

export const AddResult = Schema.Union([
  Schema.TaggedStruct("added", {
    id: RepositoryId,
    /** As its first clone left it, or as far as it got. */
    repository: Schema.optionalKey(RepositoryListed),
    /** In place of `repository` once the answer's rows are full: its state
     * alone, the first with how to read the rest. */
    state: Schema.optionalKey(Schema.String),
    nextStep: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("already", { id: RepositoryId }),
  Schema.TaggedStruct("refused", { code: Schema.String, reason: Schema.String }),
]);
export type AddResult = typeof AddResult.Type;

const id = {
  id: RepositoryId.annotate({ description: "From list_repositories." }),
};
const title = Schema.Trimmed.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(80)).annotate({
  description: "Local repository name, 1–80 characters.",
});

const creating = {
  input: { title },
  output: Repository,
  errors: [RepositoryNotMade, StoreFailed, ...gitFailures],
} as const;

const cloningAgain = {
  input: id,
  errors: [
    RepositoryNotFound,
    RepositoryBusy,
    NoRemote,
    RepositoryInUse,
    RepositoryChanged,
    CommandsInvalid,
    CloneTooLarge,
    StoreFailed,
    ...gitFailures,
  ],
} as const;

const removing = {
  input: id,
  errors: [
    RepositoryNotFound,
    RepositoryBusy,
    RepositoryInUse,
    RepositoryChanged,
    CommandsInvalid,
    CloneTooLarge,
    RepositoryNotRemoved,
    StoreFailed,
    ...gitFailures,
  ],
} as const;

const cancellingClone = {
  input: id,
  errors: [RepositoryNotFound, AlreadyCloned, RepositoryInUse, StoreFailed],
} as const;

export const repositoriesService = defineService("repositories", {
  /** Every repository, in the order added. */
  repositories: Schema.Array(Repository),
  /** Each repository's last fetch and failure, by its id: `sync.json`. */
  syncRecords: SyncRecords,
  /** What the one sync lane is doing and what waits for it; empty at rest. */
  progress: Schema.Array(RepositoryProgress),
  add: {
    timeout: "1 hour",
    input: {
      sources: Schema.Array(
        Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(2_000)),
      )
        .check(Schema.isMinLength(1), Schema.isMaxLength(200))
        .annotate({
          description: "Up to 200 Git addresses or folders (absolute or ~/…).",
        }),
    },
    output: Schema.Array(AddResult),
    errors: [RepositoriesChanged, StoreFailed],
    permission: "repositories",
    tool: {
      title: "Add repositories",
      description: "Adds Git sources after approval, and answers once the clones it starts end.",
      outside: true,
      asks: true,
    },
  },
  listRepositories: {
    input: {
      after: Schema.optionalKey(
        RepositoryId.annotate({
          description: "Previous page's next.",
        }),
      ),
    },
    output: Schema.Struct({
      repositories: Schema.Array(RepositoryListed),
      next: Schema.NullOr(RepositoryId),
    }),
    errors: [RepositoryNotFound, StoreFailed],
    tool: {
      title: "List Code's repositories",
      description:
        "Lists clones and their fetched state. Use start_thread to edit a clone's files.",
      read: true,
    },
  },
  /** Adds a repository by its address and starts its clone, which goes on
   * after this answers: its progress and its failure show on the repository. */
  clone: {
    input: { source: Schema.String.check(Schema.isMaxCodePoints(2_000)) },
    output: Repository,
    errors: [
      SourceInvalid,
      SourceMissing,
      SourceNotRepository,
      RepositoryExists,
      StoreFailed,
      ...gitFailures,
    ],
  },
  /** New repository: a fresh one in Code's clones, with no remote. */
  create: creating,
  createRepository: {
    ...creating,
    permission: "repositories",
    tool: {
      title: "Create a repository",
      describes: true,
      description: "Creates an empty local Git repository. Pass its id to start_thread.",
    },
  },
  /** Try again: fetches it now, or clones it when it never was. */
  retry: { input: id, errors: [RepositoryNotFound, RepositoryBusy, NoRemote, StoreFailed] },
  refresh: {
    input: id,
    timeout: "1 hour",
    output: Schema.Struct({
      /** False: nothing was fetched now (`recent`), or this fetch failed or
       * still goes on, as the row's state says. */
      fetched: Schema.Boolean,
      recent: Schema.optionalKey(
        Schema.Finite.annotate({
          description: "Nothing was fetched now: it was last tried then, epoch ms.",
        }),
      ),
      repository: RepositoryListed,
    }),
    errors: [RepositoryNotFound, FirstCloneCancelled, NoRemote, StoreFailed],
    tool: {
      title: "Refresh a repository",
      description:
        "Fetches and fast-forwards a clean clone, at most once a minute, and answers with where it stands.",
      read: true,
      outside: true,
    },
  },
  /** The start page, as the person writes: Send then finds them fetched. */
  fetchAhead: { input: { ids: Schema.Array(RepositoryId) }, errors: [StoreFailed] },
  /** Clone again: a fresh clone in the old one's place. */
  cloneAgain: cloningAgain,
  cloneRepositoryAgain: {
    ...cloningAgain,
    permission: "repositories",
    tool: {
      title: "Clone a repository again",
      description: "Replaces a clone after approval. Check list_repositories.",
      asks: true,
      destructive: true,
      outside: true,
    },
  },
  /** Removes a repository and deletes Code's clone of it, once the person
   * has confirmed it by name. */
  remove: removing,
  removeRepository: {
    ...removing,
    permission: "repositories",
    tool: {
      title: "Remove a repository",
      description:
        "Removes a clone after approval. Check list_repositories; threads holding it block removal.",
      asks: true,
      destructive: true,
    },
  },
  /** Stops a repository's first clone and takes back what it made: its row
   * and its sync record (the clone's scratch folder goes as the clone stops).
   * Refused once the clone is there. */
  cancelClone: cancellingClone,
  cancelRepositoryClone: {
    ...cancellingClone,
    permission: "repositories",
    tool: {
      title: "Cancel a clone",
      describes: true,
      description: "Stops and removes an unfinished clone. Check list_repositories.",
    },
  },
  /** Where Code's clone of it is, for the person to open: a worktree copies
   * the ignored files its `.worktreeinclude` names (a `.env`) from there. */
  folder: { input: id, output: Schema.String, errors: [RepositoryNotFound, StoreFailed] },
  /** Origin's branches as the clone last fetched them, the default first:
   * where a thread can start. None for one not cloned or made here. */
  branches: {
    input: id,
    output: Schema.Array(Schema.String),
    errors: [RepositoryNotFound, StoreFailed, ...gitFailures],
  },
  /** Asks the person for what the repository still waits on, each question
   * showing exactly what their yes then trusts: first the settings of its
   * clone's own, until which Git reads nothing there; then its commands as
   * its default branch has them, or, with no commands file, the repository
   * itself. */
  commandsTrust: {
    input: { id: RepositoryId },
    output: Schema.Struct({ trusted: Schema.Boolean, changed: Schema.Boolean }),
    errors: [RepositoryNotFound, StoreFailed, ...gitFailures],
  },
  trust: {
    input: id,
    errors: [RepositoryNotFound, CommandsInvalid, StoreFailed, ...gitFailures],
  },
});

/** The ways to connect a host: there is no fourth, so none can be asked for. */
export const ConnectionWay = Schema.Literals(["github-gh", "github-token", "bitbucket-token"]);
export type ConnectionWay = typeof ConnectionWay.Type;

export const connectionWayOf = (connection: Connection): ConnectionWay =>
  connection.authentication._tag === "bitbucket"
    ? "bitbucket-token"
    : `github-${connection.authentication.credential}`;

const connection = {
  id: ConnectionId.annotate({ description: "From read_connections." }),
};

const ConnectionHelp = Schema.Struct({
  way: ConnectionWay,
  title: Schema.String,
  summary: Schema.String,
  permissions: Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String })),
  source: Schema.Struct({ label: Schema.String, url: Schema.String }),
  steps: Schema.Array(Schema.String),
});

const connecting = {
  input: {
    way: ConnectionWay.annotate({
      description: "Host and sign-in method. Enter tokens on Matter's card.",
    }),
  },
  output: Schema.Union([
    Schema.Struct({
      ...connection,
      account: Schema.String.annotate({ description: "The account the host named." }),
    }),
    Schema.Struct({
      signingIn: Schema.String.annotate({
        description: "The GitHub CLI wasn't signed in: where the person finishes, and how it ends.",
      }),
    }),
  ]),
  errors: [
    ConnectionBusy,
    ConnectionChanged,
    StoreFailed,
    GhSignInFailed,
    GhSignInBusy,
    ...hostFailures,
  ],
  // The host is asked who the sign-in is before anything is kept. The
  // GitHub CLI's sign-in outlives the call, which answers once its code is
  // out: a person may take minutes on GitHub's page.
  timeout: "1 minute",
} as const;

const disconnecting = {
  input: connection,
  errors: [ConnectionNotFound, ConnectionBusy, ConnectionChanged, StoreFailed],
} as const;

/** The GitHub CLI's sign-in as Code runs it: none, its one-time code
 * waiting for the person on GitHub's page, its account being asked once gh
 * signed in, or why it didn't finish. The code is the window's alone: no
 * tool reads this state (`read_connections` says only that it runs). */
export const GhSignIn = Schema.Union([
  Schema.TaggedStruct("idle", {}),
  Schema.TaggedStruct("waiting", { code: Schema.String }),
  Schema.TaggedStruct("checking", {}),
  Schema.TaggedStruct("failed", { failure: Failure }),
]);
export type GhSignIn = typeof GhSignIn.Type;

/** How soon after a check an agent's check answers it instead of asking the host. */
export const CHECK_GAP_MS = 60_000;

export const connectionsService = defineService("connections", {
  connections: Schema.Array(Connection),
  /** Stored tokens owed deletion: marked before a token is stored or its
   * row goes, cleared once no row names it and its secret is gone.
   * `failed`: Matter couldn't delete it; Code tries again when it starts
   * and after each change. */
  tokensToDelete: Schema.Array(Schema.Struct({ connection: ConnectionId, failed: Schema.Boolean })),
  /** The connections whose account Code is asking their host for now. */
  checking: Schema.Array(ConnectionId),
  /** What each host's sign-in was refused for lacking this run, by host: a
   * scope a read needed. Gone once it is checked or signs in again. */
  lacking: Schema.Struct({
    "github.com": Schema.optionalKey(Schema.String),
    "bitbucket.org": Schema.optionalKey(Schema.String),
  }),
  ghSignIn: GhSignIn,
  readConnections: {
    output: Schema.Array(
      Schema.Struct({
        host: Host,
        connection: Schema.NullOr(Connection),
        checking: Schema.Boolean,
        signIn: Schema.NullOr(
          Schema.Union([
            Schema.TaggedStruct("signingIn", {}),
            Schema.TaggedStruct("failed", { failure: Failure }),
          ]),
        ).annotate({
          description:
            "The GitHub CLI's sign-in Code runs with the person: under way, or why it didn't finish.",
        }),
        ways: Schema.Array(ConnectionHelp),
      }),
    ),
    errors: [StoreFailed],
    tool: {
      title: "Read host connections",
      description:
        "Reads host accounts, failures and permissions. Use this before connect_host or check.",
      read: true,
    },
  },
  /** Connects a host the way the person chose: GitHub through the `gh`
   * program's sign-in (run with the person on Matter's card when gh has
   * none) or a token of theirs, Bitbucket with an Atlassian API
   * token. A token is typed into Matter's card. The host is asked who it is
   * first: refused, or lacking what Code needs, nothing is kept and the
   * host's connection stays as it was; else it replaces that connection. */
  connect: connecting,
  connectHost: {
    ...connecting,
    permission: "repositories",
    tool: {
      title: "Connect a host",
      description:
        "Connects with the GitHub CLI or a token on Matter's card. Check read_connections.",
      outside: true,
      asks: true,
    },
  },
  /** The person's Cancel of the GitHub CLI's sign-in: it ends, and gh with it. */
  cancelSignIn: {},
  /** Check again: asks the host now who the connection signs in as. */
  checkAgain: { input: connection, errors: [ConnectionNotFound, ConnectionBusy, StoreFailed] },
  check: {
    input: connection,
    output: Schema.Union([
      Schema.TaggedStruct("checking", {}),
      Schema.TaggedStruct("recent", {
        at: Schema.Finite.annotate({ description: "When it was last checked, epoch ms." }),
        account: Connection.fields.account,
      }),
    ]),
    errors: [ConnectionNotFound, ConnectionBusy, StoreFailed],
    tool: {
      title: "Check a connection",
      description:
        "Checks a connection's account at most once a minute. Check read_connections for the result.",
      read: true,
      outside: true,
    },
  },
  remove: disconnecting,
  disconnectHost: {
    ...disconnecting,
    permission: "repositories",
    tool: {
      title: "Disconnect a host",
      description:
        "Disconnects a host and removes its token after approval. Check read_connections.",
      asks: true,
      destructive: true,
    },
  },
});
