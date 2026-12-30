// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/{ThreadPullRequestsPanel,PullRequestListRow}.tsx
//
// The thread's pull requests tab. With one, its detail ("PR #n"). With
// several, T3's thread panel: a row for each (its state, number, title,
// checks, repository, head → base, review, lines, and Watching while Watch
// is on), the foot saying how many are open, of how many repositories, and
// when they were read; a row opens its detail, with Back to the list. Rows
// draw from the lane's reads that every window shares: none reads the host.
// T3's link, unlink and dragging a row into the message box don't come: a
// thread's pull requests are its branches'.
import { useLive, useRead } from "@matter/sdk/window";
import { ListState, relativeTime, Tooltip, useInHand, useNow, useWindowInSight } from "@matter/ui";
import { useRef } from "react";
import { prKey } from "../../src/domain/prs/model.ts";
import type { PrLive } from "../../src/git/service.ts";
import { gitService } from "../../src/git/service.ts";
import { prService } from "../../src/prs/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { KeptPr } from "../../src/stored/prs.ts";
import type { Membership, Thread } from "../../src/stored/threads.ts";
import { prOnBranchNow } from "../git/button.ts";
import { useThreadParam } from "../thread/location.tsx";
import { Glyph } from "./glyphs.tsx";
import { CHECKS_STATE_LABEL, checksStateOf } from "./logic.ts";
import { PrDetail } from "./PrDetail.tsx";
import { ChecksGlyph, DiffStat, Middle, StateGlyph } from "./parts.tsx";
import "./pr.css";

const EMPTY_PRS: readonly { readonly membership: Membership; readonly kept: KeptPr }[] = [];

/** Each of the thread's repositories with a pull request on its branch, in the thread's order. */
export function usePullRequests(thread: Thread) {
  const prev = useRef(EMPTY_PRS);
  return useLive(gitService.pullRequests, (all) => {
    const next: { readonly membership: Membership; readonly kept: KeptPr }[] = [];
    for (const membership of thread.repositories) {
      // Which pull request a repository has, as the details card reads it.
      const kept = prOnBranchNow(all[membership.id], membership.worktree, undefined);
      if (kept !== undefined) next.push({ membership, kept });
    }
    const prior = prev.current;
    if (
      prior.length === next.length &&
      next.every(
        (each, i) => prior[i]?.membership === each.membership && prior[i]?.kept === each.kept,
      )
    )
      return prior;
    const settled = next.length === 0 ? EMPTY_PRS : next;
    prev.current = settled;
    return settled;
  });
}

const REVIEW: Readonly<
  Record<string, { glyph: "circleCheck" | "circleX" | "users"; label: string }>
> = {
  approved: { glyph: "circleCheck", label: "Approved" },
  changes_requested: { glyph: "circleX", label: "Changes requested" },
  waiting: { glyph: "users", label: "Awaiting review" },
};

