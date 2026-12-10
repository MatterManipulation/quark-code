// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestTimelineTab.tsx
//
// The PR tab's Timeline, as T3's: opened, commits, grouped comments,
// verdicts (faded when they came before the newest commit), review threads
// with Resolved, Outdated and Review dismissed, merged and closed, on one
// connector line, newest first unless the order is turned. No reply box, as
// in T3. T3 virtualises its rows with LegendList, which Matter's kit has no
// part for: rows past the first hundred mount as the person scrolls to them,
// and each skips its layout while off screen.
import { Button, Tooltip } from "@matter/ui";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Glyph } from "./glyphs.tsx";
import {
  buildTimeline,
  groupTimeline,
  isStale,
  newestCommitAt,
  OUTCOME_LABEL,
  type Outcome,
  outcomeOf,
  staleLabel,
  type TimelineEvent,
  type TimelineRow,
} from "./logic.ts";
import { Avatar, MetaLine, OutcomeGlyph, useOpen, When } from "./parts.tsx";
import { EditableBody, Reactions, ResolveButton } from "./Summary.tsx";
import { usePrScope } from "./scope.ts";

/** Rows mounted at first, and added each time the end comes near. */
const ROWS_AT_ONCE = 100;

function OpenOnHost({ url }: { url: string | null }) {
  const open = useOpen();
  if (url === null) return null;
  return (
    <Tooltip label="Open on host">
      <Button
        size="xs"
        variant="ghost"
        aria-label="Open activity on host"
        icon={<Glyph name="external" />}
        onClick={() => open(url)}
      />
    </Tooltip>
  );
}

function Marker({ event, muted = false }: { event: TimelineEvent; muted?: boolean }) {
  const { ref } = usePrScope();
  return (
    <span className="code-pr-marker" data-muted={muted || undefined}>
      <Avatar pr={ref} actor={event.actor} size={28} />
    </span>
  );
}

function IconMarker({ glyph }: { glyph: Parameters<typeof Glyph>[0]["name"] }) {
  return (
    <span className="code-pr-marker" data-icon="">
      <Glyph name={glyph} />
    </span>
  );
}

/** One comment, as T3's ConversationCard: who, what, when, its tools, its words. */
function ConversationCard({
  event,
  showPath = true,
}: {
  event: TimelineEvent;
  showPath?: boolean;
}) {
  return (
    <article className="code-pr-event-card">
      <div className="code-pr-event-head">
        <div className="code-pr-event-who">
          <span className="code-pr-event-title">
            <strong>{event.actor?.name ?? "ghost"}</strong>
            <span className="code-pr-muted">{event.title}</span>
          </span>
          <MetaLine className="code-pr-small">
            <When at={event.at} />
            {showPath && event.path !== null && (
              <span className="code-pr-path-small">
                <Glyph name="fileCode" />
                {event.path}
              </span>
            )}
          </MetaLine>
        </div>
        {event.comment !== undefined && <Reactions comment={event.comment} />}
        <OpenOnHost url={event.url} />
      </div>
      {event.comment !== undefined && (
        <EditableBody comment={event.comment} className="code-pr-event-body" />
      )}
    </article>
  );
}

function CommentsGroup({ events }: { events: readonly TimelineEvent[] }) {
  const [open, setOpen] = useState(false);
  const first = events[0];
  if (first === undefined) return null;
  const authors = new Set(events.map((each) => each.actor?.name ?? "ghost")).size;
  return (
    <div className="code-pr-event" data-kind="comments">
      <Marker event={first} muted={!open} />
      <button
        type="button"
        className="code-pr-group-toggle"
        data-open={open || undefined}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span>
          <span className="code-pr-group-count">
            {events.length.toLocaleString()} {events.length === 1 ? "comment" : "comments"}
          </span>
          <span className="code-pr-small code-pr-muted">
            {authors} {authors === 1 ? "author" : "authors"} · <When at={first.at} />
          </span>
        </span>
        <Glyph name="chevronDown" className="code-pr-group-chevron" />
      </button>
      {open && (
        <div className="code-pr-group-cards">
          {events.map((event) => (
            <ConversationCard key={event.id} event={event} />
          ))}
        </div>
      )}
    </div>
  );
}

