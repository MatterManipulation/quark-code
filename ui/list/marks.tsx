// Adapted from T3 Code (MIT, © T3 Tools Inc.): components/sidebar/SidebarThreadRow.tsx,
// ThreadStatusIndicators.tsx and pullRequestIcons.tsx
// The small marks a thread's row is drawn with: its repository's mark (a
// letter where T3 draws a project's favicon), a pull request's state glyph,
// and a working timer that ticks each
// second on its own, so the list isn't drawn again for it, and stops while
// the window is hidden.
import { useAgentConversation, useInHand, useNow, useWindowInSight } from "@matter/ui";
import { useEffect, useState } from "react";
import { Glyph, type GlyphName } from "./glyphs.tsx";
import { durationLabel, type PrTone, relativeLabel } from "./sidebar-logic.ts";
import { wakeWords } from "./thread-list-state.ts";

/** The first letter or digit of a repository's name, where T3 draws its
 * project's favicon. */
export function RepoMark({ title, small = false }: { title: string; small?: boolean }) {
  const letter = /[\p{L}\p{N}]/u.exec(title)?.[0]?.toUpperCase() ?? "";
  return (
    <span className="code-repo-mark" data-small={small || undefined} aria-hidden="true">
      {letter}
    </span>
  );
}

const PR_GLYPHS: Readonly<Record<PrTone, GlyphName>> = {
  open: "prOpen",
  draft: "prDraft",
  closed: "prClosed",
  merged: "prMerged",
  pending: "prOpen",
};

/** A pull request's state glyph, coloured by its state (`data-tone`). */
export function PrGlyph({ tone }: { tone: PrTone }) {
  return <Glyph name={PR_GLYPHS[tone]} className="code-pr-glyph" />;
}

/** What a waiting agent asks, in its own short words: the title of the
 * first question or approval it waits on, read from its conversation only
 * while it waits. Until the conversation is read, `meanwhile`, else nothing. */
export function WaitingTitle({ agentKey, meanwhile }: { agentKey: string; meanwhile?: string }) {
  const { journal } = useAgentConversation(agentKey);
  const title = journal?.state.waiting[0]?.title;
  return title ? (
    <span className="code-trow-asks code-truncate" title={title}>
      {title}
    </span>
  ) : (
    meanwhile
  );
}

/** The time since `since`, again each second while the window shows, and on a
 * phone while its page does. */
export function WorkingDuration({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  const inSight = useWindowInSight();
  const covered = useInHand() && !inSight;
  useEffect(() => {
    if (covered) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      setNow(Date.now());
      if (!document.hidden) timer = setTimeout(tick, 1_000 - (Date.now() % 1_000));
    };
    const shown = () => {
      clearTimeout(timer);
      if (!document.hidden) tick();
    };
    tick();
    document.addEventListener("visibilitychange", shown);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [covered]);
  return <span aria-hidden="true"> {durationLabel(now - since)}</span>;
}

/** How long ago `at` was, moving on with the window's shared clock: the list
 * and its rows aren't drawn again for it. */
export function RelativeAge({ at, className }: { at: number; className?: string }) {
  return <span className={className}>{relativeLabel(at, useNow())}</span>;
}

/** When a snoozed thread wakes (the list's clock wakes the row itself at `until`). */
export function WakeAt({ until }: { until: number }) {
  return (
    <span className="code-trow-wake">
      <Glyph name="alarm" />
      {wakeWords(until, useNow())}
    </span>
  );
}
