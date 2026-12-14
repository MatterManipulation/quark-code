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

/** Shared clock coordinator for leaf `RelativeAge` and `WakeAt` spans: keeps
 * one single timer and one `visibilitychange` listener across the whole sidebar
 * instead of registering a timer and listener per mounted row. */
interface ClockSubscriber {
  nextAt: number;
  readonly onTick: (now: number) => number;
}

const clockSubscribers = new Set<ClockSubscriber>();
let clockTimer: ReturnType<typeof setTimeout> | undefined;
let clockListening = false;

function scheduleClock() {
  clearTimeout(clockTimer);
  clockTimer = undefined;
  if (clockSubscribers.size === 0 || (typeof document !== "undefined" && document.hidden)) return;
  let earliest = Number.POSITIVE_INFINITY;
  for (const sub of clockSubscribers) {
    if (sub.nextAt < earliest) earliest = sub.nextAt;
  }
  if (!Number.isFinite(earliest)) return;
  clockTimer = setTimeout(flushClock, Math.max(0, earliest - Date.now()));
}

function flushClock() {
  clockTimer = undefined;
  if (typeof document !== "undefined" && document.hidden) return;
  const now = Date.now();
  for (const sub of [...clockSubscribers]) {
    if (sub.nextAt <= now) sub.nextAt = sub.onTick(now);
  }
  scheduleClock();
}

function onClockVisibility() {
  if (document.hidden) {
    clearTimeout(clockTimer);
    clockTimer = undefined;
  } else {
    const now = Date.now();
    for (const sub of [...clockSubscribers]) sub.nextAt = sub.onTick(now);
    scheduleClock();
  }
}

function subscribeClock(onTick: (now: number) => number): () => void {
  const sub: ClockSubscriber = { nextAt: onTick(Date.now()), onTick };
  clockSubscribers.add(sub);
  if (!clockListening && typeof document !== "undefined") {
    clockListening = true;
    document.addEventListener("visibilitychange", onClockVisibility);
  }
  scheduleClock();
  return () => {
    clockSubscribers.delete(sub);
    if (clockSubscribers.size === 0) {
      clearTimeout(clockTimer);
      clockTimer = undefined;
      if (clockListening && typeof document !== "undefined") {
        clockListening = false;
        document.removeEventListener("visibilitychange", onClockVisibility);
      }
    } else {
      scheduleClock();
    }
  };
}

/** How long ago `at` was, ticking on its own when its label changes so the
 * list and its rows don't re-render for clock ticks. Stops while hidden. */
export function RelativeAge({ at, className }: { at: number; className?: string }) {
  const [state, setState] = useState(() => ({ at, text: relativeLabel(at, Date.now()) }));
  const text = state.at === at ? state.text : relativeLabel(at, Date.now());
  useEffect(
    () =>
      subscribeClock((current) => {
        const nextText = relativeLabel(at, current);
        setState((was) => (was.at === at && was.text === nextText ? was : { at, text: nextText }));
        return relativeTick(at, current);
      }),
    [at],
  );
  return <span className={className}>{text}</span>;
}

/** When a snoozed thread wakes, updating only when the calendar day rolls
 * over (the list's clock wakes the row itself at `until`). */
export function WakeAt({ until }: { until: number }) {
  const [state, setState] = useState(() => ({ until, text: wakeWords(until, Date.now()) }));
  const text = state.until === until ? state.text : wakeWords(until, Date.now());
  useEffect(
    () =>
      subscribeClock((current) => {
        const nextText = wakeWords(until, current);
        setState((was) =>
          was.until === until && was.text === nextText ? was : { until, text: nextText },
        );
        const day = new Date(current);
        return new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
      }),
    [until],
  );
  return (
    <span className="code-trow-wake">
      <Glyph name="alarm" />
      {text}
    </span>
  );
}
