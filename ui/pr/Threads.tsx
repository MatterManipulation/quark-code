// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestReviewAnnotation.tsx
// and apps/web/src/components/diffs/DiffCommentAnnotation.tsx.
//
// What the Code tab draws on a line: the review threads there, the resolved
// ones folded behind their authors' pictures; the line comments waiting for
// the review, dashed; and the draft of a new one. A thread card has Reply,
// Fix (T3's hand-off of the thread to this thread's agent), Resolve,
// reactions and Edit comment. Add to chat waits for Matter (`docs/not-done.md`).
import { useCall } from "@matter/sdk/window";
import { Button, Tooltip } from "@matter/ui";
import { useRef, useState } from "react";
import type { PrReviewThread, PrThreadComment } from "../../src/domain/prs/detail.ts";
import { prService } from "../../src/prs/service.ts";
import { FixButton } from "./Acts.tsx";
import { CompletingField } from "./Completing.tsx";
import { Glyph } from "./glyphs.tsx";
import type { ConversationComment } from "./logic.ts";
import { Actor, Avatar, When } from "./parts.tsx";
import type { PendingComment } from "./review-store.ts";
import { EditableBody, Reactions } from "./Summary.tsx";
import { usePrScope } from "./scope.ts";

const asConversation = (comment: PrThreadComment): ConversationComment => ({
  ...comment,
  kind: "review-comment",
  verdict: null,
});

/** ⌘ or Ctrl with Enter sends; Escape cancels. */
const submitKeys =
  (send: () => void, cancel: () => void) => (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) send();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  };

/** Merges a page of more comments in, each once, in the order they were written. */
const merged = (shown: readonly PrThreadComment[], more: readonly PrThreadComment[]) => {
  const seen = new Set(shown.map((each) => each.id));
  return [...shown, ...more.filter((each) => !seen.has(each.id))];
};

/** One review thread: its state and count, its comments, and Reply. */
export function ThreadCard({
  thread,
  hidden = false,
}: {
  thread: PrReviewThread;
  hidden?: boolean;
}) {
  const { acts, at, detail, ref } = usePrScope();
  const [expanded, setExpanded] = useState(true);
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState("");
  const [loaded, setLoaded] = useState<{
    readonly comments: readonly PrThreadComment[];
    readonly next: string | null;
  } | null>(null);
  const post = useCall(prService.reply);
  const resolve = useCall(prService.resolve);
  const more = useCall(prService.threadComments);
  const sending = useRef(false);
  const comments = merged(thread.comments, loaded?.comments ?? []);
  const next = loaded === null ? thread.moreComments : loaded.next;
  const count = Math.max(thread.commentCount, comments.length);
  const canReply = detail.capabilities.review.reply && detail.viewer.permissions.comment;
  const canResolve = detail.capabilities.review.resolve && detail.viewer.permissions.resolve;
  const pending = post.busy || resolve.busy;
  // Hidden draws nothing but stays mounted, so an unsent reply survives.
  if (hidden) return null;
  const send = () => {
    const text = reply.trim();
    if (text.length === 0 || pending || sending.current) return;
    sending.current = true;
    void post.run({ ...at, conversationId: thread.id, body: text }).then((ran) => {
      sending.current = false;
      if (!ran.ok) return;
      setReply("");
      setReplying(false);
    });
  };
  const word = count === 1 ? "comment" : "comments";
  return (
    <article className="code-pr-conv-card" data-folded={!expanded || undefined}>
      <div className="code-pr-conv-head">
        <span className="code-pr-conv-state" data-resolved={thread.resolved || undefined}>
          <Glyph name={thread.resolved ? "circleCheck" : "circle"} />
        </span>
        <button
          type="button"
          className="code-pr-conv-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {thread.resolved ? "Resolved" : "Open"} · {count} {word}
        </button>
        {thread.outdated && <span className="code-pr-muted">outdated</span>}
        <span className="code-pr-conv-tools">
          {!thread.resolved && (
            <FixButton
              finding={{ kind: "thread", thread }}
              label="Fix"
              acts={acts}
              detail={detail}
            />
          )}
          {canResolve && (
            <Button
              size="xs"
              variant="ghost"
              busy={resolve.busy}
              disabled={pending}
              onClick={() =>
                void resolve.run({ ...at, conversationId: thread.id, resolved: !thread.resolved })
              }
            >
              {thread.resolved ? "Unresolve" : "Resolve"}
            </Button>
          )}
        </span>
      </div>
      {resolve.problem && (
        <p className="code-pr-said" role="status">
          The conversation could not be updated. {resolve.problem.message}
        </p>
      )}
      {expanded && (
        <>
          <div className="code-pr-conv-comments">
            {comments.map((comment) => {
              const said = asConversation(comment);
              return (
                <div key={comment.id} className="code-pr-conv-comment">
                  <div className="code-pr-conv-meta">
                    <Actor pr={ref} actor={comment.author} />
                    <When at={comment.at} url={comment.url} />
                    <span className="code-pr-conv-reactions">
                      <Reactions comment={said} />
                    </span>
                  </div>
                  <EditableBody comment={said} className="code-pr-conv-body" />
                </div>
              );
            })}
          </div>
          {next !== null && (
            <div className="code-pr-conv-more">
              <Button
                size="xs"
                variant="ghost"
                disabled={more.busy}
                onClick={() =>
                  void more.run({ ...at, conversationId: thread.id, cursor: next }).then((ran) => {
                    if (ran.ok)
                      setLoaded((before) => ({
                        comments: merged(before?.comments ?? [], ran.value.comments),
                        next: ran.value.next,
                      }));
                  })
                }
              >
                {more.busy ? "Loading…" : "Load more comments"}
              </Button>
              {more.problem && (
                <span className="code-pr-said" role="status">
                  More comments could not be loaded
                </span>
              )}
            </div>
          )}
          {canReply &&
            (replying ? (
              <div className="code-pr-conv-reply">
                <CompletingField
                  autoFocus
                  rows={2}
                  value={reply}
                  disabled={post.busy}
                  placeholder="Reply"
                  aria-label="Reply to this conversation"
                  onValue={setReply}
                  onKeyDown={submitKeys(send, () => setReplying(false))}
                />
                {post.problem && (
                  <p className="code-pr-said" role="status">
                    Reply could not be posted. {post.problem.message}
                  </p>
                )}
                <div className="code-pr-editor-actions">
                  <Button size="xs" variant="ghost" onClick={() => setReplying(false)}>
                    Cancel
                  </Button>
                  <Button
                    size="xs"
                    busy={post.busy}
                    disabled={reply.trim().length === 0 && !post.busy}
                    onClick={send}
                  >
                    Reply
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                size="xs"
                variant="ghost"
                className="code-pr-conv-reply-open"
                onClick={() => setReplying(true)}
              >
                Reply
              </Button>
            ))}
        </>
      )}
    </article>
  );
}

