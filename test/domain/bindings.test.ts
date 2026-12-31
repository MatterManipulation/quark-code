// Programs as Matter runs them: its real broker, under Code's binding.
import { assert, describe, it } from "@effect/vitest";
import { testProcesses } from "@matter/testing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { programs } from "../../src/domain/bindings.ts";
import { Programs } from "../../src/domain/programs.ts";

const layer = programs.pipe(Layer.provide(testProcesses));

/** Runs `script` in Node, given `input`, to its end. Matter's kit runs tests in
 * Electron, which is Node only when told so, and the broker drops that word. */
const ran = (script: string, input?: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const program = yield* (yield* Programs).command(
        "env",
        ["ELECTRON_RUN_AS_NODE=1", process.execPath, "-e", script],
        input === undefined ? {} : { input },
      );
      const [stdout, stderr, ended] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(program.stdout)),
          Stream.mkString(Stream.decodeText(program.stderr)),
          program.exited,
        ],
        { concurrency: "unbounded" },
      );
      return { stdout, stderr, ended };
    }),
  );

/** Far more than a pipe holds. */
const LONG = "a line é\n".repeat(200_000);

describe("A program's input", () => {
  it.live("is closed at once when it is given none", () =>
    Effect.gen(function* () {
      const { stdout } = yield* ran("process.stdin.on('end', () => console.log('ended')).resume()");
      assert.strictEqual(stdout, "ended\n");
    }).pipe(Effect.provide(layer)),
  );

  it.live("arrives whole while the program already prints more than a pipe holds", () =>
    Effect.gen(function* () {
      const { stdout, ended } = yield* ran("process.stdin.pipe(process.stdout)", LONG);
      assert.isTrue(stdout === LONG);
      assert.deepStrictEqual(ended, { kind: "exited", code: 0 });
    }).pipe(Effect.provide(layer)),
  );

  it.live("left unread never hides how the program ended, nor its words", () =>
    Effect.gen(function* () {
      const { stderr, ended } = yield* ran("console.error('no'); process.exitCode = 3", LONG);
      assert.deepStrictEqual([stderr, ended], ["no\n", { kind: "exited", code: 3 }]);
    }).pipe(Effect.provide(layer)),
  );

  it.live("half written holds nothing up when the program's scope ends", () =>
    Effect.gen(function* () {
      const ended = yield* ran("setTimeout(() => {}, 600000)", LONG).pipe(
        Effect.timeoutOption("1 second"),
      );
      assert.strictEqual(ended._tag, "None");
    }).pipe(Effect.provide(layer)),
  );
});
