// The hosts' connections as the window meets them: each way of signing in,
// the token typed into Matter's card and kept in its secrets, a host
// connected again, checked again and removed.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { PersonOptions } from "@matter/testing";
import Database from "better-sqlite3";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
  connectingGuide,
  connectingGuides,
  connectionNeeds,
} from "../src/domain/hosts/connection-needs.ts";
import { GhSignInFailed } from "../src/domain/hosts/gh-cli.ts";
import { tokenKey } from "../src/repositories/connections.ts";
import { connectionsService } from "../src/repositories/service.ts";
import type { Connection } from "../src/stored/repositories.ts";
import { STORE_FILE } from "../src/stored/store.ts";
import type { Recorded } from "./domain/testing.ts";
import { connected, ghStarted, startCode } from "./harness.ts";
import { storedJson } from "./stored.ts";

const GITHUB_USER = "https://api.github.com/user";
const BITBUCKET_USER = "https://api.bitbucket.org/2.0/user";
const OCTOCAT = { _tag: "verified", id: "583231", title: "octocat" } as const;

type Code = Effect.Success<ReturnType<typeof startCode>>["quark"];

/** The person types `typed[label]` into the card that asks for it. */
const typing =
  (typed: Readonly<Record<string, string>>): NonNullable<PersonOptions["answer"]> =>
  (asked) => {
    const value = asked.input?.label === undefined ? undefined : typed[asked.input.label];
    return value === undefined ? "cancelled" : { decision: "confirmed", inputValue: value };
  };

/** Waits until no check runs and the connection's account is no longer unverified. */
const checked = (quark: Code, id: string) =>
  Effect.gen(function* () {
    yield* quark.until(connectionsService.checking, (ids) => ids.length === 0);
    const all = yield* quark.until(connectionsService.connections, (now) =>
      now.some((each) => each.id === id && each.account._tag !== "unverified"),
    );
    return all.find((each) => each.id === id) as Connection;
  });

const failedWith = (connection: Connection) =>
  connection.account._tag === "failed" ? connection.account.failure.code : undefined;

