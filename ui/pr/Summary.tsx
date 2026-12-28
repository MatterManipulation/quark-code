// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/{PullRequestSummaryTab,PullRequestResolveThreadButton,PullRequestMoreReplies,PullRequestActivityUnavailableState}.tsx
//
// The PR tab's Summary, as T3's: reviewers with their latest verdict and the
// reviewer picker, labels and the label picker, the description (open,
// editable, its task boxes ticking in place), the checks (folded), and the
// conversation, newest first, ten at a time, with the Bot comments and
// Resolved or dismissed filters off. A failing check, a review remark and a
// review thread each have Fix, T3's hand-off of that one finding to the
// thread's agent. Add to chat waits for Matter (`docs/not-done.md`).

import { useCall } from "@matter/sdk/window";
import { ActionMenu, Button, Tooltip, useActionMenu } from "@matter/ui";
import {
  type CSSProperties,
  memo,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PrReactionContent } from "../../src/domain/prs/detail.ts";
import type { Check } from "../../src/domain/prs/model.ts";
import type { Finding } from "../../src/prs/findings.ts";
import { prService } from "../../src/prs/service.ts";
import type { Failure } from "../../src/stored/repositories.ts";
import { FixButton } from "./Acts.tsx";
import { BitbucketScopeRecovery, isBitbucketScopeFailure } from "./BitbucketScopeRecovery.tsx";
import { CommentBody, MarkdownEditor, ReactionBar } from "./editors.tsx";
import { Glyph } from "./glyphs.tsx";
import {
  COMMENT_PAGE,
  type CommentFilter,
  type ConversationComment,
  type ConversationItem,
  conversationItems,
  filterItems,
  isFinished,
  itemComments,
  OUTCOME_LABEL,
  orderedChecks,
  outcomeOf,
  pageItems,
  reviewerEntries,
  setTaskChecked,
  staleLabel,
  visibleBody,
} from "./logic.ts";
import { Markdown } from "./Markdown.tsx";
import { LabelPicker, labelColor, ReviewerPicker } from "./Pickers.tsx";
import {
  Actor,
  Avatar,
  CheckGlyph,
  checkLabel,
  EditButton,
  OutcomeBadge,
  OutcomeGlyph,
  useOpen,
  When,
} from "./parts.tsx";
import { usePrScope } from "./scope.ts";

function MetaRow({
  icon,
  label,
  children,
}: {
  icon: ReactNode;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="code-pr-meta-row">
      <span className="code-pr-meta-label">
        {icon}
        {label}
      </span>
      <span className="code-pr-meta-value">{children}</span>
    </div>
  );
}

