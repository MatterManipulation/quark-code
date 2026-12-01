import { readdirSync, readFileSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { vi } from "vitest";
import { copyIncluded } from "../../../src/domain/worktrees/include.ts";
import { clone, gitLayer, repo, tempDir, write } from "../testing.ts";

// Pause the native copy at its boundary; all file reads and writes remain real.
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, copyFile: vi.fn(fs.copyFile) };
});

const gate = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve: () => resolve() };
};

const fixture = Effect.gen(function* () {
  const origin = yield* repo({ ".gitignore": "*.env\n", ".worktreeinclude": "*.env\n" });
  const at = yield* clone(origin);
  const worktree = yield* tempDir;
  yield* write(at, { "a.env": "first\n", "b.env": "second\n" });
  return { at, worktree };
});

describe("Included ignored files", () => {
  it.effect("finishes the ordered copy before interruption releases its owner", () =>
    Effect.gen(function* () {
      const { at, worktree } = yield* fixture;
      const native = yield* Effect.promise(() =>
        vi.importActual<typeof import("node:fs/promises")>("node:fs/promises"),
      );
      const started = gate();
      const released = gate();
      const finished = gate();
      let reached = false;
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          vi.mocked(copyFile).mockImplementationOnce(async (...args) => {
            reached = true;
            started.resolve();
            await released.promise;
            try {
              await native.copyFile(...args);
            } finally {
              finished.resolve();
            }
          }),
        ),
        () =>
          Effect.gen(function* () {
            released.resolve();
            if (reached) yield* Effect.promise(() => finished.promise);
            vi.mocked(copyFile).mockReset().mockImplementation(native.copyFile);
          }),
      );
      let atRelease: string[] = [];
      const copying = yield* Effect.acquireUseRelease(
        Effect.void,
        () => copyIncluded("app", at, worktree),
        () =>
          Effect.sync(() => {
            atRelease = readdirSync(worktree).sort();
          }),
      ).pipe(Effect.forkScoped);
      yield* Effect.promise(() => started.promise);
      // Start the interruption request before releasing the pending native copy.
      const stopping = yield* Effect.forkScoped(Fiber.interrupt(copying), {
        startImmediately: true,
      });
      released.resolve();
      yield* Effect.promise(() => finished.promise);
      yield* Fiber.join(stopping);
      assert.deepStrictEqual(readdirSync(worktree).sort(), ["a.env", "b.env"]);
      assert.strictEqual(readFileSync(join(worktree, "a.env"), "utf8"), "first\n");
      assert.strictEqual(readFileSync(join(worktree, "b.env"), "utf8"), "second\n");
      assert.deepStrictEqual(atRelease, ["a.env", "b.env"]);
    }).pipe(Effect.provide(gitLayer)),
  );

  it.effect("keeps an existing file and stops at the first exclusive-copy refusal", () =>
    Effect.gen(function* () {
      const { at, worktree } = yield* fixture;
      yield* write(at, { "c.env": "third\n" });
      yield* write(worktree, { "b.env": "already here\n" });
      const included = yield* copyIncluded("app", at, worktree);
      assert.deepStrictEqual(included, {
        copied: 1,
        problem: "b.env is in the worktree already, so it and what follows it weren't copied",
      });
      assert.deepStrictEqual(readdirSync(worktree).sort(), ["a.env", "b.env"]);
      assert.strictEqual(readFileSync(join(worktree, "a.env"), "utf8"), "first\n");
      assert.strictEqual(readFileSync(join(worktree, "b.env"), "utf8"), "already here\n");
    }).pipe(Effect.provide(gitLayer)),
  );
});
