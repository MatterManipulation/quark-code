// The hooks the person's commit and push run are trusted as Git finds them:
// in the folder Git itself says it runs hooks from, every form of
// `core.hooksPath` included, each file by its bytes; a folder too large to
// check is refused, never trusted by its name.
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { delimiter, join, relative } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Git } from "../../../src/domain/git/git.ts";
import { folderOf } from "../../../src/domain/git/hooks.ts";
import { Trust } from "../../../src/domain/trust.ts";
import { nodePrograms } from "../node-programs.ts";
import { clone, failureOf, repo, sh, tempDir } from "../testing.ts";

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

const hook = (folder: string, name: string, script: string) => {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), `#!/bin/sh\n${script}\n`);
  chmodSync(join(folder, name), 0o755);
};

/** A hook at a folder named by raw bytes, as Git reads a name. */
const hookAt = (folder: Buffer, name: string, script: string) => {
  mkdirSync(folder, { recursive: true });
  const path = Buffer.concat([folder, Buffer.from(`/${name}`)]);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
};

/** The person trusts what `at` has of its own now, then an agent writes a
 * pre-commit hook in `folder`: what the person's commit then does. */
const trustedThenHooked = (at: string, folder: Buffer, marker: string) =>
  Effect.gen(function* () {
    const digests = new Set<string>();
    const layer = trusting(digests);
    for (const each of yield* Effect.flatMap(Git, (git) => git.settings(at, "app")).pipe(
      Effect.provide(layer),
    ))
      digests.add(each.digest);
    hookAt(folder, "pre-commit", `touch '${marker}'`);
    return yield* Effect.exit(commit(at).pipe(Effect.provide(layer)));
  });

/** The person's own commit in `at`, as Code runs it. */
const commit = (at: string) =>
  Effect.flatMap(Git, (git) =>
    git.run(["commit", "--quiet", "--allow-empty", "-m", "mine"], {
      cwd: at,
      repository: "app",
      kind: "commit",
      asPerson: true,
    }),
  );

