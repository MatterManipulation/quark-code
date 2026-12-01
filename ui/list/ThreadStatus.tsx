// Adapted from T3 Code (MIT, © T3 Tools Inc.): components/sidebar/SidebarThreadRow.tsx
// What a thread is doing, as its row says it at a glance, in Matter's words
// for how its agent stands: setting up, working and connecting move, waiting
// on its own work is still and quiet, what waits on the person asks, a turn
// ended unseen is Completed, and a thread at rest says nothing. A word
// beside every mark, so none rests on colour alone.
import { Icon, StatusDot, Working } from "@matter/ui";
import { atWork, needsPerson, STATUS_WORDS, type TurnLive } from "../../src/list/status.ts";
import { durationLabel } from "./sidebar-logic.ts";
import type { Shown } from "./thread-list-state.ts";

export const SHOWN_WORDS: Readonly<Record<Shown["kind"], string>> = {
  ...STATUS_WORDS,
  settingUp: "Setting up",
};

/** The kinds whose sign moves: work under way, never a wait on its own work. */
const MOVES: ReadonlySet<Shown["kind"]> = new Set(["settingUp", "working", "connecting"]);

/** The dot's tone for a status that neither moves nor waits on its own work:
 * a plan ready keeps the dot's own. */
const toneOf = (status: Shown): { tone?: "danger" | "ok" | "warn" } =>
  status.kind === "failed"
    ? { tone: "danger" }
    : status.kind === "completed"
      ? { tone: "ok" }
      : status.kind !== "settingUp" && needsPerson(status)
        ? { tone: "warn" }
        : {};

export function StatusMark({
  status,
  turn,
  now,
  settled = false,
}: {
  status: Shown | null;
  turn: TurnLive | undefined;
  /** The time now, for how long it has stood so; none draws no time. */
  now?: number;
  /** The thread is put away, said where no Settled heading says it. */
  settled?: boolean;
}) {
  if (status === null)
    return settled ? (
      <span className="code-thread-status" data-status="settled">
        Settled
      </span>
    ) : null;
  const since =
    now === undefined || status.kind === "settingUp" || !("since" in status)
      ? null
      : (status.since ?? (turn?._tag === "at" ? turn.since : null));
  return (
    <span
      className="code-thread-status"
      data-status={status.kind}
      data-at-work={status.kind !== "settingUp" && atWork(status) ? "" : undefined}
      title={status.kind === "failed" ? status.why : undefined}
    >
      {MOVES.has(status.kind) ? (
        <Working label={SHOWN_WORDS[status.kind]} />
      ) : status.kind === "waiting" ? (
        <Icon name="waiting" className="code-thread-status-waiting" />
      ) : (
        <StatusDot size="sm" {...toneOf(status)} />
      )}
      {SHOWN_WORDS[status.kind]}
      {since !== null && now !== undefined ? ` ${durationLabel(now - since)}` : ""}
    </span>
  );
}
