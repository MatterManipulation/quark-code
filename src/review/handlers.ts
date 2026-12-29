// The review service, served. A comparison from the window names its
// repository by id; the worktree it is read in is resolved here from the
// thread's stored memberships, never taken from the wire.

import type { AgentKey } from "@matter/sdk";
import { Call, callLine, implement, Quark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { type Guard, whenAllowed } from "../allowed.ts";
import { describedPath } from "../described-path.ts";
import type { Checkpoints } from "../domain/checkpoints/checkpoints.ts";
import type { Restores } from "../domain/checkpoints/restore.ts";
import { Diffs } from "../domain/diffs/diffs.ts";
import { type Comparison, lineCut, linesCut } from "../domain/diffs/shapes.ts";
import type { Git } from "../domain/git/git.ts";
import { GitInputInvalid } from "../domain/thread.ts";
import { cursorOf, digestOf, fitting, startOf } from "../list/pages.ts";
import { Repositories } from "../repositories/repositories.ts";
import type { ThreadId } from "../stored/ids.ts";
import type { Paths } from "../stored/paths.ts";
import type { Store } from "../stored/store.ts";
import type { Acts } from "../threads/acts.ts";
import type { ThreadAgents } from "../threads/agents.ts";
import { boundedText } from "../threads/text.ts";
import { Threads } from "../threads/threads.ts";
import { attachThreads, threadForDescription, toolThread } from "../threads/tool-thread.ts";
import { lineAuthor, reviewThread } from "./caller.ts";
import { commentSent, replySent } from "./comments.ts";
import { editedFrom } from "./editing.ts";
import { lineThreadOf, lineThreadsShown, resolvedOnLine } from "./lines.ts";
import { marksAsked } from "./marking.ts";
import { Points } from "./points.ts";
import { reviewReads } from "./reading.ts";
import { requestId, requestLineThread } from "./request-ids.ts";
import { restoreAsked } from "./restoring.ts";
import {
  type CommentEntry,
  type HistoryEntry,
  NotForOwnAgent,
  reviewAgentService,
  reviewService,
} from "./service.ts";
import { markReviewed } from "./since.ts";
import { markViewed } from "./viewed.ts";

/** Bytes of a line conversation's quoted lines, and of one message, an
 * agent reads at most: a page (24 KB) holds a whole message with room. */
const QUOTED_BYTES = 8 * 1024;
const MESSAGE_BYTES = 16 * 1024;

export const reviewHandlers = Effect.gen(function* () {
  const threads = yield* Threads;
  const repositories = yield* Repositories;
  const points = yield* Points;
  const diffs = yield* Diffs;
  const { threadHistory, ...reads } = yield* reviewReads;
  const pageOf = <A>(rows: readonly A[], cursor: string | undefined) =>
    Effect.gen(function* () {
      const of = digestOf(rows.map((row) => JSON.stringify(row)));
      const start = yield* startOf(cursor, of, rows.length);
      const end = fitting(rows, start, 24 * 1024);
      return {
        entries: rows.slice(start, end),
        next: end < rows.length ? cursorOf(end, of) : null,
      };
    });
  // What a restore and the history read of Code's own, beside the call's Person.
  const own = yield* Effect.context<
    ThreadAgents | Restores | Paths | Points | Diffs | Checkpoints | Threads | Acts | Store | Git
  >();

  /** The thread's worktree a comparison is of: refused unless the thread
   * has that repository's worktree there now. */
  const worktreeOf = (threadId: ThreadId, comparison: Comparison) =>
    Effect.gen(function* () {
      const present = yield* points.present(yield* threads.find(threadId));
      const found = present.find((each) => each.worktree.repositoryId === comparison.repository);
      if (found === undefined) return yield* new GitInputInvalid();
      return found.worktree;
    });

  // The person's door runs each act as it is; an agent's reads its allowed
  // action as the last thing before the act (`allowed.ts`).
  const quark = yield* Quark;
  const asAgent = whenAllowed(quark, "change-threads", true);
  const asPerson = whenAllowed(quark, "change-threads", false);

  const restoreFiles = Effect.fn(function* (
    { threadId, target }: typeof reviewAgentService.restoreFiles.input.Type,
    guard: Guard,
  ) {
    return yield* restoreAsked(
      yield* reviewThread(threadId).pipe(Effect.provide(own)),
      target,
      guard,
    ).pipe(Effect.provide(own));
  });

  const resolveLine = Effect.fn(function* (
    { threadId, lineThread, resolved }: typeof reviewAgentService.resolveLine.input.Type,
    guard: Guard,
  ) {
    const thread = yield* reviewThread(threadId).pipe(Effect.provide(own));
    yield* resolvedOnLine(thread.id, lineThread, resolved, guard).pipe(Effect.provide(own));
  });

  const describeLine = (
    threadId: ThreadId | undefined,
    lineThread: (typeof reviewAgentService.replyOnLine.input.Type)["lineThread"],
    act: "reply" | "resolve" | "reopen",
    ownAgent: AgentKey | undefined,
  ) =>
    Effect.gen(function* () {
      const thread = yield* threadForDescription(threads, threadId, ownAgent);
      if (thread === undefined) return undefined;
      const line = yield* lineThreadOf(thread.id, lineThread).pipe(Effect.provide(own));
      const path = describedPath(line.path);
      const repository = yield* repositories.find(line.repositoryId);
      if (path === undefined) return undefined;
      const verb = act === "reply" ? "Reply on" : act === "resolve" ? "Resolve" : "Reopen";
      const range = line.from === line.to ? `${line.from}` : `${line.from}–${line.to}`;
      return callLine`${verb} ${repository.title} · ${path}:${range} in ${thread.title}`;
    }).pipe(
      Effect.catchTag("LINE_THREAD_NOT_FOUND", () => Effect.succeed(undefined)),
      Effect.catchTag("REPOSITORY_NOT_FOUND", () => Effect.succeed(undefined)),
    );

  return [
    implement(reviewService, {
      ...reads,
      readThreadHistory: Effect.fn(function* ({ threadId, cursor }) {
        const thread = yield* reviewThread(threadId).pipe(Effect.provide(own));
        const input = { threadId: thread.id };
        const [{ turns, history }, commits] = yield* Effect.all(
          [threadHistory(thread), reads.commits(input)],
          { concurrency: 2 },
        );
        const entries: (typeof HistoryEntry.Type)[] = [
          ...turns.map((turn) => ({ _tag: "turn" as const, turn })),
          ...history.map((point) => ({ _tag: "point" as const, ...point })),
          ...commits.flatMap<typeof HistoryEntry.Type>(({ membershipId, listed }) =>
            listed._tag === "failed"
              ? [{ _tag: "commits" as const, membershipId, listed }]
              : [
                  ...listed.commits.map((commit) => ({
                    _tag: "commit" as const,
                    membershipId,
                    commit,
                  })),
                  ...(listed.truncated
                    ? [
                        {
                          _tag: "commits" as const,
                          membershipId,
                          listed: { _tag: "listed" as const, commits: [], truncated: true },
                        },
                      ]
                    : []),
                ],
          ),
        ];
        return yield* pageOf(entries, cursor);
      }),
      readThreadComments: Effect.fn(function* ({ threadId, cursor }) {
        const thread = yield* reviewThread(threadId).pipe(Effect.provide(own));
        const lines = yield* lineThreadsShown(thread).pipe(Effect.provide(own));
        const entries: (typeof CommentEntry.Type)[] = lines.flatMap(
          ({ at: _at, threadId: _threadId, messages, ...line }) => {
            const quoted = boundedText(line.quoted, QUOTED_BYTES);
            return [
              {
                _tag: "line" as const,
                ...line,
                quoted: quoted.text,
                quotedTruncated: quoted.truncated,
              },
              ...messages.map((message) => {
                const { text, truncated } = boundedText(message.text, MESSAGE_BYTES);
                return {
                  _tag: "message" as const,
                  lineThread: line.id,
                  message: { ...message, text },
                  truncated,
                };
              }),
            ];
          },
        );
        entries.push(
          ...(yield* reads.viewed({ threadId: thread.id })).map((mark) => ({
            _tag: "viewed" as const,
            ...mark,
          })),
        );
        return yield* pageOf(entries, cursor);
      }),

      checked: points.checked,
      markReviewed: Effect.fn(function* ({ threadId, point }) {
        yield* markReviewed(yield* threads.find(threadId), point).pipe(Effect.provide(own));
      }),
      markViewed: Effect.fn(function* ({ threadId, viewed, ...mark }) {
        yield* markViewed(yield* threads.find(threadId), [mark], viewed).pipe(Effect.provide(own));
      }),
      comment: Effect.fn(function* ({ threadId, comparison, ...comment }) {
        const thread = yield* threads.find(threadId);
        const worktree = yield* worktreeOf(threadId, comparison);
        yield* commentSent(thread, worktree, comparison, comment).pipe(Effect.provide(own));
      }),
      lineThreads: Effect.fn(function* ({ threadId }) {
        const shown = yield* lineThreadsShown(yield* threads.find(threadId)).pipe(
          Effect.provide(own),
        );
        // Its quote cut as the diff's lines are: a changed file's line is found by its text.
        return shown.map(({ at: _at, threadId: _thread, ...line }) => ({
          ...line,
          quoted: line.quoted.split("\n").map(lineCut).join("\n"),
        }));
      }),
      replyLine: Effect.fn(function* ({ threadId, lineThread, id, text }) {
        yield* replySent(yield* threads.find(threadId), lineThread, { id, text }).pipe(
          Effect.provide(own),
        );
      }),
      resolveLine: (input) => resolveLine(input, asPerson),
      editFrom: Effect.fn(function* ({ threadId, point, files }) {
        yield* editedFrom(yield* threads.find(threadId), point, files, asPerson).pipe(
          Effect.provide(own),
        );
      }),
      restore: (input) => restoreFiles(input, asPerson),
      files: Effect.fn(function* ({ threadId, comparison, whitespace, after }) {
        return yield* diffs.files(
          yield* worktreeOf(threadId, comparison),
          comparison,
          whitespace,
          after,
        );
      }),
      file: Effect.fn(function* ({ threadId, comparison, file, whitespace }) {
        return linesCut(
          yield* diffs.file(yield* worktreeOf(threadId, comparison), comparison, file, whitespace),
        );
      }),
      lines: Effect.fn(function* ({ threadId, comparison, path, from, to }) {
        const lines = yield* diffs.lines(
          yield* worktreeOf(threadId, comparison),
          comparison,
          { side: "new", path },
          from,
          to,
        );
        return lines.map(lineCut);
      }),
    }),
    implement(
      reviewAgentService,
      {
        commentOnLines: Effect.fn(function* ({ threadId, comparison, ...comment }) {
          const thread = yield* reviewThread(threadId).pipe(Effect.provide(own));
          // Named by the request, so a retry after a store failure is the same comment.
          const request = [
            thread.id,
            comparison,
            comment.pair,
            comment.path,
            comment.range,
            comment.text,
          ];
          const lineThread = requestLineThread(request);
          const worktree = yield* worktreeOf(thread.id, comparison);
          yield* commentSent(
            thread,
            worktree,
            comparison,
            { ...comment, lineThread, id: requestId(request) },
            yield* lineAuthor(thread),
          ).pipe(Effect.provide(own));
          return { lineThread };
        }),
        markReviewed: Effect.fn(function* ({ threadId, mark }) {
          const thread = yield* reviewThread(threadId).pipe(Effect.provide(own));
          yield* marksAsked(thread, mark, asAgent).pipe(Effect.provide(own));
        }),
        restoreFiles: (input) => restoreFiles(input, asAgent),
        resolveLine: (input) => resolveLine(input, asAgent),
        // It rewinds the conversation it would be speaking in: never the own agent's.
        continueAfterTurn: Effect.fn(function* ({ threadId, point, files }) {
          const thread = yield* reviewThread(threadId).pipe(Effect.provide(own));
          if ((yield* Call).ownAgent === thread.agentKey) return yield* new NotForOwnAgent();
          yield* editedFrom(thread, point, files, asAgent).pipe(Effect.provide(own));
        }),
        replyOnLine: Effect.fn(function* ({ threadId, lineThread, text }) {
          const thread = yield* toolThread(threadId).pipe(Effect.provide(own));
          const author = yield* lineAuthor(thread);
          const asMessage = whenAllowed(quark, "message-threads", author.author !== "agent");
          yield* asMessage(Effect.void);
          yield* attachThreads(threads, [thread.id]);
          const line = yield* lineThreadOf(thread.id, lineThread).pipe(Effect.provide(own));
          // The own agent's engine call survives retries. Other replies include
          // where the conversation stood, so later identical words are new.
          const call = yield* Call;
          const id =
            author.author === "agent"
              ? (call.toolCall ?? call.id)
              : requestId([thread.id, lineThread, text, line.messages.length]);
          yield* replySent(thread, lineThread, { id, text }, author, asMessage).pipe(
            Effect.provide(own),
          );
          return {
            at: `${line.path}:${line.from === line.to ? line.from : `${line.from}-${line.to}`}`,
            sent: author.author === "caller",
          };
        }),
      },
      {
        describe: {
          commentOnLines: ({ threadId, comparison, path: given, range }, { ownAgent }) =>
            Effect.gen(function* () {
              const thread = yield* threadForDescription(threads, threadId, ownAgent);
              const path = describedPath(given);
              if (thread === undefined || path === undefined) return undefined;
              const membership = thread.repositories.find(
                (each) => each.repositoryId === comparison.repository,
              );
              if (membership === undefined) return undefined;
              const repository = yield* repositories.find(membership.repositoryId);
              const at = range.to === range.from ? `${range.from}` : `${range.from}–${range.to}`;
              return callLine`Comment on ${repository.title} · ${path}:${at} in ${thread.title}`;
            }).pipe(Effect.catchTag("REPOSITORY_NOT_FOUND", () => Effect.succeed(undefined))),
          resolveLine: ({ threadId, lineThread, resolved }, { ownAgent }) =>
            describeLine(threadId, lineThread, resolved ? "resolve" : "reopen", ownAgent),
          replyOnLine: ({ threadId, lineThread }, { ownAgent }) =>
            describeLine(threadId, lineThread, "reply", ownAgent),
        },
      },
    ),
  ];
});
