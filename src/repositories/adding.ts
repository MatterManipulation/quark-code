// What an agent's list of sources comes to before anyone is asked, and the
// one card for it. Each source is answered in its place: one that can't be
// added is refused with why and never shown; one Code has is already there;
// the rest, each once, are what the card shows and the yes adds.
// One card keeps all 200 addresses readable, even at their maximum length:
// 50 rows, then at most 50 detail blocks holding three 2,000-character sources.
import type { Confirmation } from "@matter/sdk/backend";
import type { RepositoryId } from "../stored/ids.ts";
import type { AddResult } from "./service.ts";
import { titleFrom } from "./title.ts";

/** A source as the card leaves it: refused with why, or its address and
 * the repository Code has from it (none: the yes adds it). */
export type Planned =
  | Extract<AddResult, { readonly _tag: "refused" }>
  | { readonly _tag: "source"; readonly url: string; readonly id: RepositoryId | null };

/** How long a card's details text may be, in code points (Matter's limit). */
const DETAILS_LENGTH = 8_000;

/** How long a refusal's reason may be, in characters (code points). */
const REASON_LENGTH = 160;

/** A folder's refusal without its path, which the agent gave. */
const FOLDER_REASONS: Readonly<Record<string, string>> = {
  SOURCE_MISSING: "That folder is missing.",
  SOURCE_NOT_A_REPOSITORY: "That folder isn't a Git repository.",
};

/** A failure as one source's refusal, its words cut to the answer's bound,
 * never inside a character. */
export const refusedOf = (failure: {
  readonly code: string;
  readonly message: string;
}): Planned & { readonly _tag: "refused" } => {
  const words = [...(FOLDER_REASONS[failure.code] ?? failure.message)];
  return {
    _tag: "refused",
    code: failure.code,
    reason:
      words.length <= REASON_LENGTH
        ? words.join("")
        : `${words.slice(0, REASON_LENGTH - 1).join("")}…`,
  };
};

/** The addresses the yes adds, each once, in the order given. */
export const toAdd = (planned: readonly Planned[]): readonly string[] => [
  ...new Set(
    planned.flatMap((each) => (each._tag === "source" && each.id === null ? [each.url] : [])),
  ),
];

export const addingCard = (planned: readonly Planned[]): Confirmation => {
  const sources = toAdd(planned);
  const already = new Set(
    planned.flatMap((each) => (each._tag === "source" && each.id !== null ? [each.id] : [])),
  ).size;
  // Packed by what the card's limit counts: code points, as the sources' own.
  const blocks: { text: string; length: number }[] = [];
  for (const source of sources.slice(50)) {
    const line = `${titleFrom(source)}  ${source}`;
    const length = [...line].length;
    const last = blocks.at(-1);
    if (last !== undefined && last.length + 1 + length <= DETAILS_LENGTH)
      blocks[blocks.length - 1] = {
        text: `${last.text}\n${line}`,
        length: last.length + 1 + length,
      };
    else blocks.push({ text: line, length });
  }
  return {
    title: `Add ${sources.length} ${sources.length === 1 ? "repository" : "repositories"}?`,
    summary: `Code makes its own copy of each repository, one at a time.${
      already === 0 ? "" : ` ${already} ${already === 1 ? "is" : "are"} already in Code.`
    }`,
    rows: sources
      .slice(0, 50)
      .map((source) => ({ label: titleFrom(source) || "Repository", value: source })),
    ...(blocks.length === 0
      ? {}
      : {
          details: {
            label: "Remaining repositories and sources",
            items: blocks.map(({ text }, at) => ({
              title: blocks.length === 1 ? "Repositories" : `Part ${at + 1} of ${blocks.length}`,
              body: text,
              code: true,
            })),
          },
        }),
    confirmLabel: sources.length === 1 ? "Add repository" : `Add ${sources.length} repositories`,
  };
};
