// A comment on lines of a diff, as the thread's agent reads it: the person's
// words as their message, and beside them, as context, the file, the lines it
// is on (read here from the side the comment is on, never taken from the
// window) and the line thread it starts, which the agent answers on. The
// message goes first; the line keeps it once the agent has it.
import { join } from "node:path";
import type { PersonMessage } from "@matter/sdk";
import { Quark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { asIs, type Guard, whenAllowed } from "../allowed.ts";
import { Diffs } from "../domain/diffs/diffs.ts";
import type { Comparison } from "../domain/diffs/shapes.ts";
import { GitInputInvalid, type Worktree } from "../domain/thread.ts";
import type { LineThreadId, RepositoryId, ThreadId } from "../stored/ids.ts";
import type { Thread } from "../stored/threads.ts";
import { ThreadAgents, type ToAgent } from "../threads/agents.ts";
import {
  keptOnLine,
  type LineAuthor,
  lineThreadElsewhere,
  lineThreadOf,
  roomForComment,
  roomOnLine,
  startedOnLine,
} from "./lines.ts";
import type { LineRange } from "./service.ts";

/** Characters of quoted lines a comment carries at most: past it they are cut. */
const QUOTED_CHARS = 32_000;

/** A comment as the person wrote it: its message's id, its words, the
 * file's path on the side it is on, and its lines there. */
export interface Comment {
  readonly id: string;
  readonly text: string;
  readonly path: string;
  readonly range: LineRange;
}

/** How the agent answers on the lines: told beside every message on them. */
const answerOn = (lineThread: LineThreadId) =>
  `${lineThread}: answer on these lines with matter_code_reply_on_line.`;

/** Where the lines are, as the agent reads it. */
export const placeOf = (path: string, { side, from, to }: LineRange) =>
  `${path}, ${from === to ? `line ${from}` : `lines ${from}–${to}`}${side === "old" ? ", as it was before" : ""}`;

/** One item keeps the location, quote and answer instruction together. */
const contextOn = (path: string, range: LineRange, quoted: string, lineThread: LineThreadId) => ({
  kind: "text" as const,
  title: `${path}:${range.from}${range.to === range.from ? "" : `–${range.to}`}`,
  text: `${placeOf(path, range)}\n${quoted.length > QUOTED_CHARS ? `${quoted.slice(0, QUOTED_CHARS)}…` : quoted}\n\n${answerOn(lineThread)}`,
});

/** The person's words, with the lines quoted from the side they commented on. */
export function commentMessage(
  comment: Comment,
  folder: string,
  quoted: string,
  lineThread: LineThreadId,
): PersonMessage {
  const context = contextOn(comment.path, comment.range, quoted, lineThread);
  return {
    id: comment.id,
    text: comment.text,
    context: [{ ...context, text: `File: ${join(folder, comment.path)}\n${context.text}` }],
  };
}

/** Runs `work` in the thread's lane, after any act that holds it (a restore,
 * Edit from here), with the agent the thread names then: a line's room is
 * checked there, with the send and the keep, so of two sent together for the
 * last room the second is refused before it is sent. */
const inLane = <E, R>(thread: ThreadId, work: (agent: ToAgent) => Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    const services = yield* Effect.context<R>();
    yield* (yield* ThreadAgents).send(thread, (_now, agent) =>
      work(agent).pipe(Effect.provide(services)),
    );
  });

/** Hands a message to the thread's agent as its author wrote it, by its id
 * once: the person's as theirs; another agent's words as they are, with its
 * call's agent as `from`, so Matter names the writer to both readers and
 * Code's part is the lines and where to answer, in the context. The thread's
 * own agent's own words aren't sent back to it. */
const handed = (agent: ToAgent, author: LineAuthor, message: PersonMessage) =>
  Effect.gen(function* () {
    if (author.author !== "caller")
      return author.author === "person" ? yield* agent.send(message) : undefined;
    const quark = yield* Quark;
    // Opening the agent may wait: the grant is read inside, last before the tell.
    yield* agent.open((open) =>
      whenAllowed(
        quark,
        "message-threads",
        true,
      )(
        open.tell({
          id: message.id,
          text: message.text,
          ...(author.from === undefined ? {} : { from: author.from }),
          ...(message.context === undefined ? {} : { context: [...message.context] }),
        }),
      ),
    );
  });

/** Reads the lines the comment is on and sends it to the thread's agent:
 * refused when the side has no such lines. */
export const commentSent = Effect.fn("commentSent")(function* (
  thread: Thread,
  worktree: Worktree,
  comparison: Comparison,
  comment: Comment & { readonly lineThread: LineThreadId; readonly pair: string },
  author: LineAuthor = { author: "person" },
) {
  const { side, from, to } = comment.range;
  const lines = yield* (yield* Diffs).lines(
    worktree,
    comparison,
    { side, path: comment.path },
    from,
    to,
  );
  if (lines.length < to - from + 1) return yield* new GitInputInvalid();
  // An id another thread's conversation has already is refused before anything is sent.
  const taken = yield* lineThreadOf(thread.id, comment.lineThread).pipe(
    Effect.as(true),
    Effect.catchTag("LINE_THREAD_NOT_FOUND", () => Effect.succeed(false)),
  );
  if (!taken && (yield* lineThreadElsewhere(comment.lineThread)))
    return yield* new GitInputInvalid();
  const quoted = lines.join("\n");
  const message = commentMessage(comment, worktree.path, quoted, comment.lineThread);
  yield* inLane(thread.id, (agent) =>
    Effect.gen(function* () {
      yield* roomForComment(thread.id, comment.lineThread, comment.id);
      yield* handed(agent, author, message);
      yield* startedOnLine(
        thread.id,
        {
          id: comment.lineThread,
          repositoryId: worktree.repositoryId as RepositoryId,
          path: comment.path,
          pair: comment.pair,
          side,
          from,
          to,
          quoted,
        },
        { ...author, id: comment.id, text: comment.text },
      );
    }),
  );
});

/** A message written again on a line: sent with the lines it is on as kept,
 * then kept on the line. */
export const replySent = Effect.fn("replySent")(function* (
  thread: Thread,
  lineThread: LineThreadId,
  reply: { readonly id: string; readonly text: string },
  author: LineAuthor = { author: "person" },
  guard: Guard = asIs,
) {
  const line = yield* lineThreadOf(thread.id, lineThread);
  const range = { side: line.side, from: line.from, to: line.to };
  const message: PersonMessage = {
    id: reply.id,
    text: reply.text,
    context: [contextOn(line.path, range, line.quoted, lineThread)],
  };
  yield* inLane(thread.id, (agent) =>
    Effect.gen(function* () {
      yield* roomOnLine(lineThread, reply.id);
      yield* guard(handed(agent, author, message));
      yield* keptOnLine(thread.id, lineThread, { ...author, ...reply });
    }),
  );
});
