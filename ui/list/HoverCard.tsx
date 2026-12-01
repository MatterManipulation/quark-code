// Adapted from T3 Code (MIT, © T3 Tools Inc.): components/ThreadHoverCard.tsx and
// sidebar/SidebarThreadRow.tsx (SidebarThreadTooltip)
// A row's card to its right on hover: T3's timing (150 ms to open, none to
// close, at once within 400 ms of another), the thread's title and what it
// is on (its repositories, its computer while several are listed, its
// branch, its agent), never a status or a time. It lies in the top layer
// (`popover`), so the sidebar's edge doesn't clip it, and stays in Code's
// part of the page, so Code's styles reach it. It goes on a press, a key, a scroll, a resize
// or the window's blur.
import { useComputer } from "@matter/sdk/window";
import { AgentIcon, ComputerMark } from "@matter/ui";
import {
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { AgentLive } from "../../src/threads/service.ts";
import { sharedPrefix } from "../git/switcher.ts";
import { MiddleTruncate } from "../middle.tsx";
import type { Computer } from "./computers.tsx";
import { Glyph } from "./glyphs.tsx";
import { PrGlyph, RepoMark } from "./marks.tsx";
import type { PrItem } from "./sidebar-logic.ts";

const OPEN_MS = 150;
const WARM_MS = 400;
/** How many pull requests the card names before "and N more". */
const PRS_NAMED = 3;
/** The widest a card's line of text is: its 320 px less its padding and icon. */
const CARD_TEXT = 282;
/** Room kept between the card and the window's edge. */
const EDGE = 8;

/** Whether `element` has keyboard focus, where the page can tell. */
const focusVisible = (element: HTMLElement): boolean => {
  try {
    return element.matches(":focus-visible");
  } catch {
    return true;
  }
};

/** Where the card goes, away from its row (T3's side="right", flipping):
 * beside it on the right, else on the left, else below it, else above;
 * kept inside the window. */
export const placed = (
  from: { left: number; right: number; top: number; bottom: number },
  size: { width: number; height: number },
  width: number,
  height: number,
): { left: number; top: number } => {
  const top = Math.max(EDGE, Math.min(from.top, height - size.height - EDGE));
  if (from.right + 4 + size.width <= width - EDGE) return { left: from.right + 4, top };
  if (from.left - 4 - size.width >= EDGE) return { left: from.left - 4 - size.width, top };
  const left = Math.max(EDGE, Math.min(from.left, width - size.width - EDGE));
  if (from.bottom + 4 + size.height <= height - EDGE) return { left, top: from.bottom + 4 };
  return { left, top: Math.max(EDGE, from.top - 4 - size.height) };
};

/** Until when another card opens at once, and the one open now. */
let warmUntil = 0;
let closeOpen: (() => void) | undefined;

/** A row's hover card: spread `trigger` on the row; `anchor` is the row. */
export function useHoverCard(disabled: boolean) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const anchor = useRef<HTMLElement | null>(null);
  const hide = useCallback(() => {
    clearTimeout(timer.current);
    setOpen(false);
    if (closeOpen === hide) closeOpen = undefined;
  }, []);
  const show = useCallback(() => {
    if (closeOpen !== undefined && closeOpen !== hide) closeOpen();
    closeOpen = hide;
    setOpen(true);
  }, [hide]);
  useEffect(() => {
    if (disabled) hide();
  }, [disabled, hide]);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    const page = anchor.current?.ownerDocument ?? document;
    const dismiss = () => {
      warmUntil = 0;
      hide();
    };
    page.addEventListener("pointerdown", dismiss, true);
    page.addEventListener("keydown", dismiss, true);
    page.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      page.removeEventListener("pointerdown", dismiss, true);
      page.removeEventListener("keydown", dismiss, true);
      page.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [open, hide]);
  const trigger = {
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType === "touch" || disabled) return;
      anchor.current = event.currentTarget;
      clearTimeout(timer.current);
      if (Date.now() < warmUntil || closeOpen !== undefined) show();
      else timer.current = setTimeout(show, OPEN_MS);
    },
    onPointerLeave: () => {
      if (open) warmUntil = Date.now() + WARM_MS;
      hide();
    },
    // The keyboard reaches the same card: on focus shown as keyboard focus,
    // never on the focus a click gives.
    onFocus: (event: FocusEvent<HTMLElement>) => {
      if (disabled || event.target !== event.currentTarget) return;
      if (!focusVisible(event.currentTarget)) return;
      anchor.current = event.currentTarget;
      clearTimeout(timer.current);
      timer.current = setTimeout(show, OPEN_MS);
    },
    onBlur: () => hide(),
  };
  return { open, trigger, anchor };
}