describe("The hooks Code trusts", () => {
  it.effect("are where Git runs them, a hooks path written ~user/ included", () =>
    Effect.gen(function* () {
      const at = yield* clone(yield* repo());
      const folder = join(yield* tempDir, "hooks");
      mkdirSync(folder);
      // Git expands ~user/ as it expands ~/: the folder is under the person's home's parent.
      yield* sh(
        at,
        "config",
        "core.hooksPath",
        `~${userInfo().username}/${relative(homedir(), folder)}`,
      );
      const digests = new Set<string>();
      const layer = trusting(digests);
      // The person trusts what there is now: the setting, and no hook.
      for (const each of yield* Effect.flatMap(Git, (git) => git.settings(at, "app")).pipe(
        Effect.provide(layer),
      ))
        digests.add(each.digest);
      // An agent then writes a hook there.
      const marker = join(folder, "..", "ran");
      hook(folder, "pre-commit", `touch '${marker}'`);
      const refused = failureOf(yield* Effect.exit(commit(at).pipe(Effect.provide(layer))));
      assert.deepInclude(refused, { _tag: "GIT_SETTINGS_UNTRUSTED", keys: ["hooks/pre-commit"] });
      assert.isFalse(existsSync(marker));
    }),
  );

  it.effect("are where Git runs them, a hooks path ending in a space or a newline included", () =>
    Effect.gen(function* () {
      for (const end of [" ", "\n"]) {
        const at = yield* clone(yield* repo());
        const base = join(yield* tempDir, "hooks");
        // The folder without its last byte is there too, empty: the one a trimmed name reads.
        mkdirSync(base);
        yield* sh(at, "config", "core.hooksPath", `${base}${end}`);
        const marker = join(base, "..", "ran");
        const refused = failureOf(
          yield* trustedThenHooked(at, Buffer.from(`${base}${end}`), marker),
        );
        assert.deepInclude(refused, {
          _tag: "GIT_SETTINGS_UNTRUSTED",
          keys: ["hooks/pre-commit"],
        });
        assert.isFalse(existsSync(marker));
      }
    }),
  );

  it.effect(
    "are where Git runs them, a hooks path holding a byte that isn't text included",
    ({ skip }) =>
      Effect.gen(function* () {
        const at = yield* clone(yield* repo());
        const base = join(yield* tempDir, "hooks");
        const folder = Buffer.concat([Buffer.from(base), Buffer.from([0x80])]);
        // Probe this test's filesystem before asking Git to use a raw-byte name.
        try {
          mkdirSync(folder);
        } catch (cause) {
          if (["ENOENT", "EINVAL", "EILSEQ"].includes((cause as NodeJS.ErrnoException).code ?? ""))
            skip("This filesystem cannot create a folder whose name contains byte 0x80.");
          throw cause;
        }
        // Written as Git keeps it: the raw byte in the clone's config.
        appendFileSync(
          join(at, ".git", "config"),
          Buffer.concat([Buffer.from("[core]\n\thooksPath = "), folder, Buffer.from("\n")]),
        );
        const marker = join(base, "..", "ran");
        const ended = yield* trustedThenHooked(at, folder, marker);
        // On a platform whose paths are bytes, Code reads that folder and finds the
        // hook; elsewhere it refuses the path. Either way the hook never runs.
        const refused = failureOf(ended);
        assert.include(["GIT_SETTINGS_UNTRUSTED", "GIT_HOOKS_PATH_UNUSABLE"], refused._tag);
        if (process.platform !== "win32")
          assert.deepInclude(refused, { keys: ["hooks/pre-commit"] });
        assert.isFalse(existsSync(marker));
      }),
  );

  /** The person trusts all `at` lists of its own (nothing, if Code can't
   * list it), then commits: what that commit does. */
  const trustAllThenCommit = (at: string) =>
    Effect.gen(function* () {
      const digests = new Set<string>();
      const layer = trusting(digests);
      const listed = yield* Effect.exit(
        Effect.flatMap(Git, (git) => git.settings(at, "app")).pipe(Effect.provide(layer)),
      );
      if (listed._tag === "Success") for (const each of listed.value) digests.add(each.digest);
      return yield* Effect.exit(commit(at).pipe(Effect.provide(layer)));
    });

  // Permissions don't hold back root, nor exist as such on Windows.
  const asPlainUser = process.platform !== "win32" && process.getuid?.() !== 0;

  it.effect.skipIf(!asPlainUser)(
    "refuse a hooks folder Git can run from and Code can't list, naming it",
    () =>
      Effect.gen(function* () {
        const at = yield* clone(yield* repo());
        const folder = join(yield* tempDir, "hooks");
        const marker = join(folder, "..", "ran");
        hook(folder, "pre-commit", `touch '${marker}'`);
        yield* sh(at, "config", "core.hooksPath", folder);
        // Git can go into it and run what it names; no one can list it.
        chmodSync(folder, 0o111);
        const ended = yield* trustAllThenCommit(at).pipe(
          Effect.ensuring(Effect.sync(() => chmodSync(folder, 0o755))),
        );
        const refused = failureOf(ended);
        assert.deepInclude(refused, { _tag: "GIT_HOOKS_UNREADABLE", folder });
        assert.include(refused.message, folder);
        assert.isFalse(existsSync(marker));
      }),
  );

  it.effect.skipIf(!asPlainUser)("refuse a hook file Git can run and Code can't read", () =>
    Effect.gen(function* () {
      const at = yield* clone(yield* repo());
      const folder = join(at, ".git", "hooks");
      // A program runs with only its execute bit: Git can run it, no one can read it.
      const path = join(folder, "pre-commit");
      const program = (process.env.PATH ?? "")
        .split(delimiter)
        .filter(Boolean)
        .map((folder) => join(folder, "true"))
        .find((file) => existsSync(file));
      if (program === undefined) throw new Error("No true program on PATH.");
      copyFileSync(program, path);
      chmodSync(path, 0o111);
      const ended = yield* trustAllThenCommit(at).pipe(
        Effect.ensuring(Effect.sync(() => chmodSync(path, 0o755))),
      );
      assert.deepInclude(failureOf(ended), { _tag: "GIT_HOOKS_UNREADABLE", folder });
    }),
  );

  it.effect("are refused past what Code can check, never trusted as a folder", () =>
    Effect.gen(function* () {
      const at = yield* clone(yield* repo());
      const folder = join(at, ".git", "hooks");
      for (let n = 0; n <= 1000; n += 1) writeFileSync(join(folder, `helper-${n}`), "x\n");
      const every = trusting(
        new (class extends Set<string> {
          override has() {
            return true;
          }
        })(),
      );
      const listed = failureOf(
        yield* Effect.exit(
          Effect.flatMap(Git, (git) => git.settings(at, "app")).pipe(Effect.provide(every)),
        ),
      );
      assert.strictEqual(listed._tag, "GIT_HOOKS_TOO_MANY");
      // Whatever the person trusted, the commit doesn't start.
      const marker = join(at, "..", "ran");
      hook(folder, "pre-commit", `touch '${marker}'`);
      const refused = failureOf(yield* Effect.exit(commit(at).pipe(Effect.provide(every))));
      assert.strictEqual(refused._tag, "GIT_HOOKS_TOO_MANY");
      assert.isFalse(existsSync(marker));
    }),
  );

  it("are read from exactly the bytes Git printed, its one newline taken off", () => {
    const printed = Buffer.from("/a/hooks \n\n");
    assert.deepStrictEqual(folderOf(printed), Buffer.from("/a/hooks \n"));
    // Without Git's newline, or with a byte no path holds, Code has no folder to read.
    assert.isNull(folderOf(Buffer.from("/a/hooks")));
    assert.isNull(folderOf(Buffer.from("/a/\0hooks\n")));
  });
});
