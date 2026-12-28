// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/pullRequestDetail.logic.ts, pullRequestPresentation.tsx and packages/client-runtime/src/{pullRequestReactions,pullRequestSelection}.ts
//
// What the PR tab draws, worked out without a window: verdicts and whether
// they are stale, the conversation's items and their filter and pages, the
// timeline and its groups, the checks' summary, the checkout command and the
// base's freshness.
import type {
  PrActivity,
  PrComment,
  PrCommit,
  PrDetail,
  PrReaction,
  PrReactionContent,
  PrReviewThread,
  PrThreadComment,
} from "../../src/domain/prs/detail.ts";
import type { Account, Check, MergeMethod, PrRef } from "../../src/domain/prs/model.ts";
import type { KeptPr } from "../../src/stored/prs.ts";
import type { Membership } from "../../src/stored/threads.ts";
import { prOnBranchNow } from "../git/button.ts";

export type Outcome = "approved" | "changes-requested" | "dismissed";

/** A verdict as T3 names it; a comment-only review is none. */
export const outcomeOf = (verdict: PrComment["verdict"]): Outcome | null =>
  verdict === "approved"
    ? "approved"
    : verdict === "changes_requested"
      ? "changes-requested"
      : verdict === "dismissed"
        ? "dismissed"
        : null;

export const OUTCOME_LABEL: Readonly<Record<Outcome, string>> = {
  approved: "Approved",
  "changes-requested": "Changes requested",
  dismissed: "Review dismissed",
};
export const staleLabel = (outcome: Outcome) => `${OUTCOME_LABEL[outcome]} earlier changes`;

// Host UTC offsets make lexical timestamp sorting unsafe.
const instant = (iso: string) => Date.parse(iso);

export const newestCommitAt = (commits: readonly PrCommit[]): string | null => {
  let newest: string | null = null;
  let newestAt = Number.NEGATIVE_INFINITY;
  for (const commit of commits) {
    const at = instant(commit.at);
    if (Number.isNaN(at) || at <= newestAt) continue;
    newest = commit.at;
    newestAt = at;
  }
  return newest;
};

/** A verdict given before the newest commit: on earlier changes. */
export const isStale = (at: string, newest: string | null): boolean => {
  if (newest === null) return false;
  const verdictAt = instant(at);
  const commitAt = instant(newest);
  return !Number.isNaN(verdictAt) && !Number.isNaN(commitAt) && verdictAt < commitAt;
};

export interface OutcomeEntry {
  readonly key: string;
  readonly actor: Account | null;
  readonly outcome: Outcome;
  readonly at: string;
  readonly stale: boolean;
}

/** Each author's latest verdict, by time (hosts answer out of order); dismissed ones go. */
export const latestOutcomes = (
  comments: readonly PrComment[],
  commits: readonly PrCommit[],
): readonly OutcomeEntry[] => {
  const newest = newestCommitAt(commits);
  const latest = new Map<string, OutcomeEntry>();
  for (const comment of comments) {
    const outcome = outcomeOf(comment.verdict);
    if (outcome === null) continue;
    // By account: two people may share a display name (Bitbucket's).
    const key = comment.author?.id ?? `ghost:${comment.id}`;
    const current = latest.get(key);
    if (current !== undefined && instant(current.at) > instant(comment.at)) continue;
    latest.set(key, {
      key,
      actor: comment.author,
      outcome,
      at: comment.at,
      stale: isStale(comment.at, newest),
    });
  }
  return [...latest.values()].filter((entry) => entry.outcome !== "dismissed");
};

/** A reviewer row: who was asked, and who gave a verdict though no longer asked. */
export interface ReviewerEntry {
  readonly key: string;
  readonly actor: Account | null;
  readonly team: boolean;
  readonly outcome: Outcome | null;
  readonly stale: boolean;
}

