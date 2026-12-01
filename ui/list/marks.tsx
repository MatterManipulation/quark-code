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
import { durationLabel, type PrTone } from "./sidebar-logic.ts";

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
