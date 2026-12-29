// What a thread holds beside it, as its panel reads it: any live item of
// another quark, kept by Matter's reference as received, or a video file by
// its path, put there by the person or by an agent. The person's methods and the agent's tool call one
// owner (`holds.ts`); only the tool waits for its allowed action. The window
// imports this file: no Node here.
import {
  CodedError,
  DependencyUnavailable,
  defineService,
  GluonGone,
  GluonKindUnknown,
  gluonRefSchema,
} from "@matter/sdk";
import * as Schema from "effect/Schema";
import { StoreFailed } from "../stored/failures.ts";
import { HELD_MOST, HeldByThread } from "../stored/holds.ts";
import { ThreadId } from "../stored/ids.ts";
import { ThreadNotFound } from "../threads/service.ts";
import { ThreadRequired, toolThreadInput } from "../threads/tool-input.ts";

/** Browser refused to open the page: its own failure, kept whole. Its code
 * is `refused` (WEB_SITE_DENIED, DECLINED, …); its words and its next steps,
 * the person's and the agent's, are Browser's. (The window may read no
 * value of Browser's contract, so Code can't declare Browser's own classes.) */
export class PageNotOpened extends CodedError<PageNotOpened>()("PAGE_NOT_OPENED", {
  fields: {
    refused: Schema.String,
    said: Schema.String,
    step: Schema.optionalKey(Schema.String),
    agentStep: Schema.optionalKey(Schema.String),
  },
  unsent: ["said", "step", "agentStep"],
  message: ({ said }) => said,
  guidance: ({ step }) => step,
  agentGuidance: ({ agentStep }) => agentStep,
}) {}

/** An agent's allowed action went off while Browser opened its page: the
 * tab is open, the agent's, and not beside the thread. Browser closes no tab
 * for an agent, so the agent is told which it is. */
export class TabLeftOpen extends CodedError<TabLeftOpen>()("TAB_LEFT_OPEN", {
  fields: { permission: Schema.String, tab: Schema.String },
  message: "This action was turned off while the page opened: it stays open in Browser.",
  guidance: "Turn it on in Code's settings to allow it.",
  agentGuidance: ({ permission, tab }) =>
    `"${permission}" is off for Code; ask the person to turn it on. The page stays open as your Browser tab ${tab}: once it's on, show it with gluon { quark: browser, kind: tab, id: ${tab} }.`,
}) {}

/** An address as the person types it, or an agent gives it. */
const Address = Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(8_192));

/** Matter's own name for an item (`gluonKey`). */
const GluonKey = Schema.String.check(Schema.isMinCodePoints(1)).check(
  Schema.isMaxCodePoints(2_048),
);

export class HoldsFull extends CodedError<HoldsFull>()("HOLDS_FULL", {
  message: `This thread holds ${HELD_MOST} items, as many as it can.`,
  guidance: "Let one go first.",
}) {}

/** An agent's call named more than one of an address, a gluon and a video, or none. */
export class AddressOrGluon extends CodedError<AddressOrGluon>()("ADDRESS_OR_GLUON", {
  message: "Give an address, a gluon or a video, one of them.",
}) {}

/** An agent's video wasn't an absolute path with a video's extension. */
export class NotAVideo extends CodedError<NotAVideo>()("NOT_A_VIDEO", {
  message: "That isn't the absolute path of a video file.",
  guidance: "Give an absolute path ending in .webm, .mp4 or .mov.",
}) {}

/** A video file's path, as an agent gives it: no longer than an item's id,
 * which `arrange_beside_thread` names it by. */
const VideoPath = Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(512));

/** An item beside a thread, by its owner's id: what an agent names one by. */
const NamedItem = Schema.Struct({
  quark: Schema.String.check(Schema.isMaxCodePoints(64)),
  kind: Schema.String.check(Schema.isMaxCodePoints(64)),
  id: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(512)),
});
export type Named = typeof NamedItem.Type;

/** An item a thread holds, as an agent reads it. */
const Beside = Schema.Struct({
  quark: Schema.String,
  kind: Schema.String,
  id: Schema.String,
  title: Schema.String,
});

