// What Settings → Storage says of the rules and of the last cleanup run. No
// window needed.
import { relativeTime } from "@matter/ui";
import type { CleanupReport, KeepWhen } from "../../src/list/cleanup-rules.ts";
import { bytesWords } from "../worktrees/words.ts";

/** The kept rule's choices: off, the next run, or days after settling. */
export const DAY_CHOICES = [
  { value: "off", label: "Off" },
  { value: "0", label: "At the next cleanup" },
  ...[1, 3, 7, 14, 30, 90].map((days) => ({
    value: String(days),
    label: `${days} ${days === 1 ? "day" : "days"} after settling`,
  })),
] as const;

export type DayChoice = (typeof DAY_CHOICES)[number]["value"];

/** The menu's value for a number of days; one no choice names shows as the
 * nearest below it, as the menu offers no other. */
export const dayChoiceOf = (days: number | null): DayChoice => {
  if (days === null) return "off";
  const below = DAY_CHOICES.filter((each) => each.value !== "off" && Number(each.value) <= days);
  return below[below.length - 1]?.value ?? "0";
};

export const daysOf = (choice: DayChoice): number | null =>
  choice === "off" ? null : Number(choice);

export const KEEP_CHOICES: readonly { readonly value: KeepWhen; readonly label: string }[] = [
  { value: "uncommitted", label: "Uncommitted changes" },
  { value: "tracked", label: "Edited tracked files" },
];

export const keepWords = (keepWhen: KeepWhen) =>
  keepWhen === "uncommitted"
    ? "Keeps worktrees with edits or new files Git doesn't ignore. Ignored files go with the folder."
    : "Keeps worktrees with edits Git tracks, staged new files too. Other new files and ignored files go.";

/** The Last run line. */
export const lastRunWords = (report: CleanupReport | null, now: number): string => {
  if (report === null) return "Not run yet.";
  const when = `Last run ${relativeTime(report.finishedAt, now)}`;
  const { removed, kept, failed } = report.counts;
  if (removed + kept + failed === 0) return `${when}. Nothing to clean up.`;
  const counts = [
    `${removed} removed`,
    `${kept} kept`,
    ...(failed > 0 ? [`${failed} failed`] : []),
  ];
  const freed = report.bytesFreed > 0 ? ` ${bytesWords(report.bytesFreed)} recovered.` : "";
  return `${when}: ${counts.join(", ")}.${freed}`;
};
