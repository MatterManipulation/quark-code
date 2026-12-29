// The person's trust in a repository's own Git settings and hooks: the card
// the Repositories page's Trust starts with, and the one an agent's commit
// raises, as committing runs those hooks. Trust in its commands stays the
// page's and setup's (`handlers.ts`): a commit runs none of them.
import { type Confirmation, Person } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { CARD_ITEMS, CARD_TEXT, codePoints, textBodies } from "../card-text.ts";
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

/** One text the person is asked to trust: none where its bytes aren't text. */
interface Said {
  readonly title: string;
  readonly text: string | undefined;
  readonly size: number;
  readonly at: string;
}

/** The first parts of each text, as many as a card holds: every text whole
 * where all fit, and one part at least of each while there is room. The yes
 * covers every byte, so a row names each text not shown whole. */
const textsShown = (texts: readonly Said[]) => {
  const items: { title: string; body: string; code: true }[] = [];
  const cut: string[] = [];
  texts.forEach(({ title, text, size, at }, place) => {
    const room = CARD_ITEMS - items.length;
    const parts =
      text === undefined
        ? []
        : textBodies(text, Math.max(Math.min(room, 1), room - (texts.length - 1 - place)));
    if (parts.length === 0 || parts.join("") !== text)
      cut.push(`${at} (${text === undefined ? "not text, " : ""}${size} bytes)`);
    parts.forEach((body, part) => {
      items.push({
        title: parts.length === 1 ? title : `${title}, part ${part + 1}`,
        body,
        code: true,
      });
    });
  });
  return { items, cut };
};

/** The card that asks for trust in a clone's own settings and hooks. */
export const trustCard = (
  repository: { readonly title: string; readonly clone: string },
  own: readonly OwnSetting[],
  why = "Read and trust them to let Code use this repository.",
): Confirmation => {
  const hooks: readonly OwnHook[] = own.filter(isHook);
  const configured = own.filter((each) => !isHook(each));
  const settings = configured.map((each) => each.shown).join("\n");
  const { items, cut } = textsShown([
    ...(configured.length === 0
      ? []
      : [
          {
            title: "Git settings added to its clone",
            text: settings,
            size: Buffer.byteLength(settings),
            at: `the Git settings of ${repository.clone} and its worktrees`,
          },
        ]),
    ...hooks.map(({ shown, text, size, path }) => ({ title: shown, text, size, at: path })),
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
      ...(cut.length === 0 ? [] : [{ label: "Not shown whole", value: named(cut), warn: true }]),
    ],
    ...(items.length === 0 ? {} : { details: { label: "What they say", items } }),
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
