// A push of exactly the commit the person was shown, to the worktree's own
// branch at the repository's address as Code keeps it (the one the person
// added; never a remote's name read from the clone's settings, which a
// sibling thread's agent can edit), as their Git pushes: with their sign-in (an SSH key or a
// credential helper, never a host token of Code's), their pre-push hook run,
// and only in a repository they trust. The object id on the left of the
// refspec means what goes is what was shown, whatever the branch is by then.
// Nothing here can force: there is no parameter for it. A setting can still
// rewrite an address (`url.*.insteadOf`), so the settings the person trusted
// are read again once the push has ended, failed or not, and a change during
// it is said.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { headOf } from "../checkpoints/capture.ts";
import { commandLine, shellOf } from "../command-line.ts";
import { STILL_WAITING } from "../commit/commit.ts";
import type { RepositoryUntrusted } from "../commit/failures.ts";
import type { GitFailure } from "../git/failures.ts";
import { Git, reasonOf, text } from "../git/git.ts";
import { changedKeys } from "../git/settings.ts";
import { asPersonTrusted } from "../person.ts";
import { GitInputInvalid, NoRemote, ObjectId, type Worktree } from "../thread.ts";
import type { Trust } from "../trust.ts";
import { keptBranches } from "../worktrees/start.ts";
import {
  PushDiverged,
  PushFailed,
  PushForkHead,
  PushOnDefault,
  PushRedirected,
  PushRejected,
  PushSettingsChanged,
  PushStale,
} from "./failures.ts";

/** Where a branch made from a fork's head is marked, by its name: never pushed. */
export const FORK_HEADS = "refs/code/fork/";

/** Refuses a branch made from a fork's head: Push and Create PR alike. */
export const unforked = (worktree: Pick<Worktree, "clone" | "repositoryId" | "branch">) =>
  Effect.gen(function* () {
    const git = yield* Git;
    const marked = yield* git.run(
      ["show-ref", "--verify", "--quiet", `${FORK_HEADS}${worktree.branch}`],
      { cwd: worktree.clone, repository: worktree.repositoryId, ok: [1] },
    );
    if (marked.code === 0) return yield* new PushForkHead({ branch: worktree.branch });
  });

/** What of Git's output a failure carries. */
const OUTPUT = 4096;

/** The clone's own settings that would send a push somewhere other than the
 * origin the repository was cloned from. An agent in a worktree can write
 * them; the person's global ones are theirs and aren't read here. Git lists
 * a name's last part in lower case. */
const REDIRECTS =
  /^(?:remote\.origin\.(?:url|pushurl|receivepack|mirror)|url\..+\.(?:insteadof|pushinsteadof))$/;

export type PushEvent =
  | { readonly kind: "still waiting" }
  | { readonly kind: "pushed"; readonly commit: string; readonly branch: string };

export type PushFailure =
  | GitFailure
  | GitInputInvalid
  | RepositoryUntrusted
  | PushStale
  | PushOnDefault
  | PushForkHead
  | NoRemote
  | PushRedirected
  | PushDiverged
  | PushRejected
  | PushSettingsChanged
  | PushFailed;

/** The refusal in a push's porcelain output that ended with code 1: the
 * remote's, or, with no ref refused, what Git and the pre-push hook said. */
const refusedBy = (
  branch: string,
  stdout: string,
  stderr: string,
  command: string | null,
): PushFailure => {
  const refused = stdout.split("\n").find((line) => line.startsWith("!\t"));
  if (refused === undefined)
    return new PushFailed({ output: reasonOf(stderr).slice(-OUTPUT), command });
  const summary = refused.split("\t")[2]?.trim() ?? "";
  // `[rejected] (non-fast-forward)` or `(fetch first)`: origin's branch has commits this one doesn't.
  if (summary.startsWith("[rejected]")) return new PushDiverged({ branch, said: summary });
  const remote = stderr
    .split("\n")
    .filter((line) => line.startsWith("remote:"))
    .map((line) => line.slice("remote:".length).trim())
    .filter(Boolean)
    .join("\n");
  return new PushRejected({ said: (remote || summary).slice(-OUTPUT), command });
};

