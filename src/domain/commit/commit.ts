// A commit of exactly the diff the person was shown: the files they picked,
// at the content they saw, refused if any of it changed since. Git commits
// it as the person would (`git commit`), so their hooks run, what a hook
// changes goes in, and signing applies: only once the person trusts the
// repository, since its hooks then run with the person's authority.
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { type Captured, capture, headOf } from "../checkpoints/capture.ts";
import type { OperationUnfinished, WorktreeMoved } from "../checkpoints/failures.ts";
import { type GitFailure, gitWords } from "../git/failures.ts";
import { Git, text } from "../git/git.ts";
import { pathBatches } from "../git/paths.ts";
import { changedKeys } from "../git/settings.ts";
import { asPersonTrusted } from "../person.ts";
import { GitInputInvalid, type Worktree } from "../thread.ts";
import type { Trust } from "../trust.ts";
import { BranchInvalid } from "../worktrees/failures.ts";
import { keptBranches } from "../worktrees/start.ts";
import {
  CommitDetached,
  CommitFailed,
  CommitHeld,
  CommitLandedElsewhere,
  CommitOnDefault,
  CommitSettingsChanged,
  CommitStale,
  CommitTimedOut,
  NothingToCommit,
  type RepositoryUntrusted,
  Shown,
} from "./failures.ts";

/** Past this, the person is told the commit is still running (a hook, a signing prompt). */
export const STILL_WAITING = Duration.seconds(10);
export interface CommitRequest {
  readonly shown: Shown;
  readonly message: string;
  /** Commits on a new branch made here, carrying the worktree's changes. */
  readonly newBranch?: string;
  /** Whether what works in the worktree is still at rest, asked just before
   * Git commits: not, and nothing is committed (`CommitHeld`). */
  readonly ready?: Effect.Effect<boolean>;
}

export type CommitEvent =
  | { readonly kind: "still waiting" }
  | {
      readonly kind: "committed";
      readonly commit: string;
      readonly branch: string;
      /** The tree Code handed Git: where the commit's differs, a hook changed it. */
      readonly handed: string;
    };

/** Git's summary line: "[<branch> <abbreviated id>] <subject>", the branch
 * a name with no spaces (which may hold "]"), "(root-commit)" after it on a
 * branch's first, or "detached HEAD". */
const SUMMARY = /^\[(?:detached HEAD|[^ \n]+)(?: \(root-commit\))? ([0-9a-f]{7,64})\]/;

/** The commit Git's answer names, from its summary line. The last such line
 * is Git's own: Git prints it after the hooks have run (and runs them with
 * their output on stderr), so a look-alike can only come before it. None
 * when Git ended at its deadline or printed no summary. */
export const commitNamed = (answer: string | null): string | null => {
  if (answer === null) return null;
  const named = answer.split("\n").flatMap((line) => SUMMARY.exec(line)?.[1] ?? []);
  return named.at(-1) ?? null;
};

export type CommitFailure =
  | GitFailure
  | BranchInvalid
  | GitInputInvalid
  | WorktreeMoved
  | OperationUnfinished
  | CommitStale
  | CommitOnDefault
  | CommitDetached
  | NothingToCommit
  | CommitFailed
  | RepositoryUntrusted
  | CommitTimedOut
  | CommitLandedElsewhere
  | CommitHeld
  | CommitSettingsChanged;

/** `ls-tree -z` read: each path's mode and object. */
const entries = (out: string) =>
  new Map(
    out
      .split("\0")
      .filter(Boolean)
      .map((line) => {
        const tab = line.indexOf("\t");
        const [mode = "", , object = ""] = line.slice(0, tab).split(" ");
        return [line.slice(tab + 1), { mode, object }] as const;
      }),
  );

export class Commits extends Context.Service<
  Commits,
  {
    /** Commits what was shown, as the person's Git does: "still waiting"
     * after 10 s, then the commit, or a failure. */
    readonly commit: (
      worktree: Worktree,
      request: CommitRequest,
    ) => Stream.Stream<CommitEvent, CommitFailure>;
  }
