// Where a thread stands, as its row says it and an agent reads it: worked out
// from Matter's word on its agent, its turn as Code saw it this run, and how
// its worktrees' setups last ended. Nothing here is stored. No Node here:
// the window reads this too.
import {
  AGENT_STANDING_WORDS,
  AGENT_STANDS_ON_PERSON,
  type AgentStanding,
  type AgentStatus,
  agentEngineName,
  agentStandingSchema,
} from "@matter/sdk";
import * as Schema from "effect/Schema";
import type { Thread } from "../stored/threads.ts";
import type { AgentLive } from "../threads/service.ts";

/** An agent's turn as Code saw it this run: how it stands (Matter's word,
 * `AgentStatus.standing`) and since when (none when it stood so before Code
 * first heard of it), or one that ended and that the person hasn't looked at
 * since. */
export const TurnLive = Schema.Union([
  Schema.TaggedStruct("at", {
    standing: agentStandingSchema,
    since: Schema.NullOr(Schema.Finite),
    /** When Code first saw it stand so, where it stood so before Code could
     * see when: what a snooze after it is weighed against, so a question
     * already waiting when Code starts can still be snoozed to later. */
    seen: Schema.optionalKey(Schema.Finite),
  }),
  Schema.TaggedStruct("done", { at: Schema.Finite }),
]);
export type TurnLive = typeof TurnLive.Type;

/** What Code has heard of Matter's list: the agents it listed, and each
 * one's turn. */
export interface Heard {
  readonly listed: ReadonlySet<string>;
  readonly turns: Readonly<Record<string, TurnLive>>;
}

export const NOTHING_HEARD: Heard = { listed: new Set(), turns: {} };

/** Each agent's turn once Matter's list changed at `now`: a standing starts
 * as an agent is listed standing otherwise, and ends, unseen, as it is listed
 * at rest. One first listed so stood before Code could see when. An agent not
 * listed is at rest (Matter lists only those this run opened): an end of its
 * not looked at stays, as a thread marked unread whose agent this run never
 * opened, and its work under way is gone. */
export const turnsAfter = (
  before: Heard,
  statuses: ReadonlyMap<string, AgentStatus>,
  now: number,
): Heard => {
  const turns: Record<string, TurnLive> = {};
  for (const [key, { standing }] of statuses) {
    const was = before.turns[key];
    if (standing !== undefined)
      turns[key] =
        was?._tag === "at" && was.standing === standing
          ? was
          : before.listed.has(key)
            ? { _tag: "at", standing, since: now }
            : { _tag: "at", standing, since: null, seen: now };
    else if (was?._tag === "at") turns[key] = { _tag: "done", at: now };
    else if (was !== undefined) turns[key] = was;
  }
  for (const [key, was] of Object.entries(before.turns))
    if (!statuses.has(key) && was._tag === "done") turns[key] = was;
  return { listed: new Set(statuses.keys()), turns };
};

/** Whether a turn is with the person: it ended, or it stands on them, failed
 * or has a plan for them. */
const withPerson = (turn: TurnLive | undefined): turn is TurnLive =>
  turn !== undefined && (turn._tag === "done" || !AT_WORK.has(turn.standing));
/** What a turn is now, to tell one change from none: ended, or how it stands. */
export const turnNow = (turn: TurnLive | undefined) =>
  turn === undefined ? undefined : turn._tag === "done" ? "done" : turn.standing;

/** The agents whose thread came back to the person from one hearing to the
 * next: a turn of theirs ended, or they began to stand on the person. Only
 * what Code saw happen: an agent first heard of already so came back before
 * Code could see when. */
export const returnedBetween = (before: Heard, after: Heard): readonly string[] =>
  Object.entries(after.turns).flatMap(([key, turn]) =>
    withPerson(turn) && turnNow(before.turns[key]) !== turnNow(turn) && before.listed.has(key)
      ? [key]
      : [],
  );

/** The standings at work: the agent works, connects, or waits on its own work. */
export const AT_WORK: ReadonlySet<AgentStanding> = new Set(["working", "connecting", "waiting"]);

/** A row's status: Matter's standing with since when, a failure with why,
 * or Completed for a turn that ended unseen; none at rest. */
export type Status =
  | {
      readonly kind: "failed";
      readonly why: string;
      /** Since when, where Code saw Matter list it failed (T3's failure edge). */
      readonly since?: number;
    }
  | {
      readonly kind: Exclude<AgentStanding, "failed">;
      readonly since: number | null;
      /** When Code first saw it so, where it stood so before (`TurnLive`). */
      readonly seen?: number;
    }
  | { readonly kind: "completed" };

/** What failed first (Matter's word on why its agent can't go on comes
 * before how it stands), then how its agent stands, then a turn that ended
 * since the person last looked. */