export const reviewerEntries = (
  detail: Pick<PrDetail, "reviewers">,
  activity: Pick<PrActivity, "comments" | "commits"> | null,
): readonly ReviewerEntry[] => {
  const outcomes =
    activity === null
      ? // Before the activity is read, the detail's own latest verdicts.
        detail.reviewers.flatMap((each): OutcomeEntry[] => {
          const outcome = outcomeOf(each.verdict);
          return outcome === null || outcome === "dismissed"
            ? []
            : [
                {
                  key: each.account.id,
                  actor: each.account,
                  outcome,
                  at: each.at ?? "",
                  stale: false,
                },
              ];
        })
      : latestOutcomes(activity.comments, activity.commits);
  const byAccount = new Map(outcomes.map((entry) => [entry.key, entry]));
  const asked = detail.reviewers.filter((each) => each.requested);
  return [
    ...asked.map((each) => {
      const entry = byAccount.get(each.account.id);
      return {
        key: `${each.kind}:${each.account.id}`,
        actor: each.account,
        team: each.kind === "team",
        outcome: entry?.outcome ?? null,
        stale: entry?.stale ?? false,
      };
    }),
    ...outcomes
      .filter((entry) => !asked.some((each) => each.account.id === entry.key))
      .map((entry) => ({
        key: `outcome:${entry.key}`,
        actor: entry.actor,
        team: false,
        outcome: entry.outcome,
        stale: entry.stale,
      })),
  ];
};

/** Marker-only bodies are empty; otherwise the text, trimmed. */
export const visibleBody = (body: string): string | null =>
  body.replace(/<!--[\s\S]*?-->/gu, "").trim().length === 0 ? null : body.trim();

/** A comment as the conversation shows it, a thread's own as much as a loose one. */
export interface ConversationComment {
  readonly id: string;
  readonly kind: "issue-comment" | "review" | "review-comment";
  readonly author: Account | null;
  readonly body: string;
  readonly at: string;
  readonly url: string | null;
  readonly verdict: PrComment["verdict"];
  readonly reactions: readonly PrReaction[];
  readonly canEdit: boolean;
}

const fromThread = (comment: PrThreadComment): ConversationComment => ({
  ...comment,
  kind: "review-comment",
  verdict: null,
});

export type ConversationItem =
  | {
      readonly kind: "comment";
      readonly id: string;
      readonly at: string;
      readonly comment: ConversationComment;
    }
  | {
      readonly kind: "thread";
      readonly id: string;
      readonly at: string;
      readonly root: ConversationComment;
      readonly replies: readonly ConversationComment[];
      readonly thread: PrReviewThread;
      /** Its comments the host didn't give with it. */
      readonly moreReplies: number;
      readonly url: string | null;
    };

/** Loose comments and review threads, oldest first, each thread at its first comment's time. */
export const conversationItems = (activity: PrActivity): readonly ConversationItem[] => {
  const threads = activity.threads
    .flatMap((thread): ConversationItem[] => {
      const ordered = thread.comments
        .map(fromThread)
        .toSorted((one, other) => instant(one.at) - instant(other.at));
      const [root, ...replies] = ordered;
      if (root === undefined) return [];
      return [
        {
          kind: "thread",
          id: thread.id,
          at: root.at,
          root,
          replies,
          thread,
          moreReplies: Math.max(0, thread.commentCount - ordered.length),
          url: ordered.find((each) => each.url !== null)?.url ?? null,
        },
      ];
    })
    .toSorted((one, other) => instant(one.at) - instant(other.at));
  const items: ConversationItem[] = [];
  let next = 0;
  for (const comment of activity.comments) {
    while (
      next < threads.length &&
      instant((threads[next] as ConversationItem).at) < instant(comment.at)
    )
      items.push(threads[next++] as ConversationItem);
    items.push({ kind: "comment", id: comment.id, at: comment.at, comment });
  }
  items.push(...threads.slice(next));
  return items;
};

export const itemComments = (item: ConversationItem): readonly ConversationComment[] =>
  item.kind === "comment" ? [item.comment] : [item.root, ...item.replies];