describe("Connecting GitHub", () => {
  it.effect(
    "shows the classic token's permission, preselected creation link and steps before asking for it",
    () =>
      Effect.gen(function* () {
        const { quark } = yield* startCode(
          { answers: { [GITHUB_USER]: "github/user-octocat.json" } },
          { answer: typing({ "Personal access token": "made-up" }) },
        );
        const { id } = connected(
          yield* quark.call(connectionsService.connect, { way: "github-token" }),
        );
        yield* checked(quark, id);
        const card = quark.asked[0]?.input;
        assert.deepStrictEqual(card?.rows, [
          { label: "repo", value: "Full control of private repositories" },
        ]);
        assert.deepStrictEqual(card?.input?.source, connectionNeeds["github-token"].source);
        assert.include(card?.summary ?? "", "classic");
        assert.include(card?.summary ?? "", "fine-grained");
        assert.include(card?.details?.items[0]?.body ?? "", "Generate token");
        assert.strictEqual(card?.details?.label, "Steps");
        // The link's name is said once, under the input: the steps have no title of their own.
        assert.deepStrictEqual(
          card?.details?.items.map((item) => item.title),
          [undefined],
        );
        assert.include(
          card?.summary ?? "",
          "Matter keeps it encrypted and sends it only to GitHub.",
        );
        assert.strictEqual(
          new URL(card?.input?.source?.url ?? "").searchParams.get("scopes"),
          "repo",
        );
      }),
  );

  it.effect(
    "refuses a classic token without repo at connect, keeping the connection before it",
    () =>
      Effect.gen(function* () {
        const { quark, sent } = yield* startCode(
          {
            gh: "gho_from_gh",
            answers: {
              [GITHUB_USER]: {
                file: "github/user-octocat.json",
                headers: { "x-oauth-scopes": "public_repo, gist" },
              },
            },
          },
          { answer: typing({ "Personal access token": "made-up" }) },
        );
        const before = yield* quark.read(connectionsService.connections);
        const refused = yield* Effect.flip(
          quark.call(connectionsService.connect, { way: "github-token" }),
        );
        assert.strictEqual(refused._tag, "TOKEN_PERMISSIONS");
        assert.strictEqual(refused.message, "This GitHub token lacks repo, which Code needs.");
        assert.deepStrictEqual(yield* quark.read(connectionsService.connections), before);
        assert.deepStrictEqual(
          sent.map(({ method, url }) => [method, url]),
          [["GET", GITHUB_USER]],
        );
      }),
  );

  it.effect("a refused new token leaves the host's connection and its token as they were", () =>
    Effect.gen(function* () {
      const answers: Record<string, Recorded> = {
        [GITHUB_USER]: { file: "github/user-octocat.json" },
      };
      let typed = "ghp_good";
      const { quark, secret } = yield* startCode(
        { answers },
        { answer: () => ({ decision: "confirmed", inputValue: typed }) },
      );
      const { id } = connected(
        yield* quark.call(connectionsService.connect, { way: "github-token" }),
      );
      const kept = yield* quark.read(connectionsService.connections);
      typed = "ghp_narrow";
      answers[GITHUB_USER] = {
        file: "github/user-octocat.json",
        headers: { "x-oauth-scopes": "read:user" },
      };
      const refused = yield* Effect.flip(
        quark.call(connectionsService.connect, { way: "github-token" }),
      );
      assert.strictEqual(refused._tag, "TOKEN_PERMISSIONS");
      assert.deepStrictEqual(yield* quark.read(connectionsService.connections), kept);
      assert.deepStrictEqual(yield* secret(tokenKey(id)), Option.some("ghp_good"));
    }),
  );

  it.effect("through gh signs in as gh's account, with no token kept", () =>
    Effect.gen(function* () {
      const { quark, sent, secret } = yield* startCode({
        gh: "gho_from_gh",
        answers: { [GITHUB_USER]: "github/user-octocat.json" },
      });
      const { id } = connected(yield* quark.call(connectionsService.connect, { way: "github-gh" }));
      assert.deepStrictEqual(yield* checked(quark, id), {
        id,
        authentication: { _tag: "github", credential: "gh" },
        account: OCTOCAT,
      });
      assert.strictEqual(sent[0]?.headers.authorization, "Bearer gho_from_gh");
      assert.isTrue(Option.isNone(yield* secret(tokenKey(id))));
      assert.strictEqual(quark.asked.length, 0);
    }),
  );

  it.effect("with a token typed into Matter's card, which no window ever reads", () =>
    Effect.gen(function* () {
      const { quark, sent, secret } = yield* startCode(
        { answers: { [GITHUB_USER]: "github/user-octocat.json" } },
        { answer: typing({ "Personal access token": "ghp_typed" }) },
      );
      const { id } = connected(
        yield* quark.call(connectionsService.connect, { way: "github-token" }),
      );
      const connection = yield* checked(quark, id);
      assert.deepStrictEqual(connection.authentication, { _tag: "github", credential: "token" });
      assert.deepStrictEqual(connection.account, OCTOCAT);
      assert.isTrue(quark.asked[0]?.input.input?.secret);
      assert.strictEqual(sent[0]?.headers.authorization, "Bearer ghp_typed");
      assert.deepStrictEqual(yield* secret(tokenKey(id)), Option.some("ghp_typed"));
      const shown = JSON.stringify([
        yield* quark.read(connectionsService.connections),
        yield* quark.read(connectionsService.checking),
      ]);
      assert.notInclude(shown, "ghp_typed");
      // Kept as it was after Code starts again, with no host asked for it.
      yield* quark.restart;
      assert.deepStrictEqual(yield* quark.read(connectionsService.connections), [connection]);
      assert.strictEqual(sent.length, 1);
    }),
  );
});

/** The code in gh 2.88.1's real output (domain/fixtures/gh/login-waiting.txt). */
const GH_CODE = "WXYZ-2468";

/** The failure as its class, which a declared failure arrives as. */
const ghFailure = (failure: unknown): GhSignInFailed => {
  assert.instanceOf(failure, GhSignInFailed);
  return failure as GhSignInFailed;
};

/** Whether the process `pid` still runs. */
const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Waits until the sign-in shows its code, as Code's window reads it. */
const codeShown = (quark: Code) =>
  Effect.map(
    quark.until(connectionsService.ghSignIn, (now) => now._tag === "waiting"),
    (now) => (now._tag === "waiting" ? now.code : ""),
  );

/** The person has done their part on GitHub's page: the stand-in ends. */
const onGitHubsPage = (ghFolder: string) =>
  Effect.sync(() => writeFileSync(join(ghFolder, "done"), ""));

