// The tests' programs keep all a program printed, as Matter's `Processes` does.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { Programs } from "../../src/domain/programs.ts";
import { nodePrograms } from "./node-programs.ts";

describe("A program the tests start", () => {
  it.effect("keeps what it printed for a read that starts after it ended", () =>
    Effect.gen(function* () {
      const programs = yield* Programs;
      const program = yield* programs.command(process.execPath, [
        "-e",
        "process.stdout.write('port 4100'); process.stderr.write('warned')",
      ]);
      // Node discards a finished child's unread output: here the read comes after.
      yield* program.exited;
      const read = (output: Stream.Stream<Uint8Array>) =>
        Stream.mkString(Stream.decodeText(output));
      assert.strictEqual(yield* read(program.stdout), "port 4100");
      assert.strictEqual(yield* read(program.stderr), "warned");
    }).pipe(Effect.scoped, Effect.provide(nodePrograms)),
  );
});