/** Resolved, or a dismissed review: folded to one line. */
export const isFinished = (comment: ConversationComment, thread?: PrReviewThread): boolean =>
  thread?.resolved === true || outcomeOf(comment.verdict) === "dismissed";

const isVerdict = (verdict: PrComment["verdict"]) => {
  const outcome = outcomeOf(verdict);
  return outcome === "approved" || outcome === "changes-requested";
};

export interface CommentFilter {
  readonly bots: boolean;
  readonly resolved: boolean;
}

/** The items any of whose comments the filter lets through: a bot's verdict always shows. */
export const filterItems = (
  items: readonly ConversationItem[],
  filter: CommentFilter,
): readonly ConversationItem[] =>
  items.filter((item) =>
    itemComments(item).some(
      (comment) =>
        (filter.bots || comment.author?.bot !== true || isVerdict(comment.verdict)) &&
        (filter.resolved || !isFinished(comment, item.kind === "thread" ? item.thread : undefined)),
    ),
  );

/** The latest `count` items, and how many are older. */
export const pageItems = (items: readonly ConversationItem[], count: number) => {
  const shown = items.slice(Math.max(0, items.length - count));
  return { shown, hidden: items.length - shown.length };
};

/** Conversations shown at a time: T3's `COMMENT_PAGE`. */
export const COMMENT_PAGE = 10;

export interface TimelineEvent {
  readonly id: string;
  readonly at: string;
  readonly kind: "opened" | "commit" | "comment" | "review" | "merged" | "closed";
  readonly title: string;
  readonly body: string | null;
  readonly url: string | null;
  readonly actor: Account | null;
  readonly path: string | null;
  readonly comment?: ConversationComment;
  readonly thread?: {
    readonly id: string;
    readonly path: string;
    readonly line: number | null;
    readonly resolved: boolean;
    readonly outdated: boolean;
    readonly replies: readonly TimelineEvent[];
    readonly moreReplies: number;
    readonly url: string | null;
  };
  /** A commit's author, as Git names them. */
  readonly commitAuthor?: string | null;
}

const commentEvent = (comment: ConversationComment, path: string | null): TimelineEvent => ({
  comment,
  id: comment.id,
  at: comment.at,
  kind: comment.kind === "review" ? "review" : "comment",
  title: comment.kind === "review" ? "reviewed" : "commented",
  body: visibleBody(comment.body),
  url: comment.url,
  actor: comment.author,
  path,
});

/** Everything that happened, newest first. Merged wins over closed. */
export const buildTimeline = (
  detail: Pick<PrDetail, "createdAt" | "author" | "mergedAt" | "closedAt" | "state">,
  activity: PrActivity,
): readonly TimelineEvent[] =>
  [
    {
      id: "created",
      at: detail.createdAt,
      kind: "opened" as const,
      title: "opened this pull request",
      body: null,
      url: null,
      actor: detail.author,
      path: null,
    },
    ...activity.commits.map(
      (commit): TimelineEvent => ({
        id: commit.oid,
        at: commit.at,
        kind: "commit",
        title: `Commit ${commit.oid.slice(0, 7)}`,
        body: commit.headline || null,
        url: null,
        actor: null,
        path: null,
        commitAuthor: commit.author,
      }),
    ),
    ...conversationItems(activity).map((item): TimelineEvent => {
      if (item.kind === "comment") return commentEvent(item.comment, null);
      return {
        ...commentEvent(item.root, item.thread.path),
        thread: {
          id: item.thread.id,
          path: item.thread.path,
          line: item.thread.line,
          resolved: item.thread.resolved,
          outdated: item.thread.outdated,
          replies: item.replies.map((reply) => commentEvent(reply, item.thread.path)),
          moreReplies: item.moreReplies,
          url: item.url,
        },
      };
    }),
    ...(detail.mergedAt !== null || detail.state === "merged"
      ? [
          {
            id: "merged",
            at: detail.mergedAt ?? detail.closedAt ?? detail.createdAt,
            kind: "merged" as const,
            title: "Pull request merged",
            body: null,
            url: null,
            actor: null,
            path: null,
          },
        ]
      : detail.closedAt !== null
        ? [
            {
              id: "closed",
              at: detail.closedAt,
              kind: "closed" as const,
              title: "Pull request closed",
              body: null,
              url: null,
              actor: null,
              path: null,
            },
          ]
        : []),
  ].toSorted((one, other) => (instant(other.at) || 0) - (instant(one.at) || 0));

