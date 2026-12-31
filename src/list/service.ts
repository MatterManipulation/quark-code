// What the thread list does to a thread: pin, snooze, settle it by hand,
// move it back, delete it; and each thread's turn as Code sees it this run.
// The window imports this file: no Node here.
import {
  AgentEngine,
  agentStandingSchema,
  CONTEXT_LIMITS,
  CodedError,
  defineService,
  GenerateFailure,
  NAME_MAX,
  questionAnswerSchema,
} from "@matter/sdk";
import * as Schema from "effect/Schema";
import { ThreadServers } from "../around/servers-service.ts";
import { OperationUnfinished, WorktreeMoved } from "../domain/checkpoints/failures.ts";
import { Comparison, DiffFile } from "../domain/diffs/shapes.ts";
import { GitInputInvalid, ObjectId } from "../domain/thread.ts";
import {
  CommandNotStarted,
  FactsChanged,
  NoLoginShell,
  StartBranchMissing,
  TeardownFailed,
} from "../domain/worktrees/failures.ts";
import { gitFailures, RepositoryNotFound } from "../repositories/service.ts";
import { AgentWorking } from "../review/service.ts";
import { StoreFailed } from "../stored/failures.ts";
import { MembershipId, RepositoryId, ThreadId } from "../stored/ids.ts";
import { KeptPr } from "../stored/prs.ts";
import { Moved, SetupEnded, SetupNote, SetupStep, Thread } from "../stored/threads.ts";
import { AgentWaitsOnPerson } from "../threads/activity-errors.ts";
import {
  ConversationMessageTooLarge,
  ConversationRead,
  ThreadWaited,
  WaitingFor,
} from "../threads/conversation-shapes.ts";
import {
  FirstMessageWaiting,
  FolderTooLarge,
  RepositoryNotCloned,
  ScriptRun,
  SetupRunning,
  Started,
  startInput,
  ThreadChanged,
  ThreadNotFound,
  ThreadSettled,
  WorktreeNotRestored,
} from "../threads/service.ts";
import { ownThreadInput, ThreadRequired, toolThreadInput } from "../threads/tool-input.ts";
import { PageStale } from "./page-error.ts";
import {
  EffortAfterMove,
  NothingToChange,
  OptionIsThePersons,
  OptionNotOffered,
} from "./runs-on-failures.ts";
import { TurnLive } from "./status.ts";

export { ThreadSettled };

/** How long a settle can be undone: its worktrees are left alone until it
 * has passed, and the list offers Undo until then. */
export const SETTLE_UNDO_MS = 10_000;

export class ThreadNotDeleted extends CodedError<ThreadNotDeleted>()("THREAD_NOT_DELETED", {
  fields: { left: Schema.String, cause: Schema.Defect() },
  message: "Code couldn't delete the thread's folder, so the thread stays.",
  guidance: "Close what has a file open in it, then delete the thread again.",
  agentGuidance: "The folder named in `left` is still there; the log has the system's reason.",
}) {}

/** A thread's question is for someone other than the thread: its own agent,
 * and a helper it started (whose calls Matter stamps as that agent's), can't
 * answer it. */
export class OwnThreadQuestion extends CodedError<OwnThreadQuestion>()("OWN_THREAD_QUESTION", {
  message: "A thread's own agent can't answer the thread's question: it asks someone else.",
  agentGuidance:
    "Go on without the answer, or tell the person the thread waits for them; never answer it as them.",
}) {}

/** Titles as one line of words: "A", "A and B", "A, B and C", then the
 * first three and how many more. */
export const titlesWords = (titles: readonly string[]): string => {
  const named = titles.length > 4 ? [...titles.slice(0, 3), `${titles.length - 3} more`] : titles;
  return named.length < 2
    ? (named[0] ?? "")
    : `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`;
};

/** Of several threads deleted on one card, those that weren't, each with
 * why; the rest were deleted. */
export class ThreadsNotDeleted extends CodedError<ThreadsNotDeleted>()("THREADS_NOT_DELETED", {
  fields: {
    left: Schema.Array(
      Schema.Struct({
        threadId: ThreadId,
        title: Schema.String,
        code: Schema.String,
        reason: Schema.String,
      }),
    ),
  },
  message: ({ left }) =>
    `Couldn't delete ${titlesWords(left.map((each) => each.title))}: ${left[0]?.reason ?? ""}`,
  agentGuidance: "`left` names each thread that stays and why; the others were deleted.",
}) {}