/** A part of the Summary that folds, its heading staying in view while it scrolls. */
export function Section({
  title,
  open: initial = true,
  actions,
  children,
}: {
  title: string;
  open?: boolean;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(initial);
  const [stuck, setStuck] = useState(false);
  const sentinel = useRef<HTMLSpanElement>(null);
  // Its heading takes a ground only while it stays in view over the words
  // scrolling under it: a quark's window is glass.
  useEffect(() => {
    const node = sentinel.current;
    const root = node?.closest(".code-pr-scroll") ?? null;
    if (node == null || root === null) return;
    const observer = new IntersectionObserver(
      ([entry]) =>
        setStuck(
          entry !== undefined &&
            !entry.isIntersecting &&
            entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0),
        ),
      { root },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <section className="code-pr-section" aria-label={title} data-open={open || undefined}>
      <span ref={sentinel} className="code-pr-section-sentinel" aria-hidden="true" />
      <div className="code-pr-section-head" data-stuck={stuck || undefined}>
        <button
          type="button"
          className="code-pr-section-toggle"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span>{title}</span>
          <Glyph name="chevronRight" className="code-pr-section-chevron" />
        </button>
        {actions}
      </div>
      {open && <div className="code-pr-section-body">{children}</div>}
    </section>
  );
}

/** A failure of a read, in T3's words, with Try again. */
export function ActivityUnavailable({
  failure,
  retry,
  compact = false,
}: {
  failure: Failure;
  retry: () => void;
  compact?: boolean;
}) {
  const { ref } = usePrScope();
  return (
    <div className="code-pr-unavailable" data-compact={compact || undefined}>
      <p className="code-pr-unavailable-title">Could not load pull request activity</p>
      {isBitbucketScopeFailure(ref.repo.host, failure) ? (
        <BitbucketScopeRecovery />
      ) : (
        <>
          <p className="code-pr-muted">{failure.reason}</p>
          <Button size="sm" onClick={retry} icon={<Glyph name="refresh" />}>
            Try again
          </Button>
        </>
      )}
    </div>
  );
}

/** People and conversation ghosts, while the activity is first read. */
export function ConversationGhost() {
  return (
    <div
      className="code-pr-ghost"
      role="status"
      aria-busy="true"
      aria-label="Loading pull request activity"
    >
      {[0, 1, 2].map((row) => (
        <div key={row} className="code-pr-ghost-card">
          <span className="code-pr-ghost-row">
            <span className="code-pr-ghost-dot" />
            <span className="code-pr-ghost-bar" data-width="short" />
          </span>
          <span className="code-pr-ghost-bar" />
          <span className="code-pr-ghost-bar" data-width="mid" />
        </div>
      ))}
    </div>
  );
}

/** Resolve or Unresolve a review thread, where the host can and the viewer may. */
export function ResolveButton({ id, resolved }: { id: string; resolved: boolean }) {
  const { at, detail } = usePrScope();
  const resolve = useCall(prService.resolve);
  if (!detail.capabilities.review.resolve || !detail.viewer.permissions.resolve) return null;
  return (
    <>
      <Button
        size="xs"
        variant="ghost"
        busy={resolve.busy}
        onClick={() => void resolve.run({ ...at, conversationId: id, resolved: !resolved })}
      >
        {resolved ? "Unresolve" : "Resolve"}
      </Button>
      {resolve.problem && (
        <span className="code-pr-said" role="status">
          The conversation could not be updated
        </span>
      )}
    </>
  );
}

/** The reactions on one comment, reacting through Code. */
export function Reactions({ comment }: { comment: ConversationComment }) {
  const { at, detail } = usePrScope();
  const react = useCall(prService.react);
  return (
    <ReactionBar
      reactions={comment.reactions}
      canReact={detail.capabilities.reactions === true}
      react={async (content: PrReactionContent, on: boolean) =>
        (await react.run({ ...at, commentId: comment.id, content, on })).ok
      }
    />
  );
}

/** Its words, or the editor for them where the viewer may edit it. */
export function EditableBody({
  comment,
  className,
}: {
  comment: ConversationComment;
  className?: string;
}) {
  const { at, breaks } = usePrScope();
  const [editing, setEditing] = useState(false);
  const save = useCall(prService.editComment);
  const body = visibleBody(comment.body);
  const canEdit = comment.canEdit && comment.kind !== "review";
  if (editing)
    return (
      <div className={className}>
        <MarkdownEditor
          value={comment.body}
          label="Edit comment"
          saving={save.busy}
          breaks={breaks}
          onSave={(next) =>
            void save.run({ ...at, commentId: comment.id, body: next }).then((ran) => {
              if (ran.ok) setEditing(false);
            })
          }
          onCancel={() => setEditing(false)}
        />
        {save.problem && (
          <p className="code-pr-said" role="status">
            Could not save the comment. {save.problem.message}
          </p>
        )}
      </div>
    );
  if (body === null && !canEdit) return null;
  return (
    <div className={className ? `code-pr-editable ${className}` : "code-pr-editable"}>
      {body !== null ? <CommentBody text={body} breaks={breaks} /> : <span />}
      {canEdit && <EditButton label="Edit comment" onClick={() => setEditing(true)} />}
    </div>
  );
}

function CommentIdentity({ comment }: { comment: ConversationComment }) {
  const { ref } = usePrScope();
  return (
    <span className="code-pr-identity code-inline-row">
      <Actor pr={ref} actor={comment.author} />
      <When at={comment.at} url={comment.url} />
    </span>
  );
}

function Location({
  path,
  line,
  outdated,
}: {
  path: string;
  line: number | null;
  outdated: boolean;
}) {
  const label = `${path}${line === null ? "" : `:${line}`}`;
  return (
    <div className="code-pr-location">
      <Tooltip label={label}>
        <span className="code-pr-path code-truncate">{label}</span>
      </Tooltip>
      {outdated && <span className="code-pr-muted">Outdated</span>}
    </div>
  );
}

function MoreReplies({ count, url }: { count: number; url: string | null }) {
  const open = useOpen();
  if (count <= 0) return null;
  return (
    <div className="code-pr-more">
      <span>
        {count.toLocaleString()} more {count === 1 ? "reply" : "replies"}
      </span>
      {url !== null && (
        <Button size="xs" variant="link" onClick={() => open(url)}>
          View on host
        </Button>
      )}
    </div>
  );
}

function CommentCard({
  comment,
  thread,
  reply = false,
}: {
  comment: ConversationComment;
  thread?: Extract<ConversationItem, { kind: "thread" }>["thread"];
  reply?: boolean;
}) {
  const { acts, detail } = usePrScope();
  const outcome = outcomeOf(comment.verdict);
  // T3's: a review's remark or a review thread, never a reply, an approval or a plain comment.
  const finding: Finding | null =
    reply ||
    (comment.kind !== "review" && comment.kind !== "review-comment") ||
    outcome === "approved"
      ? null
      : thread !== undefined
        ? { kind: "thread", thread }
        : visibleBody(comment.body) === null
          ? null
          : { kind: "comment", comment: { ...comment, kind: "review", commit: null } };
  return (
    <article className="code-pr-card">
      <div className="code-pr-card-head">
        <CommentIdentity comment={comment} />
        {outcome !== null ? (
          <OutcomeBadge outcome={outcome} />
        ) : comment.verdict === "commented" ? (
          <span className="code-pr-muted">Commented</span>
        ) : null}
        <span className="code-pr-card-tools code-inline-row">
          {finding !== null && (
            <FixButton finding={finding} label="Fix" acts={acts} detail={detail} />
          )}
          {thread !== undefined && !reply && (
            <ResolveButton id={thread.id} resolved={thread.resolved} />
          )}
          <Reactions comment={comment} />
        </span>
      </div>
      {!reply && thread !== undefined && (
        <Location path={thread.path} line={thread.line} outdated={thread.outdated} />
      )}
      <EditableBody comment={comment} className="code-pr-card-body" />
    </article>
  );
}

/** A resolved conversation or a dismissed review, folded to one line. */
function FinishedCard({ item }: { item: ConversationItem }) {
  const [open, setOpen] = useState(false);
  const comment = item.kind === "comment" ? item.comment : item.root;
  const thread = item.kind === "thread" ? item.thread : undefined;
  const replies = item.kind === "thread" ? item.replies.length + item.moreReplies : 0;
  const body = visibleBody(comment.body);
  return (
    <article className="code-pr-card code-pr-finished" data-open={open || undefined}>
      <div className="code-pr-card-head">
        <CommentIdentity comment={comment} />
        {replies > 0 && (
          <span className="code-pr-muted">
            {replies} {replies === 1 ? "reply" : "replies"}
          </span>
        )}
        <button
          type="button"
          className="code-pr-fold-toggle"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {thread?.resolved ? "Resolved" : "Review dismissed"}
          <Glyph name="chevronDown" />
        </button>
        <span className="code-pr-card-tools code-inline-row">
          {open && thread !== undefined && (
            <ResolveButton id={thread.id} resolved={thread.resolved} />
          )}
          <Reactions comment={comment} />
        </span>
      </div>
      {thread !== undefined && (
        <Location path={thread.path} line={thread.line} outdated={thread.outdated} />
      )}
      {!open && body !== null && (
        <button
          type="button"
          className="code-pr-preview-line code-truncate"
          onClick={() => setOpen(true)}
        >
          {body.replace(/\s+/g, " ").slice(0, 200)}
        </button>
      )}
      {open && (
        <>
          <EditableBody comment={comment} className="code-pr-card-body" />
          {item.kind === "thread" && item.replies.length > 0 && (
            <div className="code-pr-replies">
              {item.replies.map((each) => (
                <CommentCard key={each.id} comment={each} reply />
              ))}
            </div>
          )}
        </>
      )}
      {item.kind === "thread" && <MoreReplies count={item.moreReplies} url={item.url} />}
    </article>
  );
}

function ItemView({ item }: { item: ConversationItem }) {
  const comment = item.kind === "comment" ? item.comment : item.root;
  if (isFinished(comment, item.kind === "thread" ? item.thread : undefined))
    return <FinishedCard item={item} />;
  if (item.kind === "comment") return <CommentCard comment={item.comment} />;
  return (
    <div className="code-pr-thread">
      <CommentCard comment={item.root} thread={item.thread} />
      {item.replies.length > 0 && (
        <div className="code-pr-replies">
          {item.replies.map((each) => (
            <CommentCard key={each.id} comment={each} reply />
          ))}
        </div>
      )}
      <MoreReplies count={item.moreReplies} url={item.url} />
    </div>
  );
}

/** Show: Bot comments, Resolved or dismissed: a filter menu, as T3's. */
function FilterMenu({
  filter,
  setFilter,
  hidden,
}: {
  filter: CommentFilter;
  setFilter: (filter: CommentFilter) => void;
  hidden: number;
}) {
  const menu = useActionMenu();
  const choices = [
    ["bots", "Bot comments"],
    ["resolved", "Resolved or dismissed"],
  ] as const;
  return (
    <>
      <Button
        {...menu.button}
        size="xs"
        variant="ghost"
        className="code-pr-quiet"
        aria-label="Filter comments"
        icon={<Glyph name="filter" />}
      >
        {hidden > 0 ? `${hidden} hidden` : "Filter"}
      </Button>
      <ActionMenu
        menu={menu}
        label="Filter comments"
        groups={choices.map(([key, label]) => [
          {
            kind: "choice",
            label,
            checked: filter[key],
            onSelect: () => setFilter({ ...filter, [key]: !filter[key] }),
          },
        ])}
      />
    </>
  );
}

function Comments({ failure, retry }: { failure: Failure | null; retry: () => void }) {
  const { activity } = usePrScope();
  const [filter, setFilter] = useState<CommentFilter>({ bots: false, resolved: false });
  const [count, setCount] = useState(COMMENT_PAGE);
  const [order, setOrder] = useState<"newest" | "oldest">("newest");
  const { items, filtered, total, hidden, older, visible } = useMemo(() => {
    const allItems = activity === null ? [] : conversationItems(activity);
    const filteredItems = filterItems(allItems, filter);
    const totalCount = allItems.reduce((sum, item) => sum + itemComments(item).length, 0);
    const hiddenCount =
      totalCount - filteredItems.reduce((sum, item) => sum + itemComments(item).length, 0);
    const { shown, hidden: olderCount } = pageItems(filteredItems, count);
    return {
      items: allItems,
      filtered: filteredItems,
      total: totalCount,
      hidden: hiddenCount,
      older: olderCount,
      visible: order === "newest" ? shown.toReversed() : shown,
    };
  }, [activity, filter, count, order]);
  const showOlder =
    older > 0 ? (
      <Button size="sm" fill onClick={() => setCount(count + COMMENT_PAGE)}>
        Show {Math.min(older, COMMENT_PAGE)} older conversation{older === 1 ? "" : "s"} ({older}{" "}
        hidden)
      </Button>
    ) : null;
  return (
    <Section
      title={`Comments (${activity === null ? "…" : total})`}
      actions={
        <span className="code-pr-section-actions code-inline-row">
          <FilterMenu filter={filter} setFilter={setFilter} hidden={hidden} />
          <Button
            size="xs"
            variant="ghost"
            className="code-pr-quiet"
            aria-label={
              order === "newest" ? "Show oldest comments first" : "Show newest comments first"
            }
            icon={<Glyph name="order" />}
            onClick={() => setOrder(order === "newest" ? "oldest" : "newest")}
          >
            {order === "newest" ? "Newest first" : "Oldest first"}
          </Button>
        </span>
      }
    >
      {activity === null ? (
        failure !== null ? (
          <ActivityUnavailable failure={failure} retry={retry} compact />
        ) : (
          <ConversationGhost />
        )
      ) : (
        <>
          {failure !== null && (
            // A read after the last one failed: what shows is as last read.
            <div className="code-pr-stale" role="status">
              <span>Comments are as last read. {failure.reason}</span>
              <Button size="xs" variant="ghost" onClick={retry}>
                Try again
              </Button>
            </div>
          )}
          {activity.threadsTruncated && (
            <p className="code-pr-warning">
              This conversation is only partially loaded. {total} comment
              {total === 1 ? " is" : "s are"} loaded; open it on the host to read the rest.
            </p>
          )}
          {items.length === 0 ? (
            <p className="code-pr-muted code-pr-empty-line">No comments yet.</p>
          ) : filtered.length === 0 ? (
            <p className="code-pr-muted code-pr-empty-line">
              {hidden === 1
                ? "The only comment is hidden by the filter."
                : `All ${hidden} comments are hidden by the filter.`}
            </p>
          ) : (
            <div className="code-pr-conversation">
              {order === "oldest" && showOlder}
              {visible.map((item) => (
                <ItemView key={`${item.kind}:${item.id}`} item={item} />
              ))}
              {order === "newest" && showOlder}
              {count > COMMENT_PAGE && (
                <Button size="sm" variant="ghost" fill onClick={() => setCount(COMMENT_PAGE)}>
                  Show only {COMMENT_PAGE} recent conversations
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </Section>
  );
}

/** The description, edited in place; on a phone (`asked`) with no heading,
 * its editor opened from the title's menu, each ask once. */
function Description({ asked }: { asked?: number }) {
  const { at, detail, breaks } = usePrScope();
  const open = useOpen();
  const save = useCall(prService.edit);
  const [editing, setEditing] = useState<string | null>(null);
  // From none: Summary is drawn first when Edit description asks for it.
  const [answered, setAnswered] = useState(0);
  // What was saved shows until a read after the save says otherwise.
  const [saved, setSaved] = useState<{ body: string; since: string } | null>(null);
  useEffect(() => {
    if (saved !== null && detail.updatedAt !== saved.since) setSaved(null);
  }, [detail.updatedAt, saved]);
  const description = saved?.body ?? detail.body;
  const canEdit =
    detail.capabilities.edit?.changeRequest === true &&
    (detail.viewer.permissions.editChangeRequest ??
      (detail.author?.id === detail.me.id || detail.viewer.permissions.actions.includes("merge")));
  const write = async (body: string) => {
    const since = detail.updatedAt;
    setSaved({ body, since });
    const ran = await save.run({ ...at, body });
    if (!ran.ok) setSaved(null);
    return ran.ok;
  };
  if (asked !== undefined && asked !== answered) {
    setAnswered(asked);
    if (canEdit && editing === null) setEditing(description);
  }
  const body =
    editing !== null ? (
      <>
        <MarkdownEditor
          value={editing}
          label="Pull request description"
          placeholder="Describe this pull request"
          saving={save.busy}
          allowEmpty
          breaks={breaks}
          onSave={(body) =>
            void write(body).then((ok) => {
              if (ok) setEditing(null);
            })
          }
          onCancel={() => setEditing(null)}
        />
        {save.problem && (
          <p className="code-pr-said" role="status">
            Could not save the description. {save.problem.message}
          </p>
        )}
      </>
    ) : (
      <div className="code-pr-editable" data-pr-description="">
        <Markdown
          text={description.trim().length > 0 ? description : "_No description provided._"}
          open={open}
          breaks={breaks}
          onTask={
            canEdit && !save.busy
              ? (index, checked) => void write(setTaskChecked(description, index, checked))
              : undefined
          }
        />
        {canEdit && asked === undefined && (
          <EditButton label="Edit description" onClick={() => setEditing(description)} />
        )}
        {save.problem && (
          <p className="code-pr-said" role="status">
            Could not save the description. {save.problem.message}
          </p>
        )}
      </div>
    );
  return asked === undefined ? (
    <Section title="Description">{body}</Section>
  ) : (
    <section className="code-pr-section code-pr-phone-description" aria-label="Description">
      {body}
    </section>
  );
}

function Checks({
  checks,
  stale,
  refresh,
}: {
  checks: readonly Check[] | null;
  stale: boolean;
  refresh: () => void;
}) {
  const ordered = useMemo(() => (checks === null ? null : orderedChecks(checks)), [checks]);
  if (ordered === null)
    return (
      <Section title="Checks" open={false}>
        <span
          className="code-pr-ghost-bar"
          data-width="mid"
          role="status"
          aria-label="Reading checks…"
        />
      </Section>
    );
  return (
    <Section title="Checks" open={false}>
      <CheckList checks={ordered} stale={stale} refresh={refresh} />
    </Section>
  );
}

/** Each check, its state and where it ran, with Fix where it failed. */
export function CheckList({
  checks: ordered,
  stale,
  refresh,
}: {
  checks: readonly Check[];
  stale: boolean;
  refresh: () => void;
}) {
  const open = useOpen();
  const { acts, detail } = usePrScope();
  return (
    <>
      {stale && (
        <div className="code-pr-stale">
          <span>Check details are out of date.</span>
          <Button size="xs" variant="ghost" onClick={refresh}>
            Refresh
          </Button>
        </div>
      )}
      {ordered.length === 0 ? (
        <p className="code-pr-muted">No checks reported.</p>
      ) : (
        <div className="code-pr-checks">
          {ordered.map((check, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: check names and links can repeat; rows hold no state.
            <div key={`${index}:${check.name}`} className="code-pr-check-line">
              <button
                type="button"
                className="code-pr-check-row"
                disabled={check.url === null}
                onClick={() => check.url !== null && open(check.url)}
              >
                <CheckGlyph state={check.state} />
                <span className="code-pr-check-name">{check.name}</span>
                <span className="code-pr-muted">{checkLabel(check.state)}</span>
              </button>
              {check.state === "failed" && !stale && (
                <FixButton
                  finding={{ kind: "check", check }}
                  label="Fix in this thread"
                  acts={acts}
                  detail={detail}
                />
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** Who was asked to review, and who gave a verdict, with Request a review. */
export function ReviewersRow({ onSaid }: { onSaid: (words: string | null) => void }) {
  const { ref, detail, activity } = usePrScope();
  const reviewers = useMemo(() => reviewerEntries(detail, activity), [detail, activity]);
  return (
    <MetaRow icon={<Glyph name="users" />} label="Reviewers">
      {reviewers.length === 0 ? (
        <span className="code-pr-muted">None</span>
      ) : (
        <span className="code-pr-reviewers">
          {reviewers.map((entry) => {
            const name = entry.actor?.name ?? "ghost";
            const verdict =
              entry.outcome === null
                ? null
                : entry.stale
                  ? staleLabel(entry.outcome)
                  : OUTCOME_LABEL[entry.outcome];
            return (
              <Tooltip key={entry.key} label={verdict === null ? name : `${name}: ${verdict}`}>
                <span
                  role="img"
                  className="code-pr-reviewer"
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: its tooltip names the reviewer and verdict.
                  tabIndex={0}
                  data-outcome={entry.outcome ?? undefined}
                  data-stale={entry.stale || undefined}
                  aria-label={verdict === null ? name : `${name}: ${verdict}`}
                >
                  <Avatar pr={ref} actor={entry.actor} size={20} />
                  {entry.outcome !== null && <OutcomeGlyph outcome={entry.outcome} />}
                </span>
              </Tooltip>
            );
          })}
        </span>
      )}
      {detail.capabilities.reviewers.request && detail.capabilities.reviewers.listCandidates && (
        <ReviewerPicker onSaid={onSaid} />
      )}
    </MetaRow>
  );
}

/** The labels, each in its colour, with Change labels; none where the host has none. */
export function LabelsRow({ onSaid }: { onSaid: (words: string | null) => void }) {
  const { detail } = usePrScope();
  if (detail.labels.length === 0 && detail.capabilities.labels !== true) return null;
  return (
    <MetaRow icon={<Glyph name="tag" />} label="Labels">
      {detail.labels.length === 0 ? (
        <span className="code-pr-muted">None</span>
      ) : (
        detail.labels.map((label) => {
          const color = labelColor(label.color);
          const chip = (
            <span
              key={label.name}
              className="code-pr-label code-truncate"
              data-colored={color !== null || undefined}
              style={color === null ? undefined : ({ "--label": color } as CSSProperties)}
              tabIndex={label.description ? 0 : undefined}
            >
              {label.name}
            </span>
          );
          return label.description ? (
            <Tooltip key={label.name} label={label.description}>
              {chip}
            </Tooltip>
          ) : (
            <span key={label.name}>{chip}</span>
          );
        })
      )}
      {detail.capabilities.labels === true && <LabelPicker onSaid={onSaid} />}
    </MetaRow>
  );
}

export const Summary = memo(function Summary({
  checks,
  checksStale,
  activityFailure,
  refresh,
  scroller,
  phone,
}: {
  checks: readonly Check[] | null;
  checksStale: boolean;
  activityFailure: Failure | null;
  refresh: () => void;
  scroller: (node: HTMLDivElement | null) => void;
  /** On a phone: the description at once, with no heading, edited from the
   * title's menu (each `describe` asks); reviewers, labels and checks are in
   * the details sheet. */
  phone?: { readonly describe: number } | undefined;
}) {
  const { detail } = usePrScope();
  const [said, setSaid] = useState<string | null>(null);
  if (phone !== undefined)
    return (
      <div className="code-pr-scroll" ref={scroller} data-phone="">
        <Description asked={phone.describe} />
        <Comments failure={activityFailure} retry={refresh} />
      </div>
    );
  return (
    <div className="code-pr-scroll" ref={scroller}>
      <section className="code-pr-meta-rows">
        <ReviewersRow onSaid={setSaid} />
        <LabelsRow onSaid={setSaid} />
        {said !== null && (
          <p className="code-pr-said" role="status">
            {said}
          </p>
        )}
      </section>
      <Description />
      {/* The lane reads no finished pull request's checks: none read, none to wait for. */}
      {(checks !== null || detail.state === "open" || detail.state === "draft") && (
        <Checks checks={checks} stale={checksStale} refresh={refresh} />
      )}
      <Comments failure={activityFailure} retry={refresh} />
    </div>
  );
});
