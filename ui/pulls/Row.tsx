// Adapted from T3 Code (MIT, © T3 Tools Inc.):
// apps/web/src/components/pullRequest/{PullRequestRow,PullRequestListRow,PullRequestChecksPopover}.tsx
// and pullRequestLinkContextMenu.ts.
//
// One row of the Pull requests page, two lines high, as T3's: its state
// with the conflict badge, `#n` (a right click offers Copy link and Open on
// the host), the title, the checks (a popover that reads them only when it
// opens), the review's verdict and the lines; then the host where the list
// spans both, the author, the repository, three labels at most and the time.
// T3's quick actions while Shift is held, and closing rows by a sweep, don't
// come.
import { useRead } from "@matter/sdk/window";
import {
  ActionMenu,
  ListState,
  relativeTime,
  Tooltip,
  useActionMenu,
  useNow,
  usePopover,
} from "@matter/ui";
import { type CSSProperties, memo, useCallback, useEffect, useRef, useState } from "react";
import { hostName } from "../../src/domain/hosts/repo.ts";
import type { ListEntry } from "../../src/domain/prs/list.ts";
import { type PrRef, prPage } from "../../src/domain/prs/model.ts";
import { prService } from "../../src/prs/service.ts";
import { useFloat } from "../floating.ts";
import { Glyph } from "../pr/glyphs.tsx";
import { CHECK_LABEL, CHECKS_STATE_LABEL, checksSummary, orderedChecks } from "../pr/logic.ts";
import { labelColor } from "../pr/Pickers.tsx";
import { Avatar, CheckGlyph, ChecksGlyph, DiffStat, StateGlyph, useOpen } from "../pr/parts.tsx";
import { usePrShown } from "../pr/reading.ts";
import { checksShown, pressingOf } from "./logic.ts";

/** T3's review decision glyphs. */
const REVIEW: Readonly<
  Record<
    NonNullable<ListEntry["reviewDecision"]>,
    { glyph: "circleCheck" | "circleX" | "userRound"; label: string; tone: string }
  >
> = {
  approved: { glyph: "circleCheck", label: "Approved", tone: "approved" },
  "changes-requested": { glyph: "circleX", label: "Changes requested", tone: "changes_requested" },
  "review-required": { glyph: "userRound", label: "Awaiting review", tone: "waiting" },
};