/** The threads on one line: the resolved ones behind their authors'
 * pictures at the line's end, open ones drawn. A thread seen open stays
 * drawn once resolved, so it doesn't vanish under the reader. */
export function LineThreads({ threads }: { threads: readonly PrReviewThread[] }) {
  const { ref } = usePrScope();
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set());
  const open = threads.filter((thread) => !thread.resolved);
  if (open.some((thread) => !shown.has(thread.id)))
    setShown(new Set([...shown, ...open.map((thread) => thread.id)]));
  const resolved = threads.filter((thread) => thread.resolved);
  const expanded = resolved.every((thread) => shown.has(thread.id));
  const authors = new Map<string, PrThreadComment["author"]>();
  for (const comment of resolved.flatMap((thread) => thread.comments))
    authors.set(comment.author?.name ?? "ghost", comment.author);
  if (authors.size === 0) authors.set("ghost", null);
  const label =
    resolved.length === 1 ? "Resolved conversation" : `${resolved.length} resolved conversations`;
  return (
    <div
      className="code-pr-line-threads"
      data-only-folded={(resolved.length > 0 && !expanded && open.length === 0) || undefined}
    >
      {resolved.length > 0 && (
        <Tooltip label={label}>
          <button
            type="button"
            className="code-pr-resolved-faces"
            aria-label={label}
            aria-expanded={expanded}
            onClick={() =>
              setShown(new Set((expanded ? open : threads).map((thread) => thread.id)))
            }
          >
            {[...authors].slice(0, 3).map(([name, author]) => (
              <Avatar key={name} pr={ref} actor={author} size={16} />
            ))}
          </button>
        </Tooltip>
      )}
      {threads.map((thread) => (
        <ThreadCard
          key={thread.id}
          thread={thread}
          hidden={thread.resolved && !shown.has(thread.id)}
        />
      ))}
    </div>
  );
}

/** A line comment waiting for the review, dashed. */
export function PendingCard({
  comment,
  discard,
  older,
}: {
  comment: PendingComment;
  discard: () => void;
  /** Where it was, for one written before the last push: it goes only once placed again. */
  older?: string;
}) {
  return (
    <div className="code-pr-pending-card" data-older={older === undefined ? undefined : true}>
      <div className="code-pr-pending-head">
        <Glyph name="message" />
        <span>
          {older === undefined
            ? "Pending. Sent when you submit the review"
            : `Written on ${older} before the last push. Not sent: place it again`}
        </span>
        <Tooltip label="Discard this comment">
          <Button
            size="xs"
            variant="ghost"
            aria-label="Discard this comment"
            icon={<Glyph name="trash" />}
            onClick={discard}
          />
        </Tooltip>
      </div>
      <p className="code-pr-pending-body">{comment.body}</p>
    </div>
  );
}

/** A new line comment being written: Add to review keeps it for the review. */
export function DraftBox({
  label,
  add,
  cancel,
  onText,
}: {
  /** Where it goes: `path:line`. */
  label: string;
  add: (body: string) => void;
  cancel: () => void;
  /** Hears the words as they are written. */
  onText?: (text: string) => void;
}) {
  const [text, setText] = useState("");
  const submit = () => {
    if (text.trim().length > 0) add(text.trim());
  };
  return (
    <div className="code-pr-draft-card">
      <span className="code-pr-draft-place code-truncate">{label}</span>
      <CompletingField
        autoFocus
        rows={3}
        value={text}
        placeholder="Leave a comment"
        aria-label={`Comment on ${label}`}
        onValue={(next) => {
          setText(next);
          onText?.(next);
        }}
        onKeyDown={submitKeys(submit, cancel)}
      />
      <div className="code-pr-editor-actions">
        <Button size="xs" variant="ghost" onClick={cancel}>
          Cancel
        </Button>
        <Button size="xs" variant="primary" disabled={text.trim().length === 0} onClick={submit}>
          Add to review
        </Button>
      </div>
    </div>
  );
}
