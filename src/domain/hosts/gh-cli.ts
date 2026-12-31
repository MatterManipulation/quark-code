// The GitHub CLI as Code reaches it: the token its sign-in for github.com
// holds, and its own browser sign-in, run for the person when it has none.
// `gh` is the person's program, and its sign-in is the computer's: other
// programs use it too, so Code signs it in only on the person's card.
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { CodedError } from "../coded.ts";
import { type Ended, Programs } from "../programs.ts";
import { HostUnreachable } from "./failures.ts";

/** The oldest `gh` Code works with: `gh auth token`, which every request
 * reads the CLI's sign-in through, came in 2.17.0. */
export const OLDEST_GH = [2, 17, 0] as const;

/** No terminal and no colour: `gh` neither prompts nor waits for Enter, and
 * prints its lines plain. A person's own forcing of either is taken off. */
const QUIET = {
  GH_PROMPT_DISABLED: "1",
  GIT_TERMINAL_PROMPT: "0",
  NO_COLOR: "1",
  GH_FORCE_TTY: undefined,
  CLICOLOR_FORCE: undefined,
} as const;

/** The longest output of `gh` Code reads: its sign-in prints a few lines. */
const PRINTED_MAX = 16_384;

/** Why the CLI's sign-in didn't happen: `missing` (`gh` didn't start),
 * `tooOld` (older than `OLDEST_GH`), `declined` on GitHub's page, `expired`
 * (the code's 15 minutes ran out), or `failed` for anything else, in gh's
 * own words in `said`. None carries the one-time code. */
export class GhSignInFailed extends CodedError<GhSignInFailed>()("GH_SIGN_IN_FAILED", {
  fields: {
    reason: Schema.Literals(["missing", "tooOld", "declined", "expired", "failed"]),
    version: Schema.optionalKey(Schema.String),
    said: Schema.optionalKey(Schema.String),
  },
  message: ({ reason, version }) =>
    reason === "missing"
      ? "The GitHub CLI isn't installed, or Code couldn't start it."
      : reason === "tooOld"
        ? `The GitHub CLI${version ? ` ${version}` : ""} is too old for Code, which needs ${OLDEST_GH.join(".")} or later.`
        : reason === "declined"
          ? "The sign-in was declined on GitHub."
          : reason === "expired"
            ? "The code expired before the sign-in was finished on GitHub."
            : "The GitHub CLI stopped before it signed in.",
  guidance: ({ reason }) =>
    reason === "missing" || reason === "tooOld"
      ? "Connect with a personal access token, or install the latest GitHub CLI and choose it again."
      : "Choose GitHub CLI again for a new code, or connect with a personal access token.",
}) {}

/** A sign-in of the CLI's is under way already: one at a time, since each
 * changes the computer's sign-in. */
export class GhSignInBusy extends CodedError<GhSignInBusy>()("GH_SIGN_IN_BUSY", {
  message: "The GitHub CLI is already signing in.",
  guidance: "Finish or cancel it in Code's Settings → Connections, then try again.",
  agentGuidance: "read_connections shows the GitHub sign-in and how it ends.",
}) {}

/** gh's version from `gh --version`'s first line ("gh version 2.88.1 (…)"). */
export const ghVersion = (printed: string): Option.Option<readonly [number, number, number]> => {
  const found = /^gh version (\d+)\.(\d+)\.(\d+)/m.exec(printed);
  return found
    ? Option.some([Number(found[1]), Number(found[2]), Number(found[3])])
    : Option.none();
};

const older = (version: readonly number[], than: readonly number[]): boolean => {
  for (const [at, part] of than.entries())
    if ((version[at] ?? 0) !== part) return (version[at] ?? 0) < part;
  return false;
};

/** Colour codes, as a forced terminal would add them around the code. */
const COLOUR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** The one-time code `gh auth login --web` prints, with no terminal, to its
 * error stream: "! First copy your one-time code: 2A4C-D0FA". gh gives no
 * structured signal for it; that line has read the same since 2020
 * (cli/cli, internal/authflow/flow.go), and the fixtures are real output. */
export const deviceCode = (printed: string): Option.Option<string> => {
  const found = /^! First copy your one-time code: ([0-9A-Z]{4}-[0-9A-Z]{4})\r?$/m.exec(
    printed.replace(COLOUR, ""),
  );
  return found?.[1] === undefined ? Option.none() : Option.some(found[1]);
};

/** Why a sign-in that printed `printed` ended without one, by GitHub's
 * device flow error that gh names last ("… (access_denied)"), or its poll
 * running out at the code's expiry ("context deadline exceeded"). */