/** How many threads one card deletes: one row each, within the card's 50. */
export const DELETE_AT_ONCE = 40;

/** One thread or several, by id: several are asked about on one card. */
export const ThreadIds = Schema.Array(ThreadId).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(DELETE_AT_ONCE),
);

const thread = { threadId: ThreadId };

/** Where a thread is in the list, and where it stands, as an agent reads it. */
const Place = Schema.Literals(["pinned", "active", "snoozed", "settled"]).annotate({
  description:
    "Placement, separate from status. Settled by Settle, all pull requests merged, or seven quiet days; a finished turn alone never settles it.",
});
const StatusWord = Schema.NullOr(
  Schema.Literals([...agentStandingSchema.literals, "completed"]),
).annotate({
  description:
    "approval, input, setup: it waits for the person; waiting: on its own subagents or tasks; completed: a turn ended, unread; null: at rest.",
});

/** A thread a search found: by its title, its branch or repository, or by
 * what was said in it (`said`, the words around the match). */
export const Found = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  place: Place,
  matched: Schema.Literals(["title", "branch", "message"]),
  said: Schema.NullOr(Schema.String),
});
export type Found = typeof Found.Type;

/** A thread's diff as an agent reads it: a thread with no repository has no
 * Git; otherwise the whole thread's changed files in each repository, or
 * one file's changes as unified text. */
export const ThreadDiff = Schema.Union([
  Schema.TaggedStruct("noGit", { folder: Schema.String }),
  Schema.TaggedStruct("files", {
    repositories: Schema.Array(
      Schema.Struct({
        repositoryId: RepositoryId,
        repository: Schema.String,
        comparison: Schema.NullOr(Comparison),
        /** None when its worktree isn't there, or Git couldn't compare it. */
        files: Schema.NullOr(
          Schema.Array(
            Schema.Struct({
              ...DiffFile.fields,
              /** As `file` gives it; null: left out, to read by its path. */
              diff: Schema.NullOr(Schema.String),
            }),
          ),
        ),
        /** Why there are none: not made yet, removed, or Git's failure. */
        why: Schema.NullOr(Schema.String),
        /** More files than one answer holds. */
        more: Schema.Int.annotate({
          description: "How many more files there are: ask again with `after`.",
        }),
      }),
    ),
  }),
  Schema.TaggedStruct("file", {
    comparison: Schema.NullOr(Comparison),
    file: Schema.NullOr(DiffFile),
    path: Schema.String,
    /** Its changes, `@@` per hunk: whole hunks, one larger than a page cut at a line. */
    diff: Schema.String,
    /** How many hunks the file's diff has. */
    hunks: Schema.Int,
    next: Schema.NullOr(Schema.String).annotate({
      description:
        "Where the rest begins, to ask again with as `from`; null: this is the end. Pages joined by a line break are the whole diff.",
    }),
  }),
]);
export type ThreadDiff = typeof ThreadDiff.Type;

/** One answer's room for a list: about 80 to 130 threads as a person
 * names them, so their open and recently settled threads are one answer
 * (200 short titles measured 18,431 B). A thread is never split. */
export const LIST_PAGE_BYTES = 12 * 1024;
/** One answer's room for a file's diff: an ordinary change of a few hundred
 * lines, which JSON's escaping can at most double under an agent's 64 KB. */
export const DIFF_PAGE_BYTES = 24 * 1024;

/** A title given by a rename, the person's or an agent's: one line, as the
 * kit's names are, since it is also the thread's agent's name and what
 * Matter's cards say asked. */
export const ThreadTitle = Schema.Trimmed.check(
  Schema.isMinCodePoints(1),
  Schema.isMaxCodePoints(NAME_MAX),
  Schema.isPattern(/^[^\r\n]*$/),
);

const cursor = Schema.String.check(Schema.isMaxCodePoints(512));

