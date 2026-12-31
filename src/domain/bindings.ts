// The domain's one need of the outside, bound to Matter: programs on `Processes`.
import { Processes } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { Programs } from "./programs.ts";

/** A program's input is closed as it starts, or once `input` is written, so one
 * that reads to the end ends. A process failing while it prints is a defect
 * until Git's failure mapping owns it. */
export const programs = Layer.effect(
  Programs,
  Effect.gen(function* () {
    const processes = yield* Processes;
    return Programs.of({
      command: (file, args, { input, ...options } = {}) =>
        processes.command(file, args, options).pipe(
          Effect.tap((command) =>
            input === undefined
              ? // A program that has already ended has no input left to close.
                Effect.ignore(command.end)
              : // Beside its output, which it may print before it has read it all.
                // One that ends first says why itself, by its exit and words; and
                // input cut short is never closed, or it would read as the whole.
                Effect.forkScoped(Effect.ignore(Effect.andThen(command.write(input), command.end))),
          ),
          Effect.map((command) => ({
            stdout: command.stdout.pipe(Stream.orDie),
            stderr: command.stderr.pipe(Stream.orDie),
            exited: command.exited.pipe(Effect.orDie),
          })),
        ),
    });
  }),
);
