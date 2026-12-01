// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/{pullRequestPresentation,PullRequestCopyableCode,PullRequestEditButton,PullRequestChangeBreakdownStat}.tsx
//
// The small parts every surface of the PR tab draws with: who someone is,
// when, a state's glyph, a verdict's badge, lines added and removed with
// their split by kind on hover, a copyable command, and the pencil that edits.
import { Button, relativeTime, Tooltip, useNow } from "@matter/ui";
import {
  Children,
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { PrBreakdown } from "../../src/domain/prs/detail.ts";
import type { Account, Check, PrRef, PrState } from "../../src/domain/prs/model.ts";
import { ClientContext } from "../client.ts";
import { useFloat, useHoverOpen } from "../floating.ts";
import { Glyph, type GlyphName } from "./glyphs.tsx";
import {
  avatarOf,
  CHECK_LABEL,
  type ChecksState,
  OUTCOME_LABEL,
  type Outcome,
  profileOf,
} from "./logic.ts";

/** Opens a link in the tab itself where it can (one into the pull request's
 * own changes), answering whether it did. */
export const InTabContext = createContext<((url: string) => boolean) | null>(null);

/** Opens an address in the person's browser, or in the tab where it points into it. */
export const useOpen = () => {
  const client = useContext(ClientContext);
  const inTab = useContext(InTabContext);
  // Matter opens http and https alone; it refuses the rest, which stay words.
  return (url: string) => {
    if (inTab?.(url) === true) return;
    void client?.openExternal(url).catch(() => undefined);
  };
};

/** A picture of who it is: GitHub's, or their first letter where there is none or it fails. */
export function Avatar({
  pr,
  actor,
  size = 16,
}: {
  pr: PrRef;
  actor: Account | null;
  size?: number;
}) {
  const url = avatarOf(pr, actor);
  const [failed, setFailed] = useState<string | null>(null);
  const style = { width: size, height: size };
  if (url === null || failed === url)
    return (
      <span className="code-pr-avatar" style={style} aria-hidden="true">
        {(actor?.name ?? "ghost").slice(0, 1).toUpperCase()}
      </span>
    );
  return (
    <img
      className="code-pr-avatar"
      style={style}
      src={url}
      alt=""
      aria-hidden="true"
      loading="lazy"
      onError={() => setFailed(url)}
    />
  );
}

/** Who wrote it: their picture and name, a link to their page on the host where there is one. */
export function Actor({
  pr,
  actor,
  avatarOnly = false,
}: {
  pr: PrRef;
  actor: Account | null;
  avatarOnly?: boolean;
}) {
  const open = useOpen();
  const name = actor?.name ?? "ghost";
  const profile = profileOf(pr, actor);
  const label = (
    <>
      <Avatar pr={pr} actor={actor} />
      <span className={avatarOnly ? "code-sr" : "code-pr-actor-name code-truncate"}>{name}</span>
    </>
  );
  return profile === null ? (
    <Tooltip label={name}>
      <span className="code-pr-actor" tabIndex={avatarOnly ? 0 : undefined}>
        {label}
      </span>
    </Tooltip>
  ) : (
    <Tooltip label={`${name} · Open profile`}>
      <button
        type="button"
        className="code-pr-actor code-pr-link"
        aria-label={`Open ${name}'s profile`}
        onClick={() => open(profile)}
      >
        {label}
      </button>
    </Tooltip>
  );
}

/** When, said as a person would; the date and time on hover. */
export function When({ at, url }: { at: string; url?: string | null }) {
  const now = useNow();
  const open = useOpen();
  const time = Date.parse(at);
  if (Number.isNaN(time)) return null;
  const full = new Date(time).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  const said = relativeTime(time, now);
  if (url == null)
    return (
      <time className="code-pr-when" dateTime={at} title={full}>
        {said}
      </time>
    );
  return (
    <Tooltip label={`${full} · Open comment on host`}>
      <button type="button" className="code-pr-when code-pr-link" onClick={() => open(url)}>
        <time dateTime={at}>{said}</time>
      </button>
    </Tooltip>
  );
}

/** Parts of a line set apart by T3's middle dot. */
export function MetaLine({ children, className }: { children: ReactNode; className?: string }) {
  const parts = Children.toArray(children);
  return (
    <span className={className ? `code-pr-meta ${className}` : "code-pr-meta"}>
      {parts.flatMap((part, index) =>
        index === 0
          ? [part]
          : [
              <span aria-hidden="true" className="code-pr-dot" key={`dot${String(index)}`}>
                ·
              </span>,
              part,
            ],
      )}
    </span>
  );
}

const STATE: Readonly<Record<PrState, { glyph: GlyphName; label: string; tone: string }>> = {
  open: { glyph: "pullRequest", label: "Open", tone: "open" },
  draft: { glyph: "draft", label: "Draft", tone: "draft" },
  merged: { glyph: "merged", label: "Merged", tone: "merged" },
  closed: { glyph: "closed", label: "Closed", tone: "closed" },
};
export const stateLabel = (state: PrState) => STATE[state].label;
export const stateTone = (state: PrState) => STATE[state].tone;

/** A pull request's state as its glyph, in its state's colour. */
export function StateGlyph({
  state,
  conflicting = false,
  base,
}: {
  state: PrState;
  conflicting?: boolean;
  base?: string;
}) {
  const { glyph, label, tone } = STATE[state];
  return (
    <Tooltip
      label={
        conflicting && state === "open" ? `${label} · Conflicts with ${base ?? "its base"}` : label
      }
    >
      <span className="code-pr-state" data-tone={tone} role="img" aria-label={label}>
        <Glyph name={glyph} />
        {conflicting && state === "open" && (
          <span className="code-pr-conflict" aria-hidden="true" />
        )}
      </span>
    </Tooltip>
  );
}

const CHECK_GLYPH: Readonly<Record<Check["state"], GlyphName>> = {
  passed: "circleCheck",
  failed: "circleX",
  pending: "circleDot",
  unknown: "circleDashed",
};

/** One check's state as its glyph; a running one turns. */
export function CheckGlyph({ state }: { state: Check["state"] }) {
  return (
    <span className="code-pr-check" data-state={state} aria-hidden="true">
      {state === "pending" ? (
        <span className="code-pr-spinner" />
      ) : (
        <Glyph name={CHECK_GLYPH[state]} />
      )}
    </span>
  );
}
export const checkLabel = (state: Check["state"]) => CHECK_LABEL[state];

const ROLLUP: Readonly<Record<ChecksState, GlyphName>> = {
  passing: "circleCheck",
  failing: "circleX",
  pending: "circleDot",
};

/** The checks' rollup as its glyph. */
export function ChecksGlyph({ state }: { state: ChecksState }) {
  return (
    <span className="code-pr-check" data-state={state} aria-hidden="true">
      <Glyph name={ROLLUP[state]} />
    </span>
  );
}

const OUTCOME_GLYPH: Readonly<Record<Outcome, GlyphName>> = {
  approved: "circleCheck",
  "changes-requested": "circleX",
  dismissed: "circleDashed",
};

/** A verdict as T3's badge: its glyph and words in its tone. */
export function OutcomeBadge({ outcome }: { outcome: Outcome }) {
  return (
    <span className="code-pr-badge" data-outcome={outcome}>
      <Glyph name={OUTCOME_GLYPH[outcome]} />
      {OUTCOME_LABEL[outcome]}
    </span>
  );
}

export function OutcomeGlyph({ outcome }: { outcome: Outcome }) {
  return (
    <span className="code-pr-outcome" data-outcome={outcome} aria-hidden="true">
      <Glyph name={OUTCOME_GLYPH[outcome]} />
    </span>
  );
}

/** Lines added and removed; none when both are zero. */
export function DiffStat({ additions, deletions }: { additions: number; deletions: number }) {
  if (additions === 0 && deletions === 0) return null;
  return (
    <span className="code-pr-stat">
      <span className="code-added">+{additions.toLocaleString()}</span>
      <span className="code-removed">−{deletions.toLocaleString()}</span>
    </span>
  );
}

const KINDS = [
  ["code", "Code"],
  ["tests", "Tests"],
  ["mocks", "Mocks"],
  ["generated", "Generated"],
  ["docs", "Docs"],
] as const;

/** The diff stat, its split by kind of file on hover or focus where the host gave one. */
export function BreakdownStat({
  additions,
  deletions,
  breakdown,
}: {
  additions: number;
  deletions: number;
  breakdown: PrBreakdown | undefined;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const card = useRef<HTMLSpanElement>(null);
  const hover = useHoverOpen({ openMs: 150, closeMs: 0 });
  useFloat(card, anchor, hover.open && breakdown != null, { align: "end" });
  if (additions === 0 && deletions === 0) return null;
  const words = `${additions.toLocaleString()} lines added, ${deletions.toLocaleString()} removed`;
  if (breakdown == null)
    return (
      <span className="code-pr-breakdown" role="img" aria-label={words}>
        <DiffStat additions={additions} deletions={deletions} />
      </span>
    );
  return (
    // The split shows on hover and focus alike, floating over the window.
    <span
      ref={anchor}
      className="code-pr-breakdown"
      role="note"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the split shows to the keyboard too.
      tabIndex={0}
      aria-label={words}
      {...hover.props}
    >
      <DiffStat additions={additions} deletions={deletions} />
      {hover.open && (
        <BreakdownCard
          card={card}
          breakdown={breakdown}
          additions={additions}
          deletions={deletions}
        />
      )}
    </span>
  );
}

function BreakdownCard({
  card,
  breakdown,
  additions,
  deletions,
}: {
  card: RefObject<HTMLSpanElement | null>;
  breakdown: NonNullable<PrBreakdown>;
  additions: number;
  deletions: number;
}) {
  return (
    <span ref={card} popover="manual" className="code-pr-breakdown-card" role="tooltip">
      {KINDS.map(([kind, label]) => {
        const lines = breakdown[kind];
        return lines.additions === 0 && lines.deletions === 0 ? null : (
          <span className="code-pr-breakdown-row" key={kind}>
            <span>{label}</span>
            <span className="code-added">+{lines.additions.toLocaleString()}</span>
            <span className="code-removed">−{lines.deletions.toLocaleString()}</span>
          </span>
        );
      })}
      <span className="code-pr-breakdown-row" data-total="">
        <span>Total</span>
        <span className="code-added">+{additions.toLocaleString()}</span>
        <span className="code-removed">−{deletions.toLocaleString()}</span>
      </span>
    </span>
  );
}

/** Words to copy with a press: "Copied" in their place for a moment. */
export function Copyable({
  value,
  copyLabel,
  copiedLabel,
}: {
  value: string;
  copyLabel: string;
  copiedLabel: string;
}) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Tooltip
      label={failed ? `Couldn't copy: ${value}` : `${copied ? "Copied" : copyLabel}: ${value}`}
    >
      <button
        type="button"
        className="code-pr-copy"
        aria-label={copied ? copiedLabel : copyLabel}
        data-copied={copied || undefined}
        onClick={() =>
          void navigator.clipboard.writeText(value).then(
            () => {
              setFailed(false);
              setCopied(true);
            },
            () => setFailed(true),
          )
        }
      >
        <code>{value}</code>
        <span aria-hidden="true">Copied</span>
      </button>
    </Tooltip>
  );
}

/** The pencil that opens an editor: shown on hover and focus within its part. */
export function EditButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <span className="code-pr-edit">
      <Tooltip label={label}>
        <Button
          size="xs"
          variant="ghost"
          aria-label={label}
          icon={<Glyph name="pencil" />}
          onClick={onClick}
        />
      </Tooltip>
    </span>
  );
}

/** Words that give way in their middle, their end always shown (T3's
 * MiddleTruncate): a repository's or branch's own end tells it apart. */
export function Middle({
  text,
  end = 8,
  className,
}: {
  text: string;
  end?: number;
  className?: string;
}) {
  const cut = text.length > end * 2 ? text.length - end : text.length;
  return (
    <span className={className ? `code-pr-middle ${className}` : "code-pr-middle"}>
      <span className="code-pr-middle-start">{text.slice(0, cut)}</span>
      {cut < text.length && <span className="code-pr-middle-end">{text.slice(cut)}</span>}
    </span>
  );
}
