// The cards an agent's Git call shows the person on Matter's own window:
// what they approve, in the words Code's own dialogs use. Pure, so the
// words are tested without a run.
import type { Confirmation } from "@matter/sdk/backend";
import {
  BITBUCKET_MERGE_GAP,
  type MergeMethod,
  type PrRef,
  type PrStatus,
  prName,
  prPage,
  type ReadHead,
} from "../domain/prs/model.ts";
import { WAKES_BEFORE_PAUSE } from "../domain/prs/watch.ts";

/** How much of a commit's id a card shows. */
const SHORT_COMMIT = 12;

/** The most of a card's details body (Matter refuses a card past 8,000 code points). */
const DETAILS_CODE_POINTS = 7_500;

const METHODS: Record<MergeMethod, string> = {
  squash: "Squash",
  merge: "Merge commit",
  rebase: "Rebase",
};

/** Every check in the card's details, what needs the eye first. */
const ORDER: Record<PrStatus["checks"][number]["state"], number> = {
  failed: 0,
  pending: 1,
  unknown: 2,
  passed: 3,
};

const REVIEWS: Record<PrStatus["review"], string> = {
  approved: "Approved",
  changes_requested: "Changes requested",
  waiting: "Waiting for review",
  none: "None asked for",
};

/** How many failed checks the Checks row names; the details list them all. */
const NAMED_FAILED = 3;
/** The most of one check's name the row shows, in code points. */
const NAME_CODE_POINTS = 80;

/** A check's name as the row shows it: cut where it runs long. */
const shortName = (name: string) => {
  const points = [...name];
  return points.length <= NAME_CODE_POINTS
    ? name
    : `${points.slice(0, NAME_CODE_POINTS - 1).join("")}…`;
};

/** The checks in a line, at a glance: the first failed ones by name and a
 * count of the rest ("build, lint, test and 3 more failed"). */
export const checksLine = (status: Pick<MergeShown, "checks">): string => {
  const failed = status.checks.filter((check) => check.state === "failed");
  if (failed.length > 0) {
    const named = failed.slice(0, NAMED_FAILED).map((check) => shortName(check.name));
    const rest = failed.length - named.length;
    const last = rest > 0 ? `${rest} more` : named.pop();
    return `${named.length === 0 ? last : `${named.join(", ")} and ${last}`} failed`;
  }
  if (status.checks.length === 0) return "No checks reported";
  return status.checks.every((check) => check.state === "passed")
    ? "Checks passed"
    : "Checks running";
};

/** `text` cut to at most `most` code points, saying so. */
const cut = (text: string, most: number, rest: string): string => {
  const points = [...text];
  return points.length <= most ? text : `${points.slice(0, most).join("")}\n${rest}`;
};

/** What a merge card shows of the pull request as read, never compared
 * after the yes: its title, commits, checks, review and mergeability. */
export interface MergeShown {
  readonly title: string;
  readonly commits: number | null;
  readonly checks: readonly {
    readonly name: string;
    readonly state: PrStatus["checks"][number]["state"];
  }[];
  readonly review: PrStatus["review"];
  readonly merge: PrStatus["merge"];
}

/** A merge card's facts (`card-facts.ts`): what decides the write, compared
 * whole after the yes, and what the card shows as of its read. */
export interface MergeFacts {
  readonly decide: {
    readonly head: ReadHead;
    readonly base: string;
    readonly state: PrStatus["state"];
    /** Its base merges through GitHub's merge queue: Code sends only the pull
     * request and its head, and the queue merges it by its own method. */
    readonly queue: boolean;
    /** Agents' Co-Authored-By lines are left out of the merge's message. */
    readonly credits: boolean;
    /** What the card warns of, which the yes accepts. */
    readonly warnings: readonly string[];
  };
  readonly show: MergeShown;
}

/** What a merge card warns of, as it says it: each failed check, changes
 * requested, a merge the host blocks. */
const warningsOf = (show: MergeShown): readonly string[] => [
  ...show.checks.filter((check) => check.state === "failed").map((check) => `${check.name} failed`),
  ...(show.review === "changes_requested" ? ["changes requested"] : []),
  ...(show.merge.can === false ? ["merge blocked"] : []),
];