function ThreadEvent({ event }: { event: TimelineEvent }) {
  const thread = event.thread;
  const dismissed = outcomeOf(event.comment?.verdict ?? null) === "dismissed";
  const [expanded, setExpanded] = useState(thread !== undefined && !thread.resolved && !dismissed);
  if (thread === undefined) return null;
  const replies = thread.replies.length + thread.moreReplies;
  return (
    <div className="code-pr-event" data-kind="thread">
      <Marker event={event} muted={!expanded} />
      <div className="code-pr-thread-head">
        <button
          type="button"
          className="code-pr-thread-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <Glyph name="fileCode" />
          <span className="code-pr-path code-truncate">
            {thread.line === null ? thread.path : `${thread.path}:${thread.line}`}
          </span>
          {thread.resolved && (
            <span className="code-pr-resolved">
              <Glyph name="circleCheck" />
              Resolved
            </span>
          )}
          {dismissed && <span className="code-pr-strong-muted">Review dismissed</span>}
          {thread.outdated && <span className="code-pr-strong-muted">Outdated</span>}
          {!expanded && (
            <span className="code-pr-muted">
              · {event.actor?.name ?? "ghost"}
              {replies > 0 &&
                ` · ${replies.toLocaleString()} ${replies === 1 ? "reply" : "replies"}`}
            </span>
          )}
          <Glyph name="chevronDown" className="code-pr-group-chevron" />
        </button>
        {expanded && <ResolveButton id={thread.id} resolved={thread.resolved} />}
      </div>
      {expanded && (
        <>
          <ConversationCard event={event} showPath={false} />
          {thread.replies.length > 0 && (
            <div className="code-pr-event-replies">
              {thread.replies.map((reply) => (
                <ConversationCard key={reply.id} event={reply} showPath={false} />
              ))}
            </div>
          )}
        </>
      )}
      {thread.moreReplies > 0 && (
        <div className="code-pr-more">
          {thread.moreReplies.toLocaleString()} more{" "}
          {thread.moreReplies === 1 ? "reply" : "replies"}
          <OpenOnHost url={thread.url} />
        </div>
      )}
    </div>
  );
}

function CommitEvent({ event }: { event: TimelineEvent }) {
  const { openCommit } = usePrScope();
  return (
    <div className="code-pr-event" data-kind="commit">
      <IconMarker glyph="commit" />
      <div className="code-pr-commit">
        <Tooltip label="Show this commit's changes">
          <button
            type="button"
            className="code-pr-commit-title code-truncate code-pr-commit-open"
            onClick={() => openCommit(event.id)}
          >
            {event.body ?? "Untitled commit"}
          </button>
        </Tooltip>
        <span className="code-pr-small code-pr-muted">
          <code>{event.id.slice(0, 7)}</code>
          {event.commitAuthor ? ` · ${event.commitAuthor}` : ""} · <When at={event.at} />
        </span>
      </div>
    </div>
  );
}

function LifecycleEvent({ event }: { event: TimelineEvent }) {
  const label =
    event.kind === "opened"
      ? "Pull request opened"
      : event.kind === "merged"
        ? "Pull request merged"
        : "Pull request closed";
  return (
    <div className="code-pr-event" data-kind={event.kind}>
      <IconMarker
        glyph={
          event.kind === "opened" ? "pullRequest" : event.kind === "merged" ? "merged" : "closed"
        }
      />
      <div className="code-pr-lifecycle">
        <span>
          {event.actor !== null && <strong>{event.actor.name}</strong>}
          <strong>{label}</strong>
        </span>
        <span className="code-pr-small code-pr-muted">
          <When at={event.at} />
        </span>
      </div>
    </div>
  );
}