describe("Signing the GitHub CLI in", () => {
  it.effect(
    "signed out, Code shows gh's code in its window, and once gh signs in connects as through gh",
    () =>
      Effect.gen(function* () {
        const { quark, sent, ghFolder } = yield* startCode({
          ghSignIn: "approves",
          answers: { [GITHUB_USER]: "github/user-octocat.json" },
        });
        const answered = yield* quark.call(connectionsService.connect, { way: "github-gh" });
        assert.include(Object.keys(answered), "signingIn");
        assert.strictEqual(yield* codeShown(quark), GH_CODE);
        // No card of Matter's carries it.
        assert.lengthOf(quark.asked, 0);
        yield* onGitHubsPage(ghFolder);
        const [made] = yield* quark.until(
          connectionsService.connections,
          (now) => now.length === 1,
        );
        assert.deepStrictEqual(made?.authentication, { _tag: "github", credential: "gh" });
        assert.deepStrictEqual(made?.account, OCTOCAT);
        yield* quark.until(connectionsService.ghSignIn, (now) => now._tag === "idle");
        assert.strictEqual(sent[0]?.headers.authorization, "Bearer gho_signed_in");
        // gh's own default scopes, no Git setting changed, no terminal, no colour.
        const started = ghStarted(ghFolder);
        assert.deepStrictEqual(started.args, [
          "auth",
          "login",
          "--hostname",
          "github.com",
          "--web",
        ]);
        assert.strictEqual(started.prompt, "1");
        assert.strictEqual(started.colour, "1");
      }),
  );

  it.effect("already signed in, shows no code and starts no sign-in", () =>
    Effect.gen(function* () {
      const { quark, ghFolder } = yield* startCode({
        gh: "gho_from_gh",
        answers: { [GITHUB_USER]: "github/user-octocat.json" },
      });
      connected(yield* quark.call(connectionsService.connect, { way: "github-gh" }));
      assert.lengthOf(quark.asked, 0);
      assert.deepStrictEqual(yield* quark.read(connectionsService.ghSignIn), { _tag: "idle" });
      assert.isFalse(existsSync(join(ghFolder, "started.json")));
    }),
  );

  for (const [ending, reason] of [
    ["declines", "declined"],
    ["expires", "expired"],
  ] as const)
    it.effect(`${reason} on GitHub, says so where the code was, and keeps nothing`, () =>
      Effect.gen(function* () {
        const { quark, sent, ghFolder } = yield* startCode({ ghSignIn: ending });
        yield* quark.call(connectionsService.connect, { way: "github-gh" });
        yield* codeShown(quark);
        yield* onGitHubsPage(ghFolder);
        const ended = yield* quark.until(
          connectionsService.ghSignIn,
          (now) => now._tag === "failed",
        );
        const expected = new GhSignInFailed({ reason });
        assert.deepStrictEqual(
          ended._tag === "failed" && [ended.failure.code, ended.failure.reason],
          [expected.code, expected.message],
        );
        assert.include(expected.guidance ?? "", "personal access token");
        // What an agent reads says how it ended, never the code.
        const read = yield* quark.call(connectionsService.readConnections);
        assert.strictEqual(read.find((row) => row.host === "github.com")?.signIn?._tag, "failed");
        assert.notInclude(JSON.stringify(read), GH_CODE);
        assert.deepStrictEqual(yield* quark.read(connectionsService.connections), []);
        assert.lengthOf(sent, 0);
        // A new connect of GitHub's starts over: the failure is gone.
        yield* Effect.flip(quark.call(connectionsService.connect, { way: "github-token" }));
        assert.deepStrictEqual(yield* quark.read(connectionsService.ghSignIn), { _tag: "idle" });
      }),
    );

  it.effect("cancelled under Connections, ends gh's process and keeps nothing", () =>
    Effect.gen(function* () {
      const { quark, sent, ghFolder } = yield* startCode({ ghSignIn: "approves" });
      yield* quark.call(connectionsService.connect, { way: "github-gh" });
      yield* codeShown(quark);
      yield* quark.call(connectionsService.cancelSignIn);
      assert.isFalse(running(ghStarted(ghFolder).pid));
      assert.deepStrictEqual(yield* quark.read(connectionsService.ghSignIn), { _tag: "idle" });
      assert.isFalse(existsSync(join(ghFolder, "token")));
      assert.deepStrictEqual(yield* quark.read(connectionsService.connections), []);
      assert.lengthOf(sent, 0);
    }),
  );

  it.effect("ended before its code, fails the connect with gh's words and shows nothing", () =>
    Effect.gen(function* () {
      const { quark } = yield* startCode({ ghSignIn: "offline" });
      const { reason, said } = ghFailure(
        yield* Effect.flip(quark.call(connectionsService.connect, { way: "github-gh" })),
      );
      assert.deepStrictEqual(
        [reason, said],
        ["failed", "check your internet connection or https://githubstatus.com"],
      );
      assert.deepStrictEqual(yield* quark.read(connectionsService.ghSignIn), { _tag: "idle" });
    }),
  );

  it.effect("too old a gh, or none, is said before any sign-in starts", () =>
    Effect.gen(function* () {
      const old = yield* startCode({
        ghSignIn: "approves",
        ghVersion: readFileSync(
          new URL("domain/fixtures/gh/version-2.16.1.txt", import.meta.url),
          "utf8",
        ),
      });
      const tooOld = ghFailure(
        yield* Effect.flip(old.quark.call(connectionsService.connect, { way: "github-gh" })),
      );
      assert.deepStrictEqual([tooOld.reason, tooOld.version], ["tooOld", "2.16.1"]);
      assert.isFalse(existsSync(join(old.ghFolder, "started.json")));
      const none = yield* startCode({ ghMissing: true });
      const missing = ghFailure(
        yield* Effect.flip(none.quark.call(connectionsService.connect, { way: "github-gh" })),
      );
      assert.strictEqual(missing.reason, "missing");
      assert.include(missing.guidance ?? "", "personal access token");
    }),
  );

  it.effect("one sign-in at a time: a second connect meanwhile is refused and starts no gh", () =>
    Effect.gen(function* () {
      const { quark, ghFolder } = yield* startCode({
        ghSignIn: "approves",
        answers: { [GITHUB_USER]: "github/user-octocat.json" },
      });
      yield* quark.call(connectionsService.connect, { way: "github-gh" });
      yield* codeShown(quark);
      const started = ghStarted(ghFolder).pid;
      const second = yield* Effect.flip(
        quark.call(connectionsService.connect, { way: "github-gh" }),
      );
      assert.strictEqual(second._tag, "GH_SIGN_IN_BUSY");
      assert.strictEqual(ghStarted(ghFolder).pid, started);
      yield* onGitHubsPage(ghFolder);
      yield* quark.until(connectionsService.connections, (now) => now.length === 1);
    }),
  );

  it.effect(
    "an agent's connect asks the person first, opens Code's Connections, and never answers the code",
    () =>
      Effect.gen(function* () {
        const { quark, ghFolder } = yield* startCode(
          { ghSignIn: "approves", answers: { [GITHUB_USER]: "github/user-octocat.json" } },
          { permissions: { repositories: true }, answer: () => "confirmed" },
        );
        const answered = yield* quark.agent.mcp("matter_quark_connect_host", { way: "github-gh" });
        assert.deepStrictEqual(
          quark.asked.map((card) => card.input.title),
          ["Connect GitHub with the GitHub CLI?"],
        );
        assert.deepStrictEqual(quark.opened, [
          { view: "repositories", props: { connections: true } },
        ]);
        assert.include(JSON.stringify(answered), "Connections");
        const read = yield* quark.agent.mcp("matter_quark_read_connections", {});
        assert.include(JSON.stringify(read), "signingIn");
        for (const told of [answered, read]) assert.notInclude(JSON.stringify(told), GH_CODE);
        yield* onGitHubsPage(ghFolder);
        yield* quark.until(connectionsService.connections, (now) => now.length === 1);
      }),
  );
});

