// The pull request an agent's call names (`name.ts`): a pull request no
// thread holds is acted on and read all the same, by its address.
import * as Effect from "effect/Effect";
import { type PrRef, prKey } from "../domain/prs/model.ts";
import { type GitActs, hostRepo } from "../git/acts.ts";
import { Repositories } from "../repositories/repositories.ts";
import type { MembershipId, ThreadId } from "../stored/ids.ts";
import { onBranch } from "../stored/prs.ts";
import { Threads } from "../threads/threads.ts";
import { toolThread } from "../threads/tool-thread.ts";
import { type PrNamed, PrNotInCode, PrNotNamed, prOfUrl } from "./name.ts";
import { PullRequests } from "./prs.ts";

/** `ref`, if it is a pull request of a repository Code has: one by its
 * page's address, an agent's, or the Pull requests page's. */
export const ofCode = (repositories: (typeof Repositories)["Service"], ref: PrRef) =>
  Effect.as(repositoryOf(repositories, ref), ref);

/** The one of Code's repositories `ref` is in. */
export const repositoryOf = (repositories: (typeof Repositories)["Service"], ref: PrRef) =>
  Effect.gen(function* () {
    const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();
    const found = (yield* repositories.state.get).find((repository) => {
      const repo = hostRepo(repository);
      return (
        repo !== null &&
        repo.host === ref.repo.host &&
        same(repo.owner, ref.repo.owner) &&
        same(repo.name, ref.repo.name)
      );
    });
    if (found === undefined) return yield* new PrNotInCode();
    return found;
  });

export const prNamer = (acts: GitActs) =>
  Effect.gen(function* () {
    const threads = yield* Threads;
    const pulls = yield* PullRequests;
    const repositories = yield* Repositories;

    /** Where a thread holds `ref` on its worktree's branch, that membership. */
    const heldBy = Effect.fn(function* (ref: PrRef) {
      const kept = yield* pulls.state.get;
      for (const thread of yield* threads.state.get)
        for (const member of thread.repositories) {
          const pr = onBranch(kept[member.id], member.worktree);
          if (pr !== null && prKey(pr.ref) === prKey(ref))
            return { at: { threadId: thread.id, membershipId: member.id }, pr };
        }
      return undefined;
    });

    return Effect.fn("PullRequests.named")(function* (given: {
      readonly threadId?: ThreadId;
      readonly membershipId?: MembershipId;
      readonly url?: string;
    }) {
      if (given.url !== undefined && given.membershipId === undefined) {
        const asked = prOfUrl(given.url);
        if (asked === null) return yield* new PrNotInCode();
        // As the clone's own address writes it, which threads hold theirs by:
        // a host takes any capitals, `prKey` doesn't.
        const repo = hostRepo(yield* repositoryOf(repositories, asked)) ?? asked.repo;
        const ref = { repo, number: asked.number };
        const held = yield* heldBy(ref);
        if (held !== undefined) return held satisfies PrNamed;
        return { at: null, pr: { ref, branch: "", mergedAt: null } } satisfies PrNamed;
      }
      const thread = yield* toolThread(given.threadId).pipe(
        Effect.provideService(Threads, threads),
      );
      if (given.membershipId !== undefined) {
        const at = { threadId: thread.id, membershipId: given.membershipId };
        return { at, pr: (yield* acts.kept(at)).pr } satisfies PrNamed;
      }
      // "This one": the thread's one pull request.
      const held = yield* Effect.forEach(thread.repositories, (member) =>
        acts.kept({ threadId: thread.id, membershipId: member.id }).pipe(
          Effect.map(({ pr }) => [{ at: { threadId: thread.id, membershipId: member.id }, pr }]),
          Effect.catchTag("NO_PR", () => Effect.succeed([])),
        ),
      );
      const [one, ...more] = held.flat();
      if (one === undefined || more.length > 0) return yield* new PrNotNamed();
      return one satisfies PrNamed;
    });
  });
