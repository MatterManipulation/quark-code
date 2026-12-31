// Node's own processes as `Programs`, for tests: production binds `Programs`
// to Matter's `Processes` (`src/domain/bindings.ts`).
// Not over the kit's `testProcesses`: that never finishes closing while a
// program still runs, as a setup nobody waits for does, and it starts programs
// without ELECTRON_RUN_AS_NODE, so `process.execPath` would be Electron.
import { spawn } from "node:child_process";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { CodedError } from "../../src/domain/coded.ts";
import {
  type Ended,
  type Program,
  type ProgramOptions,
  Programs,
} from "../../src/domain/programs.ts";

export class ProgramNotStarted extends CodedError<ProgramNotStarted>()("PROGRAM_NOT_STARTED", {
  fields: { command: Schema.String, cause: Schema.Defect() },
  message: ({ command }) => `${command} didn't start.`,
}) {}

const isWindows = process.platform === "win32";

/** Ends the whole group a program leads: its process group on macOS and
 * Linux, its process tree on Windows. */
function endGroup(pid: number) {
  if (isWindows) {
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // The group has already ended.
  }
}

/** Reads `readable` into `queue` from the moment the program starts: Node
 * discards what a finished program printed that no one was reading yet. */
function listen(readable: NodeJS.ReadableStream, queue: Queue.Queue<Uint8Array, Cause.Done>) {
  readable.on("data", (chunk: Buffer) => Queue.offerUnsafe(queue, new Uint8Array(chunk)));
  readable.once("end", () => Queue.endUnsafe(queue));
  readable.once("close", () => Queue.endUnsafe(queue));
  readable.once("error", () => Queue.endUnsafe(queue));
}

function nodeCommand(file: string, args: readonly string[], options?: ProgramOptions) {
  const started = Effect.gen(function* () {
    const stdout = yield* Queue.unbounded<Uint8Array, Cause.Done>();
    const stderr = yield* Queue.unbounded<Uint8Array, Cause.Done>();
    return yield* Effect.callback<
      { program: Program; end: Effect.Effect<void> },
      ProgramNotStarted
    >((resume) => {
      const env: Record<string, string> = {};
      for (const [key, value] of Object.entries({ ...process.env, ...options?.env }))
        if (value !== undefined) env[key] = value;
      // A group of its own (and, as a session, no terminal to prompt on).
      const child = spawn(file, [...args], {
        cwd: options?.cwd,
        env,
        detached: !isWindows,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
      // A program may end before it has read it all.
      child.stdin.on("error", () => {});
      child.stdin.end(options?.input);
      listen(child.stdout, stdout);
      listen(child.stderr, stderr);
      const closed = Deferred.makeUnsafe<Ended>();
      child.once("close", (code, signal) =>
        Deferred.doneUnsafe(
          closed,
          Exit.succeed(
            code === null
              ? { kind: "signalled", signal: signal ?? "SIGKILL" }
              : { kind: "exited", code },
          ),
        ),
      );
      child.once("error", (cause) =>
        resume(Effect.fail(new ProgramNotStarted({ command: file, cause }))),
      );
      child.once("spawn", () => {
        const pid = child.pid as number;
        resume(
          Effect.succeed({
            program: {
              stdout: Stream.fromQueue(stdout),
              stderr: Stream.fromQueue(stderr),
              exited: Deferred.await(closed),
            },
            end: Effect.suspend(() =>
              Deferred.isDoneUnsafe(closed)
                ? Effect.void
                : Effect.sync(() => endGroup(pid)).pipe(Effect.andThen(Deferred.await(closed))),
            ).pipe(Effect.asVoid),
          }),
        );
      });
    });
  });
  return Effect.acquireRelease(started, ({ end }) => end).pipe(
    Effect.map(({ program }) => program),
  );
}

export const nodePrograms = Layer.succeed(Programs, Programs.of({ command: nodeCommand }));
