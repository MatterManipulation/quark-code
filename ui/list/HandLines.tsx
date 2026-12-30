// A thread's row in the hand: its title with the time, and under it one line
// that tells it apart from the others, with the state's sign at its end only
// where it says something. What waits on the person says what it waits for,
// one at work since when; at rest, its repository and pull request, else
// what it runs on.
import { ComputerMark } from "@matter/ui";
import type { ReactNode } from "react";
import type { Thread } from "../../src/stored/threads.ts";
import type { Computer } from "./computers.tsx";
import { Glyph, type GlyphName } from "./glyphs.tsx";
import { PrGlyph, RelativeAge, WaitingTitle, WakeAt, WorkingDuration } from "./marks.tsx";
import { type PrItem, prBadgeOf, TOP_WORDS, type TopStatus } from "./sidebar-logic.ts";
import { restingAt } from "./thread-list-state.ts";

/** What each standing says where its own words haven't come. */
const ASKS: Partial<Record<TopStatus["kind"], string>> = {
  approval: "Asks for your approval",
  input: "Asks you a question",
  woke: "Back from its snooze",
};

const saysWhy = ({ why }: TopStatus) => (why === undefined ? "Failed" : `Stopped: ${why}`);

function Says({ thread, top }: { thread: Thread; top: TopStatus }) {
  switch (top.kind) {
    case "approval":
    case "input":
      return <WaitingTitle agentKey={thread.agentKey} meanwhile={ASKS[top.kind]} />;
    case "failed":
      return saysWhy(top);
    default:
      return ASKS[top.kind] ?? TOP_WORDS[top.kind];
  }
}

export function HandLines({
  thread,
  title,
  top,
  sign,
  repositories,
  runsOn,
  prs,
  computer,
}: {
  thread: Thread;
  title: ReactNode;
  top: TopStatus | null;
  sign: GlyphName | null;
  repositories: readonly string[];
  /** Its agent's engine and model. */
  runsOn: string;
  prs: readonly PrItem[];
  computer: Pick<Computer, "name" | "icon"> & { readonly said: boolean };
}) {
  const [first] = repositories;
  const badge = prBadgeOf(prs);
  const working = top?.kind === "working" || top?.kind === "waiting" || top?.kind === "settingUp";
  // Done, the title's weight says it is new.
  const says = top === null || top.kind === "done" ? null : top;
  const where = first === undefined ? "No repository" : first;
  const several = repositories.length > 1 ? ` +${repositories.length - 1}` : "";
  const what =
    says !== null
      ? null
      : badge === null
        ? runsOn
        : prs.length === 1
          ? `Pull request ${badge.text}`
          : `${badge.text} pull requests merged`;
  return (
    <>
      <span className="code-hand-line">
        {title}
        <span className="code-hand-time">
          {thread.place._tag === "snoozed" && top?.kind !== "woke" ? (
            <WakeAt until={thread.place.until} />
          ) : (
            <RelativeAge at={restingAt(thread)} />
          )}
        </span>
      </span>
      <span className="code-hand-line code-hand-under" data-status={says?.kind}>
        <span className="code-hand-says code-truncate">
          {says !== null && !working ? (
            <Says thread={thread} top={says} />
          ) : (
            <>
              {where}
              {several}
              {working && says !== null ? (
                <>
                  {" · "}
                  {TOP_WORDS[says.kind]}
                  {says.since !== null && <WorkingDuration since={says.since} />}
                </>
              ) : what ? (
                ` · ${what}`
              ) : null}
            </>
          )}
        </span>
        {computer.said && <ComputerMark computer={computer} />}
        {says !== null && sign !== null ? (
          <Glyph name={sign} />
        ) : badge !== null ? (
          <span className="code-hand-pr" data-tone={badge.tone} role="img" aria-label={badge.label}>
            <PrGlyph tone={badge.tone} />
          </span>
        ) : null}
      </span>
    </>
  );
}