export type TimelineRow =
  | { readonly kind: "event"; readonly event: TimelineEvent }
  | { readonly kind: "comments"; readonly events: readonly TimelineEvent[] };

/** Consecutive plain comments merge into one row; threads, verdicts, commits and lifecycle break it. */
export const groupTimeline = (events: readonly TimelineEvent[]): readonly TimelineRow[] => {
  const rows: TimelineRow[] = [];
  for (const event of events) {
    if (
      (event.kind === "comment" || event.kind === "review") &&
      event.thread === undefined &&
      outcomeOf(event.comment?.verdict ?? null) === null
    ) {
      const last = rows.at(-1);
      if (last?.kind === "comments")
        rows[rows.length - 1] = { kind: "comments", events: [...last.events, event] };
      else rows.push({ kind: "comments", events: [event] });
    } else rows.push({ kind: "event", event });
  }
  return rows;
};

export type ChecksState = "passing" | "failing" | "pending";

/** The checks' rollup: failing first, then running; none for no checks. */
export const checksStateOf = (checks: readonly Check[]): ChecksState | null => {
  if (checks.length === 0) return null;
  const states = new Set(checks.map((check) => check.state));
  if (states.has("failed")) return "failing";
  if (states.has("pending")) return "pending";
  return states.has("passed") ? "passing" : null;
};

export const CHECKS_STATE_LABEL: Readonly<Record<ChecksState, string>> = {
  passing: "All checks have passed",
  failing: "Some checks were not successful",
  pending: "Some checks haven't completed yet",
};

/** T3's `summarizePullRequestChecks`, over the states Code reads. */
export const checksSummary = (checks: readonly Check[]): string => {
  if (checks.length === 0) return "No checks reported";
  const failed = checks.filter((check) => check.state === "failed").length;
  const pending = checks.filter((check) => check.state === "pending").length;
  const passed = checks.filter((check) => check.state === "passed").length;
  if (failed > 0) return `${failed} of ${checks.length} failing`;
  if (pending > 0) return `${pending} of ${checks.length} running`;
  return passed === checks.length ? "All checks passed" : `${passed} of ${checks.length} passing`;
};

export const CHECK_LABEL: Readonly<Record<Check["state"], string>> = {
  passed: "Passed",
  failed: "Failed",
  pending: "Running",
  unknown: "Neutral",
};

/** Failing checks first, then running, then the rest, each keeping its order. */
export const orderedChecks = (checks: readonly Check[]): readonly Check[] => {
  const rank = { failed: 0, pending: 1, unknown: 2, passed: 3 } as const;
  return checks.toSorted((one, other) => rank[one.state] - rank[other.state]);
};

const SAFE = /^[\w./-]+$/;

/** The command that checks the pull request out (T3's `checkoutCommand`):
 * GitHub's CLI, or a clone of its one branch on Bitbucket. */
export const checkoutCommand = (ref: PrRef, headBranch: string): string | null =>
  ref.repo.host === "github.com"
    ? `gh pr checkout ${ref.number}`
    : SAFE.test(headBranch) && SAFE.test(ref.repo.owner) && SAFE.test(ref.repo.name)
      ? `git clone --single-branch --branch ${headBranch} https://bitbucket.org/${ref.repo.owner}/${ref.repo.name}.git code-pr-${ref.number}`
      : null;

