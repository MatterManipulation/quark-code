// Each pull request act that asks the person: the one function from the
// host's narrow read to its card's facts, split into what decides the write
// (compared whole after the yes) and what the card only shows, and its card,
// drawn from those facts and the call's own input alone (`card-facts.ts`);
// the merge's own are `mergeFacts` and `mergeCard` in `git/cards.ts`.
import type { Confirmation } from "@matter/sdk/backend";
import { packedBodies } from "../card-text.ts";
import { repoSlug } from "../domain/hosts/repo.ts";
import {
  capabilitiesOf,
  type PrStanding,
  type PrWorkflowRun,
  type StandingRead,
} from "../domain/prs/detail.ts";
import { MERGE_METHOD_LABELS, type MergeMethod, type PrRef } from "../domain/prs/model.ts";

const shortHead = (head: string) => head.slice(0, 12);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const firstLine = (text: string) => (text.split(/\r?\n/, 1)[0] ?? "").slice(0, 200);
/** Of a card's list, the items its row names before it counts the rest. */
const NAMED = 4;
const named = (items: readonly string[]) =>
  items.length > NAMED
    ? `${items.slice(0, NAMED).join(", ")}, and ${items.length - NAMED} more`
    : items.join(", ");

/** The pull request as one narrow read has it: GitHub's standing read, or
 * Bitbucket's own read of it beside its standing. */
export interface PullRead {
  readonly pull: Omit<NonNullable<StandingRead["pull"]>, "open">;
  readonly standing: PrStanding;
}

// Maintainers' edits of a fork's branch.

/** Its card's facts: the write needs it open, the fork and the viewer's say
 * over its maintainers' edits; the title is shown. */
export const maintainerFacts = ({ pull, standing }: PullRead) => ({
  decide: {
    state: pull.state,
    fork: pull.fork,
    maintainerEdits: standing.permissions.maintainerEdits === true,
  },
  show: { title: pull.title },
});
export type MaintainerFacts = ReturnType<typeof maintainerFacts>;

export const maintainerCard = (
  ref: PrRef,
  facts: MaintainerFacts,
  allowed: boolean,
): Confirmation => ({
  title: allowed
    ? `Let maintainers push to #${ref.number}'s branch?`
    : `Stop maintainers pushing to #${ref.number}'s branch?`,
  // Maintainers' pushes can reach a fork's secrets.
  ...(allowed
    ? {
        summary:
          "Maintainers can push to this branch. If your fork has workflows, this can also give access to its secrets.",
      }
    : {}),
  rows: [
    { label: "Pull request", value: `#${ref.number} ${facts.show.title}` },
    ...(facts.decide.fork?.repository == null
      ? []
      : [{ label: "Fork", value: facts.decide.fork.repository }]),
    { label: "Maintainer edits", value: allowed ? "Allowed" : "Not allowed", warn: allowed },
  ],
  confirmLabel: allowed ? "Allow edits" : "Stop edits",
});

// Auto-merge.

/** The first method the repository allows, in T3's order, when an agent names none. */
export const firstMethod = (ref: PrRef, standing: PrStanding): MergeMethod =>
  capabilitiesOf(ref.repo.host).mergeMethods.find((method) => standing.mergeMethods[method]) ??
  "merge";

/** Its card's facts: the write takes the head, base, state (a draft isn't
 * open), method, queue and credits; the title is shown. */
export const autoMergeFacts = (
  ref: PrRef,
  { pull, standing }: PullRead,
  method: MergeMethod | undefined,
  credits: boolean,
) => ({
  decide: {
    head: pull.head,
    base: pull.base,
    state: pull.state,
    method: method ?? firstMethod(ref, standing),
    queue: pull.mergeQueue,
    credits,
  },
  show: { title: pull.title },
});
export type AutoMergeFacts = ReturnType<typeof autoMergeFacts>;

export const autoMergeCard = (ref: PrRef, { decide, show }: AutoMergeFacts): Confirmation => ({
  title: `Merge #${ref.number} on its own once it may?`,
  // A queue merges it by its own method and message: Code sends neither.
  summary: decide.queue
    ? `${show.title} → ${decide.base}. Once checks and reviews pass, GitHub adds it to its base's merge queue, which merges it by the queue's own method, including commits pushed after auto-merge is turned on.`
    : `${show.title} → ${decide.base}. GitHub merges it once checks and reviews pass, including commits pushed after auto-merge is turned on.`,
  rows: [
    { label: "Commit", value: shortHead(decide.head) },
    ...(decide.queue ? [] : [{ label: "Method", value: MERGE_METHOD_LABELS[decide.method] }]),
    ...(decide.credits && decide.method !== "rebase" && !decide.queue
      ? [{ label: "Credits", value: "Agents' Co-Authored-By lines are left out." }]
      : []),
  ],
  confirmLabel: "Turn on auto-merge",
  danger: true,
});

// A fork's workflow runs.

/** Its card's facts: the write takes the head and the fork; the runs that
 * wait are shown, and the yes approves those of them that still wait. */
export const workflowFacts = ({ pull }: PullRead, runs: readonly PrWorkflowRun[]) => ({
  decide: { head: pull.head, state: pull.state, fork: pull.fork?.repository ?? null },
  show: { title: pull.title, runs: runs.map(({ id, name, number }) => ({ id, name, number })) },
});
export type WorkflowFacts = ReturnType<typeof workflowFacts>;

