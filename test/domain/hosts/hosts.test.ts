import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { Credentials, Hosts, type SignIn } from "../../../src/domain/hosts/hosts.ts";
import type { Host } from "../../../src/domain/hosts/repo.ts";
import { Programs } from "../../../src/domain/programs.ts";
import { replay } from "../testing.ts";

/** Matter's processes, where `gh auth token` answers as a signed-in `gh`
 * (`code` 0 with its token), a signed-out one (1), or a missing one. */
const gh = (outcome: { code: number; token: string } | "missing") =>
  Layer.succeed(Programs, {
    command: (file, args) =>
      outcome === "missing" ||
      file !== "gh" ||
      args.join(" ") !== "auth token --hostname github.com"
        ? Effect.fail({ _tag: "ProcessFailed", message: `${file} didn't start` })
        : Effect.succeed({
            stdout: Stream.make(new TextEncoder().encode(`${outcome.token}\n`)),
            stderr: Stream.empty,
            exited: Effect.succeed({ kind: "exited" as const, code: outcome.code }),
          }),
  });

/** The one way the person chose to sign in to each host. */
const chosen = (ways: Partial<Record<Host, SignIn>>) =>
  Layer.succeed(Credentials, {
    of: (host) => Effect.succeed(Option.fromNullishOr(ways[host])),
  });

const token = (value: string): SignIn => ({ kind: "token", token: Redacted.make(value) });
const ada = (value: string): SignIn => ({
  kind: "basic",
  email: "ada@example.com",
  token: Redacted.make(value),
});

const USER = "https://api.github.com/user";

/** Hosts signed in by `programs` and `ways`, asking `host`. */
const signedInBy = (
  programs: Layer.Layer<Programs>,
  ways: Partial<Record<Host, SignIn>>,
  host: ReturnType<typeof replay>,
) => Hosts.layer.pipe(Layer.provide([programs, chosen(ways), host.layer]));

/** What Hosts sent `/user` as, signed in by `programs` and `ways`. */
const authorizationFor = (programs: Layer.Layer<Programs>, ways: Partial<Record<Host, SignIn>>) => {
  const host = replay({ [USER]: "github/user-octocat.json" });
  return Effect.gen(function* () {
    const hosts = yield* Hosts;
    const account = yield* hosts.viewer("github.com");
    assert.deepStrictEqual(account, { id: "583231", name: "octocat" });
    return host.sent[0]?.headers.authorization;
  }).pipe(Effect.provide(signedInBy(programs, ways, host)));
};

/** The failure of asking GitHub who Code is, and how many requests went out. */
const refusedFor = (programs: Layer.Layer<Programs>, ways: Partial<Record<Host, SignIn>>) => {
  const host = replay({});
  return Effect.gen(function* () {
    const failure = yield* Effect.flip((yield* Hosts).viewer("github.com"));
    return { code: failure._tag, sent: host.sent.length };
  }).pipe(Effect.provide(signedInBy(programs, ways, host)));
};

