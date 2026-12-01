// The box a comment on lines of a diff is written in, under the lines it is
// on. Send hands it to the thread's agent as the person's message; its id is
// the box's, so a send tried again is the same message.
import { useCall } from "@matter/sdk/window";
import { Button, ProblemNotice, TextAreaField } from "@matter/ui";
import { useId, useState } from "react";
import type { Comparison } from "../../src/domain/diffs/shapes.ts";
import { type LineRange, reviewService } from "../../src/review/service.ts";
import { newLineThreadId, type ThreadId } from "../../src/stored/ids.ts";

/** The lines as the box names them. */
export const linesWords = ({ side, from, to }: LineRange) =>
  `${side === "old" ? "removed " : ""}${from === to ? `line ${from}` : `lines ${from}–${to}`}`;

export function CommentBox({
  threadId,
  comparison,
  path,
  pair,
  range,
  close,
}: {
  threadId: ThreadId;
  comparison: Comparison;
  /** The file's path on the range's side. */
  path: string;
  /** The file's pair of sides as shown. */
  pair: string;
  range: LineRange;
  close(): void;
}) {
  const [id] = useState(() => crypto.randomUUID());
  // The conversation this comment starts on its lines, the same if Send is tried again.
  const [lineThread] = useState(newLineThreadId);
  const [text, setText] = useState("");
  const send = useCall(reviewService.comment);
  const field = useId();
  return (
    <form
      className="code-comment-form"
      onSubmit={(event) => {
        event.preventDefault();
        void send
          .run({ threadId, comparison, lineThread, pair, id, path, range, text: text.trim() })
          .then((ran) => {
            if (ran.ok) close();
          });
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        close();
      }}
    >
      <label htmlFor={field}>To the agent, on {linesWords(range)}</label>
      <TextAreaField
        id={field}
        rows={3}
        value={text}
        autoFocus
        // On its way, the comment is what was sent: the box closes on its answer.
        readOnly={send.busy}
        onChange={(event) => setText(event.target.value)}
      />
      <ProblemNotice problem={send.problem} />
      <div className="code-actions">
        <Button type="submit" size="sm" variant="primary" busy={send.busy} disabled={!text.trim()}>
          Send
        </Button>
        <Button size="sm" variant="ghost" onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
