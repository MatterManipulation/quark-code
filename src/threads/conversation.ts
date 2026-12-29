// Journal reads and one event-driven wait. Matter owns task delivery and cancellation.
import {
  AGENT_STANDS_ON_PERSON,
  type AgentEntry,
  type AgentJournal,
  type AgentState,
  agentStandingOf,
} from "@matter/sdk";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { Thread } from "../stored/threads.ts";
import { type HeldAgent, ThreadAgents } from "./agents.ts";
import {
  ConversationMessage,
  ConversationMessageTooLarge,
  type ThreadWaited,
} from "./conversation-shapes.ts";
import { boundedText } from "./text.ts";
import { Threads } from "./threads.ts";

const PAGE_BYTES = 48 * 1024;
const LAST_REPLY_BYTES = 8 * 1024;
// Together, question payloads get 16 KiB: read_thread also reserves 8 KiB
// for its held message and 16 KiB for setup output, under Matter's 64 KiB.
const QUESTION_BYTES = 16 * 1024;
/** How many open questions carry their fields: the budget is theirs to share,
 * so the fallback's own words always fit a share. */
const QUESTIONS_DETAILED = 8;
const shortDescription = (value: string, bytes: number) => {
  const bounded = boundedText(value, bytes);
  return bounded.truncated ? `${bounded.text} [truncated]` : value;
};

export const waitingForOf = (waiting: AgentState["waiting"]) => {
  const detailed = waiting
    .filter((each) => each.kind === "question" && each.question !== undefined)
    .slice(0, QUESTIONS_DETAILED);
  const budget = Math.floor(QUESTION_BYTES / Math.max(1, detailed.length));
  return waiting.map((each) => {
    if (each.kind !== "question" || each.question === undefined) return each;
    // Past the first few, a question is listed by its id and title alone.
    if (!detailed.includes(each)) {
      const { question: _details, ...listed } = each;
      return listed;
    }
    const original = each.question;
    const sizeOf = (question: typeof original) => Buffer.byteLength(JSON.stringify(question));
    if (sizeOf(original) <= budget) return each;
    const descriptions =
      Number(original.message !== undefined) +
      original.fields.reduce(
        (count, field) =>
          count +
          Number(field.description !== undefined) +
          ("options" in field
            ? field.options.filter((option) => option.description !== undefined).length
            : 0),
        0,
      );
    const questionWith = (bytes: number) => ({
      ...original,
      ...(original.message === undefined
        ? {}
        : { message: shortDescription(original.message, bytes) }),
      fields: original.fields.map((field) => ({
        ...field,
        ...(field.description === undefined
          ? {}
          : { description: shortDescription(field.description, bytes) }),
        ...("options" in field
          ? {
              options: field.options.map((option) => ({
                ...option,
                ...(option.description === undefined
                  ? {}
                  : { description: shortDescription(option.description, bytes) }),
              })),
            }
          : {}),
      })),
    });
    // First reserve the fields and cut marks whole, then share the remaining
    // JSON bytes across descriptions. Keys and answer values are never cut.
    const minimum = sizeOf(questionWith(0));
    return {
      ...each,
      question:
        minimum <= budget
          ? questionWith(Math.floor((budget - minimum) / Math.max(1, descriptions)))
          : {
              fields: [],
              message:
                "Question too large to show here. The person can answer it on its card, or use stop_thread then send_to_thread; answer_thread_question still takes known field keys and values.",
            },
    };
  });
};

// End just before the method's one-hour deadline, leaving time for its answer to cross.
export const WAIT_MS = 3_599_000;
const messageJson = Schema.encodeSync(Schema.fromJsonString(ConversationMessage));

const messageOf = (entry: AgentEntry): ConversationMessage | undefined => {
  if (entry.kind === "message")
    return {
      id: entry.id,
      at: entry.at,
      // What a quark passed on reads as its writer, in Matter's words.
      from: entry.writer ?? (entry.from.kind === "agent" ? entry.from.name : entry.from.kind),
      text: entry.text,
    };
  if (entry.kind === "reply" && entry.parent === undefined)
    return { id: entry.id, at: entry.at, from: "agent", text: entry.text };
  return undefined;
};

export const readConversation = Effect.fn(function* (agent: HeldAgent, before?: number) {
  const messages: ConversationMessage[] = [];
  for (let page = 0; ; page += 1) {
    const entries = yield* agent.read(page);
    for (const entry of entries) {
      const message = messageOf(entry);
      if (message !== undefined) messages.push(message);
    }
    if (entries.length < 100 || (before !== undefined && messages.length >= before)) break;
  }
  const end = Math.min(before ?? messages.length, messages.length);
  let start = end;
  let bytes = 2;
  while (start > 0) {
    const message = messages[start - 1];
    if (message === undefined) break;
    const size = Buffer.byteLength(messageJson(message)) + 1;
    if (bytes + size > PAGE_BYTES) {
      if (start === end && message !== undefined)
        return yield* new ConversationMessageTooLarge({ messageId: message.id });
      break;
    }
    bytes += size;
    start -= 1;
  }
  return { messages: messages.slice(start, end), before: start > 0 ? start : null };
});

const replyOf = (journal: AgentJournal, turnId: string | null) => {
  if (turnId === null) return null;
  const reply = journal.entries.findLast(
    (entry) => entry.kind === "reply" && entry.turn === turnId && entry.parent === undefined,
  );
  if (reply?.kind !== "reply") return null;
  return boundedText(reply.text, LAST_REPLY_BYTES);
};

