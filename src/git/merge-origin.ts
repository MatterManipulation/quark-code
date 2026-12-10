// Merge exactly the two commits shown by the divergence read. Git owns the
// merge and any conflicts; no remote name or newly resolved ref is substituted.
import * as Effect from "effect/Effect";
import { headOf } from "../domain/checkpoints/capture.ts";
import { Git, reasonOf, text } from "../domain/git/git.ts";
import { changedKeys } from "../domain/git/settings.ts";
import { asPersonTrusted } from "../domain/person.ts";
import type { Worktree } from "../domain/thread.ts";
import { MergeOriginFailed, MergeOriginStale } from "./merge-origin-failures.ts";

export const mergeOrigin = (
  worktree: Worktree,
  shown: { head: string; remote: string; branch: string },
) =>
  Effect.gen(function* () {
    const git = yield* Git;
    const cwd = worktree.path;
    const repository = worktree.repositoryId;
    yield* git.inLook(
      Effect.gen(function* () {
        const now = yield* headOf(cwd, repository);
        const remote = (yield* git.read(
          ["rev-parse", "--verify", "--end-of-options", `refs/remotes/origin/${shown.branch}`],
          { cwd, repository },
        )).trim();
        if (now.head !== shown.head || now.branch !== shown.branch || remote !== shown.remote)
          return yield* new MergeOriginStale();
      }),
    );
    const before = yield* git.listingOnce(
      Effect.gen(function* () {
        yield* asPersonTrusted(worktree, shown.branch);
        const before = yield* git.settings(cwd, repository);
        const latest = yield* headOf(cwd, repository);
        if (latest.head !== shown.head || latest.branch !== shown.branch)
          return yield* new MergeOriginStale();
        return before;
      }),
    );
    const result = yield* Effect.exit(
      git.run(["merge", "--no-edit", "--no-stat", "--no-autostash", "--", shown.remote], {
        cwd,
        repository,
        kind: "commit",
        asPerson: true,
        ok: [1],
      }),
    );
    const keys = changedKeys(before, yield* git.settings(cwd, repository));
    if (keys.length > 0)
      return yield* new MergeOriginFailed({
        output: `Git settings changed during the merge: ${keys.join(", ")}. Inspect the branch before continuing.`,
      });
    const ran = yield* result;
    if (ran.code !== 0)
      return yield* new MergeOriginFailed({
        output: reasonOf(text(ran.stderr) || text(ran.stdout)),
      });
    if ((yield* headOf(cwd, repository)).branch !== shown.branch)
      return yield* new MergeOriginFailed({
        output: "The checked-out branch changed during the merge. Inspect it before continuing.",
      });
  });
