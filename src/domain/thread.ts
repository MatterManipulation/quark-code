// What a thread works in. A scratch thread has a folder and no repository,
// so worktrees, checkpoints, diffs, restores and commits, which all take a
// `Worktree`, can't be asked of one.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CodedError } from "./coded.ts";

/** A commit, tree or blob as Git names it (SHA-1 or SHA-256). */
export { ObjectId } from "./object-id.ts";

import { ObjectId } from "./object-id.ts";

/** The ports Code gives worktrees, one each, as `PORT` in their commands'
 * environment: clear of the ones dev servers default to (3000, 5173, 8080). */
export const PORTS = { from: 4100, to: 4999 } as const;

/** One of Code's own clones, never the person's checkout. */
export interface Repository {
  readonly id: string;
  readonly name: string;
  /** Where the clone was cloned from, as the person gave it. */
  readonly source: string;
  /** The clone's folder. */
  readonly clone: string;
}

/** A clone's default branch: the remote's HEAD as the last fetch left it,
 * which every fetch follows (Git’s followRemoteHEAD, or set-head on older Git), so a
 * renamed default branch is followed with nothing of Code's to update. */
export const ORIGIN_HEAD = "refs/remotes/origin/HEAD";

/** A repository made here (New project): it has no remote, so nothing is
 * fetched and its default branch is its own `HEAD`. */
export interface MadeHere {
  readonly id: string;
  readonly name: string;
  readonly source: null;
  readonly clone: string;
}

/** A thread's worktree in one repository, as Code keeps it while it is there. */
export class Worktree extends Schema.Class<Worktree>("Worktree")({
  /** The repository's id: whose trust its commands run under. */
  repositoryId: Schema.String.check(Schema.isMinLength(1)),
  /** Its name, as the person reads it. */
  repository: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  clone: Schema.String.check(Schema.isMinLength(1)),
  /** Where Code's one mapping puts it, made again there when it goes missing. */
  path: Schema.String.check(Schema.isMinLength(1)),
  branch: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
  /** The commit the branch started from. */
  base: ObjectId,
  /** The branch on origin it started from, which its pull request goes into
   * and its changes are read against; none: the default branch. */
  start: Schema.NullOr(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255))),
  /** `PORT` for its commands, its own among the worktrees that are there. */
  port: Schema.Int.check(Schema.isBetween({ minimum: PORTS.from, maximum: PORTS.to })),
}) {}

/** A repository made here has no remote: nothing to fetch from or push to. */
export class NoRemote extends CodedError<NoRemote>()("NO_REMOTE", {
  message: "This repository was made here and has nowhere to fetch from or push to.",
}) {}

/** A wire revision must be an object id, never Git options or a folder. */
export class GitInputInvalid extends CodedError<GitInputInvalid>()("GIT_INPUT_INVALID", {
  message: "The reviewed Git input is invalid.",
  guidance: "Read the changes again.",
}) {}

export const objectId = (input: string) =>
  Schema.decodeUnknownEffect(ObjectId)(input).pipe(Effect.mapError(() => new GitInputInvalid()));