/** An account's page on its host, where there is one: GitHub's people, never its bots. */
export const profileOf = (ref: PrRef, actor: Account | null): string | null =>
  actor === null || ref.repo.host !== "github.com" || actor.bot === true || actor.name === "ghost"
    ? null
    : `https://github.com/${encodeURIComponent(actor.name)}`;

/** An account's picture: GitHub's by its id; none on Bitbucket, whose ids aren't its pictures'. */
export const avatarOf = (ref: PrRef, actor: Account | null): string | null =>
  actor === null || ref.repo.host !== "github.com" || !/^\d+$/.test(actor.id)
    ? null
    : `https://avatars.githubusercontent.com/u/${actor.id}?s=40&v=4`;

/** "This branch is out-of-date with main by 3 commits.": only while it is open and merges cleanly. */
export const freshnessOf = (
  detail: Pick<PrDetail, "state" | "mergeability" | "behindBy" | "base">,
): string | null => {
  if (detail.state !== "open" && detail.state !== "draft") return null;
  if (detail.behindBy === null || detail.behindBy <= 0 || detail.mergeability !== "mergeable")
    return null;
  const commits = `${detail.behindBy.toLocaleString()} ${detail.behindBy === 1 ? "commit" : "commits"}`;
  return `This branch is out-of-date with ${detail.base} by ${commits}.`;
};

export const REACTION_ORDER: readonly PrReactionContent[] = [
  "thumbs-up",
  "thumbs-down",
  "laugh",
  "hooray",
  "confused",
  "heart",
  "rocket",
  "eyes",
];

export const REACTION_EMOJI: Readonly<Record<PrReactionContent, string>> = {
  "thumbs-up": "👍",
  "thumbs-down": "👎",
  laugh: "😄",
  hooray: "🎉",
  confused: "😕",
  heart: "❤️",
  rocket: "🚀",
  eyes: "👀",
};

export const reactionName = (content: PrReactionContent) => content.replace("-", " ");

/** T3's `pullRequestReactionTooltip`, with no names: the host's count alone. */
export const reactionTooltip = (reaction: PrReaction): string => {
  const others = reaction.count - (reaction.viewerHasReacted ? 1 : 0);
  const people = (count: number, named: boolean) =>
    named
      ? `${count} ${count === 1 ? "other" : "others"}`
      : `${count} ${count === 1 ? "person" : "people"}`;
  const who = reaction.viewerHasReacted
    ? others > 0
      ? `You and ${people(others, true)}`
      : "You"
    : people(reaction.count, false);
  return `${who} reacted with ${reactionName(reaction.content)} emoji`;
};

/** The reactions with the viewer's own presses laid over them, until the host's answer changes. */
export const withPending = (
  reactions: readonly PrReaction[],
  pending: ReadonlyMap<PrReactionContent, boolean>,
): readonly PrReaction[] => {
  if (pending.size === 0) return reactions;
  const byContent = new Map(reactions.map((each) => [each.content, each] as const));
  for (const [content, reacted] of pending) {
    const current = byContent.get(content);
    if (current === undefined) {
      if (reacted) byContent.set(content, { content, count: 1, viewerHasReacted: true });
      continue;
    }
    if (current.viewerHasReacted === reacted) continue;
    const count = current.count + (reacted ? 1 : -1);
    if (count <= 0) byContent.delete(content);
    else byContent.set(content, { ...current, count, viewerHasReacted: reacted });
  }
  return REACTION_ORDER.flatMap((content) => byContent.get(content) ?? []);
};

export const reactionsSignature = (reactions: readonly PrReaction[]) =>
  reactions
    .map((each) => `${each.content}:${each.count}:${each.viewerHasReacted ? 1 : 0}`)
    .join(" ");

/** Picks that differ from the host's, sent only once the picker closes. */
export type Selection<T> = ReadonlyMap<string, { readonly item: T; readonly selected: boolean }>;

