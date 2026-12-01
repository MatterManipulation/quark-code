// Who an agent is, as Code draws it in its own window (the author of a
// message on lines): from what Matter stamped on the call (its kind, and the
// quark whose agent it is), with every title and name quoted, in the very
// words Matter uses for the same agent (`agentWords`, which the kit keeps to
// Matter). What Code sends a thread names no writer: the writer goes to Matter
// as `from`, and Matter words it. No Node: the window draws it too.
import type { CallAgent } from "@matter/sdk";
import type { Caller } from "./caller-shape.ts";

/** Code points of a name or a title Code keeps, as Matter's stamp does. */
const KEPT_MAX = 256;

/** A name as one line of at most `KEPT_MAX` code points. */
const oneLine = (text: string) =>
  [...text.replace(/[\p{Cc}\p{Z}]+/gu, " ").trim()].slice(0, KEPT_MAX).join("").trim();

/** The caller as Code keeps it; none for a call no agent made. */
export const callerOf = (agent: CallAgent | undefined): Caller | undefined => {
  if (agent === undefined) return undefined;
  if (agent.kind === "matter") return { _tag: "matter" };
  if (agent.kind === "quark")
    return { _tag: "quark", quark: oneLine(agent.quark.title), name: oneLine(agent.name) };
  const named = agent.name === undefined ? "" : oneLine(agent.name);
  return named === "" ? { _tag: "outside" } : { _tag: "outside", name: named };
};

/** A name or a title as Matter quotes it: one line, at most 64 code points,
 * its double quotes turned single and its square brackets round. */
const quoted = (text: string) => {
  const line = text
    .replace(/[\p{Cc}\p{Z}]+/gu, " ")
    .trim()
    .replaceAll('"', "'")
    .replaceAll("[", "(")
    .replaceAll("]", ")");
  const points = [...line];
  return `"${points.length > 64 ? `${points.slice(0, 63).join("")}…` : line}"`;
};

/** The caller in Matter's words, to go inside a sentence: `Matter's agent`,
 * `the "Code" quark's agent "Fix login"`, `an agent outside Matter ("Cursor")`. */
export const callerWords = (caller: Caller): string => {
  switch (caller._tag) {
    case "matter":
      return "Matter's agent";
    case "quark":
      return `the ${quoted(caller.quark)} quark's agent ${quoted(caller.name)}`;
    case "outside":
      return caller.name === undefined
        ? "an agent outside Matter"
        : `an agent outside Matter (${quoted(caller.name)})`;
  }
};