/** What a wait follows: a message to its turn, a turn, or a turn that runs
 * before its start is in the journal (Matter says running first), whose
 * identity the next frames bring. None: nothing has run. */
type WaitTarget =
  | { readonly messageId: string }
  | { readonly turnId: string }
  | { readonly unstarted: true }
  | null;

const rootEnd = (entries: readonly AgentEntry[], turnId: string | undefined) =>
  turnId === undefined
    ? undefined
    : entries.find(
        (entry) => entry.kind === "turn" && entry.id === turnId && entry.agent === undefined,
      );

/** A send is acknowledged only after Matter kept its message. The journal's
 * delivery names its turn; an idle state alone never answers a pending message. */
const targetOf = ({ state, entries }: AgentJournal, thread?: Thread): WaitTarget => {
  if (thread?.held != null) return { messageId: thread.held.message.id };
  // `to` names the receiving engine on quark messages, not a child agent.
  const message = entries.findLast((entry) => entry.kind === "message");
  if (message?.kind === "message") {
    const turn = "turn" in message.delivery ? message.delivery.turn : undefined;
    if (!state.running || rootEnd(entries, turn) === undefined) return { messageId: message.id };
  }
  const start = entries.findLast((entry) => entry.kind === "start" && entry.agent === undefined);
  if (start?.kind === "start" && rootEnd(entries, start.turn) === undefined)
    return { turnId: start.turn };
  // Running, and every turn the journal names has ended: the one that runs
  // isn't recorded yet. An ended one is never taken for it.
  if (state.running) return { unstarted: true };
  if (message?.kind === "message") return { messageId: message.id };
  const end = entries.findLast((entry) => entry.kind === "turn" && entry.agent === undefined);
  return end?.kind === "turn" ? { turnId: end.id } : null;
};

export const waitedOf = (
  journal: AgentJournal,
  thread?: Thread,
  target: WaitTarget = targetOf(journal, thread),
): typeof ThreadWaited.Type => {
  const { state, entries } = journal;
  const messageId = target !== null && "messageId" in target ? target.messageId : null;
  const message = messageId === null ? undefined : entries.find((entry) => entry.id === messageId);
  const delivery = message?.kind === "message" ? message.delivery : undefined;
  const turnId =
    target !== null && "turnId" in target
      ? target.turnId
      : delivery !== undefined && "turn" in delivery
        ? (delivery.turn ?? null)
        : null;
  const end = rootEnd(entries, turnId ?? undefined);
  const outcome = end?.kind === "turn" ? end.outcome : null;
  // A failed setup stops the thread only while its first message waits for it:
  // once the agent has the message, its turn goes on whatever a setup did.
  const setup =
    thread?.held == null
      ? undefined
      : thread.repositories.find(
          (each) => each.setup?._tag === "failed" && each.setup.ready !== true,
        )?.setup;
  const problem =
    end?.kind === "turn"
      ? end.outcome === "failed"
        ? (end.reason ??
          journal.failure?.message ??
          state.journalProblem ??
          state.problem ??
          "The thread's turn failed.")
        : null
      : (journal.failure?.message ??
        state.journalProblem ??
        state.problem ??
        thread?.held?.failure?.reason ??
        (setup?._tag === "failed" ? setup.failure.reason : null) ??
        (delivery?.state === "rejected"
          ? (delivery.reason ?? "The message was rejected.")
          : delivery?.state === "dropped" || delivery?.state === "returning"
            ? "The message was taken back before a turn answered it."
            : null));
  const standing = agentStandingOf(state);
  const waits = end === undefined && standing !== undefined && AGENT_STANDS_ON_PERSON.has(standing);
  return {
    reason:
      problem !== null
        ? "failed"
        : end !== undefined
          ? "done"
          : waits
            ? "waits"
            : target !== null || state.running || thread?.held != null
              ? "still working"
              : // No message, no turn, nothing held: there is nothing to have ended.
                "nothing ran",
    messageId,
    turnId,
    outcome,
    waitingFor: end === undefined ? waitingForOf(state.waiting) : [],
    problem,
    lastReply: replyOf(journal, turnId),
    note: "Cancelling this wait does not stop the thread. A truncated reply is marked; read_thread_conversation reads whole messages.",
  };
};

export const waitForThread = Effect.fn(function* (thread: Thread) {
  const agents = yield* ThreadAgents;
  const threads = yield* Threads;
  return yield* agents.use(thread, (agent) =>
    Effect.gen(function* () {
      let latest: typeof ThreadWaited.Type | undefined;
      let target: WaitTarget | undefined;
      const ended = Stream.zipLatest(agent.changes, threads.state.changes).pipe(
        Stream.mapEffect(([{ value }, shown]) =>
          Effect.gen(function* () {
            const current =
              shown.find((each) => each.id === thread.id) ?? (yield* threads.find(thread.id));
            if (target === undefined || (target !== null && "unstarted" in target))
              target = targetOf(value, thread);
            latest = waitedOf(value, current, target);
            return latest;
          }),
        ),
        Stream.filter((answer) => answer.reason !== "still working"),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      return yield* ended.pipe(
        Effect.timeoutOrElse({
          duration: WAIT_MS,
          orElse: () =>
            latest === undefined
              ? Effect.die(new Error("Matter supplied no journal during the wait."))
              : Effect.succeed(latest),
        }),
      );
    }),
  );
});