describe("Signing in to the hosts", () => {
  it.effect("a GitHub connection through gh uses gh's sign-in", () =>
    Effect.gen(function* () {
      const sent = yield* authorizationFor(gh({ code: 0, token: "gho_from_gh" }), {
        "github.com": { kind: "gh" },
      });
      assert.strictEqual(sent, "Bearer gho_from_gh");
    }),
  );

  it.effect("a GitHub connection with a token uses it, and never asks gh", () =>
    Effect.gen(function* () {
      const sent = yield* authorizationFor(gh({ code: 0, token: "gho_from_gh" }), {
        "github.com": token("ghp_kept"),
      });
      assert.strictEqual(sent, "Bearer ghp_kept");
    }),
  );

  it.effect("a connection through gh is signed out when gh is, whatever else could sign in", () =>
    Effect.gen(function* () {
      const out = { code: "SIGNED_OUT", sent: 0 };
      assert.deepStrictEqual(
        yield* refusedFor(gh({ code: 1, token: "" }), { "github.com": { kind: "gh" } }),
        out,
      );
      assert.deepStrictEqual(
        yield* refusedFor(gh("missing"), { "github.com": { kind: "gh" } }),
        out,
      );
    }),
  );

  it.effect(
    "a gh that hangs fails every read that waits on it, as an unanswered host, once",
    () => {
      const host = replay({ [USER]: "github/user-octocat.json" });
      const runs = { started: 0, ended: 0, hangs: true };
      const programs = Layer.succeed(Programs, {
        command: () =>
          Effect.acquireRelease(
            Effect.sync(() => {
              runs.started += 1;
              return {
                stdout: Stream.make(new TextEncoder().encode("gho_from_gh\n")),
                stderr: Stream.empty,
                exited: runs.hangs
                  ? Effect.never
                  : Effect.succeed({ kind: "exited" as const, code: 0 }),
              };
            }),
            () =>
              Effect.sync(() => {
                runs.ended += 1;
              }),
          ),
      });
      return Effect.gen(function* () {
        const hosts = yield* Hosts;
        const read = Effect.forkChild(Effect.flip(hosts.viewer("github.com")));
        const reads = [yield* read, yield* read];
        yield* TestClock.adjust("30 seconds");
        for (const each of reads)
          assert.strictEqual((yield* Fiber.join(each))._tag, "HOST_UNREACHABLE");
        assert.deepStrictEqual(runs, { started: 1, ended: 1, hangs: true });
        assert.strictEqual(host.sent.length, 0);
        runs.hangs = false;
        assert.strictEqual((yield* hosts.viewer("github.com")).name, "octocat");
      }).pipe(Effect.provide(signedInBy(programs, { "github.com": { kind: "gh" } }, host)));
    },
  );

  it.effect("a host with no connection is signed out, and asks nothing of it", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* refusedFor(gh({ code: 0, token: "gho_from_gh" }), {}), {
        code: "SIGNED_OUT",
        sent: 0,
      });
    }),
  );

  it.effect("Bitbucket signs in with the account's email and API token, as Basic", () => {
    const host = replay({
      "https://api.bitbucket.org/2.0/user": { body: '{"uuid":"{1}","display_name":"Ada"}' },
    });
    return Effect.gen(function* () {
      yield* (yield* Hosts).viewer("bitbucket.org");
      assert.strictEqual(
        host.sent[0]?.headers.authorization,
        `Basic ${btoa("ada@example.com:ATATT")}`,
      );
    }).pipe(Effect.provide(signedInBy(gh("missing"), { "bitbucket.org": ada("ATATT") }, host)));
  });

  // A refusal as Bitbucket writes one (`error.message`), built here with the token in it.
  it.effect("a Bitbucket refusal never repeats the API token, raw or encoded", () => {
    const basic = btoa("ada@example.com:ATATT-raw");
    const host = replay({
      "https://api.bitbucket.org/2.0/user": {
        status: 403,
        body: JSON.stringify({ error: { message: `Token ATATT-raw (${basic}) lacks a scope` } }),
      },
    });
    return Effect.gen(function* () {
      const failure = yield* Effect.flip((yield* Hosts).viewer("bitbucket.org"));
      assert.isTrue(failure._tag === "HOST_REFUSED" && failure.said.includes("lacks a scope"));
      assert.notInclude(failure.message, "ATATT-raw");
      assert.notInclude(failure.message, basic);
    }).pipe(Effect.provide(signedInBy(gh("missing"), { "bitbucket.org": ada("ATATT-raw") }, host)));
  });

  it.effect("a limit on Bitbucket's light read pauses its other background reads", () => {
    const repo = { host: "bitbucket.org", owner: "acme", name: "site" } as const;
    const fields = "values.id,values.title,values.state,values.draft,values.updated_on";
    const host = replay({
      [`https://api.bitbucket.org/2.0/repositories/acme/site/pullrequests?pagelen=50&fields=${fields}&q=id%3D1`]:
        { status: 429, body: "Rate limit for this resource has been exceeded" },
    });
    return Effect.gen(function* () {
      const hosts = yield* Hosts;
      const light = yield* Effect.flip(hosts.prBadges([{ repo, number: 1 }]));
      assert.strictEqual(light._tag, "RATE_LIMITED");
      const next = yield* Effect.flip(hosts.read({ repo, number: 1 }));
      assert.strictEqual(next._tag, "RATE_LIMITED");
      assert.lengthOf(host.sent, 1);
    }).pipe(Effect.provide(signedInBy(gh("missing"), { "bitbucket.org": ada("ATATT") }, host)));
  });

  it.effect(
    "a sign-in whose scopes lack repo fails its check and a new connection, never viewer",
    () => {
      const host = replay({
        [USER]: {
          file: "github/user-octocat.json",
          headers: { "x-oauth-scopes": "public_repo, gist" },
        },
      });
      return Effect.gen(function* () {
        const hosts = yield* Hosts;
        // What Watch asks before each step: who Code is, whatever it may do.
        assert.deepStrictEqual(yield* hosts.viewer("github.com"), {
          id: "583231",
          name: "octocat",
        });
        const checked = yield* Effect.flip(hosts.account("github.com"));
        assert.strictEqual(checked._tag, "TOKEN_PERMISSIONS");
        assert.strictEqual(checked.message, "This GitHub token lacks repo, which Code needs.");
        const cli = yield* Effect.flip(hosts.identify("github.com", { kind: "gh" }));
        assert.strictEqual(cli.message, "The GitHub CLI's sign-in lacks repo, which Code needs.");
        assert.include(cli.guidance ?? "", "gh auth refresh");
        assert.notInclude(`${cli.message} ${cli.guidance}`, "token");
      }).pipe(
        Effect.provide(
          signedInBy(gh({ code: 0, token: "gho_cli" }), { "github.com": token("t") }, host),
        ),
      );
    },
  );

  it.effect("an account is read once per sign-in", () => {
    const host = replay({ [USER]: "github/user-octocat.json" });
    return Effect.gen(function* () {
      const hosts = yield* Hosts;
      yield* hosts.viewer("github.com");
      yield* hosts.viewer("github.com");
      assert.strictEqual(host.sent.length, 1);
    }).pipe(Effect.provide(signedInBy(gh("missing"), { "github.com": token("t") }, host)));
  });
});
