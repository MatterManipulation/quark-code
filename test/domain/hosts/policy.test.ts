import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import { type Credential, graphqlLimited, send } from "../../../src/domain/hosts/api.ts";
import { Http } from "../../../src/domain/hosts/http.ts";
import { fallbackCooldownMs, HostPolicy, Interactive } from "../../../src/domain/hosts/policy.ts";
import { replay } from "../testing.ts";

const github: Credential = {
  host: "github.com",
  authorization: Redacted.make("Bearer test"),
  secrets: [Redacted.make("test")],
};
const bitbucket: Credential = {
  host: "bitbucket.org",
  authorization: Redacted.make("Basic dGVzdA=="),
  secrets: [Redacted.make("dGVzdA==")],
};
const PULL = "https://api.github.com/repos/cli/cli/pulls/1";
const Body = Schema.Struct({ number: Schema.Int });
const read = (credential: Credential = github, path = "/repos/cli/cli/pulls/1") =>
  send(credential, "GET", path, Body);
const asked = <A, E, R>(each: Effect.Effect<A, E, R>) =>
  Effect.provideService(each, Interactive, true);
const withPolicy = <A, E>(
  effect: Effect.Effect<A, E, Http | HostPolicy>,
  layer: Layer.Layer<Http>,
) => effect.pipe(Effect.provide(Layer.merge(layer, HostPolicy.layer)));

