import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { Diffs } from "../../src/domain/diffs/diffs.ts";
import { Comparison, type DiffFile } from "../../src/domain/diffs/shapes.ts";
import { Git } from "../../src/domain/git/git.ts";
import { Programs } from "../../src/domain/programs.ts";
import { PORTS, Worktree } from "../../src/domain/thread.ts";
import { tempDir, untrusted } from "../domain/testing.ts";

it.effect("interrupted file reads stop their Git before awaiting its cleanup acknowledgement", () =>
  Effect.gen(function* () {
    const started = yield* Queue.bounded<void>(2);
    const stopped = yield* Queue.bounded<void>(2);
    const acknowledged = yield* Deferred.make<void>();
    let running = 0;
    let ended = 0;
    const programs = Layer.succeed(Programs, {
      command: (_file, args) =>
        args.includes("cat-file")
          ? Effect.acquireRelease(
              Effect.gen(function* () {
                running++;
                yield* Queue.offer(started, undefined);
                return { stdout: Stream.never, stderr: Stream.never, exited: Effect.never };
              }),
              () =>
                Effect.gen(function* () {
                  running--;
                  yield* Queue.offer(stopped, undefined);
                  yield* Deferred.await(acknowledged);
                  ended++;
                }),
            )
          : Effect.succeed({
              stdout: Stream.make(
                new TextEncoder().encode(args.includes("--version") ? "git version 2.50.0\n" : ""),
              ),
              stderr: Stream.empty,
              exited: Effect.succeed({ kind: "exited" as const, code: 0 }),
            }),
    });
    const layer = Diffs.layer.pipe(
      Layer.provide(Git.layer.pipe(Layer.provide([programs, untrusted]))),
    );
    const path = yield* tempDir;
    const worktree = new Worktree({
      repositoryId: "app",
      repository: "app",
      clone: path,
      path,
      branch: "code/app",
      base: "a".repeat(40),
      start: null,
      port: PORTS.from,
    });
    const comparison = new Comparison({
      repository: "app",
      from: "a".repeat(40),
      to: "b".repeat(40),
    });
    const reads = yield* Effect.gen(function* () {
      const diffs = yield* Diffs;
      return yield* Effect.forEach(["a.ts", "b.ts"], (path) =>
        Effect.forkScoped(
          diffs.file(
            worktree,
            comparison,
            {
              path,
              from: null,
              status: "modified",
              kind: "text",
              additions: 1,
              deletions: 1,
              pair: "a>b",
              test: false,
            } satisfies DiffFile,
            "shown",
          ),
        ),
      );
    }).pipe(Effect.provide(layer));
    yield* Queue.take(started);
    yield* Queue.take(started);
    expect(running).toBe(2);
    const cancelling = yield* Effect.forEach(reads, (read) =>
      Effect.forkScoped(Fiber.interrupt(read)),
    );
    yield* Queue.take(stopped);
    yield* Queue.take(stopped);
    expect(running).toBe(0);
    expect(ended).toBe(0);
    expect(reads.every((read) => read.pollUnsafe() === undefined)).toBe(true);
    yield* Deferred.succeed(acknowledged, undefined);
    yield* Effect.forEach(cancelling, Fiber.join);
    expect(ended).toBe(2);
  }),
);
