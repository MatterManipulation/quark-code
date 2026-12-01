import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import Database from "better-sqlite3";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import { TestClock } from "effect/testing";
import { connectionNeeds } from "../../src/domain/hosts/connection-needs.ts";
import { tokenKey } from "../../src/repositories/connections.ts";
import { type ConnectionWay, connectionsService } from "../../src/repositories/service.ts";
import { STORE_FILE } from "../../src/stored/store.ts";
import type { Recorded } from "../domain/testing.ts";
import { connected, type Outside, startCode } from "../harness.ts";

const GITHUB = "https://api.github.com/user";
const BITBUCKET = "https://api.bitbucket.org/2.0/user";
const outside: Outside = {
  gh: "made-up-cli-token",
  answers: {
    [GITHUB]: "github/user-octocat.json",
    [BITBUCKET]: { body: '{"uuid":"{test}","display_name":"Test account"}' },
  },
};
/** Agents are allowed to connect and disconnect hosts. */
const allowed = { permissions: { repositories: true } };
type Code = Effect.Success<ReturnType<typeof startCode>>["quark"];
const checked = (quark: Code, id: string) =>
  Effect.gen(function* () {
    yield* quark.until(connectionsService.connections, (all) =>
      all.some((row) => row.id === id && row.account._tag !== "unverified"),
    );
    yield* quark.until(connectionsService.checking, (all) => !all.includes(id as never));
  });