describe("Every host request", () => {
  it.effect(
    "after a refusal for limits, waits 30 s doubling to 15 min, the person's own still going",
    () => {
      const host = replay({ [PULL]: { status: 429, body: "{}" } });
      return withPolicy(
        Effect.gen(function* () {
          const first = yield* Effect.flip(read());
          assert.deepInclude(first, { _tag: "RATE_LIMITED", retryAt: 30_000 });
          // Paused: a background read isn't sent.
          const paused = yield* Effect.flip(read());
          assert.deepInclude(paused, { _tag: "RATE_LIMITED", retryAt: 30_000 });
          assert.lengthOf(host.sent, 1);
          // The person's own goes out; refused inside the wait, it is the same incident.
          const second = yield* Effect.flip(asked(read()));
          assert.deepInclude(second, { _tag: "RATE_LIMITED", retryAt: 30_000 });
          assert.lengthOf(host.sent, 2);
          // Refused again once the wait has passed, it doubles.
          yield* TestClock.adjust("30 seconds");
          assert.deepInclude(yield* Effect.flip(read()), { retryAt: 90_000 });
          assert.lengthOf(host.sent, 3);
          assert.strictEqual(fallbackCooldownMs(12), 15 * 60_000);
        }),
        host.layer,
      );
    },
  );

  it.effect(
    "counts requests refused together once, and keeps the latest time the host names",
    () => {
      const at = (path: string) => `https://api.github.com${path}`;
      const host = replay({
        [PULL]: { status: 429, body: "{}" },
        [at("/two")]: { status: 429, body: "{}" },
        [at("/three")]: { status: 429, headers: { "retry-after": "120" }, body: "{}" },
      });
      return withPolicy(
        Effect.gen(function* () {
          const together = (paths: readonly string[]) =>
            Effect.forEach(paths, (path) => Effect.flip(asked(read(github, path))), {
              concurrency: paths.length,
            });
          yield* together(["/repos/cli/cli/pulls/1", "/two", "/two", "/two"]);
          assert.deepInclude(yield* Effect.flip(read()), { retryAt: 30_000 });
          yield* together(["/three", "/two"]);
          assert.deepInclude(yield* Effect.flip(read()), { retryAt: 120_000 });
        }),
        host.layer,
      );
    },
  );

  it.effect("pauses until the time the host names, for that host and account alone", () => {
    const host = replay({
      [PULL]: { status: 429, headers: { "retry-after": "120" }, body: "{}" },
      "https://api.bitbucket.org/2.0/repositories/a/b/pullrequests/1": { body: '{"number":1}' },
    });
    return withPolicy(
      Effect.gen(function* () {
        assert.deepInclude(yield* Effect.flip(read()), { retryAt: 120_000 });
        yield* read(bitbucket, "/repositories/a/b/pullrequests/1");
        yield* TestClock.adjust("119 seconds");
        assert.strictEqual((yield* Effect.flip(read()))._tag, "RATE_LIMITED");
        assert.lengthOf(host.sent, 2);
        yield* TestClock.adjust("1 second");
        yield* Effect.flip(read());
        assert.lengthOf(host.sent, 3);
      }),
      host.layer,
    );
  });

  it.effect("pauses on GraphQL's own word that it limited Code, until the quota resets", () => {
    // GitHub's GraphQL answers a spent quota as HTTP 200 with a typed error.
    const host = replay({
      "POST https://api.github.com/graphql": {
        headers: {
          "x-ratelimit-resource": "graphql",
          "x-ratelimit-limit": "5000",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "1800",
        },
        body: JSON.stringify({
          errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded for user ID 1." }],
        }),
      },
      [PULL]: { body: '{"number":1}' },
    });
    const ask = send(github, "POST", "/graphql", Schema.Unknown, {});
    return withPolicy(
      Effect.gen(function* () {
        assert.deepInclude(yield* Effect.flip(ask), {
          _tag: "RATE_LIMITED",
          retryAt: 1_800_000,
          maybeDone: true,
        });
        // Paused for that account: a background request isn't sent.
        assert.deepInclude(yield* Effect.flip(read()), { _tag: "RATE_LIMITED" });
        assert.lengthOf(host.sent, 1);
        // The person's own goes out, where a quota is left.
        assert.strictEqual((yield* asked(read())).body.number, 1);
        assert.lengthOf(host.sent, 2);
      }),
      host.layer,
    );
  });

  it("reads T3's other signals of a GraphQL limit, and no other error as one", () => {
    const said = (message: string) => ({ errors: [{ message }] });
    assert.isTrue(graphqlLimited({}, said("API rate limit already exceeded for user ID 1.")));
    assert.isTrue(graphqlLimited({ "x-ratelimit-remaining": "0" }, said("Something failed")));
    assert.isFalse(graphqlLimited({}, said("Could not resolve to a PullRequest")));
    assert.isFalse(graphqlLimited({ "x-ratelimit-remaining": "0" }, { data: {} }));
  });

  it.effect("leaves GitHub's last tenth of a quota to the person's own requests", () => {
    // GitHub's quota headers, as it sends them with every answer.
    const host = replay({
      [PULL]: {
        headers: {
          "x-ratelimit-resource": "core",
          "x-ratelimit-limit": "5000",
          "x-ratelimit-remaining": "499",
          "x-ratelimit-reset": "3600",
        },
        body: '{"number":1}',
      },
      "POST https://api.github.com/graphql": { body: '{"number":2}' },
    });
    return withPolicy(
      Effect.gen(function* () {
        yield* read();
        const refused = yield* Effect.flip(read());
        assert.deepInclude(refused, { _tag: "RATE_LIMITED", retryAt: 3_600_000 });
        assert.lengthOf(host.sent, 1);
        // Another quota, and the person's own, still go.
        yield* send(github, "POST", "/graphql", Body, {});
        yield* asked(read());
        assert.lengthOf(host.sent, 3);
        // Once the quota's window resets, background reads go again.
        yield* TestClock.adjust("1 hour");
        yield* read();
        assert.lengthOf(host.sent, 4);
      }),
      host.layer,
    );
  });

  it.effect("sends GitHub a read's last ETag, and reads an unchanged answer from it", () => {
    let unchanged = false;
    const answers = replay({
      [PULL]: {
        headers: { etag: 'W/"one"', link: '<https://api.github.com/next>; rel="next"' },
        body: '{"number":7}',
      },
    });
    const host = Layer.succeed(Http, {
      send: (request, max) =>
        unchanged
          ? Effect.succeed({ status: 304, headers: {}, text: "" })
          : Effect.flatMap(Http, (http) => http.send(request, max)).pipe(
              Effect.provide(answers.layer),
            ),
    });
    return withPolicy(
      Effect.gen(function* () {
        assert.strictEqual((yield* read()).body.number, 7);
        assert.isUndefined(answers.sent[0]?.headers["if-none-match"]);
        unchanged = true;
        const again = yield* read();
        assert.strictEqual(again.body.number, 7);
        // A 304 carries no Link: the next page is the one the answer named.
        assert.include(again.headers.link ?? "", 'rel="next"');
        unchanged = false;
        yield* read();
        assert.strictEqual(answers.sent[1]?.headers["if-none-match"], 'W/"one"');
      }),
      host,
    );
  });

  it.effect("asks again whole for an answer that may change under the same ETag", () => {
    const answers = replay({ [PULL]: { headers: { etag: 'W/"open"' }, body: '{"number":7}' } });
    return withPolicy(
      Effect.gen(function* () {
        // An open pull request: GitHub works out its mergeability under the same ETag.
        const open = () =>
          send(github, "GET", "/repos/cli/cli/pulls/1", Body, undefined, () => false);
        yield* open();
        yield* open();
        assert.isUndefined(answers.sent[1]?.headers["if-none-match"]);
      }),
      answers.layer,
    );
  });

  it.effect("runs at most 8 at once to GitHub and 4 to Bitbucket", () =>
    Effect.gen(function* () {
      let release = yield* Deferred.make<void>();
      let running = 0;
      let most = 0;
      const host = Layer.succeed(Http, {
        send: () =>
          Effect.gen(function* () {
            running += 1;
            most = Math.max(most, running);
            const held = release;
            yield* Deferred.await(held);
            running -= 1;
            return { status: 200, headers: {}, text: '{"number":1}' };
          }),
      });
      for (const [credential, path, limit] of [
        [github, "/repos/cli/cli/pulls/1", 8],
        [bitbucket, "/repositories/a/b/pullrequests/1", 4],
      ] as const) {
        most = 0;
        release = yield* Deferred.make<void>();
        const reads = yield* Effect.forkChild(
          withPolicy(
            Effect.all(
              Array.from({ length: 12 }, () => read(credential, path)),
              { concurrency: "unbounded" },
            ),
            host,
          ),
        );
        yield* Effect.yieldNow;
        for (let tick = 0; tick < 20; tick += 1) yield* Effect.yieldNow;
        assert.strictEqual(most, limit);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(reads);
      }
    }),
  );

  it.effect(
    "sends none of those waiting for a slot past a limit a host said meanwhile: Bitbucket's Retry-After, GitHub's reserve",
    () =>
      Effect.gen(function* () {
        for (const [credential, path, slots, answer] of [
          [
            bitbucket,
            "/repositories/a/b/pullrequests/1",
            4,
            { status: 429, headers: { "retry-after": "60" }, text: "{}" },
          ],
          [
            github,
            "/repos/cli/cli/pulls/1",
            8,
            {
              status: 200,
              headers: {
                "x-ratelimit-resource": "core",
                "x-ratelimit-limit": "5000",
                "x-ratelimit-remaining": "100",
                "x-ratelimit-reset": "3600",
              },
              text: '{"number":1}',
            },
          ],
        ] as const) {
          const release = yield* Deferred.make<void>();
          let sent = 0;
          const host = Layer.succeed(Http, {
            send: () =>
              Effect.gen(function* () {
                sent += 1;
                yield* Deferred.await(release);
                return answer;
              }),
          });
          // Every slot taken, and one more admitted while none was paused.
          const reads = yield* Effect.forkChild(
            withPolicy(
              Effect.all(
                Array.from({ length: slots + 1 }, () => Effect.result(read(credential, path))),
                { concurrency: "unbounded" },
              ),
              host,
            ),
          );
          for (let tick = 0; tick < 20; tick += 1) yield* Effect.yieldNow;
          assert.strictEqual(sent, slots);
          // The answers say the host's limit: the one waiting never goes.
          yield* Deferred.succeed(release, undefined);
          const ended = yield* Fiber.join(reads);
          assert.strictEqual(sent, slots, credential.host);
          const last = ended.at(-1);
          assert.strictEqual(
            last?._tag === "Failure" ? last.failure._tag : last?._tag,
            "RATE_LIMITED",
            credential.host,
          );
        }
      }),
  );
});