export const statusOf = (
  thread: Thread,
  agent: AgentLive | undefined,
  turn: TurnLive | undefined,
): Status | null => {
  const listedFailed = turn?._tag === "at" && turn.standing === "failed" ? turn : undefined;
  const listedAt = listedFailed?.since ?? listedFailed?.seen;
  const failedAt = listedAt === undefined ? {} : { since: listedAt };
  if (agent?._tag === "failed") return { kind: "failed", why: agent.failure.reason, ...failedAt };
  if (agent?._tag === "open" && agent.problem !== null)
    return { kind: "failed", why: agent.problem, ...failedAt };
  const setup = thread.repositories.find((each) => each.setup?._tag === "failed")?.setup;
  if (setup?._tag === "failed") return { kind: "failed", why: setup.failure.reason };
  const standing = agent?._tag === "open" ? agent.standing : null;
  if (standing === "failed")
    return { kind: "failed", why: AGENT_STANDING_WORDS.failed, ...failedAt };
  if (standing !== null) {
    const same = turn?._tag === "at" && turn.standing === standing ? turn : undefined;
    return {
      kind: standing,
      since: same?.since ?? null,
      ...(same?.seen === undefined ? {} : { seen: same.seen }),
    };
  }
  if (turn?._tag === "done") return { kind: "completed" };
  return null;
};

/** Whether a thread can be snoozed now (T3's `canSnooze`): not while its
 * agent waits on an approval, or on setup (T3's other pending requests,
 * such as an auth refresh). A question can be snoozed, to answer later,
 * and so can a turn at work. The window and `move_thread` both hold to it. */
export const canSnooze = (status: { readonly kind: string } | null): boolean =>
  status?.kind !== "approval" && status?.kind !== "setup";

/** A status as the snooze rules weigh it: a row's status, or its worktree
 * being set up. */
type Weighed = Status | { readonly kind: "settingUp" } | null;

/** When a question or failure began, where Code knows: when it started, or
 * when Code first saw it. */
export const begunAt = (status: Weighed, kind: "input" | "failed"): number | null => {
  if (status?.kind !== kind) return null;
  const since = "since" in status ? (status.since ?? null) : null;
  const seen = "seen" in status ? (status.seen ?? null) : null;
  return since ?? seen;
};

/** Whether a snoozed thread raised its hand before its time (T3's
 * `threadRaisedHandWhileSnoozed`): an approval or setup it waits on, which
 * it couldn't be snoozed with; a question asked after the snooze; or a
 * failure after it. Snoozing an existing question means "ask me later". A
 * question whose time Code doesn't know stays in sight, as T3's missing
 * timestamps keep it. */
export const raisedHand = (thread: Thread, status: Weighed): boolean => {
  if (thread.place._tag !== "snoozed" || status === null) return false;
  if (status.kind === "approval" || status.kind === "setup") return true;
  const snoozedAt = thread.place.at;
  if (status.kind === "input") {
    const askedAt = begunAt(status, "input");
    return askedAt === null || askedAt > snoozedAt;
  }
  if (status.kind === "failed") {
    const failedAt = begunAt(status, "failed");
    return failedAt !== null && failedAt > snoozedAt;
  }
  return false;
};

/** Whether a snoozed thread is asleep at `now` (T3's `effectiveSnoozed`):
 * until its time, unless it raised its hand first. */
export const asleep = (thread: Thread, status: Weighed, now: number): boolean =>
  thread.place._tag === "snoozed" && now < thread.place.until && !raisedHand(thread, status);

/** Where a thread is, as the list, its menus and the tools say it: a snoozed
 * one that woke (its time came, or it raised its hand) is back in the list. */
export const placeShown = (thread: Thread, status: Weighed, now: number): Thread["place"] =>
  thread.place._tag === "snoozed" && !asleep(thread, status, now)
    ? { _tag: "active" }
    : thread.place;

/** A row's status at work: it works, connects, or waits on its own work. */
export const atWork = (
  status: Status | null,
): status is Extract<Status, { readonly since: number | null }> =>
  status !== null &&
  status.kind !== "failed" &&
  status.kind !== "completed" &&
  AT_WORK.has(status.kind);

/** Whether a row's status waits on the person: what Matter says stands on
 * them, and a failure. */
export const needsPerson = (status: Status | null): boolean =>
  status !== null &&
  status.kind !== "completed" &&
  (status.kind === "failed" || AGENT_STANDS_ON_PERSON.has(status.kind));

export const STATUS_WORDS: Readonly<Record<Status["kind"], string>> = {
  ...AGENT_STANDING_WORDS,
  completed: "Completed",
};

/** What the thread runs on, as its engine names it, once its agent is open;
 * with `model`, its model too where Matter names one (a row whose title
 * another row shares, so the two can be told apart). */
export const runsOn = (agent: AgentLive | undefined, model = false): string =>
  agent?._tag !== "open"
    ? ""
    : model && agent.model !== null
      ? `${agentEngineName(agent.engine)} · ${agent.model}`
      : agentEngineName(agent.engine);
