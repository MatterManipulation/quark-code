// Adapted from T3 Code (MIT, © T3 Tools Inc.): components/sidebar/SidebarThreadRow.tsx,
// ThreadStatusIndicators.tsx and pullRequestIcons.tsx
// The small marks a thread's row is drawn with: its repository's mark (a
// letter where T3 draws a project's favicon), a pull request's state glyph,
// and a working timer that ticks each
// second on its own, so the list isn't drawn again for it, and stops while
// the window is hidden.
import { useAgentConversation } from "@matter/ui";
import { useEffect, useState } from "react";
import { Glyph, type GlyphName } from "./glyphs.tsx";
import { durationLabel, type PrTone, relativeLabel, relativeTick } from "./sidebar-logic.ts";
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
  return <Glyph name={PR_GLYPHS[tone]} className={`code-pr-glyph code-pr-${tone}`} />;
}

/** What a waiting agent asks, in its own short words: the title of the
 * first question or approval it waits on, read from its conversation only
 * while it waits. Nothing until the conversation is read. */
export function WaitingTitle({ agentKey }: { agentKey: string }) {
  const { journal } = useAgentConversation(agentKey);
  const title = journal?.state.waiting[0]?.title;
  return title ? (
    <span className="code-trow-asks" title={title}>
      {title}
    </span>
  ) : null;
}

/** The time since `since`, again each second while the window shows. */
export function WorkingDuration({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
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
  }, []);
  return <span aria-hidden="true"> {durationLabel(now - since)}</span>;
}

/** How long ago `at` was, ticking on its own when its label changes so the
 * list and its rows don't re-render for clock ticks. Stops while hidden. */
export function RelativeAge({ at, className }: { at: number; className?: string }) {
  const [state, setState] = useState(() => ({ at, text: relativeLabel(at, Date.now()) }));
  const text = state.at === at ? state.text : relativeLabel(at, Date.now());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      const current = Date.now();
      const nextText = relativeLabel(at, current);
      setState((was) => (was.at === at && was.text === nextText ? was : { at, text: nextText }));
      if (document.hidden) return;
      const next = relativeTick(at, current);
      if (Number.isFinite(next)) timer = setTimeout(update, Math.max(0, next - current));
    };
    const shown = () => {
      clearTimeout(timer);
      if (!document.hidden) update();
    };
    update();
    document.addEventListener("visibilitychange", shown);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [at]);
  return <span className={className}>{text}</span>;
}

/** When a snoozed thread wakes, updating only when the calendar day rolls
 * over (the list's clock wakes the row itself at `until`). */
export function WakeAt({ until }: { until: number }) {
  const [state, setState] = useState(() => ({ until, text: wakeWords(until, Date.now()) }));
  const text = state.until === until ? state.text : wakeWords(until, Date.now());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      const current = Date.now();
      const nextText = wakeWords(until, current);
      setState((was) =>
        was.until === until && was.text === nextText ? was : { until, text: nextText },
      );
      if (document.hidden) return;
      const day = new Date(current);
      const midnight = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
      timer = setTimeout(update, Math.max(1_000, midnight - current));
    };
    const shown = () => {
      clearTimeout(timer);
      if (!document.hidden) update();
    };
    update();
    document.addEventListener("visibilitychange", shown);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [until]);
  return (
    <span className="code-trow-wake">
      <Glyph name="alarm" />
      {text}
    </span>
  );
}