function Row({
  at,
  kept,
  live,
  repository,
  watching,
  open,
}: {
  at: { readonly threadId: Thread["id"]; readonly membershipId: Membership["id"] };
  kept: KeptPr;
  live: PrLive | undefined;
  repository: string;
  watching: boolean;
  open: () => void;
}) {
  const now = useNow();
  // A row on screen holds its pull request on the lane, as the details card's does:
  // read at the shown pace, the hold shared with any other reader of it.
  // In the hand it stays drawn behind the conversation, and holds nothing there.
  const inSight = useWindowInSight();
  const covered = useInHand() && !inSight;
  useRead(prService.live, covered ? undefined : at);
  const status = live?.status ?? null;
  const state = kept.mergedAt !== null ? "merged" : (status?.state ?? "open");
  const title = status?.title ?? kept.summary?.title ?? kept.branch;
  const checks = status === null ? null : checksStateOf(status.checks);
  const review = status === null ? undefined : REVIEW[status.review];
  const live_ = state === "open" || state === "draft";
  const failure = live?.failure ?? null;
  return (
    <button type="button" className="code-pr-row" onClick={open}>
      <span className="code-pr-row-glyph">
        {/* Merged is Code's own record: the lane reads a merged one no more. */}
        {status === null && failure === null && kept.mergedAt === null ? (
          <span
            className="code-pr-state"
            data-tone="waiting"
            role="img"
            aria-label="Waiting for host state"
          >
            <Glyph name="pullRequest" />
          </span>
        ) : (
          <StateGlyph
            state={state}
            conflicting={
              status?.merge.can === false && status.merge.why === "It conflicts with its base"
            }
            base={status?.base}
          />
        )}
      </span>
      <span className="code-pr-row-lines">
        <span className="code-pr-row-line">
          <span className="code-pr-row-number">#{kept.ref.number}</span>
          <span className="code-pr-row-title code-truncate">{title}</span>
          {live_ && (
            <span className="code-pr-row-signals">
              {watching && (
                <Tooltip label="Watching: the agent wakes on checks, comments, reviews and conflicts">
                  <span className="code-pr-row-signal" role="img" aria-label="Watching">
                    <Glyph name="watch" />
                  </span>
                </Tooltip>
              )}
              {checks !== null && (
                <Tooltip label={CHECKS_STATE_LABEL[checks]}>
                  <span
                    className="code-pr-row-signal"
                    role="img"
                    aria-label={CHECKS_STATE_LABEL[checks]}
                  >
                    <ChecksGlyph state={checks} />
                  </span>
                </Tooltip>
              )}
              {review !== undefined && (
                <Tooltip label={review.label}>
                  <span
                    className="code-pr-row-signal"
                    role="img"
                    aria-label={review.label}
                    data-review={status?.review}
                  >
                    <Glyph name={review.glyph} />
                  </span>
                </Tooltip>
              )}
            </span>
          )}
          <span className="code-pr-row-status">
            {status?.additions !== undefined && status.deletions !== undefined && (
              <DiffStat additions={status.additions} deletions={status.deletions} />
            )}
          </span>
        </span>
        <span className="code-pr-row-meta">
          {failure !== null ? (
            <span className="code-pr-row-failed">Couldn't read it: {failure.reason}</span>
          ) : (
            <>
              <Tooltip label={repository}>
                <Middle className="code-pr-row-repository code-truncate" text={repository} />
              </Tooltip>
              <span className="code-pr-row-branches">
                <Middle className="code-pr-row-head code-truncate" text={kept.branch} end={10} />
                <span aria-hidden="true">→</span>
                <span className="code-pr-row-base code-truncate">
                  {status?.base ?? kept.summary?.base ?? ""}
                </span>
              </span>
            </>
          )}
          {live?.readAt != null && (
            <span className="code-pr-row-time">{relativeTime(live.readAt, now)}</span>
          )}
        </span>
      </span>
    </button>
  );
}

function PrList({ thread, pick }: { thread: Thread; pick: (membership: Membership) => void }) {
  const prs = usePullRequests(thread);
  const statuses = useLive(gitService.prStatuses);
  const titles = useLive(repositoriesService.repositories);
  const watching = useLive(gitService.watches, (all) => all[thread.id] !== undefined);
  const now = useNow();
  const open = prs.filter(({ kept }) => {
    const state = statuses[prKey(kept.ref)]?.status?.state;
    return kept.mergedAt === null && state !== "merged" && state !== "closed";
  }).length;
  // Synced as of the stalest row: one never read says nothing of when.
  const readAts = prs.map(({ kept }) => statuses[prKey(kept.ref)]?.readAt ?? null);
  const synced = readAts.includes(null) ? 0 : Math.min(...(readAts as number[]));
  return (
    <div className="code-pr-list">
      <ul className="code-pr-list-rows" aria-label="This thread's pull requests">
        {prs.map(({ membership, kept }) => (
          <li key={membership.id}>
            <Row
              at={{ threadId: thread.id, membershipId: membership.id }}
              kept={kept}
              live={statuses[prKey(kept.ref)]}
              repository={titles.find((row) => row.id === membership.repositoryId)?.title ?? ""}
              watching={watching}
              open={() => pick(membership)}
            />
          </li>
        ))}
      </ul>
      <footer className="code-pr-list-foot code-truncate">
        {open} open · {prs.length} of {thread.repositories.length} repositories
        {synced > 0 && ` · synced ${relativeTime(synced, now)}`}
      </footer>
    </div>
  );
}

export function PrPanel({ thread }: { thread: Thread }) {
  const prs = usePullRequests(thread);
  const titles = useLive(repositoriesService.repositories);
  const [chosen, choose] = useThreadParam("pr", undefined);
  const titleOf = (membership: Membership) =>
    titles.find((row) => row.id === membership.repositoryId)?.title ?? "";
  if (prs.length === 0) return <ListState>This thread has no pull request.</ListState>;
  if (prs.length === 1) {
    const [only] = prs;
    if (only === undefined) return null;
    return (
      <PrDetail
        key={only.membership.id}
        thread={thread}
        membership={only.membership}
        kept={only.kept}
        repository={titleOf(only.membership)}
      />
    );
  }
  const picked = prs.find(({ membership }) => membership.id === chosen);
  if (picked !== undefined)
    return (
      <PrDetail
        key={picked.membership.id}
        thread={thread}
        membership={picked.membership}
        kept={picked.kept}
        repository={titleOf(picked.membership)}
        back={() => choose(undefined)}
      />
    );
  return <PrList thread={thread} pick={(membership) => choose(membership.id)} />;
}
