// What Code's backend offers of threads: starting one, its agent, its
// worktrees' setup, a repository added later, and the Worktrees list. The
// window imports this file: no Node here.
import {
  AGENT_MESSAGE_MAX,
  AgentEngine,
  agentStandingSchema,
  CodedError,
  defineService,
  MODEL_OPTION,
} from "@matter/sdk";
import * as Schema from "effect/Schema";
import { OperationUnfinished, WorktreeMoved } from "../domain/checkpoints/failures.ts";
import {
  BranchExists,
  BranchInvalid,
  CommandNotStarted,
  FactsChanged,
  FolderTaken,
  NoLoginShell,
  ScriptUnavailable,
  StartBranchKept,
  StartBranchMissing,
  TeardownFailed,
} from "../domain/worktrees/failures.ts";
import { CleanupReport, StorageRules } from "../list/cleanup-rules.ts";
import { PageStale } from "../list/page-error.ts";
import { gitFailures, RepositoryNotFound } from "../repositories/service.ts";
import { StoreFailed } from "../stored/failures.ts";
import { MembershipId, RepositoryId, ThreadId } from "../stored/ids.ts";
import { Failure } from "../stored/repositories.ts";
import { FirstMessage, Membership, SetupNote, SetupStep, Thread } from "../stored/threads.ts";
import { AgentWorking } from "./activity-errors.ts";
import { READ_LIMITS } from "./read-limits.ts";
import { ThreadRequired, toolThreadInput } from "./tool-input.ts";

export class ThreadNotFound extends CodedError<ThreadNotFound>()("THREAD_NOT_FOUND", {
  message: "That thread isn't in Code any more.",
  guidance: "Choose another thread from Code’s list.",
  agentGuidance: "List Code’s threads with list_threads and pass a returned id.",
}) {}

export class MembershipNotFound extends CodedError<MembershipNotFound>()("MEMBERSHIP_NOT_FOUND", {
  message: "That thread no longer works in that repository.",
  guidance: "Choose a repository the thread works in.",
  agentGuidance:
    "Use read_thread, list_worktrees or read_thread_git and pass a membershipId they returned.",
}) {}

export class RepositoryNotCloned extends CodedError<RepositoryNotCloned>()(
  "REPOSITORY_NOT_CLONED",
  {
    fields: { title: Schema.String },
    message: ({ title }) => `${title} isn't cloned yet.`,
    guidance: "Wait for its clone on the Repositories page, or try it again there.",
  },
) {}

export class RepositoryInThread extends CodedError<RepositoryInThread>()("REPOSITORY_IN_THREAD", {
  fields: { title: Schema.String },
  message: ({ title }) => `This thread already works in ${title}.`,
}) {}

export class ThreadNotMade extends CodedError<ThreadNotMade>()("THREAD_NOT_MADE", {
  fields: { cause: Schema.Defect() },
  message: "Code couldn't make the thread's folder.",
}) {}

export class ScriptRunning extends CodedError<ScriptRunning>()("SCRIPT_RUNNING", {
  message: "A script is running in this worktree.",
  guidance: "Stop it, or wait for it to end, before running another.",
  agentGuidance: "Read the active script in read_thread and use stop_project_script to stop it.",
}) {}

export class ScriptNotRunning extends CodedError<ScriptNotRunning>()("SCRIPT_NOT_RUNNING", {
  message: "That project script isn't running in this worktree.",
  agentGuidance: "Read the worktree's current scriptRun in read_thread.",
}) {}

export class ScriptRepositoryRequired extends CodedError<ScriptRepositoryRequired>()(
  "SCRIPT_REPOSITORY_REQUIRED",
  {
    message: "Choose the repository whose script you want to act on.",
    agentGuidance: "Use a worktree's repositoryId from read_thread.",
  },
) {}

/** The membership's worktree isn't there to run in. */
export class WorktreeGone extends CodedError<WorktreeGone>()("WORKTREE_GONE", {
  message: "This repository's worktree isn't there.",
  guidance: "Restore the worktree, then try again.",
}) {}

export class SetupRunning extends CodedError<SetupRunning>()("SETUP_RUNNING", {
  message: "Its setup is still running.",
  guidance: "Wait for its current setup to finish before trying again.",
}) {}

