import { isDeepStrictEqual } from "node:util";
// The connections service, served: connecting a host the way the person
// chose, asking it who the connection is, and disconnecting.
import { implement, Person, Quark, Secrets, State, Windows } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { views } from "../../ui/views.ts";
import { whenAllowed } from "../allowed.ts";
import { connectionNeeds } from "../domain/hosts/connection-needs.ts";
import {
  GhSignInBusy,
  GhSignInFailed,
  ghToken,
  ghUsable,
  signInGh,
} from "../domain/hosts/gh-cli.ts";
import { Hosts, type SignIn } from "../domain/hosts/hosts.ts";
import { type Host, hostName } from "../domain/hosts/repo.ts";
import { Programs } from "../domain/programs.ts";
import { PrLane } from "../domain/prs/lane.ts";
import { failureAt } from "../failure.ts";
import { logged, makeJobs } from "../jobs.ts";
import { type ConnectionId, newConnectionId } from "../stored/ids.ts";
import { type Authentication, Connection, hasToken, hostOf } from "../stored/repositories.ts";
import { Connections, tokenKey } from "./connections.ts";
import {
  CHECK_GAP_MS,
  ConnectionBusy,
  ConnectionChanged,
  type ConnectionWay,
  connectionsService,
  connectionWayOf,
  type GhSignIn,
} from "./service.ts";

const same = Schema.toEquivalence(Connection);
const sameConnection = (a: Option.Option<Connection>, b: Option.Option<Connection>) =>
  Option.isNone(a) ? Option.isNone(b) : Option.isSome(b) && same(a.value, b.value);

/** What a token card says first: the token it takes, and where it goes. */
const TOKEN_SUMMARIES = {
  "github-token":
    "Use a classic token; fine-grained ones can't show checks. Matter keeps it encrypted and sends it only to GitHub.",
  "bitbucket-token":
    "Create an API token with these scopes. Matter keeps it encrypted and sends it only to Bitbucket.",
} as const;

const GITHUB = "github.com";

/** What an agent's connect answers when the person signs the CLI in. */
const SIGNING_IN =
  "The person signs in the GitHub CLI in Code's Settings → Connections, now open; read_connections shows how it ends.";

/** The sign-in as an agent reads it: whether it runs, or why it didn't
 * finish, and never its code. */
const signInShown = (now: GhSignIn) =>
  now._tag === "waiting" || now._tag === "checking"
    ? { _tag: "signingIn" as const }
    : now._tag === "failed"
      ? now
      : null;

/** The GitHub CLI's sign-in, as a connection names it and Code signs in with it. */
const GH = {
  authentication: { _tag: "github", credential: "gh" } satisfies Authentication,
  signIn: { kind: "gh" } satisfies SignIn,
};

/** What `way` signs in with: the GitHub CLI's own sign-in, or a token the
 * person types into Matter's card, which never passes a window. */
const ask = Effect.fn(function* (way: ConnectionWay) {
  if (way === "github-gh") return GH;
  const help = connectionNeeds[way];
  const tokenCard = {
    summary: TOKEN_SUMMARIES[way],
    rows: [...help.permissions],
    // The steps stand under their heading alone: the link under the input
    // names the page they start on.
    details: {
      label: "Steps",
      items: [{ body: help.steps.map((step, at) => `${at + 1}. ${step}`).join("\n") }],
    },
  };
  if (way === "github-token") {
    const token = yield* Person.ask({
      title: "Connect GitHub with a token",
      ...tokenCard,
      confirmLabel: "Connect",
      input: { label: "Personal access token", secret: true, source: help.source },
    });
    return {
      authentication: { _tag: "github", credential: "token" } satisfies Authentication,
      signIn: { kind: "token", token } satisfies SignIn,
      token,
    };
  }
  const email = Redacted.value(
    yield* Person.ask({
      title: "Connect Bitbucket",
      summary: "Enter the email of the Atlassian account you will create the token with.",
      confirmLabel: "Next",
      input: {
        label: "Atlassian account email",
        placeholder: "you@example.com",
        pattern: "^[^@\\s]+@[^@\\s]+$",
      },
    }),
  );
  const token = yield* Person.ask({
    title: "Connect Bitbucket",
    ...tokenCard,
    confirmLabel: "Connect",
    input: { label: "Atlassian API token", secret: true, source: help.source },
  });
  return {
    authentication: { _tag: "bitbucket", email } satisfies Authentication,
    signIn: { kind: "basic", email, token } satisfies SignIn,
    token,
  };
});

