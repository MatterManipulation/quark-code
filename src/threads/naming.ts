// A thread's name: a title drawn by the person's quick model with the kit's
// one rule (`Generate.nameFor`), from its first message as it starts and
// from where it stands when the person asks again, and the plain fallback
// from the message's own first words until a model answers. Never a blocked
// send. The branch can't wait: it is the model's words within `NAMING`, else
// the fallback's. The title can: it takes the model's name when it comes.
import type { AgentEntry } from "@matter/sdk";
import { NAME_MAX } from "@matter/sdk";
import { Generate } from "@matter/sdk/backend";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

/** How long a send's worktree waits for a model's name before its branch
 * takes the fallback's words. */
export const NAMING = Duration.seconds(6);
const BRANCH_WORDS = 4;
/** What a thread is to the model. */
const KIND = "coding task";
/** What of each part of a conversation the model reads. */
const PART_CODE_POINTS = 1_500;

const cut = (text: string, length: number) => {
  const points = [...text];
  return points.length <= length
    ? text
    : `${points
        .slice(0, length - 1)
        .join("")
        .trimEnd()}…`;
};

export interface Name {
  readonly title: string;
  /** Words for the branch, before the prefix and Git's rules are applied. */
  readonly branch: string;
}

/** A title's first words, for its branch. */
const branchOf = (title: string) =>
  title
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .slice(0, BRANCH_WORDS)
    .join(" ");

/** The name a message gives by itself: its first line as the title, without
 * code marks, its first words as the branch. */
export const fallbackName = (message: string): Name => {
  const line =
    message
      .split("\n")
      .map((each) => each.trim())
      .find((each) => each !== "") ?? "";
  return {
    // A closing full stop goes, as the kit's names drop it (`nameOf`): a
    // title is a name, and cards ask "Delete <title>?".
    title:
      cut(
        line
          .replace(/`/g, "")
          .replace(/[.。]+$/u, "")
          .trim(),
        NAME_MAX,
      ) || "New thread",
    branch: branchOf(line),
  };
};

/** A model's name for the first message, whenever it answers (Matter bounds
 * a quick answer), or none when no model could. */
export const generatedName = Effect.fn("Naming.generate")(function* (message: string) {
  const title = yield* Generate.nameFor({
    kind: KIND,
    from: message,
    purpose: "Name a new thread and its branch",
  }).pipe(Effect.catch(() => Effect.succeed(null)));
  return title === null ? null : ({ title, branch: branchOf(title) } satisfies Name);
});

/** What a thread is about now: the message it began with, and its agent's
 * latest answer, each cut to what the model reads of it. */
export const threadWords = (first: string, entries: readonly AgentEntry[]) => {
  const asked = entries.find((entry) => entry.kind === "message" && entry.from.kind === "person");
  const began = asked?.kind === "message" ? asked.text : first;
  const answer = entries.findLast((entry) => entry.kind === "reply" && entry.parent === undefined);
  return [
    `It began with: ${[...began].slice(0, PART_CODE_POINTS).join("")}`,
    ...(answer?.kind === "reply"
      ? [`Its latest answer: ${[...answer.text].slice(-PART_CODE_POINTS).join("")}`]
      : []),
  ].join("\n\n");
};

/** The model's name for a thread now, from `threadWords`: the person asked,
 * so its failure is theirs to read. */
export const nameAgain = (words: string) =>
  Generate.nameFor({ kind: KIND, from: words, purpose: "Name a thread again" });