describe("Connecting Bitbucket", () => {
  it.effect("lists the Bitbucket scopes and the host's steps and link on the token card", () =>
    Effect.gen(function* () {
      const { quark } = yield* startCode(
        { answers: { [BITBUCKET_USER]: { body: '{"uuid":"{1}","display_name":"Test"}' } } },
        {
          answer: typing({
            "Atlassian account email": "test@example.invalid",
            "Atlassian API token": "made-up",
          }),
        },
      );
      const { id } = connected(
        yield* quark.call(connectionsService.connect, { way: "bitbucket-token" }),
      );
      yield* checked(quark, id);
      const [email, token] = quark.asked.map(({ input }) => input);
      assert.include(email?.summary ?? "", "Atlassian account");
      // A link only where a token is asked.
      assert.isUndefined(email?.input?.source);
      assert.include(token?.summary ?? "", "sends it only to Bitbucket.");
      assert.deepStrictEqual(
        token?.rows.map(({ value }) => value),
        [
          "read:user:bitbucket",
          "read:workspace:bitbucket",
          "read:repository:bitbucket",
          "read:pullrequest:bitbucket",
          "write:pullrequest:bitbucket",
        ],
      );
      assert.deepStrictEqual(token?.input?.source, connectionNeeds["bitbucket-token"].source);
      assert.include(token?.details?.items[0]?.body ?? "", "Create API token with scopes");
      assert.include(token?.details?.items[0]?.body ?? "", "Choose Bitbucket");
      assert.include(token?.details?.items[0]?.body ?? "", "paste it below");
    }),
  );
  it.effect("takes the account's email, then its API token, and signs in with both", () =>
    Effect.gen(function* () {
      const { quark, sent, secret } = yield* startCode(
        {
          answers: {
            [BITBUCKET_USER]: { body: '{"uuid":"{1}","display_name":"Ada"}' },
          },
        },
        {
          answer: typing({
            "Atlassian account email": "ada@example.com",
            "Atlassian API token": "ATATT",
          }),
        },
      );
      const { id } = connected(
        yield* quark.call(connectionsService.connect, { way: "bitbucket-token" }),
      );
      assert.deepStrictEqual(yield* checked(quark, id), {
        id,
        authentication: { _tag: "bitbucket", email: "ada@example.com" },
        account: { _tag: "verified", id: "{1}", title: "Ada" },
      });
      assert.deepStrictEqual(
        quark.asked.map((asked) => asked.input.input?.label),
        ["Atlassian account email", "Atlassian API token"],
      );
      assert.strictEqual(sent[0]?.headers.authorization, `Basic ${btoa("ada@example.com:ATATT")}`);
      assert.deepStrictEqual(yield* secret(tokenKey(id)), Option.some("ATATT"));
    }),
  );
});