export const signInEnd = (printed: string): "declined" | "expired" | "failed" => {
  const text = printed.replace(COLOUR, "");
  if (/\(access_denied\)/.test(text)) return "declined";
  if (/\(expired_token\)|context deadline exceeded|authentication timed out/.test(text))
    return "expired";
  return "failed";
};

/** gh's last line, for an agent and the log: never the code's. */
const lastSaid = (printed: string): string | undefined =>
  printed
    .replace(COLOUR, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && Option.isNone(deviceCode(line)))
    .at(-1);

/** What a short `gh` command printed on both streams, and how it ended. */
const ran = (args: readonly string[]) =>
  Effect.scoped(
    Effect.gen(function* () {
      const gh = yield* (yield* Programs).command("gh", args, { env: QUIET });
      const [stdout, stderr, ended] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(gh.stdout)),
          Stream.mkString(Stream.decodeText(gh.stderr)),
          gh.exited,
        ],
        { concurrency: 3 },
      );
      return { stdout, stderr, ended };
    }),
  );

const succeeded = (ended: Ended) => ended.kind === "exited" && ended.code === 0;

/** How long `gh` has to say its token, as long as a host has to answer: it
 * asks the computer's keychain, which may be locked. */
const TOKEN_TIMEOUT = "30 seconds";

/** `gh`'s token for github.com when it is signed in; none when it isn't, or
 * isn't there. One that hangs is ended, and fails as an unanswered host does. */
export const ghToken: Effect.Effect<Option.Option<string>, HostUnreachable, Programs> = ran([
  "auth",
  "token",
  "--hostname",
  "github.com",
]).pipe(
  Effect.map(({ stdout, ended }) =>
    succeeded(ended) && stdout.trim() ? Option.some(stdout.trim()) : Option.none<string>(),
  ),
  Effect.orElseSucceed(() => Option.none<string>()),
  Effect.timeout(TOKEN_TIMEOUT),
  Effect.mapError((cause) => new HostUnreachable({ host: "github.com", cause })),
);

/** Fails when `gh` didn't start or is older than Code needs; a version it
 * can't read is let through, for `gh` itself to answer. */
export const ghUsable = ran(["--version"]).pipe(
  Effect.mapError(() => new GhSignInFailed({ reason: "missing" })),
  Effect.flatMap(({ stdout }) => {
    const version = ghVersion(stdout);
    return Option.isSome(version) && older(version.value, OLDEST_GH)
      ? Effect.fail(new GhSignInFailed({ reason: "tooOld", version: version.value.join(".") }))
      : Effect.void;
  }),
);

/**
 * Runs the GitHub CLI's own browser sign-in for github.com: `gh auth login
 * --web` as Code's process, in this effect's scope, so whatever ends it (a
 * cancel, Code stopping) ends gh. Once gh prints its one-time code, `shown`
 * hands it to where the person reads it; this then waits for gh to end,
 * however long the person takes: gh's own 15 minutes is the only timer.
 * gh asks GitHub for its own default scopes (repo, read:org, gist): repo is
 * what Code needs, and gh asks for no fewer. No `--git-protocol` is passed,
 * so gh changes no Git setting.
 */
export const signInGh = <R>(shown: (code: string) => Effect.Effect<void, never, R>) =>
  Effect.gen(function* () {
    yield* Effect.scoped(
      Effect.gen(function* () {
        const gh = yield* (yield* Programs)
          .command("gh", ["auth", "login", "--hostname", "github.com", "--web"], { env: QUIET })
          .pipe(Effect.mapError(() => new GhSignInFailed({ reason: "missing" })));
        const printed = yield* Ref.make("");
        const code = yield* Deferred.make<string>();
        const reading = yield* Stream.runForEach(Stream.decodeText(gh.stderr), (chunk) =>
          Effect.flatMap(
            Ref.updateAndGet(printed, (before) => (before + chunk).slice(-PRINTED_MAX)),
            (now) =>
              Option.match(deviceCode(now), {
                onNone: () => Effect.void,
                onSome: (found) => Deferred.succeed(code, found),
              }),
          ),
        ).pipe(Effect.forkScoped);
        yield* Stream.runDrain(gh.stdout).pipe(Effect.forkScoped);
        const ended = yield* Effect.raceFirst(
          gh.exited,
          Effect.flatMap(Deferred.await(code), (found) =>
            Effect.andThen(shown(found), Effect.never),
          ),
        );
        if (succeeded(ended)) return;
        // Everything gh said before it ended, its last words included.
        yield* Fiber.join(reading);
        const text = yield* Ref.get(printed);
        const said = lastSaid(text);
        return yield* new GhSignInFailed({
          reason: signInEnd(text),
          ...(said === undefined ? {} : { said }),
        });
      }),
    );
  });