export const ThreadsListed = Schema.Struct({
  threads: Schema.Array(
    Schema.Struct({
      id: ThreadId,
      title: Schema.String,
      place: Place,
      status: StatusWord,
      repositories: Schema.Array(Schema.String),
      // Each of these is left out where the thread has none.
      /** Why it failed, with `failed`. */
      problem: Schema.optionalKey(Schema.String),
      /** The titles of what it asks the person, while it does. */
      waitingFor: Schema.optionalKey(Schema.Array(Schema.String)),
      /** What its worktrees have that isn't on origin: files not committed,
       * commits not pushed. One that was removed isn't read. */
      notPushed: Schema.optionalKey(Schema.Array(Schema.String)),
      /** The numbers of those not merged, as Code last read them. */
      unmergedPullRequests: Schema.optionalKey(Schema.Array(Schema.Int)),
      /** The end of its last message, the person's or its agent's, once its turn
       * ended; one cut begins with an ellipsis. */
      lastSaid: Schema.optionalKey(Schema.String),
    }),
  ),
  /** The repositories a thread can start in: on the first page alone. */
  repositories: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: RepositoryId, title: Schema.String })),
  ),
  next: Schema.NullOr(Schema.String).annotate({
    description: "Where the rest begins, to ask again with as `cursor`; null: this is the end.",
  }),
  more: Schema.Int.annotate({ description: "How many threads are past this page." }),
});
export type ThreadsListed = typeof ThreadsListed.Type;

export const ThreadRead = Schema.Struct({
  title: Schema.String,
  place: Place,
  status: StatusWord,
  /** Why it failed, with `failed`. */
  problem: Schema.NullOr(Schema.String),
  /** Its own folder, which holds each worktree. */
  folder: Schema.String,
  /** Its first message, when it hasn't reached the agent: why, or none while
   * it waits for a worktree. */
  firstMessage: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      text: Schema.String,
      truncated: Schema.Boolean,
      failure: Schema.NullOr(Schema.String),
    }),
  ),
  waitingFor: WaitingFor,
  needed: Schema.NullOr(Schema.String),
  devServers: ThreadServers,
  pullRequests: Schema.Array(Schema.Struct({ membershipId: MembershipId, ...KeptPr.fields })),
  worktrees: Schema.Array(
    Schema.Struct({
      membershipId: MembershipId,
      repositoryId: RepositoryId,
      repository: Schema.String,
      port: Schema.NullOr(Schema.Int),
      setupStep: Schema.NullOr(SetupStep),
      setupCommand: Schema.NullOr(SetupEnded.members[0].fields.command),
      setupOutput: Schema.String,
      setupOutputTruncated: Schema.Boolean,
      setupNotes: Schema.Array(SetupNote),
      /** None before it is made. */
      branch: Schema.NullOr(Schema.String),
      /** The branch on origin it starts from; none: the default branch. */
      start: Schema.NullOr(Schema.String),
      /** Only while it is there. */
      path: Schema.NullOr(Schema.String),
      setup: Schema.Literals(["running", "done", "failed", "none"]),
      setupFailure: Schema.NullOr(Schema.String),
      scriptRun: Schema.optionalKey(ScriptRun),
    }),
  ),
});
export type ThreadRead = typeof ThreadRead.Type;

const deleteFailures = [
  ThreadNotFound,
  AgentWorking,
  SetupRunning,
  ThreadChanged,
  FolderTooLarge,
  FactsChanged,
  TeardownFailed,
  ThreadNotDeleted,
  WorktreeMoved,
  OperationUnfinished,
  NoLoginShell,
  CommandNotStarted,
  GitInputInvalid,
  StoreFailed,
  ...gitFailures,
] as const;

/** The most items one message carries: it repeats Matter's own limit,
 * `CONTEXT_ITEMS_PER_MESSAGE`, which the kit doesn't export. */
const FILES_PER_MESSAGE = 50;

/** A file or image an agent sends with its words, by its absolute path on
 * this computer: the receiving agent reads it, Code never does. */