export class NothingToSend extends CodedError<NothingToSend>()("NOTHING_TO_SEND", {
  message: "That message already reached the agent.",
  guidance: "Wait for a reply, or write a new message.",
  agentGuidance: "Use wait_for_thread, or send_to_thread for new work.",
}) {}

/** A thread's first message still waits for its worktree: nothing else goes
 * to its agent before it, or it would answer the later message first. */
export class FirstMessageWaiting extends CodedError<FirstMessageWaiting>()(
  "FIRST_MESSAGE_WAITING",
  {
    message: "This thread's first message hasn't reached its agent yet: it waits for its worktree.",
    guidance: "Write again once it has.",
    agentGuidance:
      "Send yours once read_thread's firstMessage is null, or send the first one now with send_now.",
  },
) {}

export class FirstMessageNotSent extends CodedError<FirstMessageNotSent>()(
  "FIRST_MESSAGE_NOT_SENT",
  {
    fields: { failure: Failure },
    message: ({ failure }) => failure.reason,
    guidance: ({ failure }) =>
      failure.guidance ?? "Read the thread's held message and try Send now again.",
  },
) {}

/** A message for a thread whose worktrees were removed waits for them to be
 * made again; one that couldn't be stops it. */
export class WorktreeNotRestored extends CodedError<WorktreeNotRestored>()(
  "WORKTREE_NOT_RESTORED",
  {
    fields: { failure: Failure },
    message: ({ failure }) => `A worktree of this thread couldn't be made again: ${failure.reason}`,
    agentGuidance:
      "The message wasn't sent. read_thread shows each worktree's setup; set_up_worktree tries one again.",
  },
) {}

export class FolderTooLarge extends CodedError<FolderTooLarge>()("FOLDER_TOO_LARGE", {
  fields: { folder: Schema.String },
  message: "This thread's folder holds more than Code reads before deleting it.",
  guidance: "Move what you want to keep out of its folder, then delete the thread again.",
  agentGuidance: `Outside its worktrees, Delete reads at most ${READ_LIMITS} to show and check what goes; \`folder\` is the thread's folder.`,
}) {}

export class ThreadSettled extends CodedError<ThreadSettled>()("THREAD_SETTLED", {
  message: "That thread is settled.",
  guidance: "Unsettle it first.",
  agentGuidance: 'Move it back with move_thread, to {"_tag":"active"}, then try again.',
}) {}

export class ThreadChanged extends CodedError<ThreadChanged>()("THREAD_CHANGED", {
  message: "This thread changed while you were deciding, so nothing was done.",
  guidance: "Look at it again.",
  agentGuidance:
    "A repository joined or left, a worktree appeared, went or changed, or the thread moved to another agent after the card was shown.",
}) {}

export class WorktreeNotKept extends CodedError<WorktreeNotKept>()("WORKTREE_NOT_KEPT", {
  message: "That worktree is no longer kept.",
  guidance: "Look at the list again.",
  agentGuidance: "Use list_worktrees to choose a kept copy and its current revision.",
}) {}

export class CloneFailed extends CodedError<CloneFailed>()("CLONE_FAILED", {
  fields: { title: Schema.String, reason: Schema.String },
  message: ({ title, reason }) => `${title} couldn't be cloned, so no thread started: ${reason}`,
  guidance: "Try the clone again; your message is still in the box.",
}) {}

export class CloneCancelled extends CodedError<CloneCancelled>()("CLONE_CANCELLED", {
  fields: { title: Schema.String },
  message: ({ title }) => `${title}'s clone was cancelled, so no thread started.`,
  guidance: "Your message is still in the box: pick where it starts, then send it again.",
}) {}

/** One engine and, with `model`, one of its models: one thread each. From
 * Matter's box, `choices` are the picker's, by option id (`model` among them). */
export const Target = Schema.Struct({
  engine: AgentEngine,
  model: Schema.optionalKey(Schema.String.check(Schema.isMaxCodePoints(512))),
  choices: Schema.optionalKey(
    Schema.Record(
      Schema.String.check(Schema.isMaxCodePoints(128)),
      Schema.String.check(Schema.isMaxCodePoints(512)),
    ),
  ),
});
export type Target = typeof Target.Type;

