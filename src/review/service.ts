// What Code's backend offers of a thread's review: its turns, what the whole
// thread and one turn changed in each repository, and a comparison's files,
// one file, and unchanged lines. The window imports this file: no Node here.
import { AgentWorking } from "../threads/activity-errors.ts";

export { AgentWorking } from "../threads/activity-errors.ts";

import { AGENT_MESSAGE_MAX, CodedError, defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { views } from "../../ui/views.ts";
import {
  FileChanged,
  NothingToRestore,
  OperationUnfinished,
  RestoreLandedElsewhere,
  RestoreRefused,
  RestoreStale,
  RestoreStopped,
  WorktreeMoved,
} from "../domain/checkpoints/failures.ts";
import { RestoreTarget } from "../domain/checkpoints/targets.ts";
import {
  BranchCommit,
  Comparison,
  DiffFile,
  FileDiff,
  PAGE,
  Whitespace,
} from "../domain/diffs/shapes.ts";
import { GitInputInvalid, ObjectId } from "../domain/thread.ts";
import { PageStale } from "../list/page-error.ts";
import { gitFailures } from "../repositories/service.ts";
import { StoreFailed } from "../stored/failures.ts";
import { LineThreadId, MembershipId, RepositoryId, ThreadId } from "../stored/ids.ts";
import { Failure } from "../stored/repositories.ts";
import {
  Edge,
  LINE_MESSAGES,
  LINE_THREADS,
  LineMessage,
  LineReplyAt,
  LineReplyInput,
  LineThread,
  Reviewed,
  ViewedMark,
} from "../stored/review.ts";
import { SetupRunning, ThreadChanged, ThreadNotFound } from "../threads/service.ts";
import { ThreadRequired, toolThreadInput } from "../threads/tool-input.ts";

/** One of a thread's turns, oldest first: its point, or why none was taken. */
export const Turn = Schema.Union([
  /** The point at its end; what it changed is that point against the one before. */
  Schema.TaggedStruct("taken", {
    point: Schema.Int,
    at: Schema.Finite,
    prompt: Schema.optionalKey(Schema.String),
  }),
  /** No point at its end, or before it (the person's edits then land in its diff). */
  Schema.TaggedStruct("missed", { edge: Edge, failure: Failure }),
]);
export type Turn = typeof Turn.Type;

/** One of the thread's points, as History lists it: why it was taken, and
 * the repositories it holds, by id. */
export const HistoryPoint = Schema.Struct({
  point: Schema.Int,
  at: Schema.Finite,
  kind: Schema.Literals(["turn", "edits", "before restore"]),
  repositories: Schema.Array(RepositoryId),
  /** Continue after this turn can start at it: the end of a turn of the thread's
   * agent now, whose id Matter gave. */
  edit: Schema.Boolean,
  target: Schema.optionalKey(Schema.Int),
  afterRestore: Schema.optionalKey(Schema.Boolean),
  prompt: Schema.optionalKey(Schema.String),
  now: Schema.optionalKey(Schema.Boolean),
  counts: Schema.optionalKey(
    Schema.Struct({ files: Schema.Int, additions: Schema.Int, deletions: Schema.Int }),
  ),
});
export type HistoryPoint = typeof HistoryPoint.Type;

export class TurnNotForkable extends CodedError<TurnNotForkable>()("TURN_NOT_FORKABLE", {
  message: "The conversation can't go back to that point.",
  guidance: "Choose the end of a turn of the thread's agent now.",
}) {}

/** Continue after an earlier turn rewinds the conversation its caller would
 * be speaking in: it is the person's, or another agent's. */
export class NotForOwnAgent extends CodedError<NotForOwnAgent>()("NOT_FOR_OWN_AGENT", {
  message: "A thread's own agent can't take its conversation back to an earlier turn.",
  agentGuidance:
    "Put files back with restore_files and carry on in this turn, or tell the person they can choose Continue after this turn in Code's History.",
}) {}

/** Continue after a turn binds the conversation the card was shown: a
 * turn or a message since would be gone past unseen. */
export class ConversationMoved extends CodedError<ConversationMoved>()("CONVERSATION_MOVED", {
  message: "The conversation moved on since the card was shown.",
  guidance: "Look at the thread again and choose where to continue.",
  agentGuidance: "Read read_thread_history again; ask the person before continuing after a turn.",
}) {}

export class LineThreadNotFound extends CodedError<LineThreadNotFound>()("LINE_THREAD_NOT_FOUND", {
  message: "That conversation on lines isn't one of this thread's.",
  agentGuidance:
    "Read read_thread_comments for this thread, then use the line conversation id it gives.",
}) {}

/** A conversation on lines holds as many messages as it can: one more is
 * refused before it is sent or kept. */
export class LineThreadFull extends CodedError<LineThreadFull>()("LINE_THREAD_FULL", {
  message: `This conversation holds as many messages as it can (${LINE_MESSAGES}).`,
  guidance: "Resolve it, and start a new one on the same lines with + if there's more to say.",
  agentGuidance:
    "Answer in your reply instead; the person can start a new conversation on those lines.",
}) {}

/** An agent's marks whose card can't show every path whole, each with the
 * pair it is marked for. */
export class MarksTooLarge extends CodedError<MarksTooLarge>()("MARKS_TOO_LARGE", {
  message: "These files' paths are more than one card can show whole. Nothing was marked.",
  agentGuidance: "Mark them in several calls, fewer files each.",
}) {}

/** A thread holds as many conversations on lines as it can: one more is
 * refused before the comment is sent or kept. */
export class LineThreadsFull extends CodedError<LineThreadsFull>()("LINE_THREADS_FULL", {
  message: `This thread holds as many conversations on lines as it can (${LINE_THREADS}).`,
  guidance: "Write to the agent in the conversation, naming the file and lines.",
}) {}

/** A conversation on lines as the panel draws it: outdated once a turn
 * since changed the lines it was written on. */
export const LineThreadShown = Schema.Struct({ ...LineThread.fields, outdated: Schema.Boolean });
export type LineThreadShown = typeof LineThreadShown.Type;

/** Lines a comment quotes at most. */
export const QUOTED_LINES = 200;

/** The lines of one side of a file a comment is on, from 1: a removed
 * line's are on the old side. */
export const LineRange = Schema.Struct({
  side: Schema.Literals(["old", "new"]),
  from: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  to: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
}).check(
  Schema.makeFilter(({ from, to }) => from <= to && to - from < QUOTED_LINES, {
    message: `A comment is on 1 to ${QUOTED_LINES} lines`,
  }),
);
export type LineRange = typeof LineRange.Type;

/** What one repository of the thread shows in a view. */
export const Section = Schema.Struct({
  membershipId: MembershipId,
  shown: Schema.Union([
    Schema.TaggedStruct("compared", { comparison: Comparison }),
    /** Its worktree is still being made. */
    Schema.TaggedStruct("planned", {}),
    /** Its worktree was removed: the thread settled, or Delete now. */
    Schema.TaggedStruct("removed", {}),
    /** It joined the thread after the turn. */
    Schema.TaggedStruct("absent", {}),
    /** Nothing changed in it since the point compared from. */
    Schema.TaggedStruct("unchanged", {}),
    Schema.TaggedStruct("failed", { failure: Failure }),
  ]),
});
export type Section = typeof Section.Type;

/** One repository's own commits on the thread's branch, newest first, or
 * why they couldn't be read. */
export const BranchCommits = Schema.Struct({
  membershipId: MembershipId,
  listed: Schema.Union([
    Schema.TaggedStruct("listed", {
      commits: Schema.Array(BranchCommit),
      /** There are more than the list holds: the oldest are left out. */
      truncated: Schema.Boolean,
    }),
    Schema.TaggedStruct("failed", { failure: Failure }),
  ]),
});
export type BranchCommits = typeof BranchCommits.Type;

/** A comparison's file asked about, in its thread. */
const inThread = { threadId: ThreadId, comparison: Comparison };
const readFailures = [
  ThreadNotFound,
  ThreadRequired,
  StoreFailed,
  GitInputInvalid,
  ...gitFailures,
] as const;

const pageCursor = Schema.optionalKey(
  Schema.String.check(Schema.isMaxCodePoints(512)).annotate({
    description: "Previous page's next.",
  }),
);
export const HistoryEntry = Schema.Union([
  Schema.TaggedStruct("point", HistoryPoint.fields),
  Schema.TaggedStruct("turn", { turn: Turn }),
  Schema.TaggedStruct("commit", { membershipId: MembershipId, commit: BranchCommit }),
  Schema.TaggedStruct("commits", {
    membershipId: MembershipId,
    listed: BranchCommits.fields.listed,
  }),
]);
const { messages: _messages, ...lineFields } = LineThread.fields;
export const CommentEntry = Schema.Union([
  Schema.TaggedStruct("line", {
    ...lineFields,
    quotedTruncated: Schema.Boolean,
    outdated: Schema.Boolean,
  }),
  Schema.TaggedStruct("message", {
    lineThread: LineThreadId,
    message: LineMessage,
    truncated: Schema.Boolean,
  }),
  Schema.TaggedStruct("viewed", ViewedMark.fields),
]);

export const reviewService = defineService("review", {
  readThreadHistory: {
    input: { ...toolThreadInput, cursor: pageCursor },
    output: Schema.Struct({
      entries: Schema.Array(HistoryEntry),
      next: Schema.NullOr(Schema.String),
    }),
    errors: [...readFailures, OperationUnfinished, WorktreeMoved, PageStale],
    tool: {
      title: "Read a Code thread's history",
      description: "Pages turns, checkpoints and commits. Use their ids for diffs or restores.",
      read: true,
    },
  },
  readThreadComments: {
    input: { ...toolThreadInput, cursor: pageCursor },
    output: Schema.Struct({
      entries: Schema.Array(CommentEntry),
      next: Schema.NullOr(Schema.String),
    }),
    errors: [...readFailures, PageStale],
    tool: {
      title: "Read a thread's line conversations",
      description: "Pages diff comments and Viewed marks. Use a thread id to reply or resolve.",
      read: true,
    },
  },
  /** Each thread, by how many times this run checked its worktrees: at each
   * turn's start and end, and after a commit or a push of the Git button's.
   * A window reads the thread's history again when it moves. */
  checked: Schema.Record(ThreadId, Schema.Int),
  /** The person's Read again: Code checks the thread again, so its header
   * and its panels each read what they show again, at once. */
  readAgain: {
    input: { threadId: ThreadId },
    errors: [ThreadNotFound, ThreadRequired, StoreFailed],
  },
  /** The thread's turns, oldest first. */
  turns: {
    input: { threadId: ThreadId },
    output: Schema.Array(Turn),
    errors: readFailures,
  },
  /** Everything the thread did, committed or not: each repository's worktree
   * now against where its branch left the default branch, in the thread's
   * order; with `membershipId`, that repository's alone (none for one the
   * thread doesn't have), so a panel shows each as it is read. */
  thread: {
    input: { threadId: ThreadId, membershipId: Schema.optionalKey(MembershipId) },
    output: Schema.Array(Section),
    errors: [ThreadNotFound, ThreadRequired, StoreFailed],
  },
  /** Each repository's own commits on the thread's branch, for the ones
   * whose worktree is there. */
  commits: {
    input: { threadId: ThreadId },
    output: Schema.Array(BranchCommits),
    errors: [ThreadNotFound, ThreadRequired, StoreFailed],
  },
  /** What one of the branch's own commits changed, against its first parent:
   * refused for any commit the branch's list doesn't hold. */
  commit: {
    input: { threadId: ThreadId, membershipId: MembershipId, sha: ObjectId },
    output: Section,
    errors: readFailures,
  },
  /** The files the person marked Viewed in the thread, each for the pair of
   * sides they saw: a file whose pair differs now isn't Viewed. */
  viewed: {
    input: { threadId: ThreadId },
    output: Schema.Array(ViewedMark),
    errors: [ThreadNotFound, ThreadRequired, StoreFailed],
  },
  /** Marks a file Viewed for the pair of sides shown, or takes its mark away. */
  markViewed: {
    input: {
      threadId: ThreadId,
      repositoryId: RepositoryId,
      path: DiffFile.fields.path,
      pair: DiffFile.fields.pair,
      viewed: Schema.Boolean,
    },
    errors: [ThreadNotFound, ThreadRequired, StoreFailed, GitInputInvalid],
  },
  /** Since your review: what changed in each repository from the point the
   * person last marked reviewed (from the thread's start before any) to
   * the latest point, the point they marked, and the latest one. */
  sinceReview: {
    input: { threadId: ThreadId },
    output: Schema.Struct({
      reviewed: Schema.NullOr(Reviewed),
      latest: Schema.NullOr(Schema.Int),
      sections: Schema.Array(Section),
    }),
    errors: readFailures,
  },
  /** Marks the thread reviewed up to `point`, the latest the person was
   * shown: refused for a point the thread doesn't have. */
  markReviewed: {
    input: { threadId: ThreadId, point: Schema.Int },
    errors: readFailures,
  },

  /** What one turn changed: its point against the point before it. */
  turn: {
    input: { threadId: ThreadId, point: Schema.Int },
    output: Schema.Array(Section),
    errors: readFailures,
  },
  /** The thread's points, oldest first: each turn's end, the person's
   * edits caught as a turn started, and what was there before a restore. */
  history: {
    input: { threadId: ThreadId },
    output: Schema.Array(HistoryPoint),
    errors: [...readFailures, OperationUnfinished, WorktreeMoved],
  },
  /** Puts files back once the person has read exactly what will change on
   * Matter's card: refused if anything differs by then. A point of the
   * files as they were is taken first, so a restore can be restored. */
  restore: {
    input: { threadId: ThreadId, target: RestoreTarget },
    output: Schema.Struct({ restored: Schema.Array(Schema.String) }),
    errors: [
      ...readFailures,
      AgentWorking,
      ThreadChanged,
      SetupRunning,
      RestoreRefused,
      FileChanged,
      RestoreStale,
      NothingToRestore,
      RestoreStopped,
      RestoreLandedElsewhere,
      WorktreeMoved,
      OperationUnfinished,
    ],
  },

  /** The person's comment on lines of a diff, sent to the thread's agent as
   * their message, with the file and the lines it quotes as context. `id`
   * is the message's: the same id again is the same message, sent once. */
  comment: {
    input: {
      ...inThread,
      /** The conversation the comment starts on its lines, its id made by the window. */
      lineThread: LineThreadId,
      /** The file's pair of sides as shown. */
      pair: DiffFile.fields.pair,
      id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(128)),
      /** The file's path on the range's side. */
      path: DiffFile.fields.path,
      range: LineRange,
      text: Schema.Trimmed.check(
        Schema.isMinCodePoints(1),
        Schema.isMaxCodePoints(AGENT_MESSAGE_MAX),
      ),
    },
    errors: [...readFailures, LineThreadsFull, LineThreadFull],
  },

  /** The thread's conversations on lines, oldest first. */
  lineThreads: {
    input: { threadId: ThreadId },
    output: Schema.Array(LineThreadShown),
    errors: readFailures,
  },
  /** The person writes again on a line: kept there and sent to the agent as
   * their message, with the line thread's id. */
  replyLine: {
    input: {
      threadId: ThreadId,
      lineThread: LineThreadId,
      id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(128)),
      text: Schema.Trimmed.check(
        Schema.isMinCodePoints(1),
        Schema.isMaxCodePoints(AGENT_MESSAGE_MAX),
      ),
    },
    errors: [ThreadNotFound, ThreadRequired, StoreFailed, LineThreadNotFound, LineThreadFull],
  },
  /** The person resolves a conversation on lines, or opens it again. */
  resolveLine: {
    input: { threadId: ThreadId, lineThread: LineThreadId, resolved: Schema.Boolean },
    errors: [ThreadNotFound, ThreadRequired, StoreFailed, LineThreadNotFound],
  },

  /** Continue after this turn: the thread's conversation goes back to the end of the
   * turn `point` holds, as a new conversation of Matter's (a fork), and with
   * `files` its worktrees go back to that point too, after the person read
   * both on Matter's card. The two happen together or not at all; the
   * earlier agent remains owned by the thread until deletion. */
  editFrom: {
    input: { threadId: ThreadId, point: Schema.Int, files: Schema.Boolean },
    errors: [
      ...readFailures,
      ConversationMoved,
      AgentWorking,
      TurnNotForkable,
      ThreadChanged,
      SetupRunning,
      RestoreRefused,
      FileChanged,
      RestoreStale,
      NothingToRestore,
      RestoreStopped,
      RestoreLandedElsewhere,
      WorktreeMoved,
      OperationUnfinished,
    ],
  },

  /** A page of a comparison's files in path order, `PAGE` at most; `after`
   * continues one. */
  files: {
    input: {
      ...inThread,
      whitespace: Whitespace,
      after: Schema.optionalKey(Schema.String.check(Schema.isMaxCodePoints(4096))),
    },
    output: Schema.Struct({
      files: Schema.Array(DiffFile).check(Schema.isMaxLength(PAGE)),
      next: Schema.NullOr(Schema.String),
    }),
    errors: readFailures,
  },
  /** One listed file's lines. */
  file: {
    input: { ...inThread, file: DiffFile, whitespace: Whitespace },
    output: FileDiff,
    errors: readFailures,
  },
  /** Unchanged lines `from` to `to` of a file's new side, to unfold them. */
  lines: {
    input: {
      ...inThread,
      path: DiffFile.fields.path,
      from: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      to: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
    },
    output: Schema.Array(Schema.String),
    errors: readFailures,
  },
});

