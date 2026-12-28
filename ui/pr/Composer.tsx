// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/{PullRequestComposer,PullRequestCommentForm,PullRequestReviewForm}.tsx
//
// The round button at the tab's bottom right, with the count of line
// comments waiting, and what it opens: Comment, T3's comment form, and
// Review, its review form (a verdict, a summary, Submit review). Both stay
// written while it is closed. Approve and Request changes live only here, as
// in T3. Close with comment (confirmed in place) and Reopen with comment
// post the comment first, then act, as T3's.
import { useCall } from "@matter/sdk/window";
import {
  Button,
  MenuField,
  Segmented,
  Tooltip,
  usePopover,
  WindowDock,
  type WindowLead,
} from "@matter/ui";
import { useEffect, useRef, useState } from "react";
import type { PrVerdict } from "../../src/domain/prs/detail.ts";
import { prKey } from "../../src/domain/prs/model.ts";
import { prService } from "../../src/prs/service.ts";
import { CompletingField } from "./Completing.tsx";
import { useInlineConfirm } from "./confirm.ts";
import { Glyph } from "./glyphs.tsx";
import { can } from "./logic.ts";
import {
  canSubmitReview,
  reviewStore,
  usePendingComments,
  useStarted,
  useSummary,
} from "./review-store.ts";
import { usePrScope } from "./scope.ts";

const VERDICTS: readonly {
  readonly value: PrVerdict;
  readonly label: string;
  readonly sent: string;
}[] = [
  { value: "comment", label: "Comment", sent: "Review submitted" },
  { value: "approve", label: "Approve", sent: "Pull request approved" },
  { value: "request-changes", label: "Request changes", sent: "Changes requested" },
];

/** ⌘ or Ctrl with Enter sends. */
const sends = (event: React.KeyboardEvent<HTMLTextAreaElement>) =>
  !event.nativeEvent.isComposing &&
  event.nativeEvent.keyCode !== 229 &&
  event.key === "Enter" &&
  (event.metaKey || event.ctrlKey) &&
  !event.shiftKey &&
  !event.altKey;

/** An unsent general comment kept by the enclosing page across unmounts
 * without sharing across windows or re-rendering the page on each keystroke. */
export interface CommentDraft {
  readonly initial: string;
  readonly keep: (body: string) => void;
}