describe("A connection", () => {
  for (const [status, body, code] of [
    [401, '{"message":"Bad credentials"}', "SIGNED_OUT"],
    [404, '{"message":"Not Found"}', "NOT_ON_HOST"],
    [429, '{"message":"API rate limit exceeded"}', "RATE_LIMITED"],
    [503, '{"message":"Service unavailable"}', "HOST_REFUSED"],
    [200, '{"unexpected":"shape"}', "HOST_ANSWER_UNREADABLE"],
  ] as const) {
    it.effect(
      `${code} refuses a new connection, and a check's keeps its own recovery on the row`,
      () =>
        Effect.gen(function* () {
          const answers: Record<string, Recorded> = { [GITHUB_USER]: { status, body } };
          const { quark, sent } = yield* startCode(
            { answers },
            { answer: typing({ "Personal access token": "made-up" }) },
          );
          const refused = yield* Effect.flip(
            quark.call(connectionsService.connect, { way: "github-token" }),
          );
          assert.strictEqual(refused._tag, code);
          assert.deepStrictEqual(yield* quark.read(connectionsService.connections), []);
          answers[GITHUB_USER] = { file: "github/user-octocat.json" };
          const { id } = connected(
            yield* quark.call(connectionsService.connect, { way: "github-token" }),
          );
          answers[GITHUB_USER] = { status, body };
          yield* quark.call(connectionsService.checkAgain, { id });
          const connection = yield* checked(quark, id);
          assert.strictEqual(failedWith(connection), code);
          if (connection.account._tag !== "failed") return;
          assert.isNotEmpty(connection.account.failure.guidance);
          assert.notInclude(connection.account.failure.reason, "lacks");
          if (status === 503)
            assert.include(connection.account.failure.reason, "Service unavailable");
          assert.deepStrictEqual(
            sent.map(({ method, url }) => [method, url]),
            [
              ["GET", GITHUB_USER],
              ["GET", GITHUB_USER],
              ["GET", GITHUB_USER],
            ],
          );
        }),
    );
  }

  it.effect("an account answer with no scope header is not diagnosed from the token's shape", () =>
    Effect.gen(function* () {
      const { quark, sent } = yield* startCode(
        { answers: { [GITHUB_USER]: "github/user-octocat.json" } },
        { answer: typing({ "Personal access token": "github_pat_made-up" }) },
      );
      const { id } = connected(
        yield* quark.call(connectionsService.connect, { way: "github-token" }),
      );
      assert.strictEqual((yield* checked(quark, id)).account._tag, "verified");
      assert.deepStrictEqual(
        sent.map(({ method, url }) => [method, url]),
        [["GET", GITHUB_USER]],
      );
    }),
  );
  for (const [way, url, file] of [
    ["bitbucket-token", BITBUCKET_USER, "bitbucket/lacks-scopes-reported.json"],
    ["github-token", GITHUB_USER, "github/permissions-refused-documented.json"],
  ] as const) {
    it.effect(`${way}'s refusal at connect tells the person what they can fix`, () =>
      Effect.gen(function* () {
        const { quark, sent } = yield* startCode(
          { answers: { [url]: { status: 403, file } } },
          {
            answer: typing({
              "Atlassian account email": "test@example.invalid",
              "Atlassian API token": "made-up",
              "Personal access token": "made-up",
            }),
          },
        );
        const refused = yield* Effect.flip(quark.call(connectionsService.connect, { way }));
        assert.strictEqual(refused._tag, "HOST_REFUSED");
        const body = JSON.parse(
          readFileSync(new URL(`./domain/fixtures/${file}`, import.meta.url), "utf8"),
        );
        if (way === "bitbucket-token") {
          assert.include(refused.message, "User: Read");
          assert.include(refused.guidance, "Replace the token");
        } else {
          assert.include(refused.message, "refused it");
          assert.include(refused.message, body.message);
        }
        assert.deepStrictEqual(yield* quark.read(connectionsService.connections), []);
        assert.deepStrictEqual(
          sent.map(({ method, url }) => [method, url]),
          [["GET", url]],
        );
      }),
    );
  }
  it.effect("made again for its host replaces the one before, and the old token goes", () =>
    Effect.gen(function* () {
      let token = "ghp_first";
      const { quark, sent, secret } = yield* startCode(
        { answers: { [GITHUB_USER]: "github/user-octocat.json" } },
        { answer: () => ({ decision: "confirmed", inputValue: token }) },
      );
      const first = connected(
        yield* quark.call(connectionsService.connect, { way: "github-token" }),
      );
      yield* checked(quark, first.id);
      token = "ghp_second";
      const second = connected(
        yield* quark.call(connectionsService.connect, { way: "github-token" }),
      );
      yield* checked(quark, second.id);
      assert.deepStrictEqual(
        (yield* quark.read(connectionsService.connections)).map((each) => each.id),
        [second.id],
      );
      assert.isTrue(Option.isNone(yield* secret(tokenKey(first.id))));
      assert.deepStrictEqual(yield* secret(tokenKey(second.id)), Option.some("ghp_second"));
      assert.strictEqual(sent.at(-1)?.headers.authorization, "Bearer ghp_second");
    }),
  );

  it.effect("checked again asks its host again: a token revoked since fails the connection", () =>
    Effect.gen(function* () {
      const answers: Record<string, Recorded> = {
        [GITHUB_USER]: { file: "github/user-octocat.json" },
      };
      const { quark, sent } = yield* startCode(
        { answers },
        { answer: typing({ "Personal access token": "ghp_typed" }) },
      );
      const { id } = connected(
        yield* quark.call(connectionsService.connect, { way: "github-token" }),
      );
      assert.deepStrictEqual((yield* checked(quark, id)).account, OCTOCAT);
      answers[GITHUB_USER] = { status: 401, body: '{"message":"Bad credentials"}' };
      yield* quark.call(connectionsService.checkAgain, { id });
      yield* quark.until(connectionsService.checking, (ids) => ids.length === 0);
      const [revoked] = yield* quark.until(
        connectionsService.connections,
        (now) => now[0]?.account._tag === "failed",
      );
      assert.strictEqual(revoked && failedWith(revoked), "SIGNED_OUT");
      assert.strictEqual(sent.length, 2);
    }),
  );

  it.effect(
    "being checked isn't checked a second time, or removed, until its host has answered",
    () =>
      Effect.gen(function* () {
        const answered = yield* Deferred.make<void>();
        let hold = false;
        const { quark, sent } = yield* startCode({
          gh: "gho_from_gh",
          ghWaits: Effect.suspend(() => (hold ? Deferred.await(answered) : Effect.void)),
          answers: { [GITHUB_USER]: "github/user-octocat.json" },
        });
        const { id } = connected(
          yield* quark.call(connectionsService.connect, { way: "github-gh" }),
        );
        hold = true;
        yield* quark.call(connectionsService.checkAgain, { id });
        yield* quark.until(connectionsService.checking, (ids) => ids.includes(id));
        for (const ref of [connectionsService.checkAgain, connectionsService.remove]) {
          const busy = yield* Effect.flip(quark.call(ref, { id }));
          assert.strictEqual(busy._tag, "CONNECTION_BUSY");
        }
        yield* Deferred.succeed(answered, undefined);
        assert.deepStrictEqual((yield* checked(quark, id)).account, OCTOCAT);
        // The connect asked once, and the one check once more.
        assert.strictEqual(sent.length, 2);
      }),
  );

  it.effect("removed takes its row and its token; one that isn't there is not found", () =>
    Effect.gen(function* () {
      const { quark, secret } = yield* startCode(
        { answers: { [GITHUB_USER]: "github/user-octocat.json" } },
        { answer: typing({ "Personal access token": "ghp_typed" }) },
      );
      const { id } = connected(
        yield* quark.call(connectionsService.connect, { way: "github-token" }),
      );
      yield* checked(quark, id);
      yield* quark.call(connectionsService.remove, { id });
      assert.deepStrictEqual(yield* quark.read(connectionsService.connections), []);
      assert.isTrue(Option.isNone(yield* secret(tokenKey(id))));
      for (const ref of [connectionsService.checkAgain, connectionsService.remove]) {
        const gone = yield* Effect.flip(quark.call(ref, { id }));
        assert.strictEqual(gone._tag, "CONNECTION_NOT_FOUND");
      }
    }),
  );
});