function VerdictEvent({
  event,
  outcome,
  stale,
}: {
  event: TimelineEvent;
  outcome: Outcome;
  stale: boolean;
}) {
  return (
    <div className="code-pr-event" data-kind="verdict">
      <span className="code-pr-marker">
        <Marker event={event} />
        <OutcomeGlyph outcome={outcome} />
      </span>
      <div className="code-pr-event-card">
        <div className="code-pr-event-head">
          <div className="code-pr-event-who">
            <span className="code-pr-event-title">
              <strong>{event.actor?.name ?? "ghost"}</strong>
              {stale ? (
                <Tooltip label={staleLabel(outcome)}>
                  {/* biome-ignore lint/a11y/noNoninteractiveTabindex: its tooltip says the verdict came before the latest commits. */}
                  <span className="code-pr-verdict" data-stale="" tabIndex={0}>
                    {OUTCOME_LABEL[outcome].toLowerCase()}
                    <span className="code-sr">, before the latest commits</span>
                  </span>
                </Tooltip>
              ) : (
                <span className="code-pr-verdict" data-outcome={outcome}>
                  {OUTCOME_LABEL[outcome].toLowerCase()}
                </span>
              )}
            </span>
            <MetaLine className="code-pr-small">
              <When at={event.at} />
            </MetaLine>
          </div>
          {event.comment !== undefined && <Reactions comment={event.comment} />}
          <OpenOnHost url={event.url} />
        </div>
        {event.comment !== undefined && event.body !== null && (
          <EditableBody comment={event.comment} className="code-pr-event-body" />
        )}
      </div>
    </div>
  );
}

function Row({ row, newest }: { row: TimelineRow; newest: string | null }) {
  if (row.kind === "comments") return <CommentsGroup events={row.events} />;
  const { event } = row;
  if (event.thread !== undefined) return <ThreadEvent event={event} />;
  if (event.kind === "commit") return <CommitEvent event={event} />;
  const outcome = outcomeOf(event.comment?.verdict ?? null);
  if (outcome !== null)
    return <VerdictEvent event={event} outcome={outcome} stale={isStale(event.at, newest)} />;
  if (event.kind === "comment" || event.kind === "review")
    return (
      <div className="code-pr-event" data-kind="comment">
        <Marker event={event} />
        <ConversationCard event={event} />
      </div>
    );
  return <LifecycleEvent event={event} />;
}

const rowKey = (row: TimelineRow) =>
  row.kind === "comments"
    ? `comments:${row.events[0]?.id ?? ""}`
    : // A thread's resolution remounts it, so its fold starts in the new state.
      `${row.event.id}:${row.event.thread?.resolved ?? ""}`;

export const Timeline = memo(function Timeline({
  order,
  scroller,
}: {
  order: "newest" | "oldest";
  scroller: (node: HTMLDivElement | null) => void;
}) {
  const { detail, activity } = usePrScope();
  const [mounted, setMounted] = useState(ROWS_AT_ONCE);
  const end = useRef<HTMLDivElement>(null);
  const events = useMemo(
    () => (activity === null ? [] : buildTimeline(detail, activity)),
    [detail, activity],
  );
  const rows = useMemo(
    () => groupTimeline(order === "newest" ? events : events.toReversed()),
    [events, order],
  );
  const newest = useMemo(
    () => (activity === null ? null : newestCommitAt(activity.commits)),
    [activity],
  );
  const more = rows.length > mounted;
  useEffect(() => {
    const node = end.current;
    if (node === null || !more) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setMounted((count) => count + ROWS_AT_ONCE);
      },
      { rootMargin: "600px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [more]);
  if (activity === null) return null;
  if (
    events.length <= 1 &&
    activity.comments.length === 0 &&
    activity.threads.length === 0 &&
    activity.commits.length === 0
  )
    return (
      <div className="code-pr-scroll" ref={scroller}>
        <div className="code-pr-empty">
          <Glyph name="pullRequest" />
          <p>No activity yet.</p>
        </div>
      </div>
    );
  return (
    <div className="code-pr-scroll" ref={scroller}>
      <div className="code-pr-timeline">
        {rows.slice(0, mounted).map((row) => (
          <Row key={rowKey(row)} row={row} newest={newest} />
        ))}
        {more && <div ref={end} className="code-pr-timeline-end" aria-hidden="true" />}
      </div>
    </div>
  );
});

/** The timeline ghost, while the activity is first read. */
export function TimelineGhost() {
  return (
    <div className="code-pr-scroll">
      <div
        className="code-pr-timeline"
        role="status"
        aria-busy="true"
        aria-label="Loading pull request activity"
      >
        {[0, 1, 2, 3, 4].map((row) => (
          <div key={row} className="code-pr-event" data-kind="ghost">
            <span className="code-pr-marker">
              <span className="code-pr-ghost-dot" data-size="28" />
            </span>
            <span className="code-pr-ghost-lines">
              <span className="code-pr-ghost-bar" data-width="mid" />
              <span className="code-pr-ghost-bar" data-width="short" />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