export const connectionsHandlers = Effect.gen(function* () {
  const lane = yield* PrLane;
  const connections = yield* Connections;
  const hosts = yield* Hosts;
  const secrets = yield* Secrets;
  const quark = yield* Quark;
  const programs = yield* Programs;
  // Cards wait outside this lane. Each committed replacement, check start,
  // disconnect and deletion of an owed token runs in it.
  const changing = yield* Semaphore.make(1);
  const ghSignIn = yield* State.memory(connectionsService.ghSignIn, { _tag: "idle" });
  // One sign-in of the GitHub CLI at a time: a second would change the
  // computer's sign-in under the first, whose connect then keeps an account
  // the CLI no longer signs in as. It outlives the call that started it, and
  // ends with Code's run.
  const signIns = yield* makeJobs<"github.com">("The GitHub CLI's sign-in didn't end cleanly");
  const gh = <A, E>(effect: Effect.Effect<A, E, Programs>) =>
    Effect.provideService(effect, Programs, programs);
  const checking = yield* State.memory(connectionsService.checking, []);
  const tokensToDelete = yield* State.stored(connectionsService.tokensToDelete, {
    file: "tokens-to-delete.json",
    initial: [],
  });
  /** When each connection's last check ended, this run: an agent's check
   * inside the minute after answers that instead of asking the host. */
  const checkedAt = new Map<ConnectionId, number>();
  /** A connection's account being asked of its host, one ask at a time each. */
  const checks = yield* makeJobs<ConnectionId>("A connection's check wasn't kept");
  yield* Stream.runForEach(checks.running, (ids) => checking.set([...ids])).pipe(Effect.forkScoped);
  const lacking = yield* State.memory(connectionsService.lacking, {});
  yield* Stream.runForEach(hosts.lacking, (all) => lacking.set(Object.fromEntries(all))).pipe(
    Effect.forkScoped,
  );

  const idle = (id: ConnectionId) =>
    Effect.flatMap(checks.has(id), (busy) =>
      busy ? Effect.fail(new ConnectionBusy()) : Effect.void,
    );

  /** Marks tokens owed deletion before a token is stored or a row naming
   * one goes: whatever stops after, the mark outlives it. */
  const owe = (ids: readonly ConnectionId[]) =>
    ids.length === 0
      ? Effect.void
      : tokensToDelete.change((draft) => {
          for (const id of ids)
            if (!draft.some((each) => each.connection === id))
              draft.push({ connection: id, failed: false });
        });

  /** Settles each owed token by one rule: a token a row names is kept and
   * its mark cleared; any other is deleted, then its mark cleared. One
   * Matter couldn't delete stays marked as failed, which the Connections
   * section tells, and is tried again at the next start and change. Runs
   * in the lane, so no connect is between storing its token and its row. */
  const settle = Effect.gen(function* () {
    for (const { connection } of yield* tokensToDelete.get) {
      const named = yield* connections.find(connection).pipe(
        Effect.as(true),
        Effect.catchTag("CONNECTION_NOT_FOUND", () => Effect.succeed(false)),
      );
      const gone = named
        ? true
        : yield* secrets.remove(tokenKey(connection)).pipe(
            Effect.as(true),
            Effect.catch((failure) =>
              Effect.as(
                Effect.logWarning(`A token Code no longer uses wasn't deleted: ${failure.message}`),
                false,
              ),
            ),
          );
      yield* tokensToDelete.change((draft) => {
        const at = draft.findIndex((each) => each.connection === connection);
        if (at < 0) return;
        if (gone) draft.splice(at, 1);
        else draft[at] = { connection, failed: true };
      });
    }
  }).pipe(logged("Tokens owed deletion weren't settled"));
  yield* settle.pipe(Semaphore.withPermit(changing), Effect.forkScoped);

  /** Asks the host who the connection signs in as, and keeps the answer or
   * the failure on it. */
  const check = (connection: Connection) =>
    hosts.account(hostOf(connection)).pipe(
      Effect.map((account) => ({
        _tag: "verified" as const,
        id: account.id,
        title: account.name,
      })),
      Effect.catch((failure) =>
        Effect.map(Clock.currentTimeMillis, (at) => ({
          _tag: "failed" as const,
          failure: failureAt(failure, at),
        })),
      ),
      Effect.flatMap((account) =>
        isDeepStrictEqual(connection.account, account)
          ? Effect.void
          : connections
              .setAccount(connection.id, account)
              .pipe(Effect.andThen(lane.accessChanged(hostOf(connection)))),
      ),
      // The minute starts when the host has answered, however long it took.
      Effect.ensuring(
        Effect.flatMap(Clock.currentTimeMillis, (now) =>
          Effect.sync(() => {
            checkedAt.set(connection.id, now);
          }),
        ),
      ),
    );

  /** Starts the check, which goes on after the call that asked, unless one
   * runs for the connection already. */
  const startCheck = (connection: Connection) =>
    Effect.gen(function* () {
      if (!(yield* checks.start(connection.id, check(connection))))
        return yield* new ConnectionBusy();
    });

  const unchanged = (host: Host, shown: Option.Option<Connection>) =>
    Effect.gen(function* () {
      if (!sameConnection(shown, yield* connections.of(host)))
        return yield* new ConnectionChanged();
      if (Option.isSome(shown)) yield* idle(shown.value.id);
    });

  /** Keeps the connection `entered` makes, which the host has named as
   * `account`, in place of `before`, unless the host's connection changed
   * meanwhile or an agent's allowed action went off. */
  const keep = (
    host: Host,
    before: Option.Option<Connection>,
    entered: {
      readonly authentication: Authentication;
      readonly token?: Redacted.Redacted<string>;
    },
    account: { readonly id: string; readonly name: string },
    agent: boolean,
  ) => {
    const made: Connection = {
      id: newConnectionId(),
      authentication: entered.authentication,
      account: { _tag: "verified", id: account.id, title: account.name },
    };
    return Effect.gen(function* () {
      // Off already: nothing is stored.
      yield* whenAllowed(quark, "repositories", agent)(Effect.void);
      yield* unchanged(host, before);
      // Marked first: the entered token and the one it replaces. Whatever
      // ends this, `settle` keeps the one a row names and deletes the other.
      yield* owe([
        ...(entered.token === undefined ? [] : [made.id]),
        ...(Option.isSome(before) && hasToken(before.value) ? [before.value.id] : []),
      ]);
      if (entered.token !== undefined) yield* secrets.set(tokenKey(made.id), entered.token);
      yield* unchanged(host, before);
      // The grant is the last read before the row: a refusal here leaves the
      // stored token to `settle`, which deletes it.
      yield* whenAllowed(quark, "repositories", agent)(connections.connect(made));
      yield* lane.accessChanged(host);
    }).pipe(
      Effect.ensuring(settle),
      Effect.uninterruptible,
      Semaphore.withPermit(changing),
      Effect.as(made.id),
    );
  };

  /** Signs the GitHub CLI in with the person, as Code's job: its code shows
   * in Settings → Connections (`ghSignIn`), and once gh has signed in, GitHub names
   * the account and the connection is kept as any is. The call answers when
   * the code is out, so the person may take minutes on GitHub's page; one
   * that ends before it fails the call. How it ended stays in `ghSignIn`. */
  const signIn = (before: Option.Option<Connection>, agent: boolean) =>
    Effect.gen(function* () {
      if (yield* signIns.has(GITHUB)) return yield* new GhSignInBusy();
      yield* gh(ghUsable);
      const out = yield* Deferred.make<void, GhSignInFailed>();
      const job = Effect.gen(function* () {
        yield* gh(
          signInGh((code) =>
            Effect.andThen(
              ghSignIn.set({ _tag: "waiting", code }),
              Deferred.succeed(out, undefined),
            ),
          ),
        );
        yield* ghSignIn.set({ _tag: "checking" });
        yield* keep(GITHUB, before, GH, yield* hosts.identify(GITHUB, GH.signIn), agent);
        yield* ghSignIn.set({ _tag: "idle" });
      }).pipe(
        Effect.catch((failure) =>
          Effect.gen(function* () {
            // Ended before its code: the call that started it fails with why.
            if (failure instanceof GhSignInFailed && (yield* Deferred.fail(out, failure)))
              return yield* ghSignIn.set({ _tag: "idle" });
            const at = yield* Clock.currentTimeMillis;
            yield* ghSignIn.set({ _tag: "failed", failure: failureAt(failure, at) });
          }),
        ),
        // The person's Cancel, or Code stopping: nothing to say.
        Effect.onInterrupt(() => ghSignIn.set({ _tag: "idle" })),
        Effect.ensuring(Deferred.interrupt(out)),
      );
      if (!(yield* signIns.start(GITHUB, job))) return yield* new GhSignInBusy();
      yield* Deferred.await(out);
      // An agent's connect: the person finishes where the code is.
      if (agent) yield* Windows.open(views.repositories, { connections: true });
      return { signingIn: SIGNING_IN };
    });

  /** Connects `way`'s host: the sign-in is asked who it is before anything
   * is kept, and one the host refuses, or whose scopes lack what Code needs,
   * fails with the host's connection as it was. The CLI's sign-in is this
   * computer's: an agent's connect asks the person before `gh` runs. With
   * the CLI signed out, Code signs it in with the person (`signIn`); its
   * one-time code is drawn in Code's window alone, never in an answer. */
  const connect = Effect.fn(function* ({ way }: { way: ConnectionWay }, agent = false) {
    const host = way === "bitbucket-token" ? "bitbucket.org" : GITHUB;
    const before = yield* connections.of(host);
    if (Option.isSome(before)) yield* idle(before.value.id);
    if (agent && way === "github-gh")
      yield* Person.confirm({
        title: "Connect GitHub with the GitHub CLI?",
        summary:
          "Code uses the account the GitHub CLI on this computer signs in as for pull requests. If the CLI isn't signed in, finish in Code's Settings → Connections.",
        confirmLabel: "Connect",
      });
    // A new connect of GitHub's: the last sign-in's failure is over.
    if (host === GITHUB && (yield* ghSignIn.get)._tag === "failed")
      yield* ghSignIn.set({ _tag: "idle" });
    if (way === "github-gh" && Option.isNone(yield* gh(ghToken)))
      return yield* signIn(before, agent);
    const entered = yield* ask(way);
    const account = yield* hosts.identify(host, entered.signIn);
    return { id: yield* keep(host, before, entered, account, agent), account: account.name };
  });

  const disconnect = Effect.fn(function* ({ id }: { id: ConnectionId }, agent = false) {
    const connection = yield* connections.find(id);
    yield* idle(id);
    if (agent)
      yield* Person.confirm({
        title: `Disconnect ${hostName(hostOf(connection))}?`,
        summary: hasToken(connection)
          ? "Code deletes its stored token."
          : "Code stops using the GitHub CLI's sign-in; the CLI stays signed in.",
        rows: [
          { label: "Sign-in", value: connectionNeeds[connectionWayOf(connection)].title },
          ...(connection.account._tag === "verified"
            ? [{ label: "Account", value: connection.account.title }]
            : []),
        ],
        confirmLabel: "Disconnect",
        danger: true,
      });
    yield* Effect.gen(function* () {
      yield* unchanged(hostOf(connection), Option.some(connection));
      // Marked before its row goes: the token is deleted after, or at the
      // next start if this stops between the two; kept if the row stays.
      if (hasToken(connection)) yield* owe([id]);
      yield* whenAllowed(quark, "repositories", agent)(connections.disconnect(id));
      yield* lane.accessChanged(hostOf(connection));
    }).pipe(Effect.ensuring(settle), Effect.uninterruptible, Semaphore.withPermit(changing));
  });

  return implement(connectionsService, {
    connections: connections.state,
    checking,
    lacking,
    ghSignIn,
    tokensToDelete,
    readConnections: Effect.fn(function* () {
      const active = yield* checking.get;
      const signingIn = signInShown(yield* ghSignIn.get);
      return yield* Effect.forEach(["github.com", "bitbucket.org"] as const, (host) =>
        Effect.map(connections.of(host), (connection) => ({
          host,
          connection: Option.getOrNull(connection),
          checking: Option.isSome(connection) && active.includes(connection.value.id),
          signIn: host === GITHUB ? signingIn : null,
          ways: Object.entries(connectionNeeds).flatMap(([way, help]) =>
            (way === "bitbucket-token") === (host === "bitbucket.org")
              ? [{ way: way as ConnectionWay, ...help }]
              : [],
          ),
        })),
      );
    }),
    connect: (input) => connect(input),
    connectHost: (input) => connect(input, true),
    cancelSignIn: () => signIns.stop(GITHUB),
    checkAgain: Effect.fn(function* ({ id }) {
      yield* startCheck(yield* connections.find(id));
    }, Semaphore.withPermit(changing)),
    // An agent's check is paced: inside the minute after the last one, it
    // answers that one's time and result and asks the host nothing.
    check: Effect.fn(function* ({ id }) {
      const connection = yield* connections.find(id);
      const at = checkedAt.get(id);
      if (
        at !== undefined &&
        (yield* Clock.currentTimeMillis) - at < CHECK_GAP_MS &&
        !(yield* checks.has(id))
      )
        return { _tag: "recent", at, account: connection.account } as const;
      yield* startCheck(connection);
      return { _tag: "checking" } as const;
    }, Semaphore.withPermit(changing)),
    remove: (input) => disconnect(input),
    disconnectHost: (input) => disconnect(input, true),
  });
});