/** The one function from a read to a merge card's facts. */
export const mergeFacts = (status: PrStatus, queue: boolean, credits: boolean): MergeFacts => {
  const show: MergeShown = {
    title: status.title,
    commits: status.commits ?? null,
    checks: status.checks.map(({ name, state }) => ({ name, state })),
    review: status.review,
    merge: status.merge,
  };
  return {
    decide: {
      head: status.head,
      base: status.base,
      state: status.state,
      queue,
      credits,
      warnings: warningsOf(show),
    },
    show,
  };
};

/** The card for an agent's merge, drawn from its facts alone, by `method`,
 * as its host said at `readAt` (epoch milliseconds, shown in this computer's
 * time). */
export const mergeCard = (input: {
  readonly ref: PrRef;
  readonly facts: MergeFacts;
  readonly method: MergeMethod;
  readonly readAt: number;
}): Confirmation => {
  const status = { ...input.facts.show, ...input.facts.decide };
  const { queue } = status;
  const failed = status.checks.some((check) => check.state === "failed");
  const commits =
    status.commits === null
      ? ""
      : ` · ${status.commits} ${status.commits === 1 ? "commit" : "commits"}`;
  return {
    title: queue
      ? `Add #${input.ref.number} to its merge queue?`
      : `Merge pull request #${input.ref.number}?`,
    summary: `${status.title} → ${status.base}${commits}.${queue ? " The repository's merge queue merges it, by the queue's own method and message." : ""} As its host said at ${new Date(input.readAt).toLocaleTimeString()}.`,
    rows: [
      { label: "Pull request", value: prPage(input.ref) },
      // Its first characters, as Git and the host show a commit: the merge
      // itself carries the whole of it.
      { label: "Commit", value: status.head.slice(0, SHORT_COMMIT) },
      ...(queue ? [] : [{ label: "Method", value: METHODS[input.method] }]),
      {
        label: "Checks",
        value: checksLine(status),
        ...(status.checks.some((check) => check.state !== "passed") ? { warn: true } : {}),
      },
      {
        label: "Review",
        value: REVIEWS[status.review],
        ...(status.review === "changes_requested" ? { warn: true } : {}),
      },
      ...(status.merge.can === false
        ? [{ label: "Merge blocked", value: status.merge.why, warn: true }]
        : []),
      ...(status.credits && input.method !== "rebase" && !queue
        ? [{ label: "Credits", value: "Agents' Co-Authored-By lines are left out." }]
        : []),
      ...(input.ref.repo.host === "bitbucket.org"
        ? [{ label: "Bitbucket", value: BITBUCKET_MERGE_GAP, warn: true }]
        : []),
    ],
    ...(status.checks.length === 0
      ? {}
      : {
          details: {
            label: "Every check",
            items: [
              {
                title: `${status.checks.length} ${status.checks.length === 1 ? "check" : "checks"}`,
                body: cut(
                  [...status.checks]
                    .sort((one, other) => ORDER[one.state] - ORDER[other.state])
                    .map((check) => `${check.name}: ${check.state}`)
                    .join("\n"),
                  DETAILS_CODE_POINTS,
                  "The rest are on the pull request's page.",
                ),
              },
            ],
          },
        }),
    confirmLabel: queue ? "Add to queue" : failed ? "Merge anyway" : "Merge",
    danger: true,
  };
};

/** The card for an agent turning a paused Watch back on: only the person
 * lifts a pause their silence made. */
export const resumeCard = (input: {
  readonly thread: string;
  readonly prs: readonly PrRef[];
}): Confirmation => ({
  title: `Resume Watch PR in ${input.thread}?`,
  summary: `It paused after waking the agent ${WAKES_BEFORE_PAUSE} times with nothing from you between. Resuming wakes the thread's agent again on failed or passing checks, new comments and reviews, and conflicts.`,
  rows: [{ label: "Pull requests", value: input.prs.map(prName).join(", ") }],
  confirmLabel: "Resume",
});
