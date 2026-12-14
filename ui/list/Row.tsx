// Adapted from T3 Code (MIT, © T3 Tools Inc.): components/sidebar/SidebarThreadRow.tsx
// A thread's row, in T3's two shapes: the 78 px card on three lines for
// Pinned, Active and Working (the repository and status slot, the title,
// the branch, pull request and agent), and the slim 36 px row for Snoozed
// and Settled. A row at work or at rest with nothing new recedes. Its slot
// says how the agent stands in T3's words, with Working's and Waiting's
// timer, or how long ago; reaching for the row puts its quick controls in
// the slot's place, taking their room only while they show (T3's), so at
// rest the name has the whole line. Its hover card opens to its right. A press that travels drags it; the list lays out the rest.
// With several computers it is drawn under its computer's `On`, so its
// reads, acts and press are that computer's; the list knows it by its key
// (`rowKey`), and every row has its computer's icon beside its agent's. On a
// compact page a card row is its title and one line, and a shelf's is its
// title alone (`phone.css`). While
// its computer is away it is as last read and quiet, and opens, but takes no
// act: no drag, sweep or pick, no menu, quick control, unpin or rename.
import type { Navigate } from "@matter/sdk/window";
import { useCall, useNavigate } from "@matter/sdk/window";
import {
  ActionMenu,
  AgentIcon,
  Button,
  ComputerMark,
  Icon,
  type IconName,
  type MenuAction,
  type MenuGroups,
  ProblemNotice,
  type RenameEntry,
  Tooltip,
  useActionMenu,
  useCompact,
  useFinger,
  useRename,
} from "@matter/ui";
import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  memo,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { threadListService } from "../../src/list/service.ts";
import { canSnooze, runsOn } from "../../src/list/status.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import type { KeptPr } from "../../src/stored/prs.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { type AgentLive, threadsService } from "../../src/threads/service.ts";
import { isWorking } from "../acts/place.ts";
import { usePlaceCalls } from "../acts/use-place-calls.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { MiddleTruncate } from "../middle.tsx";
import type { views } from "../views.ts";
import type { Computer } from "./computers.tsx";
import { Glyph, type GlyphName } from "./glyphs.tsx";
import { HoverCard, useHoverCard } from "./HoverCard.tsx";
import { useHold } from "./hold.ts";
import { PrGlyph, RelativeAge, RepoMark, WaitingTitle, WakeAt, WorkingDuration } from "./marks.tsx";
import { startsGesture } from "./pointer.ts";
import { QuickActions, type RowActs, type SweepAct, threadMenu } from "./row-actions.tsx";
import { SnoozeDialog } from "./SnoozeDialog.tsx";
import { type Press, pressOf } from "./selection.ts";
import {
  branchesOf,
  DROP_WORDS,
  type DropVerb,
  type PrItem,
  prBadgeOf,
  recedes,
  type Section,
  TOP_WORDS,
  type TopKind,
  type TopStatus,
} from "./sidebar-logic.ts";
import { restingAt } from "./thread-list-state.ts";

/** What the list says went wrong: a call's problem. */
export type Report = (ran: {
  readonly ok: boolean;
  readonly problem?: { readonly message: string; readonly guidance?: string; code: string };
}) => void;

/** The menu a picked row opens while two or more are picked. */
export interface SetMenu {
  readonly label: string;
  readonly groups: () => MenuGroups;
}

/** Each drawn row's Generate name, by its key in the list: the act on
 * several asks each row's own, so one rule (`useRename`'s) keeps or drops
 * every answer. */
export type Namers = Map<ThreadId, RenameEntry>;

const TOP_GLYPHS: Readonly<Record<TopKind, GlyphName>> = {
  settingUp: "working",
  working: "working",
  waiting: "waiting",
  approval: "approval",
  input: "input",
  setup: "failed",
  plan: "input",
  failed: "failed",
  woke: "alarm",
  done: "done",
};

/** What a row asks of its list, each read as it is used, so the same
 * object serves every row and a row is drawn again only for its own facts.
 * A thread is named to the list by its key (`rowKey`). */
