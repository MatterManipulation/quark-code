import type { AgentEntry } from "@matter/sdk";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { Thread } from "../stored/threads.ts";
import { ThreadAgents } from "../threads/agents.ts";

/** A prompt's first line as History and the cards name a turn: whole words,
 * at most `PROMPT_POINTS` code points, an ellipsis where it was cut. */
const PROMPT_POINTS = 100;
const cutWords = (line: string) => {
  const points = Array.from(line);
  if (points.length <= PROMPT_POINTS) return line;
  const cut = points.slice(0, PROMPT_POINTS - 1).join("");
  const word = cut.lastIndexOf(" ");
  return `${(word > PROMPT_POINTS / 2 ? cut.slice(0, word) : cut).trimEnd()}…`;
};

/** Match the conversation's visible turns, including a fork's retained prefix. */
export const turnMessages = (entries: readonly AgentEntry[]): ReadonlyMap<string, string> => {
  const turns = new Map<string, string>();
  let prompt = "";
  for (const entry of entries) {
    if (entry.kind === "message" && entry.from.kind !== "agent")
      prompt = cutWords((entry.text.split("\n", 1)[0] ?? "").replace(/\s+/gu, " ").trim());
    if (entry.kind === "turn") turns.set(entry.id, prompt);
  }
  return turns;
};
export const messagesOf = (thread: Thread) =>
  Effect.gen(function* () {
    const agents = yield* ThreadAgents;
    const journal = yield* agents.use(thread, (agent) => Stream.runHead(agent.changes));
    return Option.isSome(journal)
      ? turnMessages(journal.value.value.entries)
      : new Map<string, string>();
  }).pipe(
    Effect.catch((failure) =>
      Effect.logWarning("History could not read the conversation’s turn names", failure).pipe(
        Effect.as(new Map<string, string>()),
      ),
    ),
  );
