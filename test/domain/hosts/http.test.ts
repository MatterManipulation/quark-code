import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Http } from "../../../src/domain/hosts/http.ts";

/** A server of the test's own on this computer, closed with the scope. */
const serving = (handle: Parameters<typeof createServer>[1]) =>
  Effect.acquireRelease(
    Effect.callback<Server>((resume) => {
      const server = createServer(handle);
      server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)));
    }),
    (server) => Effect.sync(() => server.close()),
  ).pipe(Effect.map((server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`));

const send = (url: string, maxBytes = 1024, body?: string) =>
  Effect.gen(function* () {
    return yield* (yield* Http).send(
      {
        method: body === undefined ? "GET" : "POST",
        url,
        headers: { "x-ask": "1" },
        ...(body === undefined ? {} : { body }),
      },
      maxBytes,
    );
  }).pipe(Effect.provide(Http.layer));

describe("Code's HTTP requests", () => {
  it.live("sends the headers and body and answers the status, headers and text", () =>
    Effect.gen(function* () {
      const base = yield* serving((request, response) => {
        let sent = "";
        request.on("data", (chunk) => {
          sent += chunk;
        });
        request.on("end", () => {
          response.writeHead(201, {
            "X-Seen": `${request.headers["x-ask"]} ${request.headers["content-type"]}`,
          });
          response.end(`got ${sent}`);
        });
      });
      const answer = yield* send(base, 1024, '{"a":1}');
      assert.strictEqual(answer.status, 201);
      assert.strictEqual(answer.headers["x-seen"], "1 application/json");
      assert.strictEqual(answer.text, 'got {"a":1}');
    }),
  );

  it.live("never follows a redirect: the redirect itself is the answer", () =>
    Effect.gen(function* () {
      let followed = false;
      const base = yield* serving((request, response) => {
        if (request.url === "/elsewhere") followed = true;
        response.writeHead(302, { location: "/elsewhere" });
        response.end();
      });
      const answer = yield* send(base);
      assert.strictEqual(answer.status, 302);
      assert.isFalse(followed);
    }),
  );

  it.live("an answer past the limit fails rather than being read whole", () =>
    Effect.gen(function* () {
      const base = yield* serving((_request, response) => response.end("x".repeat(5000)));
      const failure = yield* Effect.flip(send(base, 1000));
      assert.strictEqual(failure._tag, "Caught");
      assert.strictEqual((yield* send(base, 5000)).text.length, 5000);
    }),
  );
});