describe("Connection tools", () => {
  for (const way of ["github-gh", "github-token", "bitbucket-token"] as const) {
    it.effect(
      `${way} uses the window's connection path; the person alone supplies credentials`,
      () =>
        Effect.gen(function* () {
          const typed = "made-up-person-only-token";
          const { quark, sent, secret } = yield* startCode(outside, {
            ...allowed,
            answer: (card) => ({
              decision: "confirmed",
              inputValue:
                card.input?.label === "Atlassian account email" ? "test@example.invalid" : typed,
            }),
          });
          const result = connected(
            yield* quark.agent.call(connectionsService.connectHost, { way }),
          );
          yield* checked(quark, result.id);
          const rows = yield* quark.agent.call(connectionsService.readConnections);
          const host = way === "bitbucket-token" ? "bitbucket.org" : "github.com";
          const row = rows.find((row) => row.host === host);
          assert.strictEqual(row?.connection?.id, result.id);
          assert.strictEqual(row?.connection?.account._tag, "verified");
          assert.isFalse(row?.checking);
          assert.notInclude(JSON.stringify([result, rows]), typed);
          assert.deepStrictEqual(
            sent.map(({ method, url }) => [method, url]),
            [["GET", way === "bitbucket-token" ? BITBUCKET : GITHUB]],
          );
          if (way === "github-gh") {
            assert.strictEqual(quark.asked[0]?.input.title, "Connect GitHub with the GitHub CLI?");
            assert.lengthOf(quark.asked, 1);
            assert.strictEqual(result.account, "octocat");
            assert.isTrue(Option.isNone(yield* secret(tokenKey(result.id))));
          } else {
            const card = quark.asked.at(-1)?.input;
            assert.deepStrictEqual(card?.input?.source, connectionNeeds[way].source);
            assert.deepStrictEqual(card?.rows, [...connectionNeeds[way].permissions]);
            assert.strictEqual(card?.input?.secret, true);
            assert.deepStrictEqual(yield* secret(tokenKey(result.id)), Option.some(typed));
          }
          const window = connected(yield* quark.call(connectionsService.connect, { way }));
          yield* checked(quark, window.id);
          assert.deepStrictEqual(
            (yield* quark.read(connectionsService.connections))[0]?.authentication,
            row?.connection?.authentication,
          );
        }),
    );
  }

  it.effect("the read lists both hosts and their requirements without a request or grant", () =>
    Effect.gen(function* () {
      const { quark, sent } = yield* startCode({}, { permissions: { repositories: false } });
      const rows = yield* quark.agent.call(connectionsService.readConnections);
      assert.deepStrictEqual(
        rows.map(({ host, connection, checking }) => [host, connection, checking]),
        [
          ["github.com", null, false],
          ["bitbucket.org", null, false],
        ],
      );
      assert.deepStrictEqual(
        rows.flatMap((row) => row.ways.map((way) => way.way)),
        ["github-token", "github-gh", "bitbucket-token"],
      );
      assert.lengthOf(sent, 0);
      assert.lengthOf(quark.asked, 0);
    }),
  );

  it.effect(
    "Check asks the host once with repositories off, refuses overlap and reads the new failure",
    () =>
      Effect.gen(function* () {
        const release = yield* Deferred.make<void>();
        let hold = false;
        const answers: Record<string, Recorded> = {
          [GITHUB]: { file: "github/user-octocat.json", status: 200 },
        };
        const { quark, sent } = yield* startCode({
          ...outside,
          answers,
          ghWaits: Effect.suspend(() => (hold ? Deferred.await(release) : Effect.void)),
        });
        const { id } = connected(
          yield* quark.call(connectionsService.connect, { way: "github-gh" }),
        );
        yield* checked(quark, id);
        yield* quark.permit("repositories", false);
        hold = true;
        // The CLI was signed in again without repo since.
        answers[GITHUB] = {
          file: "github/user-octocat.json",
          status: 200,
          headers: { "x-oauth-scopes": "gist" },
        };
        yield* quark.agent.call(connectionsService.check, { id });
        yield* quark.until(connectionsService.checking, (all) => all.includes(id));
        assert.isTrue((yield* quark.agent.call(connectionsService.readConnections))[0]?.checking);
        const busy = yield* Effect.flip(quark.agent.call(connectionsService.check, { id }));
        assert.strictEqual(busy._tag, "CONNECTION_BUSY");
        assert.isNotEmpty(busy.agentGuidance);
        yield* Deferred.succeed(release, undefined);
        yield* quark.until(
          connectionsService.connections,
          (all) => all[0]?.account._tag === "failed",
        );
        yield* checked(quark, id);
        const account = (yield* quark.agent.call(connectionsService.readConnections))[0]?.connection
          ?.account;
        assert.strictEqual(account?._tag, "failed");
        assert.strictEqual(account?._tag === "failed" && account.failure.code, "TOKEN_PERMISSIONS");
        assert.include(
          account?._tag === "failed" ? (account.failure.guidance ?? "") : "",
          "gh auth refresh",
        );
        assert.lengthOf(sent, 2);
        assert.lengthOf(quark.asked, 0);
      }),
  );

  it.effect(
    "Disconnect reviews the exact account and token loss, decline keeps both and yes removes both",
    () =>
      Effect.gen(function* () {
        let answer: "confirmed" | "cancelled" = "cancelled";
        const { quark, secret } = yield* startCode(outside, {
          ...allowed,
          answer: (card) =>
            card.input ? { decision: "confirmed", inputValue: "made-up" } : answer,
        });
        const { id } = connected(
          yield* quark.call(connectionsService.connect, { way: "github-token" }),
        );
        yield* checked(quark, id);
        const declined = yield* Effect.flip(
          quark.agent.call(connectionsService.disconnectHost, { id }),
        );
        assert.strictEqual(declined._tag, "DECLINED");
        const card = quark.asked[1]?.input;
        assert.strictEqual(card?.title, "Disconnect GitHub?");
        assert.strictEqual(card?.summary, "Code deletes its stored token.");
        assert.deepStrictEqual(card?.rows, [
          { label: "Sign-in", value: "GitHub · Personal access token" },
          { label: "Account", value: "octocat" },
        ]);
        assert.isTrue(Option.isSome(yield* secret(tokenKey(id))));
        answer = "confirmed";
        yield* quark.agent.call(connectionsService.disconnectHost, { id });
        assert.deepStrictEqual(yield* quark.read(connectionsService.connections), []);
        assert.isTrue(Option.isNone(yield* secret(tokenKey(id))));
      }),
  );

  it.effect("Disconnect's CLI card leaves the CLI signed in, as the window's Disconnect does", () =>
    Effect.gen(function* () {
      const { quark } = yield* startCode(outside, { ...allowed, answer: () => "confirmed" });
      const { id } = connected(yield* quark.call(connectionsService.connect, { way: "github-gh" }));
      yield* checked(quark, id);
      yield* quark.agent.call(connectionsService.disconnectHost, { id });
      assert.include(quark.asked[0]?.input.summary ?? "", "CLI stays signed in");
      const again = connected(yield* quark.call(connectionsService.connect, { way: "github-gh" }));
      yield* checked(quark, again.id);
    }),
  );

  for (const act of ["connect_host", "disconnect_host"] as const) {
    it.effect(`${act} refuses a replaced connection while its card waits`, () =>
      Effect.gen(function* () {
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const { quark } = yield* startCode(outside, {
          ...allowed,
          answer: (card) =>
            Effect.as(
              Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(release)),
              card.input
                ? { decision: "confirmed" as const, inputValue: "late-made-up" }
                : ("confirmed" as const),
            ),
        });
        const old = connected(yield* quark.call(connectionsService.connect, { way: "github-gh" }));
        yield* checked(quark, old.id);
        const pending = yield* Effect.forkChild(
          act === "connect_host"
            ? Effect.flip(quark.agent.call(connectionsService.connectHost, { way: "github-token" }))
            : Effect.flip(quark.agent.call(connectionsService.disconnectHost, old)),
        );
        yield* Deferred.await(reached);
        const now = connected(yield* quark.call(connectionsService.connect, { way: "github-gh" }));
        yield* checked(quark, now.id);
        yield* Deferred.succeed(release, undefined);
        const refused = yield* Fiber.join(pending);
        assert.strictEqual(refused._tag, "CONNECTION_CHANGED");
        assert.isNotEmpty(refused.agentGuidance);
        assert.strictEqual((yield* quark.read(connectionsService.connections))[0]?.id, now.id);
        // Refused before its token was stored: nothing was marked to delete.
        assert.deepStrictEqual(yield* quark.read(connectionsService.tokensToDelete), []);
      }),
    );
  }

  it.effect("a connect refused after its token is stored leaves that token deleted", () =>
    Effect.gen(function* () {
      const { quark, secret } = yield* startCode(outside, {
        ...allowed,
        answer: () => ({ decision: "confirmed", inputValue: "made-up-refused" }),
      });
      // The store refuses the new row, after the token is in Matter's secrets.
      const db = new Database(join(quark.dataDir, STORE_FILE));
      try {
        db.exec(
          "CREATE TRIGGER refused BEFORE INSERT ON connections BEGIN SELECT RAISE(ABORT, 'refused'); END",
        );
      } finally {
        db.close();
      }
      // The new token's connection is marked before its token is stored.
      const marked = yield* Effect.forkChild(
        quark.until(connectionsService.tokensToDelete, (owed) => owed.length > 0),
      );
      const ended = yield* Effect.exit(
        quark.agent.call(connectionsService.connectHost, { way: "github-token" }),
      );
      assert.isTrue(Exit.isFailure(ended));
      const [owed] = yield* Fiber.join(marked);
      if (owed === undefined) return assert.fail("no token was marked");
      assert.isTrue(Option.isNone(yield* secret(tokenKey(owed.connection))));
      assert.deepStrictEqual(yield* quark.read(connectionsService.connections), []);
      assert.deepStrictEqual(yield* quark.read(connectionsService.tokensToDelete), []);
    }),
  );

  it.effect("an agent's check is paced from the end of the last one, however long it took", () =>
    Effect.gen(function* () {
      const answered = yield* Deferred.make<void>();
      let hold = false;
      const { quark, sent } = yield* startCode(
        {
          ...outside,
          ghWaits: Effect.suspend(() => (hold ? Deferred.await(answered) : Effect.void)),
        },
        allowed,
      );
      const { id } = connected(yield* quark.call(connectionsService.connect, { way: "github-gh" }));
      hold = true;
      yield* quark.agent.call(connectionsService.check, { id });
      // The host takes 90 seconds to answer.
      yield* TestClock.adjust("90 seconds");
      yield* Deferred.succeed(answered, undefined);
      yield* quark.until(connectionsService.checking, (all) => !all.includes(id));
      const asked = sent.length;
      const again = yield* quark.agent.call(connectionsService.check, { id });
      assert.strictEqual(again._tag, "recent");
      assert.lengthOf(sent, asked);
    }),
  );

  it.effect("an agent's CLI connect is refused when the action goes off before its row", () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>();
      const answered = yield* Deferred.make<void>();
      const { quark } = yield* startCode(
        {
          ...outside,
          ghWaits: Effect.andThen(Deferred.succeed(asked, undefined), Deferred.await(answered)),
        },
        { ...allowed, answer: () => "confirmed" },
      );
      const connecting = yield* Effect.forkChild(
        Effect.flip(quark.agent.call(connectionsService.connectHost, { way: "github-gh" })),
      );
      // After the yes, while gh is asked for its sign-in.
      yield* Deferred.await(asked);
      yield* quark.permit("repositories", false);
      yield* Deferred.succeed(answered, undefined);
      assert.strictEqual((yield* Fiber.join(connecting))._tag, "PERMISSION_OFF");
      assert.deepStrictEqual(yield* quark.read(connectionsService.connections), []);
    }),
  );

  it.effect("an agent's GitHub CLI connect asks the person before gh runs", () =>
    Effect.gen(function* () {
      let ran = 0;
      let answer: "confirmed" | "cancelled" = "cancelled";
      const { quark, sent } = yield* startCode(
        {
          ...outside,
          ghWaits: Effect.sync(() => {
            ran += 1;
          }),
        },
        { ...allowed, answer: () => answer },
      );
      const declined = yield* Effect.flip(
        quark.agent.call(connectionsService.connectHost, { way: "github-gh" }),
      );
      assert.strictEqual(declined._tag, "DECLINED");
      const card = quark.asked[0]?.input;
      assert.strictEqual(card?.title, "Connect GitHub with the GitHub CLI?");
      assert.include(card?.summary ?? "", "on this computer");
      assert.strictEqual(ran, 0);
      assert.lengthOf(sent, 0);
      answer = "confirmed";
      const made = connected(
        yield* quark.agent.call(connectionsService.connectHost, { way: "github-gh" }),
      );
      assert.strictEqual(made.account, "octocat");
      // Once to see the CLI is signed in, once to sign the request to GitHub.
      assert.strictEqual(ran, 2);
    }),
  );

  it.effect(
    "an agent's check inside the minute answers the last one and asks nothing; Check again always asks",
    () =>
      Effect.gen(function* () {
        const { quark, sent } = yield* startCode(outside, allowed);
        const { id } = connected(
          yield* quark.call(connectionsService.connect, { way: "github-gh" }),
        );
        assert.deepStrictEqual(yield* quark.agent.call(connectionsService.check, { id }), {
          _tag: "checking",
        });
        yield* quark.until(connectionsService.checking, (all) => !all.includes(id));
        const asked = sent.length;
        const recent = yield* quark.agent.call(connectionsService.check, { id });
        assert.strictEqual(recent._tag, "recent");
        assert.deepStrictEqual(recent._tag === "recent" && recent.account, {
          _tag: "verified",
          id: "583231",
          title: "octocat",
        });
        assert.lengthOf(sent, asked);
        yield* quark.call(connectionsService.checkAgain, { id });
        yield* quark.until(connectionsService.checking, (all) => !all.includes(id));
        assert.lengthOf(sent, asked + 1);
        yield* TestClock.adjust("61 seconds");
        assert.deepStrictEqual(yield* quark.agent.call(connectionsService.check, { id }), {
          _tag: "checking",
        });
      }),
  );

  it.effect("declining a token card preserves the prior connection and makes no request", () =>
    Effect.gen(function* () {
      const { quark, sent } = yield* startCode(outside, { ...allowed, answer: () => "cancelled" });
      const { id } = connected(yield* quark.call(connectionsService.connect, { way: "github-gh" }));
      yield* checked(quark, id);
      const result = yield* Effect.flip(
        quark.agent.call(connectionsService.connectHost, { way: "github-token" }),
      );
      assert.strictEqual(result._tag, "DECLINED");
      assert.strictEqual((yield* quark.read(connectionsService.connections))[0]?.id, id);
      assert.lengthOf(sent, 1);
    }),
  );

  it.effect("a host echo of the entered token reaches no answer, record or log", () => {
    const token = "test-person-only-never-in-output";
    const logs: unknown[] = [];
    return Effect.gen(function* () {
      const { quark } = yield* startCode(
        {
          answers: {
            [GITHUB]: { status: 403, body: JSON.stringify({ message: `refused ${token}` }) },
          },
        },
        { ...allowed, answer: () => ({ decision: "confirmed", inputValue: token }) },
      );
      const answer = yield* quark.agent.mcp("matter_quark_connect_host", { way: "github-token" });
      const rows = yield* quark.read(connectionsService.connections);
      assert.deepStrictEqual(rows, []);
      const read = yield* quark.agent.mcp("matter_quark_read_connections");
      assert.include(JSON.stringify(answer), "refused …");
      for (const shown of [answer, rows, read, logs])
        assert.notInclude(JSON.stringify(shown), token);
      assert.notInclude(readFileSync(resolve(quark.dataDir, STORE_FILE)).toString("utf8"), token);
    }).pipe(
      Effect.provide(
        Logger.layer([
          Logger.make((entry) => {
            logs.push(entry.message);
          }),
        ]),
      ),
    );
  });
});