function CommentForm({
  active,
  done,
  body,
  onBody,
  onSend,
  onFailed,
  onSent,
}: {
  active: boolean;
  done: () => void;
  body: string;
  onBody: (body: string) => void;
  onSend: () => void;
  onFailed: () => void;
  onSent: (sent: string) => void;
}) {
  const { at, acts, detail, ref } = usePrScope();
  const [then, setThen] = useState<"close" | "reopen" | null>(null);
  const post = useCall(prService.comment);
  const confirm = useInlineConfirm(prKey(ref));
  const open = detail.state === "open" || detail.state === "draft";
  // T3's follow-up: Close where it is open, Reopen where it is closed, as the host and viewer allow.
  const followUp =
    open && can(detail, "close")
      ? ("close" as const)
      : detail.state === "closed" && can(detail, "reopen")
        ? ("reopen" as const)
        : null;
  const locked = post.busy || acts.pending !== null;
  const send = (action: "comment" | "close" | "reopen" = "comment") => {
    const text = body.trim();
    if (text.length === 0 || locked) return;
    setThen(action === "comment" ? null : action);
    onSend();
    void post.run({ ...at, body: text }).then((ran) => {
      setThen(null);
      if (!ran.ok) {
        if (ran.problem !== undefined) onFailed();
        return;
      }
      // Cleared only if nothing more was typed while it posted.
      onSent(text);
      done();
      if (action !== "comment") acts.act(action);
    });
  };
  return (
    <div className="code-pr-composer-form">
      <CompletingField
        autoFocus={active}
        rows={3}
        value={body}
        disabled={post.busy}
        placeholder="Leave a comment"
        aria-label="Comment on this pull request"
        onValue={onBody}
        onKeyDown={(event) => {
          if (!sends(event)) return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) send();
        }}
      />
      {post.problem && (
        <p className="code-pr-said" role="status">
          Could not post the comment. {post.problem.message}
        </p>
      )}
      <div className="code-pr-editor-actions">
        {followUp === "close" && (
          <Button
            size="xs"
            className="code-pr-danger-outline"
            icon={<Glyph name="closed" />}
            disabled={body.trim().length === 0 || locked}
            {...confirm.props("close", () => send("close"))}
          >
            <span className="code-pr-steady">
              <span aria-hidden="true" className="code-pr-steady-twin">
                Close with comment
              </span>
              <span className="code-pr-steady-now">
                {then === "close"
                  ? "Closing…"
                  : confirm.isArmed("close")
                    ? "Confirm close?"
                    : ref.repo.host === "bitbucket.org"
                      ? "Decline with comment"
                      : "Close with comment"}
              </span>
            </span>
          </Button>
        )}
        {followUp === "reopen" && (
          <Button
            size="xs"
            icon={<Glyph name="pullRequest" />}
            disabled={body.trim().length === 0 || locked}
            onClick={() => send("reopen")}
          >
            {then === "reopen" ? "Reopening…" : "Reopen with comment"}
          </Button>
        )}
        <Button
          size="xs"
          icon={<Glyph name="send" />}
          busy={post.busy && then === null}
          disabled={(body.trim().length === 0 && !post.busy) || acts.pending !== null}
          onClick={() => send()}
        >
          {post.busy && then === null ? "Posting…" : "Comment"}
        </Button>
      </div>
    </div>
  );
}

function ReviewForm({
  active,
  verdicts,
  pendingChange,
  done,
}: {
  active: boolean;
  verdicts: readonly PrVerdict[];
  pendingChange: (pending: boolean) => void;
  done: (said: string) => void;
}) {
  const { at, detail, ref } = usePrScope();
  const key = prKey(ref);
  const all = usePendingComments(key);
  // Written before a push: placed again from the Code tab, never sent here.
  const comments = all.filter((each) => each.head === detail.head);
  const older = all.length - comments.length;
  const body = useSummary(key);
  const started = useStarted(key);
  const [asked, setAsked] = useState<PrVerdict>("comment");
  const submit = useCall(prService.review);
  const offered = VERDICTS.filter((each) => verdicts.includes(each.value));
  const chosen = offered.find((each) => each.value === asked) ?? offered[0];
  // A review is bound to the head it was begun on: its words and verdict
  // were written about that head, so a push since asks the person first.
  const begunBefore = started !== undefined && started !== detail.head;
  const ready =
    chosen !== undefined &&
    older === 0 &&
    !begunBefore &&
    canSubmitReview(chosen.value, body, comments.length);
  const send = () => {
    if (chosen === undefined || submit.busy || !ready) return;
    const sent = reviewStore.comments(key).filter((each) => each.head === detail.head);
    const summary = body;
    pendingChange(true);
    void submit
      .run({
        ...at,
        head: detail.head,
        verdict: chosen.value,
        body: summary,
        comments: sent.map(({ id: _id, head: _head, ...comment }) => comment),
      })
      .then((ran) => {
        pendingChange(false);
        if (!ran.ok) return;
        // Only what went: comments added and words written meanwhile stay.
        reviewStore.landed(
          key,
          sent.map((each) => each.id),
          summary,
        );
        done(chosen.sent);
      });
  };
  const placeholder =
    chosen === undefined || canSubmitReview(chosen.value, "", comments.length)
      ? "Summarize your review (optional)"
      : "Summarize your review or add line comments";
  return (
    <div className="code-pr-composer-form">
      <CompletingField
        autoFocus={active}
        rows={3}
        value={body}
        placeholder={placeholder}
        aria-label="Review summary"
        onValue={(next) => {
          reviewStore.start(key, detail.head);
          reviewStore.setSummary(key, next);
        }}
        onKeyDown={(event) => {
          if (!sends(event)) return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) send();
        }}
      />
      {older > 0 && (
        <p className="code-pr-said" role="status">
          {older === 1
            ? "A line comment was written before the last push. Place it again or discard it in Code."
            : `${older} line comments were written before the last push. Place them again or discard them in Code.`}
        </p>
      )}
      {begunBefore && (
        <div className="code-pr-said" role="status">
          <span>This review was begun before the last push.</span>
          <Button size="xs" variant="link" onClick={() => reviewStore.restart(key, detail.head)}>
            Review the new changes
          </Button>
        </div>
      )}
      {submit.problem && (
        <div className="code-pr-said" role="status">
          <strong>The review could not be submitted</strong>
          <span>
            {submit.problem.code === "PR_HOST_REFUSED" || submit.problem.code === "HOST_REFUSED"
              ? "The host refused the review. Your draft is still here to try again."
              : submit.problem.message}
          </span>
        </div>
      )}
      <div className="code-pr-editor-actions">
        {offered.length > 1 && chosen !== undefined && (
          <MenuField
            size="xs"
            label="Review verdict"
            value={chosen.value}
            disabled={submit.busy}
            options={offered.map((each) => ({ value: each.value, label: each.label }))}
            onChange={(value) => {
              reviewStore.start(key, detail.head);
              setAsked(value);
            }}
          />
        )}
        <Button
          size="xs"
          variant="primary"
          busy={submit.busy}
          disabled={!ready && !submit.busy}
          onClick={send}
        >
          {submit.busy ? "Submitting…" : "Submit review"}
        </Button>
      </div>
    </div>
  );
}

