import { CodedError } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const ConversationMessage = Schema.Struct({
  id: Schema.String,
  at: Schema.Finite,
  from: Schema.String,
  text: Schema.String,
});
export type ConversationMessage = typeof ConversationMessage.Type;

export const ConversationRead = Schema.Struct({
  messages: Schema.Array(ConversationMessage),
  before: Schema.NullOr(Schema.Int).annotate({
    description: "Read the earlier messages by passing this as before; null is the beginning.",
  }),
});

export class ConversationMessageTooLarge extends CodedError<ConversationMessageTooLarge>()(
  "CONVERSATION_MESSAGE_TOO_LARGE",
  {
    fields: { messageId: Schema.String },
    message: "One message is too long for a whole-message page.",
    guidance: "Open the thread's conversation to read that message.",
  },
) {}

export const WaitingFor = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    kind: Schema.Literals(["question", "approval"]),
    title: Schema.String,
    // Keys, kinds, labels and option values stay whole; descriptions may
    // be shortened, marked [truncated]. An oversized question says so.
    question: Schema.optionalKey(
      Schema.Struct({
        message: Schema.optionalKey(Schema.String),
        fields: Schema.Array(Schema.Unknown),
      }).annotate({
        description:
          "Only on the engine's own question: its fields by key, kind and options. Descriptions may be marked [truncated]; an oversized question gives recovery.",
      }),
    ),
  }),
);

export const ThreadWaited = Schema.Struct({
  reason: Schema.Literals(["done", "waits", "failed", "still working", "nothing ran"]).annotate({
    description:
      "nothing ran: no message or turn yet to wait for; send_to_thread gives the thread work.",
  }),
  messageId: Schema.NullOr(Schema.String),
  turnId: Schema.NullOr(Schema.String),
  outcome: Schema.NullOr(Schema.Literals(["completed", "cancelled", "interrupted", "failed"])),
  waitingFor: WaitingFor,
  problem: Schema.NullOr(Schema.String),
  lastReply: Schema.NullOr(Schema.Struct({ text: Schema.String, truncated: Schema.Boolean })),
  note: Schema.String,
});
