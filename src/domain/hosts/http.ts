// One HTTP request, as Code sends its hosts': a redirect is never followed,
// the answer's body is read to a limit, and the request ends with its caller.
// Node's `fetch` does the work; a quark's backend shares only Effect's core
// modules with Matter, so Effect's HTTP client isn't one it can use.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Caught } from "../coded.ts";

const decoder = new TextDecoder();
const EMPTY_BYTES = new Uint8Array(0);

export interface HttpRequest {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly url: string;
  /** By lowercase name. */
  readonly headers: Readonly<Record<string, string>>;
  /** JSON, already written. */
  readonly body?: string;
}

export interface HttpAnswer {
  readonly status: number;
  /** By lowercase name. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly text: string;
  /** The body went past the limit and was read only that far (`past: "cut"`). */
  readonly cut?: true;
}

export class Http extends Context.Service<
  Http,
  {
    /** Fails with whatever stopped it: no answer, or one past `maxBytes`
     * unless `past` is `cut`, which answers what came before the limit. */
    readonly send: (
      request: HttpRequest,
      maxBytes: number,
      past?: "fail" | "cut",
    ) => Effect.Effect<HttpAnswer, Caught>;
  }
>()("@matter/code/Http") {
  static readonly layer = Layer.succeed(Http, {
    send: Effect.fn(function* (request, maxBytes, past = "fail") {
      return yield* Effect.acquireUseRelease(
        Effect.sync(() => new AbortController()),
        (controller) =>
          Effect.gen(function* () {
            const response = yield* Effect.tryPromise({
              try: () =>
                fetch(request.url, {
                  method: request.method,
                  headers: {
                    ...request.headers,
                    ...(request.body === undefined ? {} : { "content-type": "application/json" }),
                  },
                  ...(request.body === undefined ? {} : { body: request.body }),
                  redirect: "manual",
                  signal: controller.signal,
                }),
              catch: (cause) => new Caught({ cause }),
            }).pipe(Effect.onInterrupt(() => Effect.sync(() => controller.abort())));
            const chunks: Uint8Array[] = [];
            let size = 0;
            let cut = false;
            if (response.body !== null) {
              const body = response.body;
              let done = false;
              yield* Effect.acquireUseRelease(
                Effect.sync(() => body[Symbol.asyncIterator]()),
                (iterator) =>
                  Effect.gen(function* () {
                    while (true) {
                      const next = yield* Effect.tryPromise({
                        try: () => iterator.next(),
                        catch: (cause) => new Caught({ cause }),
                      }).pipe(
                        Effect.tapError(() =>
                          Effect.sync(() => {
                            done = true;
                          }),
                        ),
                        Effect.onInterrupt(() => Effect.sync(() => controller.abort())),
                      );
                      if (next.done) {
                        done = true;
                        break;
                      }
                      if (size + next.value.byteLength > maxBytes) {
                        if (past === "fail")
                          return yield* new Caught({
                            cause: new Error(`The answer passed ${maxBytes} bytes`),
                          });
                        chunks.push(next.value.subarray(0, maxBytes - size));
                        cut = true;
                        break;
                      }
                      size += next.value.byteLength;
                      chunks.push(next.value);
                    }
                  }),
                (iterator) => {
                  const close = iterator.return?.bind(iterator);
                  if (done || close === undefined) return Effect.void;
                  // AsyncIteratorClose preserves the body's thrown refusal.
                  return Effect.tryPromise({
                    try: () => close(),
                    catch: (cause) => new Caught({ cause }),
                  }).pipe(Effect.catch(() => Effect.void));
                },
              );
            }
            const bytes =
              chunks.length === 0
                ? EMPTY_BYTES
                : chunks.length === 1
                  ? (chunks[0] as Uint8Array)
                  : Buffer.concat(chunks);
            return {
              status: response.status,
              headers: Object.fromEntries(response.headers),
              text: decoder.decode(bytes),
              ...(cut ? { cut: true as const } : {}),
            };
          }),
        (controller) => Effect.sync(() => controller.abort()),
      );
    }),
  });
}
