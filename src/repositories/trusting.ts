// The person's trust in a repository's own Git settings and hooks: the card
// the Repositories page's Trust starts with, and the one an agent's commit
// raises, as committing runs those hooks. Trust in its commands stays the
// page's and setup's (`handlers.ts`): a commit runs none of them.
import { Person } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { Git } from "../domain/git/git.ts";
import { isHook } from "../domain/git/hooks.ts";
import { namesOf } from "../domain/git/settings.ts";
import { Points } from "../review/points.ts";
import type { RepositoryId } from "../stored/ids.ts";
import { exists, Paths } from "../stored/paths.ts";
import type { Repository } from "../stored/repositories.ts";
import { Threads } from "../threads/threads.ts";
import { Repositories } from "./repositories.ts";

export const settingsTrust = Effect.gen(function* () {
  const repositories = yield* Repositories;
  const threads = yield* Threads;
  const paths = yield* Paths;
  const git = yield* Git;
  const points = yield* Points;

  /** After a trust card, what each thread of the repository shows is read
   * again: its review panel and Git button, which a refusal for trust
   * stopped. */
  const readAgainFor = (repository: RepositoryId) =>
    Effect.flatMap(threads.all, (all) =>
      Effect.forEach(
        all.filter((thread) =>
          thread.repositories.some((each) => each.repositoryId === repository),
        ),
        (thread) => points.readAgain(thread.id),
        { discard: true },
      ),
    );

  /** Asks the person to trust the settings and hooks of the repository's
   * clone and worktrees that aren't trusted as they are now, and keeps
   * exactly those shown: true when it did. Asks nothing when all are.
   * `why` says what the trust is for, where it isn't using the repository. */
  const ask = Effect.fn(function* (repository: Repository, why?: string) {
    const id = repository.id;
    // The settings of its clone's own first, its worktrees' included:
    // until they are trusted Git reads nothing there, the commands file
    // included.
    const worktrees = yield* Effect.filter(
      (yield* threads.all).flatMap((thread) =>
        thread.repositories.flatMap((each) =>
          each.repositoryId === id && each.worktree._tag === "present"
            ? [paths.worktree(thread.id, each.folder)]
            : [],
        ),
      ),
      exists,
    );
    const own = [
      ...new Map(
        (yield* Effect.forEach([paths.clone(id), ...worktrees], (cwd) => git.settings(cwd, id), {
          concurrency: 4,
        }))
          .flat()
          .map((each) => [each.digest, each] as const),
      ).values(),
    ];
    const trusted = new Set(repository.trustedSettings);
    if (!own.some((each) => !trusted.has(each.digest))) return false;
    const hooks = own.filter(isHook);
    const configured = own.filter((each) => !isHook(each));
    yield* Person.confirm({
      title: `Trust ${repository.title}'s ${
        hooks.length === 0
          ? "Git settings"
          : configured.length === 0
            ? "Git hooks"
            : "Git settings and hooks"
      }?`,
      summary: `These settings and hooks can run programs. ${
        why ?? "Read and trust them to let Code use this repository."
      } Code asks again if they change.`,
      rows: [
        ...(configured.length === 0
          ? []
          : [{ label: "Settings", value: namesOf(configured).join(", "), warn: true as const }]),
        ...(hooks.length === 0
          ? []
          : [{ label: "Hooks", value: namesOf(hooks).join(", "), warn: true as const }]),
      ],
      details: {
        label: "What they say",
        items: [
          ...(configured.length === 0
            ? []
            : [
                {
                  title: "Git settings added to its clone",
                  body: configured.map((each) => each.shown).join("\n"),
                  code: true,
                },
              ]),
          ...hooks.map((each) => ({ title: each.shown, body: each.text, code: true })),
        ],
      },
      confirmLabel: "Trust",
    });
    // The yes is for exactly the settings shown.
    yield* repositories.trustSettings(
      id,
      own.map((each) => each.digest),
    );
    return true;
  });

  return { ask, readAgainFor };
});
