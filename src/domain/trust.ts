// What the person has trusted of each repository, by the stored
// repository's id (`Synced.id`), never its name. Code's records of their
// answers provide it and drop a repository's trust with the repository. An
// answer not yet asked is no.
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export class Trust extends Context.Service<
  Trust,
  {
    /** Whether its commands may run: `hash` is the commands text the person
     * said yes to, and `null` stands for a repository with no commands file,
     * trusted by their yes for it alone and asked again once a file comes. */
    readonly trusts: (repositoryId: string, hash: string | null) => Effect.Effect<boolean>;
    /** Whether its clone was made from `address`: never, for a repository
     * made here or one that is no more. */
    readonly madeFrom: (repositoryId: string, address: string) => Effect.Effect<boolean>;
    /** The settings of its clone's own that the person was shown and
     * trusted, each by its digest (`git/settings.ts`): none until they have. */
    readonly settings: (repositoryId: string) => Effect.Effect<ReadonlySet<string>>;
  }
>()("@matter/code/Trust") {}