/** The choices the descriptor takes: the model field wins over choices.model. */
export const targetChoices = (target: Target): Readonly<Record<string, string>> => ({
  ...target.choices,
  ...(target.model === undefined ? {} : { [MODEL_OPTION]: target.model }),
});

/** How one target's thread started: each fails alone. With no target, the
 * one thread on the person's own engine. */
export const Started = Schema.Union([
  Schema.TaggedStruct("started", { target: Schema.NullOr(Target), threadId: ThreadId }),
  Schema.TaggedStruct("failed", { target: Schema.NullOr(Target), failure: Failure }),
]);
export type Started = typeof Started.Type;

/** A worktree's setup under way, for this run only: the step it is on and
 * when that step began (ms; a window counts the time on it), what the person
 * is told beside the steps, and the end of what its command has printed,
 * piece by piece as it came, so a window is sent only what is new. */
export const SettingUp = Schema.Struct({
  step: SetupStep,
  stepSince: Schema.Finite,
  ready: Schema.optionalKey(Schema.Literal(true)),
  notes: Schema.Array(SetupNote),
  output: Schema.Array(Schema.String),
});
export type SettingUp = typeof SettingUp.Type;

/** An agent this run opened, as Matter lists it now, or one Matter refused
 * to open: never stored. */
export const AgentLive = Schema.Union([
  Schema.TaggedStruct("open", {
    engine: AgentEngine,
    running: Schema.Boolean,
    /** How it stands, as Matter says it; none at rest. */
    standing: Schema.NullOr(agentStandingSchema),
    /** The model it is on, as Matter names it, following the person's
     * change; none where Matter says none. */
    model: Schema.NullOr(Schema.String),
    /** Why it can't go on, in Matter's words; its conversation says what to do. */
    problem: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("failed", { failure: Failure }),
]);
export type AgentLive = typeof AgentLive.Type;

/** An engine the person can start a thread on, as Matter lists and names
 * it, with its models. */
export const EngineChoice = Schema.Struct({
  engine: AgentEngine,
  name: Schema.String,
  models: Schema.Array(Schema.Struct({ value: Schema.String, name: Schema.String })),
});
export type EngineChoice = typeof EngineChoice.Type;

/** One row of the Worktrees list: a worktree that is there, as Git says it
 * is now. */
export const WorktreeRow = Schema.Struct({
  membershipId: MembershipId,
  threadId: ThreadId,
  /** Its thread's title and its repository's, as they are now: a settled
   * thread can be past the windows' copy of the list. */
  title: Schema.String,
  repository: Schema.String,
  branch: Schema.String,
  /** Its thread is settled and it is still there: kept, with Delete now. */
  kept: Schema.Boolean,
  /** A subagent's own: the subagent's name. */
  subagent: Schema.optionalKey(Schema.String),
  /** What cleanup will do with it, by the person's rules; none when no rule
   * takes it. */
  cleanup: Schema.NullOr(Schema.String),
  facts: Schema.Union([
    Schema.TaggedStruct("read", {
      changed: Schema.Int,
      untracked: Schema.Int,
      /** Commits on no branch, tag or remote, which go with the worktree. */
      loose: Schema.Int,
      ignored: Schema.Int,
      settling: Schema.Literals(["removes", "keeps"]),
      /** What Delete now is bound to, on a row it can delete (`kept`). */
      revision: Schema.optionalKey(Schema.String),
    }),
    Schema.TaggedStruct("unread", { failure: Failure }),
  ]),
});
export type WorktreeRow = typeof WorktreeRow.Type;

export const WorktreeListed = Schema.Struct({
  ...WorktreeRow.fields,
  size: Schema.Struct({ bytes: Schema.Finite, complete: Schema.Boolean }),
});

const thread = { threadId: ThreadId };
const membership = { membershipId: MembershipId };

/** The branch on origin a worktree starts from, as a call names it. */
export const StartBranch = Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(255));

/** Repositories one start takes beside its first. */
export const MORE_REPOSITORIES = 50;

/** What an agent's start of threads takes (`thread-list.startThread`). */
export const startInput = {
  /** The repository it starts in; none for a scratch thread. */
  repositoryId: Schema.NullOr(RepositoryId).annotate({
    description: "Clone to use, or null for a folder without Git.",
  }),
  message: Schema.Trimmed.check(
    Schema.isMinCodePoints(1),
    Schema.isMaxCodePoints(AGENT_MESSAGE_MAX),
  ).annotate({ description: "First message as the person." }),
  targets: Schema.optionalKey(
    Schema.Array(Target).check(Schema.isMaxLength(8)).annotate({
      description: "One thread per engine and model. Omit for the person's engine.",
    }),
  ),
  branch: Schema.optionalKey(
    StartBranch.annotate({
      description: "Origin branch to start from and target. Defaults to the default branch.",
    }),
  ),
  more: Schema.optionalKey(
    Schema.Array(RepositoryId).check(Schema.isMaxLength(MORE_REPOSITORIES)).annotate({
      description: "Other clones, from list_repositories. Each starts on its default branch.",
    }),
  ),
};

const deleteWorktreeFailures = [
  WorktreeNotKept,
  SetupRunning,
  FactsChanged,
  FolderTaken,
  TeardownFailed,
  WorktreeMoved,
  OperationUnfinished,
  NoLoginShell,
  CommandNotStarted,
  StoreFailed,
  ...gitFailures,
  AgentWorking,
  ThreadChanged,
  ThreadNotFound,
] as const;

const scriptName = Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(60));
const projectScriptInput = {
  ...toolThreadInput,
  repositoryId: Schema.optionalKey(
    RepositoryId.annotate({ description: "From read_thread for multiple repos." }),
  ),
  name: scriptName.annotate({ description: "Name in .matter/code.json." }),
};
const projectScriptFailures = [
  ThreadNotFound,
  ThreadRequired,
  ScriptRepositoryRequired,
  MembershipNotFound,
  StoreFailed,
];

