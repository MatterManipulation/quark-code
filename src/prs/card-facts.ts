// What a card shows is what its act checks. Each pull request act that asks
// the person turns a host read into its card's facts, a plain value, with one
// function; the card is drawn from that value alone, the yes carries it, and
// before the write the act reads again, runs the same function and compares
// the two values whole. A fact added to a card is checked with no one
// remembering to; a fact a card doesn't show can't decide what is written.
import * as Effect from "effect/Effect";
import { PrBaseMoved, PrChanged, PrHeadMoved } from "../domain/prs/failures.ts";

/** A card's facts, split where its act reads them: `decide` is what the
 * write and its eligibility use, compared whole after the yes; `show` is
 * drawn on the card as of its read and never compared. One deciding fact is
 * derived from the shown ones, `warnings`: what the card warned the person
 * of (a failed check, changes requested, a merge blocked), which their yes
 * accepts. A warning the card didn't show refuses; one gone goes on. */
export interface CardFacts {
  readonly decide: object & { readonly warnings?: readonly string[] };
  readonly show?: object;
}
const fieldsOf = (facts: object) => facts as Readonly<Record<string, unknown>>;

/** How a refusal names each fact a card shows, where it isn't its key. */
const FACT_WORDS: Readonly<Record<string, string>> = {
  state: "state",
  title: "title",
  fork: "fork",
  maintainerEdits: "say over maintainers' edits",
  queue: "merge queue",
  method: "merge method",
  credits: "Co-Authored-By setting",
  branch: "branch",
  repository: "branch's repository",
};

const same = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other);

/** The first deciding fact that differs between the card's and a fresh
 * read's, the head before the base before the rest; warnings apart. */
export const differing = (shown: object, now: object): string | null => {
  const one = fieldsOf(shown);
  const other = fieldsOf(now);
  const keys = [...new Set(["head", "base", ...Object.keys(one), ...Object.keys(other)])];
  return (
    keys.find(
      (key) => key !== "warnings" && (key in one || key in other) && !same(one[key], other[key]),
    ) ?? null
  );
};

/** The refusal a deciding fact that differs makes, decided here alone. */
export const refusalOf = (key: string, shown: object, now: object) =>
  key === "head"
    ? new PrHeadMoved()
    : key === "base"
      ? new PrBaseMoved()
      : new PrChanged({
          fact: FACT_WORDS[key] ?? key,
          which:
            key === "state"
              ? `${String(fieldsOf(shown)[key])} then, ${String(fieldsOf(now)[key])} now`
              : "",
        });

/** Reads the facts again and compares the deciding ones whole with the
 * card's, and its warnings: what differs, or a warning it didn't show,
 * refuses before any write. Answers the fresh facts. Put it inside whatever
 * retries the write, so a retry compares again. */
export const stillAsShown = <F extends CardFacts, E, R>(
  shown: F,
  read: Effect.Effect<F, E, R>,
): Effect.Effect<F, E | PrHeadMoved | PrBaseMoved | PrChanged, R> =>
  Effect.flatMap(read, (now) => {
    const key = differing(shown.decide, now.decide);
    if (key !== null) return Effect.fail(refusalOf(key, shown.decide, now.decide));
    const accepted = new Set(shown.decide.warnings ?? []);
    const added = (now.decide.warnings ?? []).filter((warning) => !accepted.has(warning));
    return added.length === 0
      ? Effect.succeed(now)
      : Effect.fail(new PrChanged({ fact: "warnings", which: added.join("; ") }));
  });
