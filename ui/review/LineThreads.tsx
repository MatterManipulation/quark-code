// Conversations on lines of a diff, as the review panel draws them: read once
// for a view and again at each move of the thread, each drawn under its lines
// with its messages as plain text, a reply box, and Resolve. A resolved one
// and an outdated one fold; each opens again.
import { useCall, useRead } from "@matter/sdk/window";
import { Button, Icon, ProblemNotice, TextAreaField } from "@matter/ui";
import { createContext, type ReactNode, useContext, useId, useMemo, useState } from "react";
import { type LineThreadShown, reviewService } from "../../src/review/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import type { LineMessage } from "../../src/stored/review.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { callerWords } from "../../src/threads/caller.ts";
import { linesWords } from "./CommentBox.tsx";
import { useReadAgainAt, useReviewValue, useThreadMoves } from "./reading.ts";

interface LineThreads {
  readonly threadId: ThreadId;
  readonly all: readonly LineThreadShown[];
}

const LineThreadsContext = createContext<LineThreads | undefined>(undefined);

/** The thread's conversations on lines, for the view drawn inside. */
export function LineThreadsRead({
  thread,
  active = true,
  children,
}: {
  thread: Thread;
  active?: boolean;
  children: ReactNode;
}) {
  const read = useRead(reviewService.lineThreads, active ? { threadId: thread.id } : undefined);
  // A reply, a resolve and a turn each move the thread: read again then.
  useReadAgainAt(useThreadMoves(thread), read, active);
  const held = useReviewValue(reviewService.lineThreads, { threadId: thread.id }, read);
  const value = useMemo(() => ({ threadId: thread.id, all: held ?? [] }), [thread.id, held]);
  return (
    <LineThreadsContext.Provider value={value}>
      {read.kind === "failed" && (
        <div className="code-review-state">
          <ProblemNotice problem={read.problem} />
          <Button size="sm" onClick={read.again}>
            Try again
          </Button>
        </div>
      )}
      {children}
    </LineThreadsContext.Provider>
  );
}

/** The conversations on lines of the view drawn, none outside one. */
export const useLineThreads = () => useContext(LineThreadsContext);

/** Who wrote a message, as the panel names them: another agent by what
 * Matter stamped, its own name only quoted. */
const authorOf = (message: LineMessage) => {
  if (message.author !== "caller") return message.author === "person" ? "You" : "Agent";
  const words = callerWords(message.caller);
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
};

/** What a folded conversation says on its one line. */
const foldWords = (line: LineThreadShown) => {
  const count = line.messages.length === 1 ? "1 message" : `${line.messages.length} messages`;
  return line.outdated
    ? `Outdated · ${linesWords(line)} · ${count}`
    : `Resolved · ${linesWords(line)} · ${count}`;
};

/** One conversation on lines; `place` names its file where it is drawn away from it. */
export function LineThreadView({
  threadId,
  line,
  place,
}: {
  threadId: ThreadId;
  line: LineThreadShown;
  place?: string;
}) {
  const body = <ThreadBody threadId={threadId} line={line} place={place} />;
  if (!line.resolved && !line.outdated) return <aside className="code-line-thread">{body}</aside>;
  return (
    <details className="code-line-thread" data-folded="">
      <summary>
        <Icon name="chevronRight" className="code-icon-small" />
        {place ? `${place} · ` : ""}
        {foldWords(line)}
      </summary>
      {body}
    </details>
  );
}

function ThreadBody({
  threadId,
  line,
  place,
}: {
  threadId: ThreadId;
  line: LineThreadShown;
  place: string | undefined;
}) {
  const resolve = useCall(reviewService.resolveLine);
  const where = `${place === undefined ? "" : `${place}, `}${linesWords(line)}`;
  return (
    <>
      <header className="code-line-thread-head">
        {!line.outdated && !line.resolved && (
          <span className="code-line-thread-place">On {where}</span>
        )}
        <Button
          size="xs"
          variant="ghost"
          busy={resolve.busy}
          onClick={() =>
            void resolve.run({ threadId, lineThread: line.id, resolved: !line.resolved })
          }
        >
          {line.resolved ? "Open again" : "Resolve"}
        </Button>
      </header>
      {line.outdated && (
        <figure className="code-line-thread-quoted">
          <figcaption>The lines as they were</figcaption>
          <pre>{line.quoted}</pre>
        </figure>
      )}
      <ol className="code-line-messages">
        {line.messages.map((message, index) => (
          // A message is never taken back or moved: its place is its identity.
          // biome-ignore lint/suspicious/noArrayIndexKey: messages are append-only
          <li key={index} className="code-line-message" data-author={message.author}>
            <span className="code-line-author">{authorOf(message)}</span>
            <div className="code-line-text" dir="auto">
              {message.author === "person" ? message.text : <InlineCode text={message.text} />}
            </div>
          </li>
        ))}
      </ol>
      <ProblemNotice problem={resolve.problem} />
      {!line.resolved && <ReplyBox threadId={threadId} line={line} />}
    </>
  );
}

/** The person writes again on the lines: their message to the agent, with
 * the conversation's id. Escape lets the draft go. */
function ReplyBox({ threadId, line }: { threadId: ThreadId; line: LineThreadShown }) {
  // The message's id, the same if Send is tried again; a new one once it is sent.
  const [id, setId] = useState(() => crypto.randomUUID());
  const [text, setText] = useState("");
  const reply = useCall(reviewService.replyLine);
  const field = useId();
  return (
    <form
      className="code-line-reply"
      onSubmit={(event) => {
        event.preventDefault();
        const sent = text;
        void reply.run({ threadId, lineThread: line.id, id, text: sent.trim() }).then((ran) => {
          if (!ran.ok) return;
          // What was sent goes; what the person wrote since stays, the next reply.
          setText((now) => (now === sent ? "" : now));
          setId(crypto.randomUUID());
        });
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || text === "") return;
        event.stopPropagation();
        setText("");
      }}
    >
      <label htmlFor={field} className="code-line-reply-label">
        Reply to the agent
      </label>
      <TextAreaField
        id={field}
        rows={2}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <ProblemNotice problem={reply.problem} />
      {text.trim() !== "" && (
        <div className="code-actions">
          <Button type="submit" size="sm" variant="primary" busy={reply.busy}>
            Send
          </Button>
        </div>
      )}
    </form>
  );
}

/** A reply stays text, with its inline code drawn as the chat draws it. */
function InlineCode({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let from = 0;
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    parts.push(text.slice(from, match.index), <code key={match.index}>{match[1]}</code>);
    from = match.index + match[0].length;
  }
  return (
    <>
      {parts}
      {text.slice(from)}
    </>
  );
}