export function Composer({
  reviewAsked = 0,
  commentDraft,
  dock,
}: {
  reviewAsked?: number;
  commentDraft?: CommentDraft;
  /** On a phone: it opens from Write a comment in the dock, beside the
   * pull request's one act, worded. */
  dock?: { readonly lead: WindowLead | undefined; readonly shown: boolean } | undefined;
}) {
  const { detail, ref } = usePrScope();
  const key = prKey(ref);
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState<"comment" | "review">("comment");
  const [reviewPending, setReviewPending] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const pending = usePendingComments(key);
  const summary = useSummary(key);
  const [comment, setComment] = useState(() => commentDraft?.initial ?? "");
  const commentRef = useRef(comment);
  commentRef.current = comment;
  const changeComment = (next: string) => {
    commentRef.current = next;
    setComment(next);
    commentDraft?.keep(next);
  };
  const onSendComment = () => commentDraft?.keep("");
  const onSendFailed = () => commentDraft?.keep(commentRef.current);
  const clearSentComment = (sent: string) => {
    setComment((now) => (now.trim() === sent ? "" : now));
  };
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  usePopover(
    [button, popover],
    open,
    () => setOpen(false),
    () => {
      setOpen(false);
      button.current?.focus();
    },
  );
  // The guide's Finish review, or Code's Review · N drafts: the review form opens.
  useEffect(() => {
    if (reviewAsked === 0) return;
    setAsked("review");
    setOpen(true);
  }, [reviewAsked]);
  // What a submit did, said beside the button for a moment.
  useEffect(() => {
    if (said === null) return;
    const timer = setTimeout(() => setSaid(null), 4_000);
    return () => clearTimeout(timer);
  }, [said]);
  const canComment = detail.capabilities.comment && detail.viewer.permissions.comment;
  const verdicts = detail.capabilities.review.verdicts.filter((verdict) =>
    detail.viewer.permissions.verdicts.includes(verdict),
  );
  if (!canComment && verdicts.length === 0)
    return dock?.lead === undefined || !dock.shown ? null : (
      <WindowDock label="Pull request" lead={dock.lead} />
    );
  const started = pending.length > 0 || summary.trim().length > 0;
  const mode = canComment ? (verdicts.length === 0 ? "comment" : asked) : "review";
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const label =
    pending.length > 0
      ? `Review pull request, ${pending.length} ${pending.length === 1 ? "comment" : "comments"} pending`
      : started || !canComment
        ? "Review pull request"
        : "Comment on pull request";
  return (
    <div className="code-pr-composer" data-dock={dock === undefined ? undefined : ""}>
      {said !== null && !open && (
        <span className="code-pr-composer-said code-inline-row" role="status">
          <Glyph name="check" />
          {said}
        </span>
      )}
      <div
        ref={popover}
        className="code-pr-composer-pop"
        role="dialog"
        aria-label="Pull request composer"
        hidden={!open}
      >
        <div className="code-pr-composer-head">
          {canComment && verdicts.length > 0 ? (
            <Segmented
              label="Composer mode"
              value={mode}
              options={[
                { value: "comment", label: "Comment" },
                {
                  value: "review",
                  label: pending.length > 0 ? `Review (${pending.length})` : "Review",
                },
              ]}
              onChange={(next) => setAsked(next === "review" ? "review" : "comment")}
            />
          ) : (
            <span>{mode === "review" ? "Review pull request" : "Comment on pull request"}</span>
          )}
          <span className="code-pr-composer-tools code-inline-row">
            {mode === "review" && pending.length > 0 && (
              <Tooltip label="Discard pending line comments">
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label="Discard pending line comments"
                  disabled={reviewPending}
                  icon={<Glyph name="trash" />}
                  onClick={() => reviewStore.clear(key)}
                />
              </Tooltip>
            )}
            <Tooltip label="Close composer">
              <Button
                size="xs"
                variant="ghost"
                aria-label="Close composer"
                icon={<Glyph name="close" />}
                onClick={close}
              />
            </Tooltip>
          </span>
        </div>
        {/* Both stay mounted, so what is written survives switching and closing. */}
        {verdicts.length > 0 && (
          <div hidden={mode !== "review"}>
            <ReviewForm
              active={open && mode === "review"}
              verdicts={verdicts}
              pendingChange={setReviewPending}
              done={(words) => {
                setSaid(words);
                close();
              }}
            />
          </div>
        )}
        {canComment && (
          <div hidden={mode !== "comment"}>
            <CommentForm
              active={open && mode === "comment"}
              done={close}
              body={comment}
              onBody={changeComment}
              onSend={onSendComment}
              onFailed={onSendFailed}
              onSent={clearSentComment}
            />
          </div>
        )}
      </div>
      {dock !== undefined ? (
        // Put away (a thread's panel), the dock goes; what was written stays.
        !dock.shown ? null : (
          <WindowDock
            label="Pull request"
            {...(dock.lead === undefined ? {} : { lead: dock.lead })}
          >
            <button
              ref={button}
              type="button"
              className="code-pr-dock-write"
              aria-expanded={open}
              aria-haspopup="dialog"
              data-drafted={started || comment.trim().length > 0 || undefined}
              onClick={() => {
                if (!open) setAsked(started ? "review" : "comment");
                setOpen(!open);
              }}
            >
              {pending.length > 0
                ? `Review · ${pending.length} pending`
                : started || !canComment
                  ? "Review"
                  : "Write a comment"}
            </button>
          </WindowDock>
        )
      ) : (
        <Tooltip label={label}>
          <button
            ref={button}
            type="button"
            className="code-pr-composer-button"
            aria-label={label}
            aria-expanded={open}
            aria-haspopup="dialog"
            data-drafted={started || comment.trim().length > 0 || undefined}
            onClick={() => {
              if (!open) setAsked(started ? "review" : "comment");
              setOpen(!open);
            }}
          >
            <Glyph name="message" />
            {pending.length > 0 && (
              <span className="code-pr-composer-count" aria-hidden="true">
                {pending.length}
              </span>
            )}
          </button>
        </Tooltip>
      )}
    </div>
  );
}
