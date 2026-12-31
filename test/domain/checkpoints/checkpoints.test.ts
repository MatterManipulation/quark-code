import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { TestClock } from "effect/testing";
import { capture } from "../../../src/domain/checkpoints/capture.ts";
import { Checkpoints, pointsOf } from "../../../src/domain/checkpoints/checkpoints.ts";
import { Git } from "../../../src/domain/git/git.ts";
import { Worktree } from "../../../src/domain/thread.ts";
import {
  failureOf,
  gitLayer,
  gitOver,
  programsNoting,
  repo,
  sh,
  tempDir,
  trustedGitLayer,
  trustOf,
  untrusted,
  worktreeOf,
  write,
} from "../testing.ts";

const layer = Checkpoints.layer.pipe(Layer.provideMerge([gitLayer, untrusted]));

const setup = Effect.gen(function* () {
  const origin = yield* repo({ "a.txt": "one\n" });
  const folder = yield* tempDir;
  return { origin, folder, worktree: yield* worktreeOf(origin, folder) };
});

describe("Checkpoints", () => {
  it.effect("refuses a wildcard thread id before deleting any history", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const checkpoints = yield* Checkpoints;
      yield* checkpoints.take("t1", [worktree], { kind: "edits" });
      yield* checkpoints.take("t2", [worktree], { kind: "edits" });
      const before = yield* sh(
        worktree.clone,
        "for-each-ref",
        "--format=%(refname):%(objectname)",
        "refs/code/",
      );
      assert.strictEqual(
        failureOf(yield* Effect.exit(checkpoints.forget("*", [worktree])))._tag,
        "GIT_INPUT_INVALID",
      );
      assert.strictEqual(
        yield* sh(
          worktree.clone,
          "for-each-ref",
          "--format=%(refname):%(objectname)",
          "refs/code/",
        ),
        before,
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("reuses cached unchanged files without running their clean filters again", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const temporary = yield* tempDir;
      const marker = join(temporary, "hashed");
      const filter = join(temporary, "filter.sh");
      writeFileSync(filter, `#!/bin/sh\necho x >> '${marker}'\ncat\n`);
      chmodSync(filter, 0o755);
      yield* sh(worktree.path, "config", "filter.cached.clean", filter);
      yield* write(worktree.path, { ".gitattributes": "a.txt filter=cached\n" });
      yield* sh(worktree.path, "add", "--all");
      const index = (yield* sh(
        worktree.path,
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "index",
      )).trim();
      const later = new Date(Date.now() + 60_000);
      utimesSync(index, later, later);
      writeFileSync(marker, "");
      const before = readFileSync(index);
      yield* capture(worktree.path, worktree.repositoryId);
      assert.strictEqual(readFileSync(marker, "utf8"), "");
      assert.deepStrictEqual(readFileSync(index), before);
      yield* sh(worktree.path, "update-index", "--assume-unchanged", "a.txt");
      yield* write(worktree.path, { "a.txt": "hidden edit\n" });
      const point = yield* capture(worktree.path, worktree.repositoryId);
      assert.strictEqual(yield* sh(worktree.path, "show", `${point.tree}:a.txt`), "hidden edit\n");
    }).pipe(Effect.provide(Checkpoints.layer.pipe(Layer.provideMerge(trustedGitLayer)))),
  );

  it.effect(
    "takes no point while the clone's own settings can run a program, until trusted",
    () => {
      let trusted = false;
      const trust = trustOf(
        () => Effect.succeed(false),
        () => trusted,
      );
      return Effect.gen(function* () {
        const { worktree } = yield* setup;
        const marker = join(yield* tempDir, "executed");
        yield* sh(worktree.path, "config", "filter.agent.clean", `touch '${marker}'; cat`);
        yield* write(worktree.path, { ".gitattributes": "a.txt filter=agent\n", "a.txt": "new\n" });
        const checkpoints = yield* Checkpoints;
        const points = sh(worktree.clone, "for-each-ref", "--format=%(refname)", "refs/code/");
        const refused = failureOf(
          yield* Effect.exit(checkpoints.take("t1", [worktree], { kind: "edits" })),
        );
        assert.deepInclude(refused, {
          _tag: "GIT_SETTINGS_UNTRUSTED",
          keys: ["filter.agent.clean"],
        });
        assert.isFalse(existsSync(marker));
        assert.strictEqual(yield* points, "");
        trusted = true;
        yield* checkpoints.take("t1", [worktree], { kind: "edits" });
        assert.isTrue(existsSync(marker));
        assert.strictEqual((yield* points).trim(), "refs/code/checkpoints/t1/1");
      }).pipe(Effect.provide(Checkpoints.layer.pipe(Layer.provideMerge(gitOver(trust)))));
    },
  );

  it.effect("refuses an untrusted clean filter before capture can run it", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const marker = join(yield* tempDir, "executed");
      yield* sh(worktree.path, "config", "filter.agent.clean", `touch '${marker}'; cat`);
      yield* write(worktree.path, { ".gitattributes": "a.txt filter=agent\n", "a.txt": "new\n" });
      const failed = failureOf(yield* Effect.exit(capture(worktree.path, worktree.repositoryId)));
      assert.deepInclude(failed, { _tag: "GIT_SETTINGS_UNTRUSTED", keys: ["filter.agent.clean"] });
      assert.isFalse(existsSync(marker));
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "keeps a turn's end as a private commit and ref, leaving the person's index alone",
    () =>
      Effect.gen(function* () {
        const { worktree } = yield* setup;
        yield* write(worktree.path, { "a.txt": "two\n", "new.txt": "new\n" });
        yield* sh(worktree.path, "add", "a.txt");
        const staged = yield* sh(worktree.path, "diff", "--cached", "--name-only");
        yield* TestClock.adjust("5 minutes");
        const checkpoints = yield* Checkpoints;
        const point = yield* checkpoints.take("t1", [worktree], { kind: "turn", agent: "u1" });
        assert.strictEqual(point.n, 1);
        assert.strictEqual(point.at, 300_000);
        const part = point.parts[0];
        assert.strictEqual(yield* sh(worktree.path, "show", `${part?.tree}:new.txt`), "new\n");
        assert.strictEqual(
          (yield* sh(worktree.clone, "rev-parse", "refs/code/checkpoints/t1/1")).trim(),
          part?.commit,
        );
        assert.strictEqual(
          (yield* sh(worktree.path, "rev-parse", `${part?.commit}^`)).trim(),
          worktree.base,
        );
        assert.strictEqual(yield* sh(worktree.path, "diff", "--cached", "--name-only"), staged);
        assert.deepStrictEqual(yield* checkpoints.timeline("t1", [worktree]), [point]);
      }).pipe(Effect.provide(layer)),
  );

  it.effect("catches the person's edits as a turn starts, and only when there are some", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const checkpoints = yield* Checkpoints;
      yield* checkpoints.take("t1", [worktree], { kind: "edits" });
      assert.isNull(yield* checkpoints.turnStarts("t1", [worktree]));
      writeFileSync(join(worktree.path, "mine.txt"), "mine\n");
      const edits = yield* checkpoints.turnStarts("t1", [worktree]);
      assert.deepStrictEqual(edits?.kind, { kind: "edits" });
      assert.strictEqual(edits?.n, 2);
      assert.isNull(yield* checkpoints.turnStarts("t1", [worktree]));
    }).pipe(Effect.provide(layer)),
  );

  it.effect("takes no point as a first turn starts on a worktree as its branch began", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const checkpoints = yield* Checkpoints;
      assert.isNull(yield* checkpoints.turnStarts("t1", [worktree]));
      writeFileSync(join(worktree.path, "mine.txt"), "mine\n");
      assert.deepStrictEqual((yield* checkpoints.turnStarts("t1", [worktree]))?.kind, {
        kind: "edits",
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps two repositories of one title apart, by their ids", () =>
    Effect.gen(function* () {
      const { origin, folder, worktree } = yield* setup;
      const checkpoints = yield* Checkpoints;
      const twin = new Worktree({
        ...(yield* worktreeOf(origin, folder, "twin")),
        repository: worktree.repository,
      });
      const point = yield* checkpoints.take("t1", [worktree, twin], { kind: "edits" });
      assert.deepStrictEqual(
        point.parts.map((part) => part.repository),
        [worktree.repositoryId, twin.repositoryId],
      );
      assert.deepStrictEqual(yield* checkpoints.timeline("t1", [worktree, twin]), [point]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("holds every repository in every point, one joining later", () =>
    Effect.gen(function* () {
      const { origin, folder, worktree } = yield* setup;
      const checkpoints = yield* Checkpoints;
      yield* checkpoints.take("t1", [worktree], { kind: "edits" });
      const other = yield* worktreeOf(origin, folder, "api");
      yield* checkpoints.take("t1", [worktree, other], { kind: "edits" });
      yield* checkpoints.take("t1", [worktree, other], { kind: "turn", agent: "u1" });
      const timeline = yield* checkpoints.timeline("t1", [worktree, other]);
      assert.deepStrictEqual(
        timeline.map((point) => [point.n, point.parts.map((part) => part.repository).sort()]),
        [
          [1, ["app"]],
          [2, ["api", "app"]],
          [3, ["api", "app"]],
        ],
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "never shows a point one of its repositories didn't get, nor takes its number again",
    () =>
      Effect.gen(function* () {
        const { origin, folder, worktree } = yield* setup;
        const other = yield* worktreeOf(origin, folder, "api");
        // Git refuses a ref whose lock file is there: the second repository's update fails.
        const lock = join(other.clone, ".git", "refs", "code", "checkpoints", "t1", "1.lock");
        mkdirSync(dirname(lock), { recursive: true });
        writeFileSync(lock, "");
        const checkpoints = yield* Checkpoints;
        const failed = yield* Effect.exit(
          checkpoints.take("t1", [worktree, other], { kind: "edits" }),
        );
        assert.isTrue(Exit.isFailure(failed));
        assert.lengthOf(yield* checkpoints.timeline("t1", [worktree, other]), 0);
        unlinkSync(lock);
        const next = yield* checkpoints.take("t1", [worktree, other], { kind: "edits" });
        assert.strictEqual(next.n, 2);
        assert.deepStrictEqual(
          (yield* checkpoints.timeline("t1", [worktree, other])).map((point) => point.n),
          [2],
        );
      }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps a repository's points whole once another left the thread", () =>
    Effect.gen(function* () {
      const { origin, folder, worktree } = yield* setup;
      const other = yield* worktreeOf(origin, folder, "api");
      const checkpoints = yield* Checkpoints;
      const point = yield* checkpoints.take("t1", [worktree, other], { kind: "edits" });
      const left = yield* checkpoints.timeline("t1", [worktree]);
      assert.deepStrictEqual(
        left.map((each) => [each.n, each.parts.map((part) => part.repository)]),
        [[point.n, ["app"]]],
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("drops the thread's refs when it forgets", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const checkpoints = yield* Checkpoints;
      yield* checkpoints.take("t1", [worktree], { kind: "edits" });
      yield* checkpoints.take("t2", [worktree], { kind: "edits" });
      yield* checkpoints.forget("t1", [worktree]);
      assert.lengthOf(yield* checkpoints.timeline("t1", [worktree]), 0);
      assert.lengthOf(yield* checkpoints.timeline("t2", [worktree]), 1);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("drops a long history by one Git, kept in its files or packed", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const points = (from: number, to: number) =>
        Effect.forEach(
          Array.from({ length: to - from }, (_, at) => from + at),
          (n) => sh(worktree.clone, "update-ref", `refs/code/checkpoints/t1/${n}`, "HEAD"),
        );
      yield* points(1, 20);
      yield* sh(worktree.clone, "pack-refs", "--all");
      yield* points(20, 40);
      const ran: string[] = [];
      const noting = programsNoting((_, args) =>
        Effect.sync(() => ran.push(args.find((arg) => /^(for-each|update)-ref$/.test(arg)) ?? "")),
      );
      yield* Effect.flatMap(Checkpoints, (checkpoints) =>
        checkpoints.forget("t1", [worktree]),
      ).pipe(
        Effect.provide(
          Layer.fresh(Checkpoints.layer).pipe(
            Layer.provideMerge(Layer.fresh(Git.layer)),
            Layer.provide([untrusted, noting]),
          ),
        ),
      );
      assert.strictEqual(yield* sh(worktree.clone, "for-each-ref", "refs/code/"), "");
      assert.deepStrictEqual(ran.filter(Boolean), ["for-each-ref", "update-ref"]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("drops what it can before a ref another Git holds, and the rest the next time", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const checkpoints = yield* Checkpoints;
      for (const n of [1, 2, 3])
        yield* sh(worktree.clone, "update-ref", `refs/code/checkpoints/t1/${n}`, "HEAD");
      const lock = join(worktree.clone, ".git", "refs/code/checkpoints/t1/2.lock");
      writeFileSync(lock, "");
      const failed = failureOf(yield* Effect.exit(checkpoints.forget("t1", [worktree])));
      assert.strictEqual(failed._tag, "GIT_LOCKED");
      const left = sh(
        worktree.clone,
        "for-each-ref",
        "--format=%(refname:lstrip=-1)",
        "refs/code/",
      );
      assert.strictEqual(yield* left, "2\n3\n");
      unlinkSync(lock);
      yield* checkpoints.forget("t1", [worktree]);
      assert.strictEqual(yield* left, "");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("never takes a point through a ref an agent made symbolic", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const checkpoints = yield* Checkpoints;
      // The thread's next point's ref, pointing at a branch nobody has made.
      yield* sh(
        worktree.clone,
        "symbolic-ref",
        "refs/code/checkpoints/t1/1",
        "refs/heads/elsewhere",
      );
      const taken = yield* Effect.exit(checkpoints.take("t1", [worktree], { kind: "edits" }));
      assert.isTrue(Exit.isFailure(taken));
      assert.strictEqual(
        yield* sh(worktree.clone, "for-each-ref", "--format=%(refname)", "refs/heads/elsewhere"),
        "",
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("drops a ref an agent made symbolic, never the branch it points at", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const checkpoints = yield* Checkpoints;
      yield* checkpoints.take("t1", [worktree], { kind: "edits" });
      const main = (yield* sh(worktree.clone, "rev-parse", "refs/heads/main")).trim();
      yield* sh(worktree.clone, "symbolic-ref", "refs/code/checkpoints/t1/2", "refs/heads/main");
      yield* checkpoints.forget("t1", [worktree]);
      assert.strictEqual((yield* sh(worktree.clone, "rev-parse", "refs/heads/main")).trim(), main);
      assert.strictEqual(
        yield* sh(worktree.clone, "for-each-ref", "refs/code/checkpoints/t1/"),
        "",
      );
    }).pipe(Effect.provide(layer)),
  );
});

describe("capture", () => {
  it.effect("refuses a worktree with a merge left unfinished", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      const gitDir = (yield* sh(worktree.path, "rev-parse", "--absolute-git-dir")).trim();
      writeFileSync(join(gitDir, "MERGE_HEAD"), `${worktree.base}\n`);
      const exit = yield* Effect.exit(capture(worktree.path, worktree.repositoryId));
      assert.include(String(exit), "GIT_OPERATION_UNFINISHED");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("leaves no private index behind", () =>
    Effect.gen(function* () {
      const { worktree } = yield* setup;
      yield* capture(worktree.path, worktree.repositoryId);
      const gitDir = (yield* sh(worktree.path, "rev-parse", "--absolute-git-dir")).trim();
      assert.deepStrictEqual(
        readdirSync(gitDir).filter((name) => name.startsWith("code-index")),
        [],
      );
    }).pipe(Effect.provide(layer)),
  );
});

describe("pointsOf", () => {
  it("skips refs Code didn't write", () => {
    const out = [
      'refs/code/checkpoints/t/1\u0000c1\u0000t1\u0000100\u0000code checkpoint {"point":{"kind":"edits"},"repositories":["app"]}',
      'refs/code/checkpoints/t/x\u0000c2\u0000t2\u0000100\u0000code checkpoint {"point":{"kind":"edits"},"repositories":["app"]}',
      "refs/code/checkpoints/t/2\u0000c3\u0000t3\u0000100\u0000someone else",
      'refs/code/checkpoints/t/3\u0000c4\u0000t4\u0000100\u0000code checkpoint {"kind":"nope"}',
    ].join("\n");
    assert.deepStrictEqual(
      pointsOf([{ repository: "app", out }]).points.map((point) => point.n),
      [1],
    );
  });
});