export const isSelected = <T>(draft: Selection<T>, key: string, host: boolean) =>
  draft.get(key)?.selected ?? host;

export const toggleSelection = <T>(
  draft: Selection<T>,
  key: string,
  item: T,
  host: boolean,
): Selection<T> => {
  const next = new Map(draft);
  const selected = !isSelected(draft, key, host);
  if (selected === host) next.delete(key);
  else next.set(key, { item, selected });
  return next;
};

/** What to send, against the host's latest state, so a refresh while open resends nothing. */
export const selectionChanges = <T>(
  draft: Selection<T>,
  host: (key: string, item: T) => boolean,
) => {
  const add: T[] = [];
  const remove: T[] = [];
  for (const [key, { item, selected }] of draft) {
    if (selected === host(key, item)) continue;
    (selected ? add : remove).push(item);
  }
  return { add, remove };
};

/** At most 25 to a write: T3's `PULL_REQUEST_CHANGE_BATCH_LIMIT`. */
export const batches = <T>(items: readonly T[], size = 25): readonly (readonly T[])[] => {
  const all: T[][] = [];
  for (let start = 0; start < items.length; start += size)
    all.push(items.slice(start, start + size));
  return all;
};

/** Ticks or unticks the task box written on the body's `line`, as the Markdown drawn says it; a line holding none leaves the body as it is. */
export const setTaskChecked = (body: string, line: number, checked: boolean): string => {
  // Lines as the Markdown counts them, each keeping its own line ending.
  const parts = body.split(/(\r\n?|\n)/);
  const text = parts[line * 2];
  const match = text === undefined ? null : /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/.exec(text);
  if (text === undefined || match === null) return body;
  parts[line * 2] = `${match[1]}${checked ? "x" : " "}${match[3]}${text.slice(match[0].length)}`;
  return parts.join("");
};

/** The number of the pull request the PR tab shows: its one, or the one
 * chosen from its list; none while the tab isn't showing one. */
export const prOnScreen = (
  thread: { readonly repositories: readonly Pick<Membership, "id" | "worktree">[] },
  kept: Readonly<Record<string, KeptPr | undefined>>,
  params: { readonly panel?: string | undefined; readonly pr?: string | undefined },
): number | undefined => {
  if (params.panel !== "pr") return undefined;
  const held = thread.repositories.flatMap((each) => {
    const pr = prOnBranchNow(kept[each.id], each.worktree, undefined);
    return pr === undefined ? [] : [{ id: each.id, pr }];
  });
  const shown = held.length === 1 ? held[0] : held.find((each) => each.id === params.pr);
  return shown?.pr.ref.number;
};

/** Approvals as T3's header counts them: each reviewer's latest verdict, an
 * approval given before the newest commit not counted. */
export const approvalsOf = (activity: Pick<PrActivity, "comments" | "commits">): number =>
  latestOutcomes(activity.comments, activity.commits).filter(
    (each) => each.outcome === "approved" && !each.stale,
  ).length;

/** T3's primary control: the one prominent act in the header, by where the pull request stands. */
export type PrimaryControl =
  | "resolve"
  | "ready"
  | "merge"
  | "enable-auto-merge"
  | "auto-merge-armed"
  | "merged"
  | "closed"
  | null;

/** T3's `resolvePullRequestPrimaryControl`, over Code's detail: Code's
 * draft is T3's open with `isDraft`, and a host without auto-merge
 * (Bitbucket) is T3's `autoMergeEnabled` left out. */
export const primaryControlOf = (
  detail: Pick<PrDetail, "state" | "mergeability" | "autoMerge" | "capabilities" | "viewer">,
  checksState: ChecksState | "none" | null,
): PrimaryControl => {
  if (detail.state === "merged") return "merged";
  if (detail.state === "closed") return "closed";
  if (detail.mergeability === "conflicting") return "resolve";
  if (detail.state === "draft") return can(detail, "ready") ? "ready" : null;
  if (detail.autoMerge?._tag === "on") return "auto-merge-armed";
  if (allowedMergeMethods(detail).length === 0) return null;
  if (
    detail.autoMerge?._tag === "off" &&
    checksState !== null &&
    checksState !== "passing" &&
    can(detail, "enable-auto-merge")
  )
    return "enable-auto-merge";
  return can(detail, "merge") ? "merge" : null;
};