it.live(
  "Matter publishes connection marks; a connect with repositories undecided meets Matter's card, whose Keep off is remembered, and a token is never an argument",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({
        folder: resolve(import.meta.dirname, "../.."),
        answer: () => "cancelled",
      });
      const tools = yield* quark.tools;
      assert.includeMembers(
        tools.map((tool) => tool.name),
        [
          "matter_code_read_connections",
          "matter_code_connect_host",
          "matter_code_check",
          "matter_code_disconnect_host",
        ],
      );
      const tool = (name: string) => tools.find((tool) => tool.name === `matter_code_${name}`);
      assert.isTrue(tool("read_connections")?.annotations?.readOnlyHint);
      assert.isTrue(tool("check")?.annotations?.readOnlyHint);
      assert.isTrue(tool("check")?.annotations?.openWorldHint);
      assert.isTrue(tool("disconnect_host")?.annotations?.destructiveHint);
      assert.strictEqual(tool("disconnect_host")?._meta?.["matter/asksThePerson"], true);
      // Every agent's connect meets a card: the token's, or the CLI account's.
      assert.strictEqual(tool("connect_host")?._meta?.["matter/asksThePerson"], true);
      // Undecided: Matter's card asks to turn the action on, before any of Code's.
      const connect = yield* Effect.flip(
        quark.agent.call(connectionsService.connectHost, { way: "github-token" }),
      );
      assert.strictEqual(connect._tag, "PERMISSION_OFF");
      assert.lengthOf(quark.asked, 1);
      assert.match(quark.asked[0]?.input.title ?? "", /^Turn on “.+” for Code\?$/);
      // Kept off: the same action's other tool is refused with no card, and runs nothing.
      const disconnect = yield* quark.agent.mcp("matter_code_disconnect_host", {
        id: "cnothere0000",
      });
      assert.include(JSON.stringify(disconnect), "PERMISSION_OFF");
      assert.lengthOf(quark.asked, 1);
      yield* quark.permit("repositories", true);
      const refused = yield* quark.agent.mcp("matter_code_connect_host", {
        way: "github-token" as ConnectionWay,
        token: "not-an-input",
      });
      assert.include(JSON.stringify(refused), "INVALID_INPUT");
      const missing = yield* quark.agent.mcp("matter_code_disconnect_host", { id: "cnothere0000" });
      assert.include(JSON.stringify(missing), "CONNECTION_NOT_FOUND");
      assert.lengthOf(quark.asked, 1);
    }).pipe(Effect.scoped),
);
