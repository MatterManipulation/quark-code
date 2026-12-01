// Who an agent asks for a review, by the names it gives, and asking them
// where the pull request stays whatever the host says.
import * as Effect from "effect/Effect";
import type { HostRepo } from "../domain/hosts/repo.ts";
import { PrHostRefused, refusedForAgents } from "./name.ts";
import { PrReviewersUnknown, PrTeamsElsewhere } from "./service.ts";

export interface Reviewer {
  readonly id: string;
  readonly kind: "user" | "team";
  /** As the answer names them. */
  readonly name: string;
}

/** GitHub's as given: a login, or a team's org/slug. Bitbucket asks by
 * account, so its names are its workspace `members`'. */
export const namedReviewers = <E, R>(
  repo: HostRepo,
  names: readonly string[],
  members: Effect.Effect<readonly { readonly id: string; readonly name: string }[], E, R>,
): Effect.Effect<readonly Reviewer[], E | PrReviewersUnknown | PrTeamsElsewhere, R> =>
  Effect.gen(function* () {
    const unknown: string[] = [];
    const elsewhere: string[] = [];
    const github = repo.host === "github.com";
    const known = github ? [] : yield* members;
    const reviewers = names.flatMap((name): readonly Reviewer[] => {
      const wanted = name.trim().replace(/^@/, "");
      if (github) {
        if (!wanted.includes("/")) return [{ id: wanted, kind: "user", name: wanted }];
        // A team of the repository's own organization, which GitHub names by its slug.
        const [org, slug] = wanted.split("/");
        if (org?.toLowerCase() === repo.owner.toLowerCase() && slug)
          return [{ id: slug, kind: "team", name: wanted }];
        elsewhere.push(wanted);
        return [];
      }
      const found = known.find((each) => each.name.toLowerCase() === wanted.toLowerCase());
      if (found !== undefined) return [{ id: found.id, kind: "user", name: found.name }];
      unknown.push(name);
      return [];
    });
    if (elsewhere.length > 0) return yield* new PrTeamsElsewhere({ teams: elsewhere });
    if (unknown.length > 0) return yield* new PrReviewersUnknown({ names: unknown });
    return reviewers;
  });

export interface ReviewersAsked {
  readonly asked: readonly string[];
  readonly notAsked?: readonly {
    readonly reviewer: string;
    readonly why: string;
    readonly untrusted?: { readonly said: string };
  }[];
}

/** Asks `reviewers` by `ask`, of a pull request made already, so nothing here
 * fails: a host refuses a request whole. */
export const askAll = <E extends { readonly message: string }, R>(
  reviewers: readonly Reviewer[],
  ask: Effect.Effect<void, E, R>,
): Effect.Effect<ReviewersAsked, never, R> => {
  const names = reviewers.map((each) => each.name);
  return refusedForAgents(ask).pipe(
    Effect.as<ReviewersAsked>({ asked: names }),
    Effect.catch((failure) =>
      Effect.succeed<ReviewersAsked>({
        asked: [],
        notAsked: names.map((reviewer) => ({
          reviewer,
          why: failure.message,
          ...(failure instanceof PrHostRefused ? { untrusted: failure.untrusted } : {}),
        })),
      }),
    ),
  );
};