/** T3's `can(action)`: the host can and the viewer may. */
export const can = (
  detail: Pick<PrDetail, "capabilities" | "viewer">,
  action: PrDetail["capabilities"]["actions"][number],
): boolean =>
  detail.capabilities.actions.includes(action) &&
  detail.viewer.permissions.actions.includes(action);

/** T3's `allowedPullRequestMergeMethods`: the host's, as the repository allows them. */
export const allowedMergeMethods = (
  detail: Pick<PrDetail, "capabilities" | "viewer">,
): readonly MergeMethod[] =>
  detail.capabilities.mergeMethods.filter((method) => detail.viewer.mergeMethods[method]);

/** T3's `resolvePullRequestMergeMethod`: this pull request's pick, then the
 * last one picked, then the first the repository allows. T3's project
 * default has no counterpart: Code keeps no setting for it. The method an
 * armed auto-merge holds overrides the pick. */
export const mergeMethodOf = (
  allowed: readonly MergeMethod[],
  current: MergeMethod | null,
  lastSelected: MergeMethod,
): MergeMethod => {
  for (const method of [current, lastSelected])
    if (method !== null && allowed.includes(method)) return method;
  return allowed[0] ?? "merge";
};

/** T3's `resolveThreadPanelPullRequestAction`'s pieces for the menu: which
 * of its items show, by T3's own rules (`showsDraftToggle`, `showsAutoMerge`,
 * `showsMergeNow`, `showsMergeMethods`). */
export const menuShows = (
  detail: Pick<PrDetail, "state" | "mergeability" | "autoMerge" | "capabilities" | "viewer">,
  primary: PrimaryControl,
) => {
  const open = detail.state === "open" || detail.state === "draft";
  const draft = detail.state === "draft";
  const conflicting = open && detail.mergeability === "conflicting";
  const armed = open && detail.autoMerge?._tag === "on";
  const methods = allowedMergeMethods(detail);
  return {
    draftToggle: open && can(detail, draft ? "ready" : "draft") && !(draft && primary === "ready"),
    mergeNow:
      open &&
      (primary === "enable-auto-merge" || primary === "auto-merge-armed") &&
      can(detail, "merge") &&
      !draft &&
      !conflicting &&
      methods.length > 0,
    disableAutoMerge: armed && can(detail, "disable-auto-merge"),
    enableAutoMerge:
      open &&
      !armed &&
      detail.autoMerge !== null &&
      primary !== "enable-auto-merge" &&
      !draft &&
      !conflicting &&
      can(detail, "enable-auto-merge") &&
      methods.length > 0,
    mergeMethods: open && can(detail, "merge") && !draft && !conflicting && methods.length > 1,
  };
};

/** T3's `actionFailureLabels` and `actionFailureHints`: how a refused act reads. */
export const ACT_FAILURES: Readonly<
  Record<
    PrDetail["capabilities"]["actions"][number],
    { readonly title: string; readonly hint: string }
  >