export const workflowCard = (ref: PrRef, facts: WorkflowFacts): Confirmation => {
  const listed = facts.show.runs.map((run) => `${run.name} #${run.number}`);
  return {
    title: `Let #${ref.number}'s workflows run?`,
    summary: `${plural(listed.length, "workflow run")} from its fork ${listed.length === 1 ? "waits" : "wait"} for a maintainer. They run the fork's code in this repository's Actions.`,
    rows: [
      { label: "Pull request", value: `#${ref.number} ${facts.show.title}` },
      ...(facts.decide.fork === null ? [] : [{ label: "Fork", value: facts.decide.fork }]),
      { label: "Commit", value: shortHead(facts.decide.head) },
      { label: "Runs", value: named(listed) },
    ],
    ...(listed.length > NAMED
      ? {
          details: {
            label: "Every run",
            items: packedBodies(listed).map((body) => ({ body, code: true })),
          },
        }
      : {}),
    confirmLabel: "Approve",
    danger: true,
  };
};

// A merged or closed pull request's branch.

/** Its card's facts: the write takes the head, the branch and its
 * repository, closed or merged; the title is shown. */
export const branchFacts = ({ pull }: PullRead, ref: PrRef) => ({
  decide: {
    head: pull.head,
    state: pull.state,
    branch: pull.headBranch,
    repository: pull.fork?.repository ?? repoSlug(ref.repo),
  },
  show: { title: pull.title },
});
export type BranchFacts = ReturnType<typeof branchFacts>;

export const branchCard = (ref: PrRef, { decide, show }: BranchFacts): Confirmation => ({
  title: `Delete branch ${decide.branch}?`,
  summary: `This deletes ${decide.branch} from ${decide.repository}. Local branches and worktrees are not changed.`,
  rows: [
    { label: "Pull request", value: `#${ref.number} ${show.title}` },
    { label: "Commit", value: shortHead(decide.head) },
  ],
  confirmLabel: "Delete branch",
  danger: true,
});

// A review's verdict and its line comments.

/** A review as given, by the words its card shows. */
export type GivenReview = readonly {
  readonly path: string;
  readonly line: number;
  readonly side?: "right" | "left";
  readonly startLine?: number;
  readonly body: string;
}[];

/** Its card's facts: the write takes the head and its state; the title is
 * shown. What is posted is the call's own input, shown whole in details. */
export const reviewFacts = ({ pull }: PullRead) => ({
  decide: { head: pull.head, state: pull.state },
  show: { title: pull.title },
});
export type ReviewFacts = ReturnType<typeof reviewFacts>;

/** A review's words on its card: the whole summary and each line comment
 * where it goes, its side too: an old line 42 isn't a new one. */
const reviewDetails = (summary: string, comments: GivenReview) => {
  const items = [
    ...(summary.trim() === "" ? [] : [{ title: "Summary", body: summary }]),
    ...comments.map((each) => {
      const side = (each.side ?? "right") === "right" ? "new" : "old";
      return {
        title:
          each.startLine === undefined || each.startLine === each.line
            ? `${each.path}, ${side} line ${each.line}`
            : `${each.path}, ${side} lines ${each.startLine}–${each.line}`,
        body: each.body,
      };
    }),
  ];
  return items.length === 0 ? {} : { details: { label: "What is posted", items } };
};

export const reviewCard = (
  ref: PrRef,
  facts: ReviewFacts,
  verdict: "approve" | "request-changes",
  summary: string,
  comments: GivenReview,
): Confirmation => {
  const files = new Set(comments.map((each) => each.path)).size;
  const approve = verdict === "approve";
  return {
    title: approve
      ? `Approve #${ref.number} as yours?`
      : `Request changes on #${ref.number} as yours?`,
    summary: facts.show.title,
    rows: [
      { label: "Head", value: shortHead(facts.decide.head) },
      ...(summary.trim() === "" ? [] : [{ label: "Summary", value: firstLine(summary) }]),
      ...(comments.length === 0
        ? []
        : [
            {
              label: "Line comments",
              value: `${plural(comments.length, "comment")} on ${plural(files, "file")}`,
            },
          ]),
    ],
    ...reviewDetails(summary, comments),
    confirmLabel: approve ? "Approve" : "Request changes",
  };
};

// Viewed marks.

/** Its card's facts: the head decides each file's revision a mark keeps;
 * the title is shown. */
export const marksFacts = ({ pull }: PullRead) => ({
  decide: { head: pull.head },
  show: { title: pull.title },
});
export type MarksFacts = ReturnType<typeof marksFacts>;

export const marksCard = (
  ref: PrRef,
  facts: MarksFacts,
  paths: readonly string[],
  viewed: boolean,
): Confirmation => ({
  title: viewed
    ? `Mark ${plural(paths.length, "file")} viewed as yours?`
    : `Mark ${plural(paths.length, "file")} not viewed?`,
  summary: `#${ref.number} ${facts.show.title}`,
  rows: [
    { label: "Files", value: named(paths) },
    { label: "Head", value: shortHead(facts.decide.head) },
  ],
  ...(paths.length > NAMED
    ? {
        details: {
          label: "Every file",
          items: [{ title: "Files", body: paths.join("\n"), code: true }],
        },
      }
    : {}),
  confirmLabel: viewed ? "Mark viewed" : "Mark not viewed",
});