/** What the card says about a thread. */
export interface CardFacts {
  readonly title: string;
  readonly repositories: readonly string[];
  readonly branches: readonly string[];
  /** Its computer, while one other than the window's own is listed. */
  readonly computer: Pick<Computer, "name" | "icon"> | null;
  readonly agent: AgentLive | undefined;
  /** What it runs on, as the row names it. */
  readonly runsOn: string;
  /** Why it failed, in Matter's words. */
  readonly error: string | null;
  readonly prs: readonly PrItem[];
}

export function HoverCard({
  open,
  anchor,
  facts,
}: {
  open: boolean;
  anchor: RefObject<HTMLElement | null>;
  facts: CardFacts;
}) {
  const card = useRef<HTMLDivElement>(null);
  // Drawn under its thread's `On`: that computer's reach, as the kit says it.
  const away = useComputer()?.reached === false;
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const box = card.current;
    const row = anchor.current;
    if (!open || box === null || row === null) {
      setAt(null);
      return;
    }
    box.showPopover?.();
    const from = row.getBoundingClientRect();
    const size = box.getBoundingClientRect();
    const width = document.documentElement.clientWidth || window.innerWidth;
    const height = document.documentElement.clientHeight || window.innerHeight;
    setAt(placed(from, size, width, height));
  }, [open, anchor]);
  if (!open) return null;
  const { repositories, branches, computer, prs } = facts;
  const [first] = repositories;
  // Said once and faint, so the parts that tell them apart come first.
  const prefix = sharedPrefix(repositories);
  return (
    <div
      ref={card}
      popover="manual"
      role="tooltip"
      aria-hidden="true"
      className="code-hover-card"
      data-placed={at === null ? undefined : ""}
      style={at === null ? undefined : { left: at.left, top: at.top }}
    >
      <div className="code-hover-title">{facts.title}</div>
      <div className="code-hover-lines">
        {first !== undefined && (
          <Line icon={<RepoMark title={first} small />} wrap={repositories.length > 1}>
            {repositories.length === 1 ? (
              first
            ) : (
              <>
                {`${repositories.length} repositories · `}
                {prefix !== "" && <span className="code-hover-prefix">{prefix}</span>}
                {repositories.map((name) => name.slice(prefix.length)).join(", ")}
              </>
            )}
          </Line>
        )}
        {computer !== null && (
          <Line icon={<ComputerMark computer={computer} />}>
            {away ? `Can't reach ${computer.name} now.` : computer.name}
          </Line>
        )}
        {branches.length === 1 && (
          <Line icon={<Glyph name="branch" />}>
            <MiddleTruncate text={branches[0] ?? ""} room={CARD_TEXT} />
          </Line>
        )}
        {branches.length > 1 && (
          <Line icon={<Glyph name="branch" />}>
            {`${branches.length} branches · ${branches.join(", ")}`}
          </Line>
        )}
        {facts.agent?._tag === "open" && facts.runsOn !== "" && (
          <Line icon={<AgentIcon engine={facts.agent.engine} />} engine>
            {facts.runsOn}
          </Line>
        )}
        {facts.error !== null && (
          <Line icon={<Glyph name="failed" />} tone="danger">
            {facts.error}
          </Line>
        )}
      </div>
      {prs.length > 0 && (
        <ul className="code-hover-prs">
          {prs.slice(0, PRS_NAMED).map((pr) => (
            <li key={pr.key} data-tone={pr.tone}>
              <PrGlyph tone={pr.tone} />
              <span className="code-hover-pr-number">#{pr.number}</span>
              {pr.title !== null && <span className="code-hover-pr-title">{pr.title}</span>}
            </li>
          ))}
          {prs.length > PRS_NAMED && (
            <li className="code-hover-more">and {prs.length - PRS_NAMED} more</li>
          )}
        </ul>
      )}
    </div>
  );
}

function Line({
  icon,
  tone,
  engine = false,
  wrap = false,
  children,
}: {
  icon: ReactNode;
  tone?: "danger";
  engine?: boolean;
  /** Its words wrap, every one shown, for a list worth reading whole. */
  wrap?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className="code-hover-line"
      data-tone={tone}
      data-engine={engine || undefined}
      data-wrap={wrap || undefined}
    >
      <span className="code-hover-icon">{icon}</span>
      <span className="code-hover-text">{children}</span>
    </div>
  );
}