/** An agent named an item the thread doesn't hold. */
export class NotBeside extends CodedError<NotBeside>()("NOT_BESIDE", {
  fields: { item: Schema.String },
  message: ({ item }) => `The thread doesn't hold ${item}.`,
  agentGuidance:
    "Name the items show_beside_thread or arrange_beside_thread answered in holds; add one with show_beside_thread.",
}) {}

/** A page opened for a thread: Browser's tab, held, or none without Browser. */
export const Opened = Schema.Struct({
  address: Schema.String,
  gluon: Schema.NullOr(gluonRefSchema),
});
export type Opened = typeof Opened.Type;

const opening = [
  ThreadNotFound,
  StoreFailed,
  HoldsFull,
  PageNotOpened,
  GluonGone,
  DependencyUnavailable,
] as const;

export const holdsService = defineService("holds", {
  /** What each thread holds; one not listed holds nothing. */
  holds: HeldByThread,
  /** Holds an item the person picked (Add from a quark), as Matter gave it, and puts it in front. */
  hold: {
    input: { threadId: ThreadId, gluon: gluonRefSchema },
    errors: [ThreadNotFound, StoreFailed, HoldsFull],
  },
  /** Lets an item go: the thread no longer holds it. The item stays its owner's. */
  letGo: {
    input: { threadId: ThreadId, key: GluonKey },
    errors: [ThreadNotFound, StoreFailed],
  },
  /** What the person changed in the list of what the thread holds: of the
   * items they saw (`seen`), the ones left out of `next` are let go, and
   * `next` is the order. One held since they looked stays, after them. */
  arrange: {
    input: {
      threadId: ThreadId,
      seen: Schema.Array(GluonKey).check(Schema.isMaxLength(HELD_MOST)),
      next: Schema.Array(GluonKey).check(Schema.isMaxLength(HELD_MOST)),
    },
    errors: [ThreadNotFound, StoreFailed],
  },
  /** Opens what the person typed as a tab of Browser's and holds it in front:
   * `localhost:4173` reads as `http://localhost:4173`. Without Browser, no
   * gluon, and the window opens the address in the system's browser. */
  openPage: {
    input: { threadId: ThreadId, address: Address },
    output: Opened,
    errors: opening,
  },
  showBesideThread: {
    input: {
      ...toolThreadInput,
      address: Schema.optionalKey(
        Address.annotate({
          description: "HTTP(S) page or local address, like localhost:4173.",
        }),
      ),
      gluon: Schema.optionalKey(
        NamedItem.annotate({
          description: "Quark, kind and id from matter_gluons or the item's tool.",
        }),
      ),
      video: Schema.optionalKey(
        VideoPath.annotate({
          description: "Absolute path of a .webm, .mp4 or .mov, like matter_record's.",
        }),
      ),
    },
    output: Schema.Struct({
      held: Beside,
      /** Everything the thread holds now, in its order. */
      holds: Schema.Array(Beside),
    }),
    errors: [...opening, ThreadRequired, AddressOrGluon, NotAVideo, GluonKindUnknown, TabLeftOpen],
    permission: "change-threads",
    tool: {
      title: "Show beside a Code thread",
      describes: true,
      description:
        "Opens a page, or holds a quark item or video file, beside a thread. Use its id with its quark's tools.",
      outside: true,
    },
  },
  arrangeBesideThread: {
    input: {
      ...toolThreadInput,
      keep: Schema.optionalKey(
        Schema.Array(NamedItem).check(Schema.isMaxLength(HELD_MOST)).annotate({
          description: "Keep these first, in order, by holds id.",
        }),
      ),
      letGo: Schema.optionalKey(
        Schema.Array(NamedItem).check(Schema.isMaxLength(HELD_MOST)).annotate({
          description: "Release these holds. Their items stay open.",
        }),
      ),
    },
    output: Schema.Struct({ holds: Schema.Array(Beside) }),
    errors: [ThreadNotFound, ThreadRequired, StoreFailed, NotBeside],
    permission: "change-threads",
    tool: {
      title: "Arrange beside a Code thread",
      describes: true,
      description: "Reorders or releases held items. Add one with show_beside_thread.",
    },
  },
});