/** The checks' rollup of a row, which opens its checks. */
function ChecksTrigger({
  entry,
  trigger,
  open,
  toggle,
}: {
  entry: ListEntry;
  trigger: React.RefObject<HTMLSpanElement | null>;
  open: boolean;
  toggle: () => void;
}) {
  const state = entry.checks;
  if (state === undefined) return null;
  const label = CHECKS_STATE_LABEL[state];
  return (
    <Tooltip label={label}>
      {/* biome-ignore lint/a11y/useSemanticElements: T3's trigger, a span, as it sits in the row's own button. */}
      <span
        ref={trigger}
        role="button"
        tabIndex={0}
        className="code-pr-row-signal code-pulls-checks-button"
        aria-label={`Checks: ${label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(event) => {
          // The row isn't opened by its checks.
          event.stopPropagation();
          toggle();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          toggle();
        }}
      >
        <ChecksGlyph state={state} />
      </span>
    </Tooltip>
  );
}

/** The checks, read when the popover opens: "Fetch only on open to avoid per-row requests." */
function ChecksCard({
  entry,
  trigger,
  close,
}: {
  entry: ListEntry;
  trigger: React.RefObject<HTMLSpanElement | null>;
  close: () => void;
}) {
  const popover = useRef<HTMLDivElement>(null);
  useFloat(popover, trigger, true);
  usePopover([trigger, popover], true, close, () => {
    close();
    trigger.current?.focus();
  });
  const label = entry.checks === undefined ? "Checks" : CHECKS_STATE_LABEL[entry.checks];
  const live = useRead(prService.live, { pr: entry.ref });
  const open = useOpen();
  const value = live.kind === "ready" ? live.value : live.kind === "idle" ? undefined : live.last;
  const checks = value?.status?.checks ?? null;
  const failure =
    value?.failure ?? (live.kind === "failed" ? { reason: live.problem.message } : null);
  const [all, setAll] = useState(false);
  const ordered = checks === null ? [] : orderedChecks(checks);
  const settled = (check: (typeof ordered)[number]) =>
    check.state === "passed" || check.state === "unknown";
  const shown = checksShown(ordered, all);
  return (
    <div
      ref={popover}
      popover="manual"
      className="code-pulls-checks-card code-float"
      role="dialog"
      aria-label={label}
    >
      <p className="code-pulls-checks-head">
        <strong>{label}</strong>
        {checks !== null && <span className="code-pr-muted">{checksSummary(checks)}</span>}
      </p>
      {checks === null ? (
        failure !== null && value?.status == null ? (
          <p className="code-pr-said" role="status">
            Couldn't read the checks. {failure.reason}
          </p>
        ) : (
          <ListState tone="loading">Loading checks…</ListState>
        )
      ) : checks.length === 0 ? (
        <p className="code-pr-muted">No checks reported</p>
      ) : (
        <>
          {failure !== null && (
            <p className="code-pr-said" role="status">
              Check details are out of date. Refresh the pull request to update them.
            </p>
          )}
          <ul className="code-pulls-checks-list">
            {shown.map((check) => (
              <li key={check.name} className="code-pulls-check">
                <CheckGlyph state={check.state} />
                <span className="code-pulls-check-name code-truncate">{check.name}</span>
                <span className="code-pr-muted">{CHECK_LABEL[check.state]}</span>
                {check.url !== null && (
                  <button
                    type="button"
                    className="code-pulls-check-link"
                    onClick={() => open(check.url as string)}
                  >
                    Details
                  </button>
                )}
              </li>
            ))}
          </ul>
          {ordered.some(settled) && ordered.some((check) => !settled(check)) && (
            <button type="button" className="code-pulls-check-link" onClick={() => setAll(!all)}>
              {all ? "Show less" : "Show all"}
            </button>
          )}
        </>
      )}
    </div>
  );
}

/** Up to three labels, the last saying how many more: fewer as the row narrows. */
function Labels({ labels }: { labels: ListEntry["labels"] }) {
  if (labels.length === 0) return null;
  return (
    <span className="code-pulls-labels">
      {labels.slice(0, 3).map((label, index) => {
        const color = labelColor(label.color);
        const more = labels.length - index - 1;
        const chip = (
          <span
            key={label.name}
            className="code-pr-label code-truncate code-pulls-label"
            data-slot={index}
            data-colored={color !== null || undefined}
            style={color === null ? undefined : ({ "--label": color } as CSSProperties)}
          >
            <span className="code-pulls-label-name">{label.name}</span>
            {more > 0 && (
              <span className="code-pulls-label-more" data-slot={index}>
                +{more}
              </span>
            )}
          </span>
        );
        return label.description ? (
          <Tooltip key={label.name} label={label.description}>
            {chip}
          </Tooltip>
        ) : (
          <span key={label.name} className="code-pulls-label-wrap" data-slot={index}>
            {chip}
          </span>
        );
      })}
    </span>
  );
}

function RelativeAge({ at }: { at: number }) {
  const now = useNow();
  return <span className="code-pr-row-time code-pulls-time">{relativeTime(at, now)}</span>;
}

/** A row's detail read ahead while the pointer or the focus rests on it. */
function Ahead({ pr }: { pr: PrRef }) {
  usePrShown({ pr }, pr);
  return null;
}

export const Row = memo(function Row({
  entry,
  entryKey,
  selected,
  spans,
  size,
  onOpen,
  onObserve,
}: {
  entry: ListEntry;
  entryKey: string;
  selected: boolean;
  /** The list spans both hosts: the row says its own. */
  spans: boolean;
  /** Its lines, once GitHub's stats were read. */
  size: { readonly additions: number; readonly deletions: number } | undefined;
  onOpen: (entry: ListEntry, keyboard: boolean) => void;
  /** Where the page watches which rows are near the screen. */
  onObserve: (key: string, node: HTMLElement | null) => void;
}) {
  const go = useOpen();
  const page = prPage(entry.ref);
  const menu = useActionMenu();
  const host = hostName(entry.ref.repo.host);
  const state = entry.state === "open" && entry.draft ? "draft" : entry.state;
  const review = entry.reviewDecision === undefined ? undefined : REVIEW[entry.reviewDecision];
  const updated = Date.parse(entry.updatedAt);
  const login = entry.author?.name ?? "ghost";
  // The checks card shows beside the row's button, so the button's name stays its own.
  const row = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLSpanElement>(null);
  const [card, setCard] = useState(false);
  const toggle = () => setCard(!card);
  // The rest the pointer takes on a row reads its detail ahead (150 ms, T3's).
  const [ahead, setAhead] = useState(false);
  const rest = useRef<ReturnType<typeof setTimeout> | null>(null);
  const calm = () => {
    if (rest.current !== null) clearTimeout(rest.current);
    rest.current = null;
  };
  useEffect(
    () => () => {
      if (rest.current !== null) clearTimeout(rest.current);
    },
    [],
  );
  const resting = () => {
    calm();
    rest.current = setTimeout(() => setAhead(true), 150);
  };
  const leaving = () => {
    calm();
    setAhead(false);
  };
  const setRowRef = useCallback(
    (node: HTMLDivElement | null) => {
      row.current = node;
      onObserve(entryKey, node);
    },
    [entryKey, onObserve],
  );
  return (
    <div ref={setRowRef} className="code-pulls-row" data-selected={selected || undefined}>
      <button
        type="button"
        className="code-pr-row code-pulls-row-button"
        data-pr={entryKey}
        aria-current={selected ? "true" : undefined}
        onClick={(event) => onOpen(entry, event.detail === 0)}
        onPointerEnter={resting}
        onPointerLeave={(event) => {
          if (event.currentTarget !== document.activeElement) leaving();
        }}
        onFocus={resting}
        onBlur={(event) => {
          if (!event.currentTarget.matches(":hover")) leaving();
        }}
      >
        <span className="code-pr-row-glyph code-pulls-row-glyph">
          <StateGlyph
            state={state}
            conflicting={entry.mergeability === "conflicting" && !entry.draft}
            base={entry.baseBranch}
          />
        </span>
        <span className="code-pr-row-lines">
          <span className="code-pr-row-line">
            <span className="code-pr-row-number" {...menu.target}>
              #{entry.ref.number}
            </span>
            <span className="code-pr-row-title code-truncate">{entry.title}</span>
            <span className="code-pr-row-signals">
              <ChecksTrigger entry={entry} trigger={trigger} open={card} toggle={toggle} />
              {review !== undefined && (
                <Tooltip label={review.label}>
                  <span
                    className="code-pr-row-signal"
                    role="img"
                    aria-label={review.label}
                    data-review={review.tone}
                  >
                    <Glyph name={review.glyph} />
                  </span>
                </Tooltip>
              )}
            </span>
            <span className="code-pr-row-status">
              {size !== undefined && (size.additions > 0 || size.deletions > 0) && (
                <DiffStat additions={size.additions} deletions={size.deletions} />
              )}
            </span>
          </span>
          <span className="code-pr-row-meta code-pulls-meta">
            {spans && (
              <Tooltip label={host}>
                <span className="code-pulls-host" role="img" aria-label={host}>
                  <Glyph name="plug" />
                </span>
              </Tooltip>
            )}
            <Tooltip label={login}>
              <span className="code-pulls-author">
                <Avatar pr={entry.ref} actor={entry.author} size={14} />
                <span className="code-pulls-login code-truncate">{login}</span>
              </span>
            </Tooltip>
            <span className="code-pulls-repository code-truncate">
              {entry.ref.repo.owner}/{entry.ref.repo.name}
            </span>
            <Labels labels={entry.labels} />
            {Number.isFinite(updated) && <RelativeAge at={updated} />}
          </span>
        </span>
      </button>
      {ahead && <Ahead pr={entry.ref} />}
      {card && <ChecksCard entry={entry} trigger={trigger} close={() => setCard(false)} />}
      <ActionMenu
        menu={menu}
        label={`#${entry.ref.number}`}
        groups={
          menu.open
            ? [
                [
                  {
                    label: "Copy link",
                    onSelect: () =>
                      void navigator.clipboard?.writeText(page).catch(() => undefined),
                  },
                  { label: `Open on ${host}`, onSelect: () => go(page) },
                ],
              ]
            : []
        }
      />
    </div>
  );
});