> = {
  merge: {
    title: "Could not merge this pull request",
    hint: "The host refused the merge. Check that you have write access, that the checks it requires have passed, and that the branch is not conflicting.",
  },
  ready: {
    title: "Could not mark this ready for review",
    hint: "The host refused it. Check that you have write access to this repository.",
  },
  draft: {
    title: "Could not convert this to a draft",
    hint: "The host refused it. Check that you have write access to this repository.",
  },
  close: {
    title: "Could not close this pull request",
    hint: "The host refused it. Check that you have write access, or that you opened it.",
  },
  reopen: {
    title: "Could not reopen this pull request",
    hint: "The host refused it. Check that you have write access, and that the branch still exists.",
  },
  "update-branch": {
    title: "Could not update this branch",
    hint: "The host refused it. Check that you have write access to the branch (a fork branch also needs its author to allow edits from maintainers), and that it does not conflict with the base.",
  },
  "enable-auto-merge": {
    title: "Could not turn on auto-merge",
    hint: "The host refused it. Check that this repository allows auto-merge, that you have write access, and that there is something left for it to wait on.",
  },
  "disable-auto-merge": {
    title: "Could not turn off auto-merge",
    hint: "The host refused it. Check that you have write access, and that the merge has not already happened.",
  },
  revert: {
    title: "Could not open a revert pull request",
    hint: "The host refused it. Check that you have write access and that this pull request was merged on the host.",
  },
  "delete-branch": {
    title: "Could not delete this branch",
    hint: "The host refused it. Check that you have write access to the source repository and that the branch has not moved since this page loaded.",
  },
  "approve-workflows": {
    title: "Could not approve workflows",
    hint: "The host refused it. Check that you have Actions write access and that these workflow runs are still awaiting approval.",
  },
};

/** T3's hint for a refused update by rebase. */
export const UPDATE_BRANCH_REBASE_FAILURE_HINT =
  "The host refused it. A rebase stops at the first commit that does not apply cleanly; updating with a merge commit may still work.";

/** What a refusal says under its title (T3's `readableFailure`): the
 * host's own words with T3's hint where the host refused it, else Code's
 * words for what it refused before asking the host. */
export const failureLines = (
  problem: { readonly code: string; readonly message: string },
  hint: string,
): readonly string[] =>
  problem.code === "HOST_REFUSED" ? [problem.message, hint] : [problem.message];

/** What holds a pull request up, on a phone's one line under its title: each
 * thing in a word or two, coloured only where it is wrong (danger, warn);
 * what it merely waits for is quiet. With auto-merge on, that comes first,
 * quietly. None while all is well. Once merged or closed, that is what it says. */
export interface HoldPart {
  readonly words: string;
  readonly tone: "danger" | "warn" | "quiet";
}

/** GitHub's own words for it, shorter than "Merges by itself when ready". */
const AUTO_MERGE_ON = "Auto-merge enabled";

export const holdOf = (
  detail: Pick<PrDetail, "state" | "mergeability" | "behindBy" | "base" | "autoMerge">,
  checks: ChecksState | null,
  reviewers: readonly Pick<ReviewerEntry, "outcome" | "stale" | "team">[],
): readonly HoldPart[] | null => {
  if (detail.state === "merged") return [{ words: "Merged", tone: "quiet" }];
  if (detail.state === "closed") return [{ words: "Closed", tone: "quiet" }];
  const parts: HoldPart[] = [];
  if (detail.autoMerge?._tag === "on") parts.push({ words: AUTO_MERGE_ON, tone: "quiet" });
  if (detail.state === "draft") parts.push({ words: "Draft", tone: "quiet" });
  if (detail.mergeability === "conflicting") parts.push({ words: "Conflicts", tone: "danger" });
  if (checks === "failing") parts.push({ words: "Checks failed", tone: "danger" });
  if (reviewers.some((each) => each.outcome === "changes-requested" && !each.stale))
    parts.push({ words: "Changes requested", tone: "warn" });
  if (detail.behindBy !== null && detail.behindBy > 0 && detail.mergeability !== "conflicting")
    parts.push({ words: `Behind ${detail.base}`, tone: "warn" });
  if (checks === "pending") parts.push({ words: "Checks running", tone: "quiet" });
  const waiting = reviewers.filter((each) => each.outcome === null).length;
  if (waiting > 0)
    parts.push({
      words: `${waiting} ${waiting === 1 ? "review" : "reviews"} waiting`,
      tone: "quiet",
    });
  return parts.length === 0 ? null : parts;
};
