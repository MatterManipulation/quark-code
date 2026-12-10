// Making a pull request from a thread's pushed branch, for both doors: the
// agent's may name the reviewers asked with it.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { Guard } from "../allowed.ts";
import { Git, text } from "../domain/git/git.ts";
import { HostRefused } from "../domain/hosts/failures.ts";
import { Hosts } from "../domain/hosts/hosts.ts";
import type { HostRepo } from "../domain/hosts/repo.ts";
import { PrLane } from "../domain/prs/lane.ts";
import { type PrRef, prPage } from "../domain/prs/model.ts";
import { unforked } from "../domain/push/push.ts";
import type { Worktree } from "../domain/thread.ts";
import type { Trust } from "../domain/trust.ts";
import { startBranch } from "../domain/worktrees/start.ts";
import { PullRequests } from "../prs/prs.ts";
import { askAll, type Reviewer, type ReviewersAsked } from "../prs/reviewers.ts";
import { type At, type GitActs, hostRepo } from "./acts.ts";
import { PrNoHost, PrNotPushed } from "./service.ts";

export const prCreation = Effect.fn("Git.prCreation")(function* ({
  at,
  lookUp,
}: Pick<GitActs, "at" | "lookUp">) {
  const git = yield* Git;
  const hosts = yield* Hosts;
  const prLane = yield* PrLane;
  const pulls = yield* PullRequests;
  const domain = yield* Effect.context<Git | Trust>();

  /** The branch the worktree is on, pushed at `reviewed` (HEAD and origin's
   * branch both there), and `expected` when given; else `PR_NOT_PUSHED`. */
  const pushedBranch = Effect.fn(function* (
    worktree: Worktree,
    reviewed: string,
    expected?: string,
  ) {
    const cwd = worktree.path;
    const repositoryId = worktree.repositoryId;
    return yield* git.inLook(
      Effect.gen(function* () {
        const branch = yield* git.run(["symbolic-ref", "--quiet", "--short", "HEAD"], {
          cwd,
          repository: repositoryId,
          ok: [1],
        });
        const name = text(branch.stdout).trim();
        const [head, origin] = yield* Effect.all(
          [
            git.read(["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"], {
              cwd,
              repository: repositoryId,
            }),
            git.run(
              [
                "rev-parse",
                "--verify",
                "--quiet",
                "--end-of-options",
                `refs/remotes/origin/${name}`,
              ],
              { cwd, repository: repositoryId, ok: [1] },
            ),
          ],
          { concurrency: 2 },
        );
        // As the caller saw it: their head, on origin's branch.
        if (
          branch.code !== 0 ||
          (expected !== undefined && name !== expected) ||
          head.trim() !== reviewed ||
          origin.code !== 0 ||
          text(origin.stdout).trim() !== reviewed
        )
          return yield* new PrNotPushed();
        return name;
      }),
    );
  });

  /** The pull request from the worktree's branch, pushed at `head`, into the
   * branch it started from (by default the default branch): one the host already has is taken, never a second made.
   * `text` is asked for only when one is to be made, and the branch is
   * checked again after it, just before the host is asked. `named` are the
   * reviewers asked on either, found before anything is made; `asking` guards
   * the request that asks them once it is. */
  const createPr = <E, R, E2, R2>(
    input: At & { readonly head: string },
    text: Effect.Effect<{ title: string; body: string; draft: boolean }, E, R>,
    named: (repo: HostRepo) => Effect.Effect<readonly Reviewer[] | undefined, E2, R2>,
    asking: Guard,
  ) =>
    Effect.gen(function* () {
      const { worktree, repository } = yield* at(input);
      const repo = hostRepo(repository);
      if (repo === null) return yield* new PrNoHost();
      yield* unforked(worktree).pipe(Effect.provide(domain));
      const name = yield* pushedBranch(worktree, input.head);
      const reviewers = yield* named(repo);
      const answer = Effect.fn(function* (ref: PrRef, made: boolean, askedInIt: boolean) {
        const reviews: ReviewersAsked | undefined =
          reviewers === undefined
            ? undefined
            : yield* askAll(
                reviewers,
                askedInIt ? Effect.void : asking(hosts.requestReviewers(ref, reviewers, true)),
              );
        // The lane reads it in its own turn; the call waits for no read.
        yield* prLane.invalidate(ref);
        return { number: ref.number, page: prPage(ref), made, ...reviews };
      });
      const open = yield* lookUp(repo, name, "now");
      if (Option.isSome(open)) {
        yield* pulls.keep(input.membershipId, open.value, name);
        return yield* answer(open.value, false, false);
      }
      const { title, body, draft } = yield* text;
      // A draft can take minutes: the branch must still be what was read.
      yield* pushedBranch(worktree, input.head, name);
      const base = yield* startBranch(worktree).pipe(Effect.provide(domain));
      const pr = { title, body, branch: name, base, draft };
      const bare = Effect.map(hosts.create(repo, pr), (ref) => ({ ref, askedInIt: false }));
      // Bitbucket takes the reviewers as it makes it. A refusal may be for
      // one of them: it is made without, and they are asked after.
      const creating =
        reviewers === undefined || repo.host === "github.com"
          ? bare
          : hosts.create(repo, { ...pr, reviewers: reviewers.map((each) => each.id) }).pipe(
              Effect.map((ref) => ({ ref, askedInIt: true })),
              Effect.catchIf(
                (failure) => failure instanceof HostRefused && failure.status === 400,
                () => bare,
              ),
            );
      // The host makes it before Code can keep it: once it has answered, the
      // row is written whatever stops the call; a stop before the answer is
      // healed by the next look, which finds it.
      const { ref, askedInIt } = yield* Effect.uninterruptibleMask((restore) =>
        restore(creating).pipe(
          Effect.tap((made) => pulls.keep(input.membershipId, made.ref, name)),
        ),
      );
      return yield* answer(ref, true, askedInIt);
    });

  return createPr;
});

export type PrCreation = Effect.Success<ReturnType<typeof prCreation>>;
