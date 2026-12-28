// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/{PullRequestMarkdownEditor,PullRequestCommentBody,PullRequestReactions}.tsx
//
// Writing on a pull request: the Markdown editor with Write and Preview, a
// comment's body that folds past 240 px, and the reaction bar.
import { Button, Segmented, TextAreaField, Tooltip } from "@matter/ui";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { PrReaction, PrReactionContent } from "../../src/domain/prs/detail.ts";
import { useFloat } from "../floating.ts";
import { Glyph } from "./glyphs.tsx";
import {
  REACTION_EMOJI,
  REACTION_ORDER,
  reactionName,
  reactionsSignature,
  reactionTooltip,
  withPending,
} from "./logic.ts";
import { Markdown } from "./Markdown.tsx";
import { useOpen } from "./parts.tsx";

/** ⌘ or Ctrl with Enter sends; Escape cancels, where there is something to cancel. */
export const submitKeys =
  (send: () => void, cancel?: () => void) => (event: React.KeyboardEvent) => {
    // Some input methods confirm a word with an Enter that says only keyCode 229.
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (
      event.key === "Enter" &&
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      !event.altKey
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) send();
    } else if (event.key === "Escape" && cancel !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  };

/** Write and Preview, Cancel and Save: ⌘ or Ctrl with Enter saves, Escape cancels. */
export function MarkdownEditor({
  value,
  label,
  placeholder,
  saving,
  allowEmpty = false,
  breaks,
  onSave,
  onCancel,
}: {
  value: string;
  label: string;
  placeholder?: string;
  saving: boolean;
  allowEmpty?: boolean;
  breaks: boolean;
  onSave: (next: string) => void;
  onCancel: () => void;
}) {
  const open = useOpen();
  const [draft, setDraft] = useState(value);
  const [mode, setMode] = useState<"write" | "preview">("write");
  const empty = draft.trim().length === 0;
  const disabled = saving || (empty && !allowEmpty);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: its keys are the field's, heard as they bubble.
    <div
      className="code-pr-editor"
      onKeyDown={submitKeys(
        () => {
          if (!disabled) onSave(draft);
        },
        saving ? undefined : onCancel,
      )}
    >
      <Segmented
        label="Markdown editor mode"
        value={mode}
        disabled={saving}
        options={[
          { value: "write", label: "Write" },
          { value: "preview", label: "Preview" },
        ]}
        onChange={(next) => setMode(next === "preview" ? "preview" : "write")}
      />
      {mode === "preview" ? (
        <div className="code-pr-preview">
          {empty ? (
            <p className="code-pr-muted">Nothing to preview.</p>
          ) : (
            <Markdown text={draft} open={open} breaks={breaks} />
          )}
        </div>
      ) : (
        <TextAreaField
          autoFocus
          rows={6}
          value={draft}
          disabled={saving}
          placeholder={placeholder}
          aria-label={label}
          onChange={(event) => setDraft(event.target.value)}
        />
      )}
      <div className="code-pr-editor-actions">
        <Button size="xs" variant="ghost" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          size="xs"
          busy={saving}
          disabled={disabled && !saving}
          onClick={() => !disabled && onSave(draft)}
        >
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </div>
  );
}

/** A comment's words, folded at 240 px with "Show full comment". */
export function CommentBody({ text, breaks }: { text: string; breaks: boolean }) {
  const open = useOpen();
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const inner = useRef<HTMLDivElement>(null);
  const clip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = inner.current;
    if (node === null) return;
    const measure = () => setOverflowing(node.getBoundingClientRect().height > 240);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="code-pr-body">
      <div
        ref={clip}
        id={id}
        className="code-pr-clip"
        data-clipped={(overflowing && !expanded) || undefined}
        onFocusCapture={() => setExpanded(true)}
      >
        <div ref={inner}>
          <Markdown text={text} open={open} breaks={breaks} />
        </div>
      </div>
      {overflowing && (
        <Button
          size="xs"
          variant="ghost"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => {
            if (expanded) clip.current?.scrollIntoView({ block: "nearest" });
            setExpanded(!expanded);
          }}
        >
          {expanded ? "Show less" : "Show full comment"}
        </Button>
      )}
    </div>
  );
}

