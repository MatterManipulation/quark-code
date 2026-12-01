// The acts of a thread's head whose words and waits follow how things stand:
// the Git button's and the scripts', each worked out without a window.
import { asksTrust, type Face, signInWords } from "../git/button.ts";

/** A press and how it stands. */
export interface Press {
  readonly label: string;
  /** It can't be pressed now. */
  readonly off: boolean;
  readonly busy?: boolean;
  readonly press: () => void;
}

interface Problem {
  readonly message: string;
  readonly guidance?: string | undefined;
}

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

/** What went wrong around the Git act, each with its one way on. */
export interface GitFailure {
  readonly at: "look" | "read" | "act";
  readonly problem: Problem;
  /** What Git printed, and its command as the person would run it. */
  readonly output?: string | undefined;
  readonly command?: string | undefined;
  readonly again?: Press | undefined;
}

export function gitFailures({
  away,
  title,
  signsInWithGh,
  look,
  read,
  act,
  trust,
}: {
  readonly away: boolean;
  /** The repository's name. */
  readonly title: string;
  readonly signsInWithGh: boolean;
  /** Why its pull request couldn't be looked for. */
  readonly look: {
    readonly problem: Problem;
    readonly busy: boolean;
    readonly again: () => void;
  } | null;
  /** Why Git couldn't be read. */
  readonly read: { readonly problem: Problem; readonly again: () => void } | null;
  /** What the act itself ended in. */
  readonly act:
    | (Problem & {
        readonly _tag: string;
        readonly output?: string | undefined;
        readonly command?: string | null | undefined;
      })
    | null;
  readonly trust: { readonly busy: boolean; readonly press: () => void };
}): readonly GitFailure[] {
  return [
    ...(look === null
      ? []
      : [
          {
            at: "look" as const,
            problem: look.problem,
            again: { label: "Try again", busy: look.busy, off: away, press: look.again },
          },
        ]),
    ...(read === null
      ? []
      : [
          {
            at: "read" as const,
            problem: read.problem,
            again: { label: "Read again", off: away, press: read.again },
          },
        ]),
    ...(act === null
      ? []
      : [
          {
            at: "act" as const,
            problem: {
              message: act.message,
              guidance: signInWords(act._tag, signsInWithGh) ?? act.guidance,
            },
            output: act.output === "" ? undefined : act.output,
            command: act.command ?? undefined,
            again: asksTrust(act._tag)
              ? { label: `Trust ${title}…`, off: away, ...trust }
              : undefined,
          },
        ]),
  ];
}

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
