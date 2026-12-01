// The domain's one need of the outside, bound to Matter: programs on `Processes`.
import { Processes } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { Programs } from "./programs.ts";

/** A program is given no input, so its input is closed as it starts and one
 * that reads to the end ends. A process failing while it prints is a defect
 * until Git's failure mapping owns it. */
export const programs = Layer.effect(
  Programs,
  Effect.gen(function* () {
    const processes = yield* Processes;
    return Programs.of({
      command: (file, args, options) =>
        processes.command(file, args, options).pipe(
          // A program that has already ended has no input left to close.
          Effect.tap((command) => Effect.ignore(command.end)),
          Effect.map((command) => ({
            stdout: command.stdout.pipe(Stream.orDie),
            stderr: command.stderr.pipe(Stream.orDie),
            exited: command.exited.pipe(Effect.orDie),
          })),
        ),
    });
  }),
);