export interface RowHandlers {
  readonly navigate: Navigate<typeof views>;
  /** A row of another computer was opened, by the kit's own navigate. */
  readonly opened: () => void;
  readonly report: Report;
  /** A press on the row, alone or picking. */
  readonly press: (threadId: ThreadId, press: Press) => void;
  /** The picked threads' menu, while two or more are picked. */
  readonly setMenu: () => SetMenu | null;
  /** Moves the thread one place up or down its group. */
  readonly step: (threadId: ThreadId, way: "up" | "down") => void;
  readonly titleOf: (threadId: ThreadId, repositoryId: string) => string;
  /** Every membership's pull request on the row's computer, as Code keeps
   * it, for the menu. */
  readonly kept: (threadId: ThreadId) => Readonly<Record<string, KeptPr | undefined>>;
  /** A press that may become the row's drag. */
  readonly dragPress: (
    threadId: ThreadId,
    section: Section,
    event: globalThis.PointerEvent,
  ) => void;
  readonly sweep: (threadId: ThreadId, act: SweepAct, event: globalThis.PointerEvent) => void;
  /** Read before a settle or snooze: where the window goes once it parks
   * the open thread (nothing for another), called once it answered. */
  readonly forward: (threadIds: readonly ThreadId[]) => () => void;
  /** Deletes the open thread through its page, which shows the next once
   * it is gone; false where no page holds it. */
  readonly deleteHere: () => boolean;
}

/** How the row stands in a drag: lifted under the pointer with what its
 * drop does, or moved aside to make room; swept by a sweep. */
export interface RowDrag {
  readonly shift: number;
  readonly lifted: boolean;
  readonly verb: DropVerb | null;
}

const VERB_GLYPHS: Readonly<Record<DropVerb, GlyphName>> = {
  pin: "pin",
  unpin: "pinOff",
  settle: "done",
  unsettle: "undo",
  wake: "alarmOff",
};

function VerbBadge({ verb }: { verb: DropVerb }) {
  return (
    <span className="code-trow-verb" role="status">
      <Glyph name={VERB_GLYPHS[verb]} />
      {DROP_WORDS[verb]}
    </span>
  );
}

interface RowProps {
  thread: Thread;
  /** Its key in the list: its thread's ID on its computer. */
  rowKey: ThreadId;
  /** Its computer: marked by its icon (`said`) while one not the window's own
   * is listed. While it is `away` the row is as last read and takes no act. */
  computer: Pick<Computer, "name" | "icon" | "own" | "away"> & { readonly said: boolean };
  section: Section;
  agent: AgentLive | undefined;
  top: TopStatus | null;
  current: boolean;
  /** Picked, to act on with others. */
  picked: boolean;
  namers: Namers;
  /** The element that says a row is picked, to screen readers. */
  pickedNote: string;
  /** Another row has its title: the row names its model, to tell them apart. */
  twin: boolean;
  /** Its repositories' names, in its order. */
  repositories: readonly string[];
  /** Move up and down, where the row can. */
  canUp: boolean;
  canDown: boolean;
  prs: readonly PrItem[];
  drag: RowDrag | null;
  /** A sweep reaches this row, with what it does. */
  swept: DropVerb | null;
  /** A drag or sweep is under way in the list: hover cards wait. */
  dragging: boolean;
  /** A press on the row may become its drag (not a Working row's). */
  draggable: boolean;
  /** Mark unread changes what the row says. */
  unreadable: boolean;
  /** The open thread's page is deleting it. */
  deletingHere: boolean;
  handlers: RowHandlers;
}

const sameDeep = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameDeep(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const keys = Object.keys(ao);
  if (keys.length !== Object.keys(bo).length) return false;
  for (const k of keys) if (!(k in bo) || !sameDeep(ao[k], bo[k])) return false;
  return true;
};

const sameTop = (a: TopStatus | null, b: TopStatus | null): boolean =>
  a === b ||
  (a !== null && b !== null && a.kind === b.kind && a.since === b.since && a.why === b.why);

const sameDrag = (a: RowDrag | null, b: RowDrag | null): boolean =>
  a === b ||
  (a !== null && b !== null && a.shift === b.shift && a.lifted === b.lifted && a.verb === b.verb);

const sameComputer = (a: RowProps["computer"], b: RowProps["computer"]): boolean =>
  a === b ||
  (a.name === b.name &&
    a.icon === b.icon &&
    a.own === b.own &&
    a.away === b.away &&
    a.said === b.said);

const sameStrings = (a: readonly string[], b: readonly string[]): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

const samePrs = (a: readonly PrItem[], b: readonly PrItem[]): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x !== y &&
      (x === undefined ||
        y === undefined ||
        x.key !== y.key ||
        x.number !== y.number ||
        x.title !== y.title ||
        x.tone !== y.tone)
    )
      return false;
  }
  return true;
};