/** A row on a phone: its title and its one most pressing state, then its
 * repository, number and time. Its menu (Copy link, Open on the host) opens
 * as the desktop row's does; its checks, labels, lines and author are in the
 * pull request's details. */
export const PhoneRow = memo(function PhoneRow({
  entry,
  entryKey,
  asked,
  onOpen,
  onObserve,
}: {
  entry: ListEntry;
  entryKey: string;
  /** A review is asked of the person. */
  asked: boolean;
  onOpen: (entry: ListEntry, keyboard: boolean) => void;
  onObserve: (key: string, node: HTMLElement | null) => void;
}) {
  const go = useOpen();
  const page = prPage(entry.ref);
  const menu = useActionMenu();
  const host = hostName(entry.ref.repo.host);
  const updated = Date.parse(entry.updatedAt);
  const pressing = pressingOf(entry, asked);
  const setRowRef = useCallback(
    (node: HTMLDivElement | null) => onObserve(entryKey, node),
    [entryKey, onObserve],
  );
  return (
    <div ref={setRowRef} className="code-pulls-phone-row">
      <button
        type="button"
        className="code-pulls-phone-button"
        data-pr={entryKey}
        onClick={(event) => onOpen(entry, event.detail === 0)}
        {...menu.target}
      >
        <span className="code-pulls-phone-line">
          <span className="code-pulls-phone-title code-truncate">{entry.title}</span>
          {pressing !== null && (
            <span className="code-pulls-phone-state" data-tone={pressing.tone}>
              {pressing.words}
            </span>
          )}
        </span>
        <span className="code-pulls-phone-meta code-truncate">
          {entry.ref.repo.name} #{entry.ref.number}
          {Number.isFinite(updated) && (
            <>
              {" · "}
              <RelativeAge at={updated} />
            </>
          )}
        </span>
      </button>
      <ActionMenu
        menu={menu}
        label={`#${entry.ref.number}`}
        groups={
          menu.open
            ? [
                [
                  {
                    label: "Copy link",
                    onSelect: () =>
                      void navigator.clipboard?.writeText(page).catch(() => undefined),
                  },
                  { label: `Open on ${host}`, onSelect: () => go(page) },
                ],
              ]
            : []
        }
      />
    </div>
  );
});
