// The person's trust in a repository's own Git settings and hooks: the card
// the Repositories page's Trust starts with, and the one an agent's commit
// raises, as committing runs those hooks. Trust in its commands stays the
// page's and setup's (`handlers.ts`): a commit runs none of them.
import { type Confirmation, Person } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { CARD_ITEMS, CARD_TEXT, codePoints, packed, textBodies } from "../card-text.ts";
import { Git } from "../domain/git/git.ts";
import { isHook, type OwnHook } from "../domain/git/hooks.ts";
import { namesOf, type OwnSetting } from "../domain/git/settings.ts";
import { Points } from "../review/points.ts";
import type { RepositoryId } from "../stored/ids.ts";
import { exists, Paths } from "../stored/paths.ts";
import type { Repository } from "../stored/repositories.ts";
import { Threads } from "../threads/threads.ts";
import { Repositories } from "./repositories.ts";

/** Names a row holds before it says how many more, where all don't fit. */
const NAMED = 20;
const named = (names: readonly string[]) => {
  const all = names.join(", ");
  return codePoints(all) <= CARD_TEXT
    ? all
    : `${names.slice(0, NAMED).join(", ")}, and ${names.length - NAMED} more`;
};

/** The card's texts within what Matter takes of them: each whole where all
 * fit, else as many parts of each as do. The yes covers every byte, so what
 * isn't shown is named on a row, with how long it is and where to read it. */
const textsShown = (
  texts: readonly { readonly title: string; readonly text: string; readonly at: string }[],
) => {
  const all = texts.map((each) => ({ ...each, parts: textBodies(each.text) }));
  const itemsAt = (most: number) =>
    all.reduce((sum, { parts }) => sum + Math.min(parts.length, most), 0);
  let most = CARD_ITEMS;
  while (most > 1 && itemsAt(most) > CARD_ITEMS) most -= 1;
  const shown = itemsAt(most) > CARD_ITEMS ? all.slice(0, CARD_ITEMS - 1) : all;
  const left = all.slice(shown.length);
  const cut = shown.filter(({ parts }) => parts.length > most);
  const [places] = packed(left.map(({ at }) => at));
  return {
    rows: [
      ...(cut.length === 0
        ? []
        : [{ label: "Not shown whole", value: named(cut.map((each) => each.title)), warn: true }]),
      ...(left.length === 0
        ? []
        : [{ label: "Not shown", value: named(left.map((each) => each.title)), warn: true }]),
    ],
    items: [
      ...shown.flatMap(({ title, text, at, parts }) =>
        parts.slice(0, most).map((body, part) => ({
          title: `${title}${parts.length === 1 ? "" : `, part ${part + 1} of ${parts.length}`}${
            part + 1 === most && parts.length > most
              ? `. It is ${text.length} characters long, and only its start is shown. Read the rest in ${at}`
              : ""
          }`,
          body,
          code: true,
        })),
      ),
      ...(places === undefined
        ? []
        : [
            {
              title: `${left.length} more files, not shown. Read them before you trust them${
                places.lines < left.length ? `; the first ${places.lines} are` : ""
              }`,
              body: places.text,
              code: true,
            },
          ]),
    ],
  };
};

/** The card that asks for trust in a clone's own settings and hooks. */
export const trustCard = (
  repository: { readonly title: string; readonly clone: string },
  own: readonly OwnSetting[],
  why = "Read and trust them to let Code use this repository.",
): Confirmation => {
  const hooks: readonly OwnHook[] = own.filter(isHook);
  const configured = own.filter((each) => !isHook(each));
  const texts = textsShown([
    ...(configured.length === 0
      ? []
      : [
          {
            title: "Git settings added to its clone",
            text: configured.map((each) => each.shown).join("\n"),
            at: `the Git settings of ${repository.clone} and its worktrees`,
          },
        ]),
    ...hooks.map(({ shown, text, path }) => ({ title: shown, text, at: path })),
  ]);
  return {
    title: `Trust ${repository.title}'s ${
      hooks.length === 0
        ? "Git settings"
        : configured.length === 0
          ? "Git hooks"
          : "Git settings and hooks"
    }?`,
    summary: `These settings and hooks can run programs. ${why} Code asks again if they change.`,
    rows: [
      ...(configured.length === 0
        ? []
        : [{ label: "Settings", value: named(namesOf(configured)), warn: true }]),
      ...(hooks.length === 0 ? [] : [{ label: "Hooks", value: named(namesOf(hooks)), warn: true }]),
      ...texts.rows,
    ],
    details: { label: "What they say", items: texts.items },
    confirmLabel: "Trust",
  };
};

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
    yield* Person.confirm(trustCard({ title: repository.title, clone: paths.clone(id) }, own, why));
    // The yes is for exactly the settings and hooks the card was drawn from.
    yield* repositories.trustSettings(
      id,
      own.map((each) => each.digest),
    );
    return true;
  });

  return { ask, readAgainFor };
});