/** Props alike by value: fast field comparison without JSON serialization,
 * so a row is drawn again only when what it shows changed. The handlers and
 * namers are one object for the list's life. */
const sameProps = (was: RowProps, now: RowProps): boolean =>
  was.rowKey === now.rowKey &&
  was.section === now.section &&
  was.current === now.current &&
  was.picked === now.picked &&
  was.namers === now.namers &&
  was.pickedNote === now.pickedNote &&
  was.twin === now.twin &&
  was.canUp === now.canUp &&
  was.canDown === now.canDown &&
  was.swept === now.swept &&
  was.dragging === now.dragging &&
  was.draggable === now.draggable &&
  was.unreadable === now.unreadable &&
  was.deletingHere === now.deletingHere &&
  was.handlers === now.handlers &&
  sameTop(was.top, now.top) &&
  sameDrag(was.drag, now.drag) &&
  sameComputer(was.computer, now.computer) &&
  sameStrings(was.repositories, now.repositories) &&
  samePrs(was.prs, now.prs) &&
  sameDeep(was.agent, now.agent) &&
  sameDeep(was.thread, now.thread);

export const Row = memo(function Row({
  thread,
  rowKey,
  computer,
  section,
  agent,
  top,
  current,
  picked,
  namers,
  pickedNote,
  twin,
  repositories,
  canUp,
  canDown,
  prs,
  drag,
  swept,
  dragging,
  draggable,
  unreadable,
  deletingHere,
  handlers,
}: RowProps) {
  const { report } = handlers;
  const { away } = computer;
  const compact = useCompact();
  // Another computer's thread opens on that computer, through the kit.
  const there = useNavigate<typeof views>();
  const navigate: Navigate<typeof views> = computer.own
    ? handlers.navigate
    : (view, params) => {
        handlers.opened();
        there(view, params);
      };
  const titleOf = (repositoryId: string) => handlers.titleOf(rowKey, repositoryId);
  const threadId = thread.id;
  const press = (how: Press) => handlers.press(rowKey, how);
  const set = picked ? handlers.setMenu() : null;
  const onSweep = (act: SweepAct, event: globalThis.PointerEvent) =>
    handlers.sweep(rowKey, act, event);
  const steps: MenuAction<{ icon: IconName }>[] = [
    ...(canUp
      ? [
          {
            label: "Move up",
            icon: "arrowUp" as const,
            onSelect: () => handlers.step(rowKey, "up"),
          },
        ]
      : []),
    ...(canDown
      ? [
          {
            label: "Move down",
            icon: "arrowDown" as const,
            onSelect: () => handlers.step(rowKey, "down"),
          },
        ]
      : []),
  ];
  const { callsOf } = usePlaceCalls({ report, forward: () => handlers.forward([rowKey]) });
  const runSetup = useCall(threadsService.runSetup);
  const remove = useCall(threadListService.delete);
  const markUnread = useCall(threadListService.markUnread);
  const rename = useCall(threadListService.rename);
  const nameAgain = useCall(threadListService.nameAgain, { latest: true });
  const link = useRef<HTMLDivElement>(null);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  /** Snooze's Custom… asks for its time. */
  const [snoozingUntil, setSnoozingUntil] = useState(false);
  const busy = remove.busy || deletingHere;
  const menu = useActionMenu({ disabled: busy || away });
  // Under a finger the row is held for its menu: its … is a screen reader's
  // and the keys' alone.
  const finger = useFinger();
  const hold = useHold();
  const renaming = useRename({
    name: thread.title,
    label: `Title of ${thread.title}`,
    className: "code-trow-rename",
    focusBack: link,
    rename: (title) => void rename.run({ threadId, title }).then(report),
    nameByAgent: () => nameAgain.run({ threadId }),
  });
  const [byHand, byAgent] = renaming.entries;
  useLayoutEffect(() => {
    namers.set(rowKey, byAgent);
    return () => {
      namers.delete(rowKey);
    };
  }, [namers, rowKey, byAgent]);
  const hover = useHoverCard(
    renaming.editing || dragging || drag !== null || snoozeOpen || menu.open || snoozingUntil,
  );
  const working = isWorking(agent);
  /** It waits on the person's answer or approval: its line 3 says what. */
  const asking = top?.kind === "input" || top?.kind === "approval";
  const snoozable = canSnooze(top);
  const acts: RowActs = {
    ...callsOf(thread),
    snoozeCustom: () => setSnoozingUntil(true),
    restore: () =>
      void (async () => {
        for (const member of thread.repositories)
          if (member.worktree._tag === "removed") {
            const ran = await runSetup.run({ membershipId: member.id });
            if (!ran.ok) return report(ran);
          }
      })(),
  };
  const variant = section === "snoozed" || section === "settled" ? "slim" : "card";
  // A snoozed thread that woke is back in the list: its controls and menu
  // say so, as the tools do (T3's effectiveSnoozed).
  const shown: Thread =
    thread.place._tag === "snoozed" && section !== "snoozed"
      ? { ...thread, place: { _tag: "active" } }
      : thread;
  const { place } = shown;
  const [firstRepository] = repositories;
  const said = branchesOf(thread);
  const branches = said?.all ?? [];
  const branch = said?.label ?? null;
  // T3's worktree indicator before the branch, while it has a worktree there
  // (T3's FolderGit2; the kit's nearest is its folder).
  const present = thread.repositories.filter((member) => member.worktree._tag === "present");
  const [onlyWorktree] = present;
  const worktreeLabel =
    present.length === 0
      ? null
      : present.length === 1 && onlyWorktree !== undefined
        ? `Worktree: ${onlyWorktree.folder} (${branch})`
        : `${present.length} worktrees (${branch})`;
  const badge = prBadgeOf(prs);
  const engine = agent?._tag === "open" ? runsOn(agent, twin) : "";
  const recede = drag?.lifted !== true && (away || recedes(top, current, picked));
  const accessible = [
    thread.title,
    top === null ? null : TOP_WORDS[top.kind],
    firstRepository,
    computer.said ? computer.name : null,
  ]
    .filter(Boolean)
    .join(", ");
  const destination = drag?.lifted === true ? drag.verb : swept;
  const style: CSSProperties | undefined =
    drag === null || drag.shift === 0 ? undefined : { transform: `translateY(${drag.shift}px)` };
  const startRename = () => {
    if (!renaming.editing && !away) byHand.onSelect();
  };

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    // The second click of a double click renames; it opens nothing again. Nor
    // does the finger that opened its menu, as it lifts.
    if (event.detail > 1 || menu.open) return;
    const how = pressOf(event);
    press(how);
    if (how === "alone") navigate("thread", { id: thread.id });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    menu.target.onKeyDown(event);
    if (event.defaultPrevented || event.target !== event.currentTarget) return;
    if (event.key === "F2" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      startRename();
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") return;
    // The row keeps the key: Matter's shortcuts, heard after it, leave a
    // press a control kept, so Mod+Enter (Send and stay) sends nothing here.
    event.preventDefault();
    const how = pressOf(event);
    press(how);
    if (how === "alone") navigate("thread", { id: thread.id });
  };

  const pin =
    place._tag !== "pinned" || (drag?.lifted === true && drag.verb !== null) ? null : away ? (
      <span className="code-trow-pin">
        <Glyph name="pin" />
      </span>
    ) : (
      <Tooltip label="Unpin thread">
        <button
          type="button"
          className="code-trow-pin"
          aria-label={`Unpin ${thread.title}`}
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            acts.unpin();
          }}
        >
          <Glyph name="pin" className="code-trow-pin-on" />
          <Glyph name="pinOff" className="code-trow-pin-off" />
        </button>
      </Tooltip>
    );

  const woke =
    top?.kind !== "woke" ? null : away ? (
      <span className="code-trow-woke">
        <Glyph name="alarm" />
        Woke
      </span>
    ) : (
      <Tooltip label="Dismiss Woke notification">
        <button
          type="button"
          className="code-trow-woke"
          aria-label={`Dismiss Woke notification on ${thread.title}`}
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            acts.wake();
          }}
        >
          <Glyph name="alarm" />
          <span role="status">Woke</span>
        </button>
      </Tooltip>
    );

  const quick = away ? null : (
    <QuickActions
      thread={shown}
      variant={variant}
      working={working}
      current={current}
      acts={acts}
      onSweep={onSweep}
      onMenu={setSnoozeOpen}
      snoozable={snoozable}
    />
  );

  /** The slot: what the row says at rest, and the quick controls in its
   * place while the row is reached for. */
  const slot = (rest: ReactNode) =>
    destination !== null ? (
      <VerbBadge verb={destination} />
    ) : (
      <span className="code-trow-slot" data-woke={woke === null ? undefined : ""}>
        {woke ?? <span className="code-trow-rest">{rest}</span>}
        {quick}
      </span>
    );

  const status =
    top === null || top.kind === "woke" ? (
      <RelativeAge at={restingAt(thread)} className="code-trow-time" />
    ) : compact && top.kind === "working" && top.since !== null ? (
      // Its dot says it works (`code-trow-live`): here, how long.
      <span className="code-trow-status" data-status="working">
        <WorkingDuration since={top.since} />
      </span>
    ) : (
      <span className="code-trow-status" data-status={top.kind}>
        <Glyph name={TOP_GLYPHS[top.kind]} />
        {TOP_WORDS[top.kind]}
        {(top.kind === "working" || top.kind === "waiting") && top.since !== null && (
          <WorkingDuration since={top.since} />
        )}
      </span>
    );

  const engineMark =
    agent?._tag === "open" ? (
      <span className="code-trow-engine" role="img" aria-label={engine} title={engine}>
        <AgentIcon engine={agent.engine} />
      </span>
    ) : null;

  const computerMark = computer.said ? <ComputerMark computer={computer} /> : null;
  /** The row's corner: its computer's icon, then its agent's. */
  const marks =
    computerMark === null && engineMark === null ? null : (
      <span className="code-trow-marks">
        {computerMark}
        {engineMark}
      </span>
    );

  const prBadge =
    badge === null ? null : (
      <span className="code-trow-pr" data-tone={badge.tone} role="img" aria-label={badge.label}>
        <PrGlyph tone={badge.tone} />
        <span>{badge.text}</span>
      </span>
    );

  const title = (
    <span
      className={`code-trow-title${renaming.naming ? " matter-naming" : ""}`}
      aria-busy={renaming.naming || undefined}
      data-renaming={renaming.editing || undefined}
    >
      {thread.title}
    </span>
  );

  const body =
    compact && variant === "card" ? (
      <>
        <span className="code-trow-line1">
          {top?.kind === "working" && <span className="code-trow-live" aria-hidden="true" />}
          {title}
          {pin}
          {slot(status)}
        </span>
        <span className="code-trow-line2">
          <span className="code-trow-where">
            {firstRepository === undefined ? (
              <span className="code-trow-repository">No repository</span>
            ) : (
              <MiddleTruncate
                text={firstRepository}
                className="code-trow-repository"
                // Beside a branch it keeps a little over half the line at the narrowest.
                {...(branch === null && !asking ? {} : { room: 120 })}
              />
            )}
            {repositories.length > 1 && (
              <span className="code-trow-more">+{repositories.length - 1}</span>
            )}
            {asking ? (
              <WaitingTitle agentKey={thread.agentKey} />
            ) : branch === null ? null : (
              <span className="code-trow-on" role="img" aria-label={worktreeLabel ?? branch}>
                {branches.length === 1 ? <MiddleTruncate text={branch} /> : branch}
              </span>
            )}
          </span>
          {prBadge}
          {marks}
        </span>
      </>
    ) : variant === "card" ? (
      <>
        <span className="code-trow-line1">
          {firstRepository === undefined ? (
            <Icon name="folder" className="code-repo-none" />
          ) : (
            <RepoMark title={firstRepository} />
          )}
          {pin}
          <span className="code-trow-where">
            {firstRepository === undefined ? (
              <span className="code-trow-repository">No repository</span>
            ) : (
              <MiddleTruncate text={firstRepository} className="code-trow-repository" />
            )}
            {repositories.length > 1 && (
              <span className="code-trow-more">+{repositories.length - 1}</span>
            )}
          </span>
          {slot(status)}
        </span>
        <span className="code-trow-line2">
          {title}
          {branch === null && prBadge === null && !asking && marks}
        </span>
        {(branch !== null || prBadge !== null || asking) && (
          <span className="code-trow-line3">
            {asking ? (
              // What it waits on, where the branch was: the branch is in the hover card.
              <span className="code-trow-branch">
                <WaitingTitle agentKey={thread.agentKey} />
              </span>
            ) : branch === null ? (
              <span className="code-trow-branch" />
            ) : (
              <span className="code-trow-branch">
                {worktreeLabel !== null && (
                  <Tooltip label={worktreeLabel} side="top">
                    <span className="code-trow-worktree" role="img" aria-label={worktreeLabel}>
                      <Icon name="folder" className="code-trow-worktree-icon" />
                    </span>
                  </Tooltip>
                )}
                {branches.length === 1 ? <MiddleTruncate text={branch} /> : <span>{branch}</span>}
              </span>
            )}
            {prBadge}
            {marks}
          </span>
        )}
      </>
    ) : (
      <>
        {!compact && (
          <span className="code-trow-mark">
            {firstRepository === undefined ? (
              <Icon name="folder" className="code-repo-none" />
            ) : (
              <RepoMark title={firstRepository} />
            )}
          </span>
        )}
        {title}
        {computerMark !== null && <span className="code-trow-marks">{computerMark}</span>}
        {pin}
        {/* No badge on a slim row, as T3's: its hover card names its pull requests. */}
        {slot(
          place._tag === "snoozed" ? (
            <WakeAt until={place.until} />
          ) : (
            <RelativeAge at={restingAt(thread)} className="code-trow-time" />
          ),
        )}
      </>
    );

  return (
    <li
      className="code-trow"
      data-thread-item={rowKey}
      data-variant={variant}
      data-lifted={drag?.lifted || undefined}
      data-menu={menu.open || snoozeOpen || undefined}
      style={style}
    >
      {/* biome-ignore lint/a11y/useSemanticElements: the row holds its own controls (pin, Woke, Snooze, Settle), which a button can't contain; T3's row is the same */}
      <div
        ref={link}
        role="button"
        tabIndex={0}
        className="code-trow-surface"
        data-row=""
        data-twin={twin || undefined}
        data-picked={picked || swept !== null || undefined}
        data-recede={recede || undefined}
        data-away={away || undefined}
        data-at-work={
          recede && !away && (top?.kind === "working" || top?.kind === "settingUp") ? "" : undefined
        }
        data-settled={section === "settled" || undefined}
        aria-label={accessible}
        aria-current={current ? "page" : undefined}
        aria-describedby={picked ? pickedNote : undefined}
        {...hover.trigger}
        onContextMenu={(event) => {
          hold.stop();
          menu.target.onContextMenu(event);
        }}
        onKeyDown={onKeyDown}
        onClick={onClick}
        onDoubleClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          startRename();
        }}
        onPointerMove={hold.move}
        onPointerUp={hold.stop}
        onPointerCancel={hold.stop}
        onPointerDown={(event) => {
          if (!away) hold.start(event);
          if (draggable && !away && !renaming.editing && startsGesture(event.nativeEvent))
            handlers.dragPress(rowKey, section, event.nativeEvent);
        }}
      >
        {body}
      </div>
      {!away && (
        <Tooltip label={`More for ${thread.title}`}>
          <Button
            {...menu.button}
            size="sm"
            variant="ghost"
            className="code-trow-more-button"
            data-unseen={compact || finger || undefined}
            icon={<ChromeIcon name="more" />}
            aria-label={`More for ${thread.title}`}
            active={menu.open}
            disabled={busy}
          />
        </Tooltip>
      )}
      {snoozingUntil && (
        <SnoozeDialog
          what={thread.title}
          onClose={() => setSnoozingUntil(false)}
          onSnooze={acts.snooze}
        />
      )}
      {renaming.field}
      <ProblemNotice problem={renaming.problem} className="code-trow-problem" />
      <HoverCard
        open={hover.open}
        anchor={hover.anchor}
        facts={{
          title: thread.title,
          repositories,
          branches,
          computer: computer.said ? computer : null,
          agent,
          runsOn: agent?._tag === "open" ? (agent.model ?? runsOn(agent)) : "",
          error: top?.kind === "failed" ? (top.why ?? null) : null,
          prs,
        }}
      />
      <ActionMenu
        menu={menu}
        label={set?.label ?? `More for ${thread.title}`}
        // Built only while it shows: a closed menu draws nothing.
        groups={
          !menu.open
            ? []
            : (set?.groups() ??
              threadMenu({
                thread: shown,
                working,
                snoozable,
                current,
                now: Date.now(),
                acts,
                naming: renaming.entries,
                steps,
                titleOf,
                prs: handlers.kept(rowKey),
                navigate,
                remove: () => {
                  if (current && handlers.deleteHere()) return;
                  void remove.run({ threadIds: [threadId] }).then(report);
                },
                unread: unreadable
                  ? () => void markUnread.run({ threadIds: [threadId] }).then(report)
                  : undefined,
              }))
        }
      />
    </li>
  );
}, sameProps);