export const ScriptRun = Schema.Struct({
  name: Schema.String,
  running: Schema.Boolean,
  code: Schema.NullOr(Schema.Int),
  output: Schema.String.annotate({ description: "The tail of the script's output." }),
  failure: Schema.NullOr(Schema.String),
});

export const threadsService = defineService("threads", {
  deleted: Schema.Array(ThreadId),
  /** Every thread, in the list's order, as Code keeps them. */
  threads: Schema.Array(Thread),
  /** The setups running now, by membership. */
  settingUp: Schema.Record(MembershipId, SettingUp),
  /** The agents this run opened, by key (a thread's `agentKey`), as Matter
   * has them. */
  agents: Schema.Record(Schema.String, AgentLive),
  /** The first send from Matter's box on the start page: the person's whole
   * message, its context and attachments too, to each target (the first with
   * the picker's choices). A thread per target, and in a repository its
   * membership, the message reaching each agent once its worktree is ready
   * (an agent starts threads with `thread-list.startThread`). A repository
   * still cloning holds it until its clone ends; refused when the clone fails
   * or the person cancels it. */
  begin: {
    input: {
      repositoryId: Schema.NullOr(RepositoryId),
      message: FirstMessage,
      targets: Schema.Array(Target).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
      /** The branch on origin it starts from; left out, the default branch. */
      branch: Schema.optionalKey(StartBranch),
      /** More cloned repositories it works in too, each from its default branch. */
      more: Schema.optionalKey(
        Schema.Array(RepositoryId).check(Schema.isMaxLength(MORE_REPOSITORIES)),
      ),
    },
    output: Schema.Array(Started),
    errors: [
      RepositoryNotFound,
      RepositoryNotCloned,
      CloneFailed,
      CloneCancelled,
      StartBranchMissing,
      ...gitFailures,
      StoreFailed,
    ],
    // A repository still cloning holds the send until its clone ends.
    timeout: "1 hour",
  },
  /** How many sends from the box wait for each repository's clone, now. */
  waitingForClone: Schema.Record(RepositoryId, Schema.Int),
  /** The engine and its choices (its model, its effort) the person last
   * started a thread on from the box: what the box opens with. One for Code,
   * whatever the repository; "Run on another model"'s targets aren't it. */
  lastTarget: Schema.NullOr(
    Schema.Struct({
      engine: AgentEngine,
      choices: Schema.Record(
        Schema.String.check(Schema.isMaxLength(128)),
        Schema.String.check(Schema.isMaxLength(512)),
      ),
    }),
  ),
  /** The thread is shown: its agent is opened for its conversation, and a
   * worktree that went missing from an unsettled thread is made again at its
   * path, as a setup the thread shows. */
  open: { input: thread, errors: [ThreadNotFound, StoreFailed] },
  /** A second membership, or a scratch thread's first, its worktree
   * starting from `branch` on origin; left out, the default branch. */
  addRepository: {
    input: { ...thread, repositoryId: RepositoryId, branch: Schema.optionalKey(StartBranch) },
    output: Membership,
    errors: [
      ThreadNotFound,
      RepositoryNotFound,
      RepositoryNotCloned,
      RepositoryInThread,
      ThreadChanged,
      ThreadSettled,
      StartBranchMissing,
      ...gitFailures,
      StoreFailed,
    ],
  },
  addToThread: {
    input: {
      threadId: Schema.optionalKey(ThreadId.annotate({ description: "Omit for your own thread." })),
      repositoryId: RepositoryId.annotate({
        description: "From list_repositories.",
      }),
      branch: Schema.optionalKey(
        StartBranch.annotate({
          description: "Origin branch to start from and target. Defaults to the default branch.",
        }),
      ),
      newBranch: Schema.optionalKey(
        StartBranch.annotate({
          description: "The new branch's whole name. Omit for one from the thread's title.",
        }),
      ),
    },
    output: Membership,
    errors: [
      ThreadNotFound,
      ThreadSettled,
      ThreadChanged,
      RepositoryNotFound,
      RepositoryNotCloned,
      RepositoryInThread,
      StartBranchMissing,
      BranchInvalid,
      BranchExists,
      ...gitFailures,
      StoreFailed,
    ],
    permission: "message-threads",
    tool: {
      title: "Add a repository to a Code thread",
      description:
        "Adds a repository worktree to a thread after approval. Check setup with read_thread.",
      asks: true,
    },
  },
  /** Try again, or Restore: makes the worktree if it isn't there (never
   * made, removed, or gone missing), then runs its repository's setup. */
  runSetup: { input: membership, errors: [MembershipNotFound, SetupRunning, StoreFailed] },
  /** The scripts its repository's `.matter/code.json` names (T3's project
   * scripts), and whether that file is trusted as it is now. */
  scripts: {
    input: membership,
    output: Schema.Struct({ trusted: Schema.Boolean, names: Schema.Array(Schema.String) }),
    errors: [MembershipNotFound, WorktreeGone, StoreFailed, ...gitFailures],
  },
  /** Runs one of them in the worktree, as trusted now: one at a time each worktree. */
  runScript: {
    input: { ...membership, name: scriptName },
    errors: [
      MembershipNotFound,
      WorktreeGone,
      ScriptRunning,
      ScriptUnavailable,
      StoreFailed,
      ...gitFailures,
    ],
  },
  /** Stops the script running in the worktree, and all it started. */
  stopScript: { input: membership, errors: [MembershipNotFound, StoreFailed] },
  runProjectScript: {
    timeout: "1 hour",
    input: {
      ...projectScriptInput,
      background: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: "For a server or watcher: answers after five seconds and leaves it running.",
        }),
      ),
    },
    output: Schema.Struct({
      ...ScriptRun.fields,
      /** What a run without an exit code means for the caller. */
      note: Schema.optionalKey(Schema.String),
    }),
    errors: [
      ...projectScriptFailures,
      WorktreeGone,
      ScriptRunning,
      ScriptUnavailable,
      ...gitFailures,
    ],
    permission: "change-threads",
    tool: {
      title: "Run a project script",
      describes: true,
      description:
        "Runs a trusted worktree script with its PORT and answers with its exit code and output's tail.",
    },
  },
  stopProjectScript: {
    input: projectScriptInput,
    output: Schema.Struct({ stopped: Schema.Literal(true), nextStep: Schema.String }),
    errors: [...projectScriptFailures, ScriptNotRunning],
    permission: "change-threads",
    tool: {
      title: "Stop a project script",
      describes: true,
      description:
        "Stops a named worktree script and its processes. Read its output with read_thread.",
    },
  },
  /** Each worktree's script, running or as it last ended this run: the end
   * of what it printed. */
  scriptRuns: Schema.Record(MembershipId, ScriptRun),
  /** Sends the first message now, without waiting for the worktree. */
  sendHeld: {
    input: thread,
    errors: [ThreadNotFound, NothingToSend, FirstMessageNotSent, StoreFailed, ThreadRequired],
  },
  sendNow: {
    input: toolThreadInput,
    errors: [ThreadNotFound, ThreadRequired, NothingToSend, FirstMessageNotSent, StoreFailed],
    permission: "start-threads",
    tool: {
      title: "Send a held first message now",
      describes: true,
      description:
        "Sends a held first message before setup ends. Follow the turn with wait_for_thread.",
    },
  },
  setUpWorktree: {
    input: {
      ...membership,
      branch: Schema.optionalKey(
        StartBranch.annotate({
          description: "Origin branch for a missing worktree. Omit to keep its start.",
        }),
      ),
    },
    output: Schema.Struct({ started: Schema.Literal(true) }),
    errors: [
      MembershipNotFound,
      SetupRunning,
      StartBranchMissing,
      StartBranchKept,
      ...gitFailures,
      StoreFailed,
    ],
    permission: "change-threads",
    tool: {
      title: "Set up a worktree again",
      describes: true,
      description: "Starts setup again or recreates a missing worktree. Check read_thread.",
    },
  },
  /** The engines the person can start a thread on now, as Matter lists
   * them, each with its models. */
  engines: { output: Schema.Array(EngineChoice) },
  /** The Worktrees list, read from Git now. */
  worktrees: { output: Schema.Array(WorktreeRow), errors: [StoreFailed] },
  /** How much disk a worktree takes, ignored files included; none for one
   * that is no longer there. */
  worktreeSize: {
    input: membership,
    output: Schema.NullOr(
      Schema.Struct({
        bytes: Schema.Finite,
        /** False when the folder was too large to measure whole. */
        complete: Schema.Boolean,
      }),
    ),
    errors: [MembershipNotFound, StoreFailed],
  },
  listWorktrees: {
    input: {
      cursor: Schema.optionalKey(
        Schema.String.check(Schema.isMaxCodePoints(512)).annotate({
          description: "Previous page's next.",
        }),
      ),
    },
    output: Schema.Struct({
      worktrees: Schema.Array(WorktreeListed),
      next: Schema.NullOr(Schema.String),
      more: Schema.Int,
    }),
    errors: [StoreFailed, PageStale],
    tool: {
      title: "List Code's worktrees",
      description:
        "Lists worktrees, size and changes. A kept one has the revision delete_worktree takes.",
      read: true,
    },
  },
  removeKeptWorktree: {
    input: { ...membership, revision: Schema.String },
    errors: deleteWorktreeFailures,
    timeout: "1 hour",
  },
  /** The person's cleanup rules (Settings → Storage). */
  storageRules: StorageRules,
  setStorageRules: { input: { rules: StorageRules }, errors: [] },
  /** What the last cleanup run did; none before the first. */
  cleanupReport: Schema.NullOr(CleanupReport),
  /** Clean up now, the person's press: one run with their rules. */
  cleanUpNow: { output: CleanupReport, errors: [StoreFailed], timeout: "1 hour" },
  cleanUpWorktrees: {
    output: CleanupReport,
    errors: [StoreFailed],
    permission: "change-threads",
    timeout: "1 hour",
    tool: {
      title: "Clean up worktrees",
      description:
        "Runs Code's storage cleanup now with the person's rules, after approval. Answers what it removed, kept or failed to remove, and the space freed.",
      asks: true,
      destructive: true,
    },
  },
  /** Delete now: removes a kept worktree, changes and all, if it is still
   * as the list showed it (`WORKTREE_CHANGED` otherwise), after its
   * repository's teardown. */
  deleteWorktree: {
    input: { ...membership, revision: Schema.String },
    errors: deleteWorktreeFailures,
    permission: "change-threads",
    timeout: "1 hour",
    tool: {
      title: "Delete a kept worktree",
      description: "Deletes a settled thread's kept worktree after approval. Check list_worktrees.",
      asks: true,
      destructive: true,
    },
  },
});
