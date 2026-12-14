// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestMarkdownTextarea.tsx
//
// A textarea for a pull request's words that completes `@login` and `#123`
// where the host does (GitHub): the list opens under the word being typed,
// or above it where there is no room, arrows move, Enter or Tab picks,
// Escape closes it. These are the field's own keys, as a combobox's.
import { useRead } from "@matter/sdk/window";
import { TextAreaField } from "@matter/ui";
import {
  type ComponentProps,
  type Ref,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type { PrMention, PrReference } from "../../src/domain/prs/diff.ts";
import { prService } from "../../src/prs/service.ts";
import {
  detectTrigger,
  insertCompletion,
  narrowMentions,
  narrowReferences,
  SEARCH_REST_MS,
  SUGGESTIONS,
  type Trigger,
} from "./completion.ts";
import { Glyph } from "./glyphs.tsx";
import { Avatar } from "./parts.tsx";
import { usePrScope } from "./scope.ts";

/** About a full list: the side it opens on is picked from the room it needs. */
const LIST_HEIGHT = 320;

const EMPTY = {
  mention: {
    label: "Mention a user",
    pending: "Searching users...",
    failed: "Couldn't search users on the host",
    none: "No matching users",
  },
  reference: {
    label: "Reference an issue or pull request",
    pending: "Searching...",
    failed: "Couldn't search the host",
    none: "No matching issues or pull requests",
  },
} as const;

type Completion =
  | { readonly kind: "mention"; readonly token: string; readonly user: PrMention }
  | { readonly kind: "reference"; readonly token: string; readonly reference: PrReference };

/** `value`, once it has rested `ms`. */
const useRested = <T,>(value: T, ms: number): T => {
  const [rested, setRested] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setRested(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return rested;
};

/** The host's answers for the word being typed: older ones narrowed to it
 * while the search for it waits for typing to rest. */
function useCompletions(trigger: Trigger | null) {
  const { at } = usePrScope();
  const key = trigger === null ? null : `${trigger.sigil}${trigger.query.slice(0, 100)}`;
  const rested = useRested(key, SEARCH_REST_MS);
  // Until a key for this sigil rests, the host's unsearched list, narrowed here.
  const search =
    trigger !== null && rested?.startsWith(trigger.sigil) ? rested.slice(1) || null : null;
  const mentions = useRead(
    prService.mentions,
    trigger?.kind === "mention" ? { ...at, search } : undefined,
  );
  const references = useRead(
    prService.references,
    trigger?.kind === "reference" ? { ...at, search } : undefined,
  );
  const read = trigger?.kind === "reference" ? references : mentions;
  const held = read.kind === "ready" ? read.value : read.kind === "loading" ? read.last : undefined;
  const completions: Completion[] =
    trigger === null
      ? []
      : trigger.kind === "mention"
        ? narrowMentions((held ?? []) as readonly PrMention[], trigger.query, SUGGESTIONS).map(
            (user) => ({ kind: "mention", token: `@${user.login}`, user }),
          )
        : narrowReferences((held ?? []) as readonly PrReference[], trigger.query, SUGGESTIONS).map(
            (reference) => ({ kind: "reference", token: `#${reference.number}`, reference }),
          );
  return {
    completions,
    pending: read.kind === "loading" || read.kind === "idle" || rested !== key,
    failed: read.kind === "failed",
  };
}

function ReferenceGlyph({ reference }: { reference: PrReference }) {
  const label =
    reference.kind === "issue"
      ? reference.state === "open"
        ? "Open issue"
        : "Closed issue"
      : reference.state === "open"
        ? "Open pull request"
        : reference.state === "merged"
          ? "Merged pull request"
          : "Closed pull request";
  return (
    <span
      className="code-pr-completion-state"
      data-tone={reference.state}
      role="img"
      aria-label={label}
    >
      <Glyph
        name={
          reference.kind === "issue"
            ? reference.state === "open"
              ? "circleDot"
              : "circleCheck"
            : reference.state === "merged"
              ? "merged"
              : reference.state === "closed"
                ? "closed"
                : "pullRequest"
        }
      />
    </span>
  );
}

export function CompletingField({
  ref,
  value,
  onValue,
  onKeyDown,
  ...props
}: Omit<ComponentProps<"textarea">, "value" | "onChange"> & {
  ref?: Ref<HTMLTextAreaElement>;
  value: string;
  onValue: (value: string) => void;
}) {
  const { detail, ref: pr } = usePrScope();
  const support = {
    mentions: detail.capabilities.mentions,
    referenceSigils: detail.capabilities.referenceSigils,
  };
  const completes = support.mentions === true || (support.referenceSigils?.length ?? 0) > 0;
  const listId = useId();
  const element = useRef<HTMLTextAreaElement | null>(null);
  const [caret, setCaret] = useState<number | null>(null);
  const [side, setSide] = useState<"top" | "bottom">("bottom");
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [highlight, setHighlight] = useState({ query: "", index: 0 });
  const trigger =
    !completes || caret === null || props.readOnly || props.disabled
      ? null
      : detectTrigger(value, caret, support);
  const open = trigger !== null && trigger.rangeStart !== dismissedAt;
  const { completions, pending, failed } = useCompletions(open ? trigger : null);
  const activeIndex =
    trigger !== null && highlight.query === trigger.query
      ? Math.min(highlight.index, Math.max(0, completions.length - 1))
      : 0;
  const active = open ? completions[activeIndex] : undefined;
  const optionId = (token: string) => `${listId}-${token.replace(/\W/g, "_")}`;
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = pendingCaret.current;
    if (at === null || element.current === null) return;
    pendingCaret.current = null;
    element.current.setSelectionRange(at, at);
  }, [value]);

  // Only measure viewport room when the completion popover actually opens.
  useLayoutEffect(() => {
    if (!open || element.current === null) return;
    const rect = element.current.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    setSide(below < LIST_HEIGHT && rect.top > below ? "top" : "bottom");
  }, [open]);

  const syncCaret = (target: HTMLTextAreaElement) => {
    setCaret(target.selectionStart === target.selectionEnd ? target.selectionStart : null);
  };
  const pick = (completion: Completion) => {
    if (trigger === null) return;
    const next = insertCompletion(value, trigger, completion.token);
    pendingCaret.current = next.cursor;
    flushSync(() => onValue(next.text));
    setCaret(next.cursor);
  };
  const words = EMPTY[trigger?.kind ?? "mention"];
  return (
    <div className="code-pr-completing">
      <TextAreaField
        {...props}
        ref={(node: HTMLTextAreaElement | null) => {
          element.current = node;
          if (typeof ref === "function") ref(node);
          else if (ref) ref.current = node;
        }}
        value={value}
        role={completes ? "combobox" : undefined}
        aria-autocomplete={completes ? "list" : undefined}
        aria-expanded={completes ? open : undefined}
        aria-controls={open && completions.length > 0 ? listId : undefined}
        aria-activedescendant={active ? optionId(active.token) : undefined}
        onChange={(event) => {
          onValue(event.target.value);
          syncCaret(event.target);
          setDismissedAt(null);
        }}
        onSelect={(event) => syncCaret(event.currentTarget)}
        onFocus={(event) => syncCaret(event.currentTarget)}
        onBlur={() => setCaret(null)}
        onKeyDown={(event) => {
          // Some IMEs confirm a composition with an Enter that reports keyCode 229 but not isComposing.
          if (open && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
            const handled = (() => {
              if (event.key === "Escape") {
                setDismissedAt(trigger.rangeStart);
                return true;
              }
              if (completions.length === 0) return false;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                const step = event.key === "ArrowDown" ? 1 : -1;
                setHighlight({
                  query: trigger.query,
                  index: (activeIndex + step + completions.length) % completions.length,
                });
                return true;
              }
              const plain = !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;
              if ((event.key === "Enter" || event.key === "Tab") && plain && active) {
                pick(active);
                return true;
              }
              return false;
            })();
            if (handled) {
              event.preventDefault();
              event.stopPropagation();
              return;
            }
          }
          onKeyDown?.(event);
        }}
      />
      {open && (
        <div className="code-pr-completions" data-side={side}>
          {completions.length > 0 ? (
            <div id={listId} role="listbox" aria-label={words.label}>
              {completions.map((completion, index) => (
                // biome-ignore lint/a11y/useKeyWithClickEvents: the field keeps the keyboard: its arrows move here, Enter picks.
                <div
                  key={completion.token}
                  id={optionId(completion.token)}
                  role="option"
                  tabIndex={-1}
                  aria-selected={index === activeIndex}
                  className="code-pr-completion"
                  onMouseMove={() => {
                    if (index !== activeIndex) setHighlight({ query: trigger?.query ?? "", index });
                  }}
                  // Keeps focus, and the caret, in the field.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pick(completion)}
                >
                  {completion.kind === "mention" ? (
                    <>
                      <Avatar
                        pr={pr}
                        actor={{
                          id: completion.user.id ?? completion.user.login,
                          name: completion.user.login,
                        }}
                        size={18}
                      />
                      <span className="code-pr-completion-main">{completion.user.login}</span>
                      {completion.user.name !== null &&
                        completion.user.name !== completion.user.login && (
                          <span className="code-pr-completion-aside code-truncate">
                            {completion.user.name}
                          </span>
                        )}
                    </>
                  ) : (
                    <>
                      <ReferenceGlyph reference={completion.reference} />
                      <span className="code-pr-completion-main">
                        #{completion.reference.number}
                      </span>
                      <span className="code-pr-completion-aside code-truncate">
                        {completion.reference.title}
                      </span>
                    </>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="code-pr-completion-empty" role="status">
              {pending ? words.pending : failed ? words.failed : words.none}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