const FilePath = Schema.String.check(
  Schema.isMinCodePoints(1),
  Schema.isMaxCodePoints(CONTEXT_LIMITS.pathChars),
  Schema.makeFilter(
    (path) =>
      !path.includes("\0") &&
      (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\")),
    { message: "A file goes by its absolute path" },
  ),
);

export const threadListService = defineService("thread-list", {
  /** Threads whose title, branches or repositories hold every word of
   * `query`, then threads where it was said: settled ones too. */
  search: {
    input: {
      query: Schema.Trimmed.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(200)),
    },
    output: Schema.Array(Found),
    errors: [StoreFailed],
  },
  /** One thread as Code keeps it, for a settled one past the windows' copy. */
  thread: { input: thread, output: Thread, errors: [ThreadNotFound, StoreFailed] },
  listThreads: {
    input: {
      settled: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: "Settled threads, newest first.",
        }),
      ),
      cursor: Schema.optionalKey(cursor.annotate({ description: "Previous page's next." })),
    },
    output: ThreadsListed,
    errors: [StoreFailed, PageStale],
    tool: {
      title: "List Code's threads",
      description:
        "Lists unsettled threads by default; lastSaid ends the last message, the person's or agent's, and notPushed skips removed worktrees. Use an id with read_thread, or read_thread_conversation for whole messages.",
      read: true,
    },
  },
  readThread: {
    input: ownThreadInput,
    output: ThreadRead,
    errors: [ThreadNotFound, ThreadRequired, StoreFailed],
    tool: {
      title: "Read a Code thread",
      description:
        "Reads status, worktrees, setup, scripts, servers and pull requests. Use wait_for_thread for a turn.",
      read: true,
    },
  },
  readThreadDiff: {
    input: {
      ...ownThreadInput,
      compare: Schema.optionalKey(
        Schema.Union([
          Schema.TaggedStruct("thread", {}),
          Schema.TaggedStruct("turn", { point: Schema.Int }),
          Schema.TaggedStruct("commit", { membershipId: MembershipId, sha: ObjectId }),
          Schema.TaggedStruct("sinceReview", {}),
        ]).annotate({
          description: "Whole thread by default, or a turn, commit or since review.",
        }),
      ),
      repositoryId: Schema.optionalKey(
        RepositoryId.annotate({ description: "Required with path or after." }),
      ),
      path: Schema.optionalKey(
        Schema.String.check(Schema.isMaxCodePoints(4096)).annotate({
          description: "One file's diff. Give repositoryId.",
        }),
      ),
      after: Schema.optionalKey(
        Schema.String.check(Schema.isMaxCodePoints(4096)).annotate({
          description: "Last path when more is positive. Give repositoryId.",
        }),
      ),
      from: Schema.optionalKey(
        cursor.annotate({
          description: "Previous next, with repositoryId and path.",
        }),
      ),
    },
    output: ThreadDiff,
    errors: [
      ThreadNotFound,
      ThreadRequired,
      StoreFailed,
      PageStale,
      GitInputInvalid,
      OperationUnfinished,
      WorktreeMoved,
      ...gitFailures,
    ],
    tool: {
      title: "Read a Code thread's diff",
      description:
        "Lists changed files, small ones with their diff; where diff is null, read that file by its path. Use the file pair for a line comment and comparison for restores.",
      read: true,
    },
  },
  sendToThread: {
    input: {
      ...toolThreadInput,
      text: Schema.Trimmed.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(8_000)),
      files: Schema.optionalKey(
        Schema.Array(FilePath).check(Schema.isMaxLength(FILES_PER_MESSAGE)).annotate({
          description: "Absolute file or image paths.",
        }),
      ),
    },
    output: Schema.Struct({ place: Place }),
    errors: [ThreadNotFound, ThreadRequired, FirstMessageWaiting, WorktreeNotRestored, StoreFailed],
    permission: "message-threads",
    tool: {
      title: "Message a Code thread",
      describes: true,
      description: "Sends a message to a thread's agent. Follow with wait_for_thread.",
    },
  },
  answerThreadQuestion: {
    input: {
      threadId: ThreadId.annotate({ description: "The thread whose agent asked." }),
      question: Schema.String.check(
        Schema.isMinCodePoints(1),
        Schema.isMaxCodePoints(256),
      ).annotate({
        description: "read_thread's waitingFor question id.",
      }),
      answers: questionAnswerSchema.annotate({
        description: "By key: option value, list of values, scalar, or { own } if allowed.",
      }),
    },
    errors: [ThreadNotFound, OwnThreadQuestion, StoreFailed],
    permission: "message-threads",
    tool: {
      title: "Answer a Code thread's question",
      describes: true,
      description:
        "Answers an agent question by field. Use send_to_thread for Pi's questions in replies.",
    },
  },
  startThread: {
    input: startInput,
    output: Schema.Array(Started),
    errors: [
      RepositoryNotFound,
      RepositoryNotCloned,
      StartBranchMissing,
      ...gitFailures,
      StoreFailed,
      OptionIsThePersons,
      OptionNotOffered,
    ],
    permission: "start-threads",
    tool: {
      title: "Start a Code thread",
      describes: true,
      description:
        "Starts agents with your task in their own worktrees. Follow each with wait_for_thread.",
    },
  },
  waitForThread: {
    input: toolThreadInput,
    output: ThreadWaited,
    errors: [ThreadNotFound, ThreadRequired, StoreFailed],
    timeout: "1 hour",
    tool: {
      title: "Wait for a Code thread",
      description:
        "Waits for a turn to end or need the person. End your turn if Matter returns a task.",
      read: true,
    },
  },
  readThreadConversation: {
    input: {
      ...toolThreadInput,
      before: Schema.optionalKey(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
          description: "Previous page's before.",
        }),
      ),
    },
    output: ConversationRead,
    errors: [ThreadNotFound, ThreadRequired, StoreFailed, ConversationMessageTooLarge],
    tool: {
      title: "Read a Code thread's conversation",
      description: "Pages whole messages, newest last. Use before to read earlier messages.",
      read: true,
    },
  },
  stopThread: {
    input: toolThreadInput,
    errors: [ThreadNotFound, ThreadRequired, StoreFailed],
    permission: "message-threads",
    tool: {
      title: "Stop a Code thread's turn",
      describes: true,
      description: "Stops the current turn. Use send_to_thread to resume work.",
    },
  },
  runThreadOn: {
    input: {
      ...toolThreadInput,
      engine: Schema.optionalKey(
        AgentEngine.annotate({ description: "From matter_engines. Omit to keep." }),
      ),
      choices: Schema.optionalKey(
        Schema.Record(
          Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(256)),
          Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(512)),
        ).annotate({ description: "Model and effort ids from matter_engines." }),
      ),
    },
    output: Schema.Struct({
      when: Schema.Literals(["now", "turnEnd"]).annotate({
        description: "turnEnd: a move waits for the running turn's end.",
      }),
    }),
    errors: [
      ThreadNotFound,
      ThreadRequired,
      NothingToChange,
      OptionIsThePersons,
      OptionNotOffered,
      EffortAfterMove,
      StoreFailed,
    ],
    permission: "change-threads",
    tool: {
      title: "Change what a Code thread runs on",
      describes: true,
      description: "Changes a thread's engine, model or effort. Check read_thread.",
    },
  },
  findThreads: {
    input: {
      query: Schema.Trimmed.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(200)).annotate({
        description: "Words to find.",
      }),
      cursor: Schema.optionalKey(cursor.annotate({ description: "Previous page's next." })),
    },
    output: Schema.Struct({
      found: Schema.Array(Found),
      next: Schema.NullOr(Schema.String),
      more: Schema.Int,
    }),
    errors: [StoreFailed, PageStale],
    tool: {
      title: "Find Code threads",
      description:
        "Searches titles, branches, repositories and messages. Use an id with read_thread.",
      read: true,
    },
  },
  moveThread: {
    input: {
      ...toolThreadInput,
      to: Schema.Union([
        Schema.TaggedStruct("pinned", { before: Schema.optionalKey(ThreadId) }),
        Schema.TaggedStruct("active", { before: Schema.optionalKey(ThreadId) }),
        Schema.TaggedStruct("snoozed", {
          until: Schema.Finite.annotate({ description: "Wake time in epoch milliseconds." }),
        }),
        Schema.TaggedStruct("settled", {}),
      ]).annotate({
        description: "Use active to bring it back, before to order it.",
      }),
    },
    errors: [
      ThreadNotFound,
      ThreadRequired,
      AgentWorking,
      AgentWaitsOnPerson,
      ThreadSettled,
      StoreFailed,
    ],
    permission: "change-threads",
    tool: {
      title: "Move a Code thread",
      describes: true,
      description:
        "Pins, orders, snoozes or settles threads, or brings them back. Check list_threads.",
    },
  },
  deleteThread: {
    timeout: "1 hour",
    input: {
      ...toolThreadInput,
      threadIds: Schema.optionalKey(
        ThreadIds.annotate({
          description: "Batch instead of threadId.",
        }),
      ),
    },
    errors: [...deleteFailures, ThreadsNotDeleted, ThreadRequired],
    permission: "change-threads",
    tool: {
      title: "Delete Code threads",
      description: "Deletes threads and their worktrees after approval. Check list_threads.",
      asks: true,
      destructive: true,
    },
  },
  /** Each agent's turn this run, by key (a thread's `agentKey`): never stored. */
  turns: Schema.Record(Schema.String, TurnLive),
  /** The person is looking at the thread: a turn that ended is seen. */
  seen: { input: thread, errors: [ThreadNotFound, StoreFailed] },
  /** The person's Mark unread: each thread whose agent rests with nothing
   * new reads Done, where it is, until they look at it again. Their own
   * reading state, so no agent's tool. */
  markUnread: {
    input: { threadIds: Schema.Array(ThreadId).check(Schema.isMinLength(1)) },
    errors: [ThreadNotFound, StoreFailed],
  },
  /** Where a thread goes in the list, as a drag or Move up and down say it:
   * Pinned or Active at `position`, its place among every computer's
   * threads (none: where it is), a settled one moved back and a snoozed one
   * woken; or Settled, as Settle does. */
  place: {
    input: {
      ...thread,
      to: Schema.Literals(["pinned", "active", "settled"]),
      position: Schema.NullOr(Schema.Finite),
    },
    errors: [ThreadNotFound, AgentWorking, StoreFailed],
  },
  renameThread: {
    input: {
      ...toolThreadInput,
      title: ThreadTitle.annotate({ description: "The exact new title, one line." }),
    },
    errors: [ThreadNotFound, ThreadRequired, StoreFailed],
    permission: "change-threads",
    tool: {
      title: "Rename a Code thread",
      describes: true,
      description: "Renames a thread. Check list_threads.",
    },
  },
  /** Gives the thread the title the person typed. A name its first message
   * was still waiting for doesn't replace it. */
  rename: {
    input: {
      ...thread,
      title: ThreadTitle,
    },
    errors: [ThreadNotFound, StoreFailed],
  },

  /** The person's Quick answers model's name for the thread now, from the
   * message it began with and its agent's latest answer: nothing is kept
   * until the window keeps it with `rename` (Generate name). */
  nameAgain: {
    input: thread,
    output: Schema.String,
    errors: [ThreadNotFound, StoreFailed, ...GenerateFailure.members],
    // Past three answers waiting, a quick answer can wait four and a half minutes.
    timeout: "5 minutes",
  },

  /** Pins, unpins, snoozes or wakes a thread that isn't settled. */
  move: {
    input: { ...thread, to: Moved },
    errors: [ThreadNotFound, ThreadSettled, AgentWaitsOnPerson, StoreFailed],
  },
  /** Moves the thread to Settled now. Its worktrees are settled once
   * `SETTLE_UNDO_MS` has passed, unless it is moved back first: each one
   * with nothing changed or untracked, and no commits on no branch, is
   * removed after its teardown, and one with any is kept, for Delete now. Refused while its agent works. */
  settle: { input: thread, errors: [ThreadNotFound, AgentWorking, StoreFailed] },
  /** Moves a settled thread back to Active; each worktree its settle
   * removed is made again on its branch, as a setup the thread shows. */
  unsettle: { input: thread, errors: [ThreadNotFound, StoreFailed] },
  /** Asks the person, naming what goes as Git says it is now, then deletes
   * the thread: its agent and conversation, its worktrees, changes and all
   * (refused when one changed since it was shown), its checkpoints, its
   * folder and its rows. Its branches stay in Code's clones. Refused while
   * its agent works, when asked and again after the yes. Several are asked
   * about on one card, a row each, then deleted in turn: one that can't be
   * is named in `THREADS_NOT_DELETED` and the rest are deleted. */
  delete: {
    // Each worktree may run its trusted teardown for five minutes before removal.
    timeout: "1 hour",
    input: { threadIds: ThreadIds },
    errors: [...deleteFailures, ThreadsNotDeleted],
  },
});