it.effect(
  "a token owed deletion is deleted at the next start when no row names it, and kept when one does",
  () =>
    Effect.gen(function* () {
      let typed = "ghp_left";
      const { quark, secret } = yield* startCode(
        {
          answers: {
            [GITHUB_USER]: "github/user-octocat.json",
            [BITBUCKET_USER]: { body: '{"uuid":"{1}","display_name":"Ada"}' },
          },
        },
        {
          answer: (asked) =>
            asked.input?.label === "Atlassian account email"
              ? { decision: "confirmed", inputValue: "ada@example.com" }
              : { decision: "confirmed", inputValue: typed },
        },
      );
      const left = connected(
        yield* quark.call(connectionsService.connect, { way: "github-token" }),
      );
      typed = "ATATT_kept";
      const kept = connected(
        yield* quark.call(connectionsService.connect, { way: "bitbucket-token" }),
      );
      // As Code leaves things when it stops between a row going and its
      // token's deletion: GitHub's row gone, both tokens marked.
      const db = new Database(join(quark.dataDir, STORE_FILE));
      try {
        db.prepare("DELETE FROM connections WHERE id = ?").run(left.id);
      } finally {
        db.close();
      }
      writeFileSync(
        join(quark.dataDir, "tokens-to-delete.json"),
        storedJson([
          { connection: left.id, failed: false },
          { connection: kept.id, failed: true },
        ]),
      );
      yield* quark.restart;
      yield* quark.until(connectionsService.tokensToDelete, (owed) => owed.length === 0);
      assert.isTrue(Option.isNone(yield* secret(tokenKey(left.id))));
      assert.deepStrictEqual(yield* secret(tokenKey(kept.id)), Option.some("ATATT_kept"));
    }),
);

it("the README and connecting guide are generated from the runtime's permission lists", () => {
  const expected = connectingGuide();
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const manifest = JSON.parse(readFileSync(new URL("../quark.json", import.meta.url), "utf8"));
  assert.include(
    readme,
    `<!-- code-connections:start -->\n## Connect a host\n\n${expected}\n<!-- code-connections:end -->`,
  );
  for (const guide of connectingGuides())
    assert.strictEqual(
      manifest.guides.find((each: { title: string }) => each.title === guide.title)?.body,
      guide.body,
    );
});