>()("@matter/code/Commits") {
  static readonly layer = Layer.effect(
    Commits,
    Effect.gen(function* () {
      const git = yield* Git;
      const context = yield* Effect.context<Git | Trust>();

      const trusted = (worktree: Worktree, branch: string | null) =>
        asPersonTrusted(worktree, branch).pipe(Effect.provide(context));

      /** Each picked path's entry in `tree`, absent where it has none. */
      const entriesIn = (cwd: string, repository: string, tree: string, paths: readonly string[]) =>
        Effect.forEach(
          pathBatches(paths),
          (some) =>
            git.read(
              [
                "ls-tree",
                "-z",
                "--full-tree",
                "--end-of-options",
                tree,
                "--",
                ...some.map((path) => `:(literal)${path}`),
              ],
              { cwd, repository },
            ),
          { concurrency: 4 },
        ).pipe(Effect.map((outs) => entries(outs.join(""))));

      /** Puts each picked file into an index (the private one `env` names, or
       * the worktree's own) at its shown entry, or out of it where the shown
       * tree has none; every other entry stays as it is. */
      const stage = (
        cwd: string,
        repository: string,
        wanted: ReadonlyMap<string, { mode: string; object: string }>,
        files: readonly string[],
        env?: Readonly<Record<string, string>>,
      ) =>
        Effect.forEach(pathBatches(files), (some) =>
          Effect.gen(function* () {
            const call = { cwd, repository, kind: "write" as const, ...(env ? { env } : {}) };
            const add = some.flatMap((path) => {
              const entry = wanted.get(path);
              return entry ? ["--cacheinfo", `${entry.mode},${entry.object},${path}`] : [];
            });
            const gone = some.filter((path) => !wanted.has(path));
            if (add.length) yield* git.run(["update-index", "--add", ...add], call);
            if (gone.length)
              yield* git.run(["update-index", "--force-remove", "--", ...gone], call);
          }),
        );

      /** Refuses when HEAD or its branch moved, or a picked file differs from what was shown. */
      const unchanged = (worktree: Worktree, shown: Shown, now: Captured, branch: string | null) =>
        Effect.gen(function* () {
          if (now.head !== shown.head || now.branch !== branch)
            return yield* new CommitStale({ moved: null, branch: now.branch });
          const cwd = worktree.path;
          const repository = worktree.repositoryId;
          const [then, current] = yield* Effect.all(
            [
              entriesIn(cwd, repository, shown.tree, shown.files),
              entriesIn(cwd, repository, now.tree, shown.files),
            ],
            { concurrency: 2 },
          );
          for (const path of shown.files)
            if (
              then.get(path)?.object !== current.get(path)?.object ||
              then.get(path)?.mode !== current.get(path)?.mode
            )
              return yield* new CommitStale({ moved: path, branch: now.branch });
          return then;
        });

      /**
       * Commits through a private index of HEAD with the picked files as
       * shown, so what else the person staged stays staged and out of the
       * commit; their hooks see that index (`GIT_INDEX_FILE`), and what a
       * hook adds goes in. The worktree's own index takes the picked files
       * too, so they stay staged if Git refuses. Its thread's other acts on the
       * worktree wait in the thread's lane; what its agent runs can't, so HEAD
       * and its branch are read again just before Git commits.
       */
      const run = (
        worktree: Worktree,
        request: CommitRequest,
        offer: (event: CommitEvent) => Effect.Effect<void>,
      ) =>
        Effect.gen(function* () {
          const shown = yield* Schema.decodeUnknownEffect(Shown)(request.shown, {
            onExcessProperty: "error",
          }).pipe(Effect.mapError(() => new GitInputInvalid()));
          const cwd = worktree.path;
          const repository = worktree.repositoryId;
          const wanted = yield* git.inLook(
            Effect.gen(function* () {
              const checked = yield* unchanged(
                worktree,
                shown,
                yield* capture(cwd, worktree.repositoryId),
                shown.branch,
              );
              if (request.newBranch !== undefined) {
                // Taken as Git takes a branch name, and never as an option of `switch`.
                const valid = yield* git.run(["check-ref-format", "--branch", request.newBranch], {
                  cwd,
                  repository,
                  ok: [1, 128],
                });
                if (valid.code !== 0 || request.newBranch.startsWith("-"))
                  return yield* new BranchInvalid({ branch: request.newBranch });
              }
              if (request.newBranch === undefined && shown.branch === null)
                return yield* new CommitDetached();
              // Where the commit lands, the branch it's on or a new one: never
              // origin's default branch (a repository made here its clone's own),
              // nor the branch the worktree started from, which a new branch of
              // that name would otherwise make locally.
              const onto = request.newBranch ?? shown.branch;
              const [main, ...started] = yield* keptBranches(worktree);
              if (onto !== null && (onto === main || started.includes(onto)))
                return yield* new CommitOnDefault({ branch: onto, started: onto !== main });
              return checked;
            }),
          );
          // Refused before the branch or the person's index changes, so an untrusted
          // repository's worktree stays on its branch;
          // read again just before Git commits.
          yield* trusted(worktree, shown.branch);
          const { env, tree, branch, before } = yield* git.inLook(
            Effect.gen(function* () {
              const gitDir = (yield* git.read(["rev-parse", "--absolute-git-dir"], {
                cwd,
                repository,
              })).trim();
              const env = { GIT_INDEX_FILE: join(gitDir, `code-index-${randomUUID()}`) };
              yield* Effect.addFinalizer(() =>
                Effect.sync(() => {
                  rmSync(env.GIT_INDEX_FILE, { force: true });
                  // A commit ended midway may leave its index's lock behind.
                  rmSync(`${env.GIT_INDEX_FILE}.lock`, { force: true });
                }),
              );
              yield* git.run(["read-tree", "--end-of-options", shown.head], {
                cwd,
                repository,
                env,
                kind: "write",
              });
              yield* stage(cwd, repository, wanted, shown.files, env);
              const tree = (yield* git.read(["write-tree"], {
                cwd,
                repository,
                env,
                kind: "write",
              })).trim();
              const headTree = (yield* git.read(
                ["rev-parse", "--verify", "--end-of-options", `${shown.head}^{tree}`],
                { cwd, repository },
              )).trim();
              if (tree === headTree) return yield* new NothingToCommit();
              if (request.newBranch !== undefined)
                yield* git.run(["switch", "--quiet", "-c", request.newBranch], {
                  cwd,
                  repository,
                  kind: "write",
                });
              yield* stage(cwd, repository, wanted, shown.files);
              const branch = request.newBranch ?? shown.branch;
              const before = yield* headOf(cwd, repository);
              if (before.head !== shown.head || before.branch !== branch)
                return yield* new CommitStale({ moved: null, branch: before.branch });
              return { env, tree, branch, before };
            }),
          );
          yield* trusted(worktree, before.branch);
          if (request.ready !== undefined && !(yield* request.ready))
            return yield* new CommitHeld();
          // What the commit runs under, read again once it has ended.
          const settingsBefore = yield* git.settings(cwd, repository);
          yield* Effect.forkScoped(
            Effect.sleep(STILL_WAITING).pipe(Effect.andThen(offer({ kind: "still waiting" }))),
          );
          // Not quiet: Git's own answer names the commit it made.
          const ran = yield* git
            .run(["commit", "--cleanup=whitespace", "-m", request.message], {
              cwd,
              repository,
              env,
              kind: "commit",
              asPerson: true,
            })
            .pipe(Effect.exit);
          // Settings or hooks that changed while it ran: Git may have run under
          // ones no one trusted, and nothing is read back under them.
          const moved = changedKeys(settingsBefore, yield* git.settings(cwd, repository));
          if (moved.length > 0) return yield* new CommitSettingsChanged({ keys: moved });
          const answer = yield* ran.pipe(
            Effect.map((done): string | null => text(done.stdout)),
            Effect.catchTag("GIT_TIMEOUT", () => Effect.succeed(null)),
            Effect.catch((failure) =>
              // Refused before Git started (a hook or setting not trusted as it is
              // now), or Git never ran: the commit's words aren't Git's.
              failure._tag === "GIT_SETTINGS_UNTRUSTED" ||
              failure._tag === "GIT_IDENTITY" ||
              failure._tag === "GIT_UNAVAILABLE" ||
              failure._tag === "GIT_NOT_STARTED" ||
              failure._tag === "FOLDER_MISSING"
                ? Effect.fail(failure)
                : headOf(cwd, repository).pipe(
                    Effect.flatMap((now) =>
                      Effect.fail(
                        new CommitFailed({
                          output: gitWords(failure),
                          branch: now.branch,
                        }),
                      ),
                    ),
                  ),
            ),
          );
          const made = yield* git.inLook(
            Effect.gen(function* () {
              const after = yield* headOf(cwd, repository);
              // Ended at its deadline with HEAD where it was: Git may still have
              // committed (a hook can move HEAD back), so the words don't claim.
              if (answer === null && after.head === shown.head)
                return yield* new CommitTimedOut({ branch: after.branch });
              /** `commit` as Git names it in full, or none. */
              const full = (commit: string) =>
                Effect.map(
                  git.run(["rev-parse", "--verify", "--quiet", "--end-of-options", commit], {
                    cwd,
                    repository,
                    ok: [1],
                  }),
                  (ran) => (ran.code === 0 ? text(ran.stdout).trim() : null),
                );
              // The commit Git made, from its own answer ("[branch abc1234] message");
              // ended at its deadline, HEAD if it is one commit on the one shown.
              const said = commitNamed(answer);
              const made =
                said !== undefined && said !== null
                  ? yield* full(`${said}^{commit}`)
                  : after.head !== null && (yield* full(`${after.head}^1`)) === shown.head
                    ? after.head
                    : null;
              // Looked at again after Git wrote: Code holds no program outside it,
              // so a branch moved in the instant before the write is said, never kept quiet.
              if (made === null)
                return yield* new CommitLandedElsewhere({
                  commit: null,
                  branch: after.branch,
                  expected: branch,
                });
              const tips = (yield* git.read(
                ["for-each-ref", "--format=%(refname:short)", "--points-at", made, "refs/heads/"],
                { cwd, repository },
              ))
                .split("\n")
                .filter(Boolean);
              if (
                branch === null ||
                !tips.includes(branch) ||
                (yield* full(`${made}^1`)) !== shown.head
              )
                return yield* new CommitLandedElsewhere({
                  commit: made,
                  branch: tips[0] ?? null,
                  expected: branch,
                });
              // Each path the commit changed, a hook's additions included, takes the commit's entry.
              const changed = (yield* git.read(
                ["diff", "--name-only", "-z", "--no-renames", "--end-of-options", shown.head, made],
                { cwd, repository },
              ))
                .split("\0")
                .filter(Boolean);
              // The person's index is set to the commit only while HEAD is on it.
              if (after.head === made)
                for (const some of pathBatches([...new Set([...shown.files, ...changed])]))
                  yield* git.run(
                    ["reset", "--quiet", "HEAD", "--", ...some.map((path) => `:(literal)${path}`)],
                    {
                      cwd,
                      repository,
                      kind: "write",
                    },
                  );
              return made;
            }),
          );
          if (branch === null)
            return yield* new CommitLandedElsewhere({
              commit: made,
              branch: null,
              expected: branch,
            });
          yield* offer({
            kind: "committed",
            commit: made,
            branch,
            handed: tree,
          });
        });

      const commit = (worktree: Worktree, request: CommitRequest) =>
        Stream.callback<CommitEvent, CommitFailure>((queue) =>
          git
            .serialAsPerson(worktree.clone)(
              run(worktree, request, (event) => Queue.offer(queue, event).pipe(Effect.asVoid)),
            )
            .pipe(Effect.andThen(Queue.end(queue)), Effect.provide(context)),
        );

      return Commits.of({ commit });
    }),
  );
}