const NO_PENDING: ReadonlyMap<PrReactionContent, boolean> = new Map();

/** The reactions on a comment, each a pill that gives or takes back the
 * viewer's own, and Add a reaction where the viewer may react. A press shows
 * at once and stays until the host's answer changes; one the host refused
 * goes back, saying so. */
export function ReactionBar({
  reactions,
  canReact,
  react,
}: {
  reactions: readonly PrReaction[];
  canReact: boolean;
  react: (content: PrReactionContent, on: boolean) => Promise<boolean>;
}) {
  const [pending, setPending] = useState<{
    readonly signature: string;
    readonly values: ReadonlyMap<PrReactionContent, boolean>;
  }>({ signature: "", values: NO_PENDING });
  const [picker, setPicker] = useState(false);
  const [failed, setFailed] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const add = useRef<HTMLSpanElement>(null);
  const pickerBox = useRef<HTMLDivElement>(null);
  useFloat(pickerBox, add, picker, { side: "above", align: "end" });
  const signature = reactionsSignature(reactions);
  const values = pending.signature === signature ? pending.values : NO_PENDING;
  const shown = withPending(reactions, values);
  const toggle = async (content: PrReactionContent, on: boolean) => {
    setFailed(false);
    setPending({ signature, values: new Map([...values, [content, on]]) });
    if (await react(content, on)) return;
    setPending((current) => {
      const next = new Map(current.values);
      next.delete(content);
      return { signature: current.signature, values: next };
    });
    setFailed(true);
  };
  if (shown.length === 0 && !canReact) return null;
  return (
    <div className="code-pr-reactions" ref={wrap}>
      {shown.map((reaction) => (
        <Tooltip key={reaction.content} label={reactionTooltip(reaction)}>
          <button
            type="button"
            className="code-pr-reaction"
            aria-pressed={reaction.viewerHasReacted}
            aria-label={`${reactionName(reaction.content)}, ${reaction.count}`}
            disabled={!canReact}
            onClick={() => void toggle(reaction.content, !reaction.viewerHasReacted)}
          >
            <span aria-hidden="true">{REACTION_EMOJI[reaction.content]}</span>
            <span>{reaction.count}</span>
          </button>
        </Tooltip>
      ))}
      {canReact && (
        <span ref={add} className="code-pr-reaction-add">
          <Tooltip label="Add a reaction">
            <button
              type="button"
              className="code-pr-reaction"
              aria-label="Add a reaction"
              aria-expanded={picker}
              onClick={() => setPicker(!picker)}
              onBlur={(event) => {
                if (!wrap.current?.contains(event.relatedTarget)) setPicker(false);
              }}
            >
              <Glyph name="smilePlus" />
            </button>
          </Tooltip>
          {picker && (
            <div
              ref={pickerBox}
              popover="manual"
              className="code-pr-reaction-picker code-float"
              role="toolbar"
              aria-label="Reactions"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setPicker(false);
                }
              }}
            >
              {REACTION_ORDER.map((content) => {
                const reacted =
                  shown.find((each) => each.content === content)?.viewerHasReacted ?? false;
                return (
                  <button
                    key={content}
                    type="button"
                    aria-pressed={reacted}
                    aria-label={reactionName(content)}
                    onBlur={(event) => {
                      if (!wrap.current?.contains(event.relatedTarget)) setPicker(false);
                    }}
                    onClick={() => {
                      setPicker(false);
                      void toggle(content, !reacted);
                    }}
                  >
                    <span aria-hidden="true">{REACTION_EMOJI[content]}</span>
                  </button>
                );
              })}
            </div>
          )}
        </span>
      )}
      {failed && (
        <span className="code-pr-said" role="status">
          The reaction could not be saved
        </span>
      )}
    </div>
  );
}
