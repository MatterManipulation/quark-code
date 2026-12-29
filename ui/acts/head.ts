// The acts of a thread's head whose words and waits follow how things stand:
// the Git button's and the scripts', each worked out without a window.
import type { Face } from "../git/button.ts";

/** The repository's Git act, as the window's lead has it. */
export const gitAct = ({
  face,
  away,
  reading,
  pushing,
  merging,
}: {
  /** What it does now, none before Git is read. */
  readonly face: Face | null;
  /** Its computer isn't reached now: Matter's line over the window says why. */
  readonly away: boolean;
  readonly reading: boolean;
  readonly pushing: boolean;
  readonly merging: boolean;
}) => {
  const disabled = away
    ? true
    : face === null
      ? !reading || "Reading Git status"
      : face.action === null && (face.hint ?? true);
  return {
    label: pushing ? "Pushing…" : (face?.label ?? "Git"),
    icon: face?.sign ?? ("pending" as const),
    disabled,
    detail: disabled === false ? (face?.hint ?? undefined) : undefined,
    busy: pushing || merging,
    // It changes something, so it waits for the person; View PR only looks.
    waiting: disabled === false && face?.action !== "viewPr",
  };
};

/** Where a repository's commands are: `domain/worktrees/commands.ts`'s, which runs in the backend alone. */
export const COMMANDS_PATH = ".matter/code.json";

interface Run {
  readonly name: string;
  readonly running: boolean;
  readonly code: number | null;
  readonly failure: string | null;
}

/** How a run ended, in a word for the button's hint. */
const endedWords = (run: Run) =>
  run.failure !== null
    ? `${run.name} didn't run: ${run.failure}`
    : run.code === 0
      ? `${run.name} ended well`
      : `${run.name} ended with code ${run.code ?? "none"}`;

/** The head's script button: the first script, or Stop for what runs. With
 * none it adds one. */
export const scriptAct = ({
  first,
  trusted,
  run,
  away,
}: {
  readonly first: string | undefined;
  readonly trusted: boolean;
  readonly run: Run | undefined;
  readonly away: boolean;
}) => {
  const running = run?.running === true;
  if (first === undefined)
    return {
      label: "Add action",
      words: "Add action",
      hint: `Add a script to ${COMMANDS_PATH}`,
      off: away,
    };
  return {
    label: running ? `Stop ${run.name}` : `Run ${first}`,
    words: running ? `Stop ${run.name}` : first,
    hint: !trusted
      ? "Trust this repository's commands on Repositories to run its scripts"
      : running
        ? `Stop ${run.name}`
        : run !== undefined
          ? `${endedWords(run)}. Run ${first}`
          : `Run ${first}`,
    off: away || (!trusted && !running),
  };
};
