// What runs as the person (their commit, their push) runs their hooks with
// their authority, so only in a repository they trust as its default branch
// has it now: its commands text, or, with no commands file, the repository;
// and only with the clone's settings and hooks trusted as they are now.
import * as Effect from "effect/Effect";
import { RepositoryUntrusted } from "./commit/failures.ts";
import { Git } from "./git/git.ts";
import type { Worktree } from "./thread.ts";
import { readCommands } from "./worktrees/commands.ts";

/** Refuses unless the person trusts the worktree's repository, and its
 * clone's settings and hooks as Git's gate reads them (`Git.asPerson`), before
 * the act changes anything; `branch` is the one the worktree is on, which
 * the refusal names. */
export const asPersonTrusted = Effect.fn("Person.trusted")(function* (
  worktree: Worktree,
  branch: string | null,
) {
  const commands = yield* readCommands(worktree.repositoryId, worktree.clone);
  const repositoryTrusted = commands.kind === "trusted" || commands.kind === "none";
  if (repositoryTrusted) return yield* (yield* Git).asPerson(worktree.path, worktree.repositoryId);
  return yield* new RepositoryUntrusted({
    repository: worktree.repository,
    branch,
    hash: commands.kind === "untrusted" ? commands.hash : null,
    commands: commands.kind,
  });
});