export class Pushes extends Context.Service<
  Pushes,
  {
    /** Pushes `shown.head`, the commit the button showed, to the worktree's
     * branch at `address`, the repository's own as Code keeps it (none: made
     * here): "still waiting" after 10 s, then what was pushed. */
    readonly push: (
      worktree: Worktree,
      shown: { readonly head: string },
      address: string | null,
    ) => Stream.Stream<PushEvent, PushFailure>;
  }
>()("@matter/code/Pushes") {
  static readonly layer = Layer.effect(
    Pushes,
    Effect.gen(function* () {
      const git = yield* Git;
      const context = yield* Effect.context<Git | Trust>();

      const run = (
        worktree: Worktree,
        shown: { readonly head: string },
        address: string | null,
        offer: (event: PushEvent) => Effect.Effect<void>,
      ) =>
        Effect.gen(function* () {
          const head = yield* Schema.decodeUnknownEffect(ObjectId)(shown.head).pipe(
            Effect.mapError(() => new GitInputInvalid()),
          );
          const cwd = worktree.path;
          const repository = worktree.repositoryId;
          if (address === null) return yield* new NoRemote();
          const branch = yield* Effect.gen(function* () {
            const now = yield* headOf(cwd, repository);
            if (now.head !== head || now.branch === null) return yield* new PushStale();
            const { branch } = now;
            yield* unforked({ ...worktree, branch });
            const [main, ...started] = yield* keptBranches(worktree);
            if (branch === main || started.includes(branch))
              return yield* new PushOnDefault({ branch, started: branch !== main });
            return branch;
          }).pipe(git.inLook);
          // In an untrusted clone Git.run refuses these before now; this is what holds in a trusted one.
          const before = yield* Effect.gen(function* () {
            const before = yield* git.settings(cwd, repository);
            const redirect = before.find(({ key }) => REDIRECTS.test(key));
            if (redirect !== undefined) return yield* new PushRedirected({ key: redirect.key });
            yield* asPersonTrusted(worktree, branch);
            return before;
          }).pipe(git.listingOnce);
          yield* Effect.forkScoped(
            Effect.sleep(STILL_WAITING).pipe(Effect.andThen(offer({ kind: "still waiting" }))),
          );
          const args = [
            "push",
            "--porcelain",
            // Progress keeps it from reading as silent while objects go.
            "--progress",
            "--no-recurse-submodules",
            "--no-follow-tags",
            "--end-of-options",
            address,
            `${head}:refs/heads/${branch}`,
          ];
          const exit = yield* Effect.exit(
            git.run(args, { cwd, repository, kind: "push", asPerson: true, ok: [1] }),
          );
          // Read again once it has ended, however it ended: a setting that
          // changed while it ran (a rewrite of the address, a program for
          // Git's SSH, a hook) may have sent it elsewhere or run as the person.
          const keys = changedKeys(before, yield* git.settings(cwd, repository));
          if (keys.length > 0)
            return yield* new PushSettingsChanged({ address, commit: head, branch, keys });
          const ran = yield* exit;
          if (ran.code !== 0)
            return yield* refusedBy(
              branch,
              text(ran.stdout),
              text(ran.stderr),
              // The push as Git ran it, for the person's shell.
              commandLine(shellOf(process.platform), ["git", "-C", cwd, ...args]),
            );
          // A push to an address updates no remote-tracking ref: Code notes it, as Git does for a remote.
          yield* git.run(["update-ref", "--no-deref", `refs/remotes/origin/${branch}`, head], {
            cwd: worktree.clone,
            repository,
            kind: "write",
          });
          yield* offer({ kind: "pushed", commit: head, branch });
        }).pipe(Effect.scoped);

      const push = (worktree: Worktree, shown: { readonly head: string }, address: string | null) =>
        Stream.callback<PushEvent, PushFailure>((queue) =>
          git
            .serialAsPerson(worktree.clone)(
              run(worktree, shown, address, (event) =>
                Queue.offer(queue, event).pipe(Effect.asVoid),
              ),
            )
            .pipe(Effect.andThen(Queue.end(queue)), Effect.provide(context)),
        );

      return Pushes.of({ push });
    }),
  );
}
