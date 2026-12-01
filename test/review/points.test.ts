import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Checkpoints } from "../../src/domain/checkpoints/checkpoints.ts";
import { forgetPoints } from "../../src/review/points.ts";
import type { MembershipId, RepositoryId, ThreadId } from "../../src/stored/ids.ts";
import { Paths } from "../../src/stored/paths.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { gitLayer, repo, sh, tempDir } from "../domain/testing.ts";

const THREAD = "tdeleted0001" as ThreadId;
const OTHER = "tkept0000001" as ThreadId;
const CLONED = "rcloned00001" as RepositoryId;
const NOT_YET = "rnotyet00001" as RepositoryId;

/** Code's folders under `root`, as `Paths` maps ids to them. */
const pathsAt = (root: string) =>
  Layer.succeed(
    Paths,
    Paths.of({
      root,
      clones: join(root, "c"),
      clone: (id) => join(root, "c", id),
      thread: (id) => join(root, "t", id),
      worktree: (thread, membership) => join(root, "t", thread, membership),
      copy: (id) => join(root, "s", id),
      copyWorktree: (copy, folder) => join(root, "s", copy, folder),
      guides: join(root, "g"),
    }),
  );

/** A thread whose worktree in one repository was made, and in another not yet. */
const thread: Thread = {
  id: THREAD,
  agentKey: "agent",
  title: "Thread",
  place: { _tag: "active" },
  order: 1,
  activeAt: 0,
  held: null,
  repositories: [
    {
      id: "mmade0000001" as MembershipId,
      repositoryId: CLONED,
      folder: "cloned",
      start: null,
      worktree: { _tag: "removed", branch: "code/x", base: "a".repeat(40) },
      setup: null,
    },
    {
      id: "mplanned0001" as MembershipId,
      repositoryId: NOT_YET,
      folder: "not-yet",
      start: null,
      worktree: { _tag: "planned" },
      setup: null,
    },
  ],
};

const refs = (clone: string) =>
  sh(clone, "for-each-ref", "--format=%(refname)", "refs/code/").pipe(
    Effect.map((out) => out.split("\n").filter(Boolean)),
  );

describe("A thread's checkpoints", () => {
  it.effect("are forgotten in every clone it made a worktree in, and only its own", () =>
    Effect.gen(function* () {
      const root = yield* tempDir;
      const origin = yield* repo();
      const clone = join(root, "c", CLONED);
      yield* sh(root, "clone", "--quiet", origin, clone);
      const head = (yield* sh(clone, "rev-parse", "HEAD")).trim();
      for (const ref of [
        `refs/code/checkpoints/${THREAD}/1`,
        `refs/code/checkpoints/${THREAD}/2`,
        `refs/code/checkpoints/${OTHER}/1`,
      ])
        yield* sh(clone, "update-ref", ref, head);

      yield* forgetPoints(thread).pipe(
        Effect.provide(
          Layer.mergeAll(Checkpoints.layer, pathsAt(root)).pipe(Layer.provide(gitLayer)),
        ),
      );

      assert.deepStrictEqual(yield* refs(clone), [`refs/code/checkpoints/${OTHER}/1`]);
    }).pipe(Effect.provide(gitLayer)),
  );
});
