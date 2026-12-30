// A thread's row in the hand, the desktop's with less on it. At rest it is
// two lines: its agent's logo, its repository and, with several computers,
// which one it runs on, with how it stands or when at the end; then its
// title and its pull request. A third line is there only for what the person
// must know to act: what it asks, or why it failed. Its branch, which mostly
// says its title again, is in its details. A thread put away is its title
// and when.
import { Icon } from "@matter/ui";
import type { ReactNode } from "react";
import type { Thread } from "../../src/stored/threads.ts";
import type { Computer } from "./computers.tsx";
import { Glyph, type GlyphName } from "./glyphs.tsx";
import { PrGlyph, RelativeAge, RepoMark, WaitingTitle, WakeAt, WorkingDuration } from "./marks.tsx";
import { type PrItem, prBadgeOf, TOP_WORDS, type TopStatus } from "./sidebar-logic.ts";
import { restingAt } from "./thread-list-state.ts";

/** What it asks, until its own words are read. */
const ASKS = { approval: "Asks for your approval", input: "Asks you a question" } as const;

function State({
  thread,
  top,
  sign,
}: {
  thread: Thread;
  top: TopStatus | null;
  sign: GlyphName | null;
}) {
  if (top === null || sign === null)
    return thread.place._tag === "snoozed" ? (
      <WakeAt until={thread.place.until} />
    ) : (
      <RelativeAge at={restingAt(thread)} className="code-trow-time" />
    );
  // At work, its moving time says it: the word only where there is none yet.
  const timed = top.kind === "working" && top.since !== null;
  return (
    <span className="code-trow-status" data-status={top.kind}>
      <Glyph name={sign} />
      {!timed && TOP_WORDS[top.kind]}
      {(top.kind === "working" || top.kind === "waiting") && top.since !== null && (
        <WorkingDuration since={top.since} />
      )}
    </span>
  );
}

export function HandLines({
  thread,
  title,
  top,
  sign,
  repositories,
  engine,
  prs,
  computer,
  put,
}: {
  thread: Thread;
  title: ReactNode;
  top: TopStatus | null;
  sign: GlyphName | null;
  repositories: readonly string[];
  /** Its agent's logo; before it is known, its repository's letter stands there. */
  engine: ReactNode;
  prs: readonly PrItem[];
  computer: Pick<Computer, "name" | "icon"> & { readonly said: boolean };
  /** It is put away: settled, or asleep. */
  put: boolean;
}) {
  const state = (
    <span className="code-hand-state">
      <State thread={thread} top={top} sign={sign} />
    </span>
  );
  if (put)
    return (
      <span className="code-hand-line">
        {title}
        {state}
      </span>
    );
  const [first] = repositories;
  const badge = prBadgeOf(prs);
  const says =
    top?.kind === "approval" || top?.kind === "input" ? (
      <WaitingTitle agentKey={thread.agentKey} meanwhile={ASKS[top.kind]} />
    ) : top?.kind === "failed" ? (
      top.why
    ) : null;
  return (
    <>
      <span className="code-hand-line code-hand-where">
        {engine ??
          (first === undefined ? (
            <Icon name="folder" className="code-repo-none" />
          ) : (
            <RepoMark title={first} />
          ))}
        <span className="code-hand-repository code-truncate">{first ?? "No repository"}</span>
        {repositories.length > 1 && (
          <span className="code-trow-more">+{repositories.length - 1}</span>
        )}
        {computer.said && <span className="code-hand-computer code-truncate">{computer.name}</span>}
        {state}
      </span>
      <span className="code-hand-line">
        {title}
        {badge !== null && (
          <span className="code-trow-pr" data-tone={badge.tone} role="img" aria-label={badge.label}>
            <PrGlyph tone={badge.tone} />
            <span>{badge.text}</span>
          </span>
        )}
      </span>
      {says && <span className="code-hand-says code-truncate">{says}</span>}
    </>
  );
}
