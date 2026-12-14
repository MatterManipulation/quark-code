// A worktree of Code's clone at one commit, on no branch, for an agent to
// read and nothing else: a review guide's writer works in one. It holds no
// one's work, so it goes with force, and a folder of them a stopped Code
// left behind is cleared whole as Code starts.
import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import * as Effect from "effect/Effect";
import { Caught } from "../coded.ts";
import { Git } from "../git/git.ts";

const removed = (path: string) =>
  Effect.tryPromise({
    try: () => rm(path, { recursive: true, force: true }),
    catch: (cause) => new Caught({ cause }),
  });

/** Adds the worktree at `path`, a folder of its own, at `commit`. Git's
 * record of one whose folder went is cleared first, which touches no file. */
export const addDetached = Effect.fn("Detached.add")(function* (input: {
  readonly repository: string;
  readonly clone: string;
  readonly path: string;
  readonly commit: string;
}) {
  const git = yield* Git;
  const { repository, clone, path, commit } = input;
  yield* Effect.tryPromise({
    try: () => mkdir(dirname(path), { recursive: true }),
    catch: (cause) => new Caught({ cause }),
  }).pipe(Effect.orDie);
  yield* git.serial(clone)(
    git.inLook(
      Effect.gen(function* () {
        yield* git.run(["worktree", "prune"], { cwd: clone, repository, kind: "write" });
        yield* git.run(["worktree", "add", "--detach", "--quiet", "--", path, commit], {
          cwd: clone,
          repository,
          kind: "clone",
        });
      }),
    ),
  );
});

/** Removes the worktree at `path`, whatever is in it, and Git's record of it.
 * Done whole once begun; each step that fails is logged, and the folder goes
 * even when Git can't be asked (its record then goes at the next prune). */
export const removeDetached = (input: {
  readonly repository: string;
  readonly clone: string;
  readonly path: string;
}) =>
  Effect.gen(function* () {
    const git = yield* Git;
    const { repository, clone, path } = input;
    const logged = <E>(what: string, step: Effect.Effect<unknown, E>) =>
      step.pipe(
        Effect.asVoid,
        Effect.catchCause((cause) => Effect.logWarning(what, cause)),
      );
    yield* git.serial(clone)(
      git.inLook(
        Effect.gen(function* () {
          const clean = yield* git
            .run(["worktree", "remove", "--force", "--", path], {
              cwd: clone,
              repository,
              kind: "write",
              ok: [128],
            })
            .pipe(
              Effect.map((ran) => ran.code === 0),
              Effect.catchCause((cause) =>
                Effect.logWarning("A guide's worktree wasn't removed by Git", cause).pipe(
                  Effect.as(false),
                ),
              ),
            );
          // A clean `worktree remove` already deleted both the folder and Git's record.
          if (!clean) {
            yield* logged("A guide's worktree folder wasn't removed", removed(path));
            yield* logged(
              "Git's record of a guide's worktree wasn't pruned",
              git.run(["worktree", "prune"], { cwd: clone, repository, kind: "write" }),
            );
          }
        }),
      ),
    );
  }).pipe(Effect.uninterruptible);

/** Clears what a stopped Code left in `folder`: worktrees no record names.
 * Each clone's own record of them goes at its next add (`prune`). */
export const clearDetached = (folder: string) => removed(folder);
