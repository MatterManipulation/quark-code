// Replace refs: the person's repository reads as their own Git reads it, in
// their commit, its hooks and Code's ordinary reads; only the reads that
// decide whose a commit is read history as it is (`RAW_HISTORY`).
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Git, RAW_HISTORY } from "../../../src/domain/git/git.ts";
import { Trust } from "../../../src/domain/trust.ts";
import { nodePrograms } from "../node-programs.ts";
import { clone, repo, sh, tempDir } from "../testing.ts";

/** Git over a Trust that trusts the repository and exactly `digests` of its own. */
const trusting = (digests: Set<string>) =>
  Layer.fresh(Git.layer).pipe(
    Layer.provide(
      Layer.succeed(
        Trust,
        Trust.of({
          trusts: () => Effect.succeed(true),
          madeFrom: () => Effect.succeed(true),
          settings: () => Effect.succeed(digests),
        }),
      ),
    ),
    Layer.provideMerge(nodePrograms),
  );

it.effect(
  "a commit made as the person, its hook and Code's reads see a replace ref as the terminal does; whose a commit is reads none",
  () =>
    Effect.gen(function* () {
      const at = yield* clone(yield* repo({ "README.md": "original\n" }));
      // The person replaces README's content in history, on purpose.
      const original = (yield* sh(at, "rev-parse", "HEAD:README.md")).trim();
      writeFileSync(join(at, "replacement"), "replaced\n");
      const replacement = (yield* sh(at, "hash-object", "-w", "replacement")).trim();
      yield* sh(at, "replace", original, replacement);
      const terminal = yield* sh(at, "show", "HEAD:README.md");
      assert.strictEqual(terminal, "replaced\n");
      const seen = join(yield* tempDir, "seen");
      const hook = join(at, ".git", "hooks", "pre-commit");
      writeFileSync(hook, `#!/bin/sh\ngit show HEAD:README.md > '${seen}'\n`);
      chmodSync(hook, 0o755);
      const digests = new Set<string>();
      const layer = trusting(digests);
      yield* Effect.gen(function* () {
        const git = yield* Git;
        // The person trusts what the clone has of its own now, the hook included.
        for (const each of yield* git.settings(at, "app")) digests.add(each.digest);
        const call = { cwd: at, repository: "app" } as const;
        assert.strictEqual(yield* git.read(["cat-file", "-p", "HEAD:README.md"], call), terminal);
        assert.strictEqual(
          yield* git.read(["cat-file", "-p", "HEAD:README.md"], { ...call, env: RAW_HISTORY }),
          "original\n",
        );
        yield* git.run(["commit", "--quiet", "--allow-empty", "-m", "mine"], {
          ...call,
          kind: "commit",
          asPerson: true,
        });
      }).pipe(Effect.provide(layer));
      assert.strictEqual(readFileSync(seen, "utf8"), terminal);
    }).pipe(Effect.scoped),
);