/** Files one mark_reviewed names at most: one card. */
const MARKED_FILES = 200;

/** Agent writes have their own doors: their allowed actions never gate the
 * person's existing controls. The members keep the tool names unchanged. */
export const reviewAgentService = defineService("review-agent", {
  markReviewed: {
    input: {
      ...toolThreadInput,
      mark: Schema.Union([
        Schema.TaggedStruct("files", {
          files: Schema.Array(ViewedMark)
            .check(Schema.isMinLength(1), Schema.isMaxLength(MARKED_FILES))
            .annotate({
              description: "Files from read_thread_diff.",
            }),
          viewed: Schema.Boolean.annotate({ description: "false clears marks." }),
        }),
        Schema.TaggedStruct("thread", {
          point: Schema.NullOr(Schema.Int).annotate({
            description: "Point from read_thread_history, or null to clear.",
          }),
        }),
      ]),
    },
    errors: [...readFailures, MarksTooLarge],
    permission: "change-threads",
    tool: {
      title: "Mark changes reviewed",
      description: "Marks files or a thread reviewed after approval. Check read_thread_comments.",
      asks: true,
    },
  },
  restoreFiles: {
    input: { ...toolThreadInput, target: RestoreTarget },
    permission: "change-threads",
    tool: {
      title: "Restore files from a point",
      description:
        "Restores files from history or a diff side after approval. Check read_thread_diff.",
      asks: true,
      destructive: true,
    },
    output: Schema.Struct({ restored: Schema.Array(Schema.String) }),
    errors: [
      ...readFailures,
      AgentWorking,
      ThreadChanged,
      SetupRunning,
      RestoreRefused,
      FileChanged,
      RestoreStale,
      NothingToRestore,
      RestoreStopped,
      RestoreLandedElsewhere,
      WorktreeMoved,
      OperationUnfinished,
    ],
  },
  commentOnLines: {
    input: {
      ...toolThreadInput,
      comparison: Comparison,
      pair: DiffFile.fields.pair,
      path: DiffFile.fields.path,
      range: LineRange,
      text: LineReplyInput.fields.text,
    },
    output: Schema.Struct({ lineThread: LineThreadId }),
    errors: [...readFailures, LineThreadsFull, LineThreadFull],
    permission: "message-threads",
    tool: {
      title: "Comment on lines",
      describes: true,
      description: "Sends the agent a diff comment. Use its id with reply_on_line.",
    },
  },
  resolveLine: {
    input: { ...toolThreadInput, lineThread: LineThreadId, resolved: Schema.Boolean },
    errors: [ThreadNotFound, ThreadRequired, StoreFailed, LineThreadNotFound],
    permission: "change-threads",
    tool: {
      title: "Resolve a line conversation",
      describes: true,
      description: "Resolves or reopens a diff thread. Check read_thread_comments.",
    },
  },
  continueAfterTurn: {
    input: {
      ...toolThreadInput,
      point: Schema.Int.annotate({ description: "A point marked edit in read_thread_history." }),
      files: Schema.Boolean.annotate({
        description: "With true, also restore the thread's files to the end of that turn.",
      }),
    },
    permission: "change-threads",
    tool: {
      title: "Continue after an earlier turn",
      description:
        "Continues another thread from an earlier turn after approval. Use send_to_thread for new work.",
      asks: true,
      destructive: true,
    },
    errors: [
      ...readFailures,
      NotForOwnAgent,
      ConversationMoved,
      AgentWorking,
      TurnNotForkable,
      ThreadChanged,
      SetupRunning,
      RestoreRefused,
      FileChanged,
      RestoreStale,
      NothingToRestore,
      RestoreStopped,
      RestoreLandedElsewhere,
      WorktreeMoved,
      OperationUnfinished,
    ],
  },
  replyOnLine: {
    input: { ...toolThreadInput, ...LineReplyInput.fields },
    output: LineReplyAt,
    errors: [ThreadNotFound, ThreadRequired, LineThreadNotFound, LineThreadFull, StoreFailed],
    tool: {
      title: "Reply on lines",
      describes: true,
      description: "Replies to a diff comment. Check read_thread_comments.",
      card: views.replied,
    },
  },
});
