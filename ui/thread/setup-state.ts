// What a thread's page says of a worktree's setup: the state and the words,
// from the membership as Code keeps it and the setup running now. No window
// needed.
import {
  type Membership,
  SETUP_STEPS,
  type SetupNote,
  type SetupStep,
} from "../../src/stored/threads.ts";
import type { SettingUp } from "../../src/threads/service.ts";
import { waitsForTrust } from "../trust.ts";

export const STEP_TITLES: Readonly<Record<SetupStep, string>> = {
  fetch: "Fetch the repository",
  worktree: "Make the worktree",
  include: "Copy ignored files",
  setup: "Run setup",
};

/** A step's number, as "step 2 of 4" says it. */
export const stepNumber = (step: SetupStep) => SETUP_STEPS.indexOf(step) + 1;

export type Standing =
  | { readonly kind: "running"; readonly step: SetupStep }
  | { readonly kind: "ready" }
  /** Its commands wait for the person's trust: nothing of theirs ran. */
  | { readonly kind: "untrusted" }
  | { readonly kind: "held" }
  | { readonly kind: "invalid" }
  | {
      readonly kind: "failed";
      readonly step: SetupStep;
      readonly code: string;
      readonly reason: string;
      /** Its next step, where the failure said one. */
      readonly guidance?: string;
    }
  /** Code stopped before its worktree was made. */
  | { readonly kind: "unmade" }
  /** Its worktree is there; Code stopped before its setup reached an end. */
  | { readonly kind: "unfinished" }
  /** Its worktree was removed after the thread settled; the branch is kept. */
  | { readonly kind: "removed"; readonly branch: string };

/** How a membership's worktree stands: its setup running now, or as it last
 * ended, and with neither, what its row says of the worktree. */
export const standingOf = (
  { worktree, setup }: Pick<Membership, "worktree" | "setup">,
  running: SettingUp | undefined,
): Standing => {
  if (running !== undefined) return { kind: "running", step: running.step };
  if (worktree._tag === "removed") return { kind: "removed", branch: worktree.branch };
  if (setup === null) return { kind: worktree._tag === "planned" ? "unmade" : "unfinished" };
  if (setup._tag === "failed")
    return {
      kind: "failed",
      step: setup.step,
      code: setup.failure.code,
      reason: setup.failure.reason,
      ...(setup.failure.guidance === undefined ? {} : { guidance: setup.failure.guidance }),
    };
  if (setup.command === "untrusted") return { kind: "untrusted" };
  if (setup.command === "held") return { kind: "held" };
  if (setup.command === "invalid") return { kind: "invalid" };
  return { kind: "ready" };
};

/** What the person reads and trusts before this setup can go on: the
 * repository's commands, which haven't run, or the clone's own Git settings,
 * which Code's Git won't work past. None when it waits for neither. */
export const trustAsked = (standing: Standing): "commands" | "settings" | undefined =>
  standing.kind === "untrusted" || standing.kind === "held"
    ? "commands"
    : standing.kind === "failed" && waitsForTrust(standing.code)
      ? "settings"
      : undefined;

/** The few words the details card and the setup say of a repository. */
export const standingWords = (standing: Standing): string =>
  standing.kind === "running"
    ? `${STEP_TITLES[standing.step]}…`
    : standing.kind === "failed"
      ? `Failed at step ${stepNumber(standing.step)}`
      : standing.kind === "untrusted" || standing.kind === "invalid"
        ? "Setup not run"
        : standing.kind === "held"
          ? "Commands not trusted"
          : standing.kind === "unmade"
            ? "Worktree not made"
            : standing.kind === "unfinished"
              ? "Setup not finished"
              : standing.kind === "removed"
                ? "Worktree removed"
                : "Ready";

/** What the person is told beside the steps: everything while a setup runs
 * and after one that failed; after one that ended well, only what went
 * wrong on the way. */
export const notesOf = (
  { setup }: Pick<Membership, "setup">,
  running: SettingUp | undefined,
): readonly SetupNote[] =>
  running?.notes ??
  (setup?._tag === "done"
    ? setup.notes.filter((note) => note._tag === "notCopied")
    : (setup?.notes ?? []));

/** What the setup command printed: as it runs, or the end of a failed one. */
export const outputOf = (
  { setup }: Pick<Membership, "setup">,
  running: SettingUp | undefined,
): string => running?.output.join("") ?? (setup?._tag === "failed" ? setup.output : "");

/** Whether the setup's panel has something the person acts on, watches or reads. */
export const needsLook = (standing: Standing, notes: readonly SetupNote[]): boolean =>
  standing.kind !== "ready" || notes.length > 0;

export const noteWords = (note: SetupNote): string =>
  note._tag === "branchTaken"
    ? `The branch ${note.wanted} was taken, so this one is ${note.branch}.`
    : note._tag === "remade"
      ? "The worktree had gone missing and was made again on its branch."
      : note.problem;

// Terminal colour and cursor codes, which a plain block can't draw.
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape character is what it removes
const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;

/** A command's output as plain text: colour codes out, a line a program
 * wrote over itself (a progress bar) as its last writing. */
export const plainOutput = (output: string): string =>
  output
    .replace(ANSI, "")
    .split("\n")
    .map((line) => line.replace(/\r$/, "").split("\r").pop() ?? "")
    .join("\n");
