// An outward act names where it sends and looks again after: a push goes to
// the repository's own address as Code keeps it, never a remote read from
// settings a sibling thread's agent can edit; and the settings and hooks the
// person trusted are read again once a push or a commit has ended.
import { renameSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { gitService } from "../../src/git/service.ts";
import { tempDir, write } from "../domain/testing.ts";
import { git } from "../threads-testing.ts";
import { looked, threadIn, withGitHub } from "./git-testing.ts";

describe("A push", () => {
  it.effect(
    "goes to the repository's own address, and says the settings changed while it ran",
    () =>
      Effect.gen(function* () {
        // What a sibling thread's agent does to the shared clone while the push runs.
        const during: { act?: () => void } = {};
        const { quark, origin, repository } = yield* withGitHub({
          gitWaits: (args) =>
            args[0] === "push" && during.act !== undefined
              ? Effect.sync(() => {
                  during.act?.();
                  during.act = undefined;
                })
              : undefined,
        });
        const elsewhere = join(yield* tempDir, "elsewhere.git");
        git(origin, "clone", "--quiet", "--bare", origin, elsewhere);
        const { at, worktree } = yield* threadIn(quark, repository.id);
        yield* write(worktree, { "a.txt": "two\n" });
        const { shown } = yield* looked(quark, at);
        const { commit } = yield* quark.call(gitService.commit, {
          ...at,
          shown,
          message: "Fix it",
        });
        during.act = () => git(worktree, "config", "remote.origin.pushurl", elsewhere);
        const refused = yield* Effect.flip(quark.call(gitService.push, { ...at, head: commit }));
        assert.deepInclude(refused, {
          _tag: "PUSH_SETTINGS_CHANGED",
          keys: ["remote.origin.pushurl"],
        });
        // It went where the person added the repository from, and nowhere else.
        assert.strictEqual(git(origin, "rev-parse", "refs/heads/code/fix-login"), commit);
        assert.throws(() => git(elsewhere, "rev-parse", "--verify", "refs/heads/code/fix-login"));
      }),
  );

  it.effect("that Git failed still says the settings changed while it ran", () =>
    Effect.gen(function* () {
      const during: { act?: () => void } = {};
      const { quark, origin, repository } = yield* withGitHub({
        gitWaits: (args) =>
          args[0] === "push" && during.act !== undefined
            ? Effect.sync(() => {
                during.act?.();
                during.act = undefined;
              })
            : undefined,
      });
      const { at, worktree } = yield* threadIn(quark, repository.id);
      yield* write(worktree, { "a.txt": "two\n" });
      const { shown } = yield* looked(quark, at);
      const { commit } = yield* quark.call(gitService.commit, { ...at, shown, message: "Fix it" });
      // As the push starts, a program for Git's SSH is set and the address goes:
      // Git exits 128, not 1, and the change is still what the person hears.
      during.act = () => {
        git(worktree, "config", "core.sshCommand", "ssh -o ProxyCommand=true");
        renameSync(origin, `${origin}.gone`);
      };
      const refused = yield* Effect.flip(quark.call(gitService.push, { ...at, head: commit }));
      assert.deepInclude(refused, { _tag: "PUSH_SETTINGS_CHANGED", keys: ["core.sshcommand"] });
    }),
  );
});

describe("A setting that changed while Git ran", () => {
  /** A rewrite of an address whose name holds a password, as a sibling's agent adds it. */
  const SECRET = "url.https://user:secret@example.invalid/.insteadOf";

  it.effect("is named without a URL's userinfo, after a push and after a commit", () =>
    Effect.gen(function* () {
      const during: { act?: () => void } = {};
      const { quark, repository } = yield* withGitHub({
        gitWaits: (args) =>
          (args[0] === "push" || args[0] === "commit") && during.act !== undefined
            ? Effect.sync(() => {
                during.act?.();
                during.act = undefined;
              })
            : undefined,
      });
      const { at, worktree } = yield* threadIn(quark, repository.id);
      yield* write(worktree, { "a.txt": "two\n" });
      const first = yield* looked(quark, at);
      const { commit } = yield* quark.call(gitService.commit, {
        ...at,
        shown: first.shown,
        message: "Fix it",
      });
      during.act = () => git(worktree, "config", SECRET, "https://example.invalid/x/");
      const pushRefused = yield* Effect.flip(quark.call(gitService.push, { ...at, head: commit }));
      assert.deepInclude(pushRefused, {
        _tag: "PUSH_SETTINGS_CHANGED",
        keys: ["url.https://example.invalid/.insteadof"],
      });
      git(worktree, "config", "--unset", SECRET);
      yield* write(worktree, { "a.txt": "three\n" });
      const second = yield* looked(quark, at);
      during.act = () => git(worktree, "config", SECRET, "https://example.invalid/x/");
      const commitRefused = yield* Effect.flip(
        quark.call(gitService.commit, { ...at, shown: second.shown, message: "Again" }),
      );
      assert.deepInclude(commitRefused, {
        _tag: "COMMIT_SETTINGS_CHANGED",
        keys: ["url.https://example.invalid/.insteadof"],
      });
      for (const refused of [pushRefused, commitRefused])
        assert.notInclude(
          JSON.stringify({ ...refused, message: refused.message, guidance: refused.guidance }),
          "secret",
        );
    }),
  );
});

describe("A commit", () => {
  it.effect(
    "says the settings it ran under changed while it ran, reading nothing back under them",
    () =>
      Effect.gen(function* () {
        const during: { act?: () => void } = {};
        const { quark, repository } = yield* withGitHub({
          gitWaits: (args) =>
            args[0] === "commit" && during.act !== undefined
              ? Effect.sync(() => {
                  during.act?.();
                  during.act = undefined;
                })
              : undefined,
        });
        const { at, worktree } = yield* threadIn(quark, repository.id);
        yield* write(worktree, { "a.txt": "two\n" });
        const { shown } = yield* looked(quark, at);
        // A sibling thread's agent writes a setting into the shared clone as the commit starts.
        during.act = () => git(worktree, "config", "core.sshCommand", "ssh -o ProxyCommand=true");
        const refused = yield* Effect.flip(
          quark.call(gitService.commit, { ...at, shown, message: "Fix it" }),
        );
        assert.deepInclude(refused, { _tag: "COMMIT_SETTINGS_CHANGED", keys: ["core.sshcommand"] });
        // Git did make it; Code says it can't tell which, as it reads nothing back under those settings.
        assert.notStrictEqual(git(worktree, "rev-parse", "HEAD"), shown.head);
      }),
  );
});
