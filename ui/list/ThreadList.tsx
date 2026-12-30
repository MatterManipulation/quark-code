// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/Sidebar.tsx,
// sidebar/SidebarListMarkers.tsx and sidebar/SidebarThreadUndoNotice.tsx
// The thread list as T3's sidebar lays it out: pinned rows, then the other
// active rows, with no heading; then the Working, Snoozed and Settled
// shelves anchored to the bottom, folded with their counts, a folded shelf
// still drawing the open thread. One list of rows and markers, so rows
// slide, arrive and leave as T3's do (`motion.ts`), a row something else
// moved is deaf to a press for a moment (`shift-guard.ts`), and a drag lays
// the rows out itself: the Pinned and Active labels open, an empty section
// shows its drop box, and the dragged row says what its drop does. A press
// across Settle, Un-settle or Wake buttons sweeps the rows it crosses. The
// undo notice sits in the foot beside Code's places. Row status and clocks
// come from Matter and this run's observations, never from storage; pin,
// snooze and settle remain the person's saved choices.
// Like T3, the shelves remember their folds. Working starts open.
// In the hand it is a page of its own (`Layout.tsx`): what waits on the
// person first, then the pinned, then the rest by when something last
// happened in them, each row two lines (`HandLines.tsx`) held for its menu,
// with no drag; the shelves with nothing in them aren't there.
// With several computers running Code at one source, the list holds every
// computer's threads (`computers.tsx`), each known by its key (its
// computer's `on` and its ID, `rowKey`); a row is drawn under its
// computer's `On`, and the list's own calls go to the thread's computer.
// Pinned and active rows of every computer are one order, by each thread's
// position (T3's interleaved list): Move up, Move down and a drop send the
// moved thread's new position to its own computer, and going on after a
// Settle or a Snooze takes the next row drawn, whichever computer it is on.
import type { Navigate } from "@matter/sdk/window";
import { On, useCall, useCommand, useUnreached } from "@matter/sdk/window";
import {
  Button,
  Icon,
  ListState,
  ProblemNotice,
  SearchField,
  Tooltip,
  useCommandKeys,
  useCompact,
  useInHand,
  WindowDock,
} from "@matter/ui";
import {
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { threadListService } from "../../src/list/service.ts";
import { canSnooze, statusOf } from "../../src/list/status.ts";
import { commands } from "../../src/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import { SETTLED_SHOWN, type Thread } from "../../src/stored/threads.ts";
import { isWorking, offsOf } from "../acts/place.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { useKeptOpen } from "../kept-open.ts";
import { shortcutHint } from "../shortcut-hint.ts";
import { ThreadShortcuts } from "../ThreadShortcuts.tsx";
import { DeletedHere } from "../thread/deleted-here.ts";
import { focusWaitingOnOpen } from "../thread/focus-waiting.ts";
import type { views } from "../views.ts";
import {
  type Calls,
  type CallsBy,
  CallsOn,
  type Computer,
  notReachedCalls,
  type Outcome,
  outcomesSaid,
  rowKey,
  useComputers,
} from "./computers.tsx";
import { createSidebarListMotion } from "./motion.ts";
import { dropAt, type Spot, spotOf, stepsOf } from "./placing.ts";
import { PointerGesture } from "./pointer.ts";
import {
  type Namers,
  type Report,
  Row,
  type RowDrag,
  type RowHandlers,
  type SetMenu,
} from "./Row.tsx";
import { type SetActs, type SweepAct, setMenu } from "./row-actions.tsx";
import { SearchResults } from "./Search.tsx";
import { SnoozeDialog } from "./SnoozeDialog.tsx";
import { NOTHING_PICKED, type Press, pickedIn, pressed } from "./selection.ts";
import { createSidebarShiftGuard } from "./shift-guard.ts";
import {
  type Box,
  branchesOf,
  COMPACT_SIZES,
  DROPPABLE,
  type DropVerb,
  dropVerbOf,
  forwardFrom,
  itemKey,
  type ListItem,
  layoutOf,
  type Marker,
  ownTarget,
  prItemsOf,
  type Section,
  SIZES,
  sweepKeys,
  type Target,
  targetAt,
  topStatusOf,
  wakeKey,
} from "./sidebar-logic.ts";
import {
  latestUndo,
  marksUnread,
  nextListTick,
  restingAt,
  SETTLED_FIRST,
  SETTLED_PAGE,
  sectionsOf,
  setFailure,
  shownOf,
  undoLines,
  wokeAt,
  wokeOf,
} from "./thread-list-state.ts";
import "./list.css";
import "./phone.css";
import "./hand.css";

/** Whether Needs you is on, for this window: each page's list starts as
 * the last one was left. Nothing is stored. */
let needsOnlyKept = false;

/** What a row says when it waits on the person (Needs you): an approval,
 * a question, its setup, a plan to read, a failure, or a snooze that woke. */
const NEEDS_YOU: ReadonlySet<string> = new Set([
  "approval",
  "input",
  "setup",
  "plan",
  "failed",
  "woke",
]);

/** How long a moved row stays drawn where it went after its call answered,
 * when the list it changed hasn't come yet. */
const PENDING_MS = 1_000;
/** How long a move's Undo is offered. */
const MOVE_UNDO_MS = 10_000;
/** How far a press travels before it drags (T3's `SIDEBAR_DRAG_DISTANCE`). */
const DRAG_DISTANCE = 6;
/** The share of the list's height at each end that scrolls a drag on (T3's
 * auto-scroll threshold), and how fast. */
const SCROLL_EDGE = 0.05;
const SCROLL_SPEED = 12;

/** What the list says went wrong: a call's problem, or which threads an
 * act on several failed for. */
type Problem = { readonly message: string; readonly guidance?: string | undefined };

/** The last move, with how to take it back, while its Undo is offered. */
interface MovedNow {
  readonly title: string;
  readonly at: number;
  readonly until: number;
  readonly undo: () => void;
}

/** The time now, drawn again when the list's structure or Undo changes by
 * time alone: a snoozed thread's wake or an Undo's end. Working timers and
 * resting rows' relative ages tick inside their own leaf spans. */
function useClock(threads: readonly Thread[], also: number) {
  const [now, setNow] = useState(Date.now);
  const next = Math.min(nextListTick(threads, now), also > now ? also : Infinity);
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [next]);
  return now;
}

/** A phone's groups, as their headings name them. */
const GROUPS = {
  "needs-group": "Needs you",
  "pinned-group": "Pinned",
  "recent-group": "Recent",
} as const;

/** A drag under way: the thread, where it came from, where it would go,
 * and how far each row is moved to make room. */
interface Dragging {
  readonly id: ThreadId;
  readonly from: Section;
  readonly target: Target | null;
  readonly shifts: ReadonlyMap<string, number>;
}

/** What a drag read once as it began: the list's items and boxes, the
 * layout with the row in its own place, cached container coordinates, and
 * where the press was. */
interface DragStart {
  readonly items: readonly ListItem[];
  readonly boxes: ReadonlyMap<string, Box>;
  readonly base: ReturnType<typeof layoutOf>;
  readonly own: Target;
  readonly y: number;
  readonly listTop: number;
  readonly initialScrollTop: number;
  readonly scrollerRect: {
    readonly top: number;
    readonly bottom: number;
    readonly height: number;
  } | null;
  readonly settledOpen: boolean;
}

/** A move whose list hasn't come: its row is drawn where it went. Once its
 * call answers, the lists it answered over (`over`, their version) are the
 * ones to replace. */
interface Pending {
  readonly id: ThreadId;
  readonly spot: Spot;
  readonly over: number | null;
}

/** Every computer's threads in one order, as a pending move leaves them
 * (the thread in its new section, at its new position): by position, a tie
 * in the page's order of computers. */
const ordered = (threads: readonly Thread[], pending: Pending | null): readonly Thread[] =>
  threads
    .map((thread) => {
      if (thread.id !== pending?.id) return thread;
      const { to, position } = pending.spot;
      return {
        ...thread,
        order: position ?? thread.order,
        place:
          to === "settled"
            ? { _tag: "settled", at: Date.now(), reason: "byHand" }
            : ({ _tag: to } as const),
      } satisfies Thread;
    })
    .toSorted((a, b) => a.order - b.order);

/** The foot's undo notice (T3's `SidebarThreadUndoNotice`): what was just
 * done, short, and Undo, while it can be taken back; the act on several
 * under way says itself there too. It fades as it goes. */
function UndoNotice({
  text,
  full,
  undo,
  alone,
}: {
  text: string | null;
  full: string;
  undo: (() => void) | null;
  /** On a compact page: a line of its own, while it shows. */
  alone: boolean;
}) {
  const keys = useCommandKeys(commands.undoInList);
  const [shown, setShown] = useState(text);
  if (text !== null && text !== shown) setShown(text);
  const words = text ?? shown;
  if (words === null) return null;
  const line = (
    <div
      className="code-undo"
      data-gone={text === null || undefined}
      aria-hidden={text === null || undefined}
      inert={text === null || undefined}
      onTransitionEnd={(event) => {
        if (text === null && event.target === event.currentTarget) setShown(null);
      }}
    >
      {undo !== null && (
        <Tooltip label="Undo" shortcut={keys}>
          <button type="button" className="code-undo-button" onClick={undo}>
            <ChromeIcon name="undo" />
            Undo
          </button>
        </Tooltip>
      )}
      <span role={text === null ? undefined : "status"} title={full}>
        {undo === null ? words : `${words},`}
      </span>
    </div>
  );
  return alone ? <div className="code-sidebar-foot">{line}</div> : line;
}

/** A marker moved aside by a drag. */
const moved_ = (shift: number) =>
  shift === 0 ? undefined : { transform: `translateY(${shift}px)` };

/** A shelf's heading: its name, its muted count and its fold. */
function ShelfHeader({
  shelf,
  label,
  count,
  open,
  toggle,
  anchored,
  shift,
  dragging = false,
  target = false,
}: {
  shelf: "working" | "snoozed" | "settled";
  shift: number;
  label: string;
  count: string;
  open: boolean;
  toggle: () => void;
  /** The first shelf: it takes the free space above it. */
  anchored: boolean;
  dragging?: boolean;
  target?: boolean;
}) {
  return (
    <li
      className="code-shelf"
      data-marker={`${shelf}-header`}
      data-anchored={anchored || undefined}
      data-tone={target ? "accent" : dragging ? "emphasized" : undefined}
      style={moved_(shift)}
    >
      <button
        type="button"
        className="code-shelf-button"
        data-shelf={shelf}
        aria-expanded={open}
        onClick={toggle}
      >
        <span className="code-truncate">{label}</span>
        <span className="code-shelf-count">{count}</span>
        <Icon name="chevronDown" className="code-shelf-chevron" />
      </button>
    </li>
  );
}

/** Pinned's and Active's labels, shown only while a drag is under way. */
function DragLabel({
  marker,
  label,
  shift,
  visible,
  target,
}: {
  marker: Marker;
  label: string;
  shift: number;
  visible: boolean;
  target: boolean;
}) {
  return (
    <li className="code-marker" data-marker={marker} aria-hidden="true" style={moved_(shift)}>
      {visible && (
        <div className="code-drag-label" data-target={target || undefined}>
          <span>{label}</span>
          <span className="code-drag-rule" />
        </div>
      )}
    </li>
  );
}

/** An empty section's drop box, shown while a drag could land there. */
function DropBox({
  marker,
  label,
  shift,
  visible,
  target,
}: {
  marker: Marker;
  label: string;
  shift: number;
  visible: boolean;
  target: boolean;
}) {
  return (
    <li className="code-marker" data-marker={marker} aria-hidden="true" style={moved_(shift)}>
      {visible && (
        <div className="code-drop-box" data-target={target || undefined}>
          {label}
        </div>
      )}
    </li>
  );
}

export function ThreadList({
  current: currentId,
  seeing: seeingId = currentId,
  opened,
  starting = false,
  navigate,
  picked: pickedHere = () => {},
  places,
}: {
  current: ThreadId | undefined;
  /** The thread the person is looking at: the open one, but none while a
   * phone's page is the list. */
  seeing?: ThreadId | undefined;
  /** The page already read an older thread outside the live list's last 50 settled. */
  opened?: Thread;
  starting?: boolean;
  navigate: Navigate<typeof views>;
  /** A thread of another computer was opened, by the kit's navigate. */
  picked?: () => void;
  /** Code's places: at the foot's start, before the undo notice; on a compact
   * page one row over the list, Needs you among them. */
  places?: ReactNode | ((needsYou: ReactNode) => ReactNode);
}) {
  const scroller = useRef<HTMLElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const anchor = useRef<{ id: ThreadId; top: number } | null>(null);
  const [workingOpen, setWorkingOpen] = useKeptOpen("code:sidebar:working-expanded", true);
  const [snoozedOpen, setSnoozedOpen] = useKeptOpen("code:sidebar:snoozed-expanded", false);
  const [settledOpen, setSettledOpen] = useKeptOpen("code:sidebar:settled-expanded", false);
  const computers = useComputers(opened);
  /** The computers that may hold threads and aren't read now. */
  const unreached = useUnreached();
  /** A computer other than the window's own is listed: each row has its computer's icon. */
  const others = computers.some((computer) => !computer.own);
  const own = computers.find((computer) => computer.own);
  /** Each thread the list holds, by its key: its computer, and the thread
   * as that computer has it; plus cached per-computer repo titles. */
  const { held, known, repoTitles } = useMemo(() => {
    const heldMap = new Map<ThreadId, { readonly computer: Computer; readonly thread: Thread }>();
    const knownList: Thread[] = [];
    const titleMaps = new Map<Computer, ReadonlyMap<string, string>>();
    for (const computer of computers) {
      const titlesByRepo = new Map<string, string>();
      for (const row of computer.repositories) titlesByRepo.set(row.id, row.title);
      titleMaps.set(computer, titlesByRepo);
      for (const thread of computer.threads) {
        const key = rowKey(computer.on, thread.id);
        heldMap.set(key, { computer, thread });
        knownList.push({ ...thread, id: key });
      }
    }
    return { held: heldMap, known: knownList, repoTitles: titleMaps };
  }, [computers]);
  /** The open thread: the window's own computer's, none while it has no entry. */
  const current =
    own !== undefined && currentId !== undefined ? rowKey(own.on, currentId) : undefined;
  const seeing = own !== undefined && seeingId !== undefined ? rowKey(own.on, seeingId) : undefined;
  // The lists as each computer's read gave them, by a version that changes
  // only when one of them does: a pending move waits for the next.
  const lists = computers.map((computer) => computer.threads);
  const version = useRef({ lists, at: 0 });
  if (
    lists.length !== version.current.lists.length ||
    lists.some((each, at) => each !== version.current.lists[at])
  )
    version.current = { lists, at: version.current.at + 1 };
  const listed = version.current.at;
  const [pending, setPending] = useState<Pending | null>(null);
  const threads = useMemo(() => ordered(known, pending), [known, pending]);
  const byKey = useMemo(() => new Map(threads.map((thread) => [thread.id, thread])), [threads]);
  const computerOf = (thread: Thread) => held.get(thread.id)?.computer;
  const agentOf = (thread: Thread) => computerOf(thread)?.agents[thread.agentKey];
  const turnOf = (thread: Thread) => computerOf(thread)?.turns[thread.agentKey];
  const titleIn = (computer: Computer | undefined, id: string) =>
    (computer === undefined ? undefined : repoTitles.get(computer)?.get(id)) ?? "";
  const prsOf = (thread: Thread) => {
    const computer = computerOf(thread);
    return computer === undefined ? [] : prItemsOf(thread, computer.kept, computer.live);
  };
  const seen = useCall(threadListService.seen);
  const [moved, setMoved] = useState<MovedNow | null>(null);
  /** Each computer's calls, made on its own run (`CallsOn`). */
  const calls = useRef<CallsBy>(new Map()).current;
  const callsOf = (computer: Computer): Calls =>
    calls.get(computer.on) ?? notReachedCalls(computer.name);
  /** `act` on the thread's own computer, with its ID there. */
  const onItsComputer = (
    thread: Thread,
    act: (calls: Calls, threadId: ThreadId) => Promise<Outcome>,
  ): Promise<Outcome> => {
    const found = held.get(thread.id);
    return found === undefined
      ? Promise.resolve({
          ok: false,
          problem: { code: "NOT_REACHED", message: `${thread.title} isn't listed now.` },
        })
      : act(callsOf(found.computer), found.thread.id);
  };
  /** `targets` grouped by computer, in the order the computers are listed,
   * each with its threads' IDs there. */
  const byComputer = (targets: readonly Thread[]) =>
    computers.flatMap((computer) => {
      const ids = targets.flatMap((each) => {
        const found = held.get(each.id);
        return found?.computer === computer ? [found.thread.id] : [];
      });
      return ids.length === 0 ? [] : [{ computer, ids }];
    });
  const deletedHere = useContext(DeletedHere);
  /** The threads picked to act on together. */
  const [selection, setSelection] = useState(NOTHING_PICKED);
  /** The act on several under way, as the menu for several says it. */
  const [acting, setActing] = useState<string | null>(null);
  /** Set before the first wait: one act on several runs at a time. */
  const actingNow = useRef(false);
  const namers = useRef<Namers>(new Map()).current;
  /** The last threads settled together, whose Undo is one. */
  const [together, setTogether] = useState<readonly ThreadId[]>([]);
  const pickedNote = useId();
  const [dragging, setDragging] = useState<Dragging | null>(null);
  /** The drag as the last pointer move laid it out, for its drop. */
  const draggingNow = useRef<Dragging | null>(null);
  const dragStart = useRef<DragStart | null>(null);
  const gesture = useRef<PointerGesture | null>(null);
  const [sweep, setSweep] = useState<{
    readonly act: SweepAct;
    readonly keys: ReadonlySet<ThreadId>;
  } | null>(null);
  /** The picked threads Snooze's Custom… asks a time for. */
  const [snoozingUntil, setSnoozingUntil] = useState<readonly Thread[] | null>(null);
  /** Snoozed threads' wakes the person has looked at this run. */
  const [wakesSeen, setWakesSeen] = useState<ReadonlySet<string>>(new Set());
  const now = useClock(threads, moved?.until ?? 0);
  const [settledShown, setSettledShown] = useState(SETTLED_FIRST);
  const [query, setQuery] = useState("");
  const compact = useCompact();
  const hand = useInHand();
  const sizes = compact ? COMPACT_SIZES : SIZES;
  /** Needs you: the list shows only the threads waiting on the person.
   * Each page draws the list anew; the filter stays on through them. */
  const [needsOnly, setNeedsOnlyHere] = useState(() => needsOnlyKept);
  const setNeedsOnly = (on: boolean) => {
    const showing = new Set(needingYou.map(({ id }) => id));
    setSelection(({ picked, anchor }) => ({
      picked: new Set([...picked].filter((id) => showing.has(id))),
      anchor: anchor !== null && showing.has(anchor) ? anchor : null,
    }));
    needsOnlyKept = on;
    setNeedsOnlyHere(on);
  };
  const searching = query.trim();
  const [problem, setProblem] = useState<Problem>();
  const report: Report = (ran) =>
    setProblem(ran.ok || ran.problem?.code === "DECLINED" ? undefined : ran.problem);
  // The thread the person is looking at has nothing unseen.
  const shownThread = seeing === undefined ? undefined : byKey.get(seeing);
  const shownDone = shownThread !== undefined && turnOf(shownThread)?._tag === "done";
  const { run: markSeen } = seen;
  useEffect(() => {
    if (shownDone && seeingId !== undefined) void markSeen({ threadId: seeingId });
  }, [shownDone, seeingId, markSeen]);
  // A pending move is drawn until the list it changed arrives, or, where
  // the call changed nothing it shows, a moment after its answer.
  /** The list as last drawn, for a call's answer to compare against. */
  const listedNow = useRef(listed);
  useLayoutEffect(() => {
    listedNow.current = listed;
  });
  const over = pending?.over ?? null;
  useEffect(() => {
    if (over === null) return;
    if (listed !== over) return setPending(null);
    const timer = setTimeout(() => setPending(null), PENDING_MS);
    return () => clearTimeout(timer);
  }, [listed, over]);

  /** Runs `act` on each of `targets` in turn, then says which it failed
   * for; the rest are done. A no to a confirmation stops the rest. One runs
   * at a time: while it does, the menu for several says so and offers none,
   * and its report is its own, shown as it ends. The picked threads are let
   * go as it begins. */
  const begin = (doing: string, count: number) => {
    if (actingNow.current) return false;
    actingNow.current = true;
    setActing(`${doing} ${count === 1 ? "1 thread" : `${count} threads`}…`);
    setSelection(NOTHING_PICKED);
    setProblem(undefined);
    return true;
  };
  const end = () => {
    actingNow.current = false;
    setActing(null);
  };
  const forEach = async (
    verb: string,
    doing: string,
    targets: readonly Thread[],
    act: (thread: Thread) => Promise<Outcome>,
  ) => {
    if (!begin(doing, targets.length)) return { failed: targets, stopped: true };
    const failed: Thread[] = [];
    const reasons: { title: string; reason: string | undefined }[] = [];
    let stopped = false;
    try {
      for (const thread of targets) {
        const ran = await act(thread);
        if (ran.ok) continue;
        if (ran.reason === "interrupted" || ran.problem?.code === "DECLINED") {
          stopped = true;
          break;
        }
        failed.push(thread);
        reasons.push({ title: thread.title, reason: ran.problem?.message });
      }
    } finally {
      end();
    }
    const said = setFailure(verb, reasons);
    if (said !== undefined) setProblem(said);
    return { failed, stopped };
  };
  /** Takes back settles, the last of them first: within its Undo each goes
   * back where it was; later, Un-settle puts each ahead of every other, and
   * this way they keep the order they had. */
  const unsettleAll = (targets: readonly Thread[]) =>
    void forEach("unsettle", "Un-settling", targets.toReversed(), (thread) =>
      onItsComputer(thread, (on, threadId) => on.unsettle({ threadId })),
    );
  const settleAll = (targets: readonly Thread[]) => {
    const go = forwardOf(targets.map((each) => each.id));
    void forEach("settle", "Settling", targets, (thread) =>
      onItsComputer(thread, (on, threadId) => on.settle({ threadId })),
    ).then(({ failed, stopped }) => {
      const settled = targets.filter((each) => !failed.includes(each));
      if (settled.length > 0) setTogether(settled.map((each) => each.id));
      if (!stopped && !failed.some((each) => each.id === current)) go();
    });
  };
  /** What the picked threads' menu does: each act once per thread, as its
   * row does it. The selection is let go as the act begins. */
  const setActs: SetActs = {
    pin: (targets) =>
      void forEach("pin", "Pinning", targets, (thread) =>
        onItsComputer(thread, (on, threadId) => on.move({ threadId, to: { _tag: "pinned" } })),
      ),
    unpin: (targets) =>
      void forEach("unpin", "Unpinning", targets, (thread) =>
        onItsComputer(thread, (on, threadId) => on.move({ threadId, to: { _tag: "active" } })),
      ),
    snooze: (targets, until) => {
      const go = forwardOf(targets.map((each) => each.id));
      void forEach("snooze", "Snoozing", targets, (thread) =>
        onItsComputer(thread, (on, threadId) =>
          on.move({ threadId, to: { _tag: "snoozed", until } }),
        ),
      ).then(({ failed }) => {
        if (!failed.some((each) => each.id === current)) go();
      });
    },
    snoozeCustom: (targets) => setSnoozingUntil(targets),
    settle: settleAll,
    unsettle: unsettleAll,
    // Each row's own Generate name: its answer is kept or dropped by the
    // row's one rule, and a row says itself why it couldn't be named.
    name: (targets) => {
      setSelection(NOTHING_PICKED);
      for (const thread of targets) namers.get(thread.id)?.onSelect();
    },
    // One call on each computer: the person's reading state, nothing to
    // wait for or undo.
    markUnread: (targets) => {
      setSelection(NOTHING_PICKED);
      const groups = byComputer(targets);
      void Promise.all(
        groups.map(async ({ computer, ids }) => ({
          computer,
          outcome: await callsOf(computer).markUnread({ threadIds: ids }),
        })),
      ).then((ran) => {
        const [only] = ran;
        if (ran.length === 1 && only !== undefined) report(only.outcome);
        else setProblem(outcomesSaid("mark unread", ran));
      });
    },
    // One call and one card on each computer; with the open thread among
    // them on its computer alone, through its page, which then shows the
    // next. Over several computers the list owns the whole batch, the open
    // thread's computer included, and asks that one last: its removal takes
    // the page away as it is published, so nothing is still to ask or say then.
    remove: (targets) => {
      const here = targets.find((each) => each.id === current);
      const groups = byComputer(targets);
      if (here !== undefined && deletedHere !== null && groups.length === 1) {
        setSelection(NOTHING_PICKED);
        deletedHere.run(
          targets
            .filter((each) => each !== here)
            .flatMap((each) => {
              const found = held.get(each.id);
              return found === undefined ? [] : [found.thread.id];
            }),
        );
        return;
      }
      if (!begin("Deleting", targets.length)) return;
      void (async () => {
        const ran: { computer: Computer; outcome: Outcome }[] = [];
        const ownLast =
          here === undefined
            ? groups
            : [
                ...groups.filter((each) => !each.computer.own),
                ...groups.filter((each) => each.computer.own),
              ];
        try {
          for (const { computer, ids } of ownLast)
            ran.push({ computer, outcome: await callsOf(computer).remove({ threadIds: ids }) });
        } finally {
          end();
        }
        const [only] = ran;
        if (ran.length === 1 && only !== undefined) report(only.outcome);
        else setProblem(outcomesSaid("delete", ran));
        // The open thread went, and no computer failed (a no is the
        // person's own answer): the page moves on; else it stays, saying why.
        if (
          here !== undefined &&
          ran.every(({ outcome }) => outcome.ok || outcome.problem?.code === "DECLINED") &&
          ran.some(({ computer, outcome }) => computer.own && outcome.ok)
        )
          deletedHere?.gone();
      })();
    },
  };

  const statuses = useMemo(
    () =>
      new Map(
        threads.map((thread) => {
          const computer = held.get(thread.id)?.computer;
          const settingUp = thread.repositories.some(
            (each) => computer?.settingUp[each.id] !== undefined,
          );
          return [
            thread.id,
            shownOf(
              statusOf(thread, computer?.agents[thread.agentKey], computer?.turns[thread.agentKey]),
              settingUp,
            ),
          ];
        }),
      ),
    [threads, held],
  );
  const statusFor = (thread: Thread) => statuses.get(thread.id) ?? null;
  // A snoozed thread that woke, on its time or by raising its hand, is seen
  // once it is open.
  const shownWokeAt =
    shownThread === undefined ? null : wokeAt(shownThread, statusFor(shownThread), now);
  const shownWake =
    shownThread === undefined || shownWokeAt === null ? null : wakeKey(shownThread.id, shownWokeAt);
  useEffect(() => {
    if (shownWake !== null)
      setWakesSeen((was) => (was.has(shownWake) ? was : new Set([...was, shownWake])));
  }, [shownWake]);
  const { pinned, active, working, snoozed, settled } = useMemo(
    () => sectionsOf(threads, (thread) => statuses.get(thread.id) ?? null, now),
    [threads, statuses, now],
  );
  const settledUndo = undoLines(settled, together, now);
  // The latest Undo, the foot's notice: a move, or the threads settled
  // together as one.
  const latest = latestUndo(moved, settled, now);
  const undoLine =
    latest?.kind === "settle"
      ? settledUndo.find((line) => line.some((thread) => thread.id === latest.threadId))
      : undefined;
  // Undo from the keyboard (⌘Z, in Matter's Shortcuts): the foot's Undo.
  const undoLatest = () => {
    const last = latestUndo(moved, settled, Date.now());
    if (last === null) return;
    if (last.kind === "move") return moved?.undo();
    const line = undoLines(settled, together, Date.now()).find((each) =>
      each.some((thread) => thread.id === last.threadId),
    );
    if (line !== undefined) unsettleAll(line);
  };
  useCommand(commands.undoInList, undoLatest);

  const visibleIn = (section: readonly Thread[], open: boolean) =>
    open ? section : section.filter((thread) => thread.id === current);
  const listedSettled = settledOpen ? settled.slice(0, settledShown) : [];
  const chosenSettled = settled.find((thread) => thread.id === current);
  if (chosenSettled && !listedSettled.includes(chosenSettled)) listedSettled.push(chosenSettled);
  const shownWorking = visibleIn(working, workingOpen);
  const shownSnoozed = visibleIn(snoozed, snoozedOpen);
  const hiddenSettled = settledOpen ? settled.length - listedSettled.length : 0;
  const sectionOf = new Map<ThreadId, Section>([
    ...pinned.map((thread) => [thread.id, "pinned"] as const),
    ...active.map((thread) => [thread.id, "active"] as const),
    ...working.map((thread) => [thread.id, "working"] as const),
    ...snoozed.map((thread) => [thread.id, "snoozed"] as const),
    ...settled.map((thread) => [thread.id, "settled"] as const),
  ]);
  const rowsOf = (section: Section, rows: readonly Thread[]): ListItem[] =>
    rows.map((thread) => ({ kind: "thread", id: thread.id, section }));
  const marker = (name: Marker): ListItem => ({ kind: "marker", marker: name });
  /** The threads waiting on the person, in the list's own order (pins
   * first): what their rows say waits on them. */
  const needingYou = [...pinned, ...active].filter((thread) => {
    const top = topStatusOf(
      statusFor(thread),
      turnOf(thread),
      thread.id !== current && wokeOf(thread, statusFor(thread), now, wakesSeen),
    );
    return top !== null && NEEDS_YOU.has(top.kind);
  });
  /** A phone's groups: what waits on the person is in none of the others. */
  const calm = (rows: readonly Thread[]) => rows.filter((thread) => !needingYou.includes(thread));
  const handPinned = hand ? calm(pinned) : [];
  const handRecent = hand
    ? calm([...active, ...working]).toSorted((a, b) => restingAt(b) - restingAt(a))
    : [];
  const visible = hand
    ? [...needingYou, ...handPinned, ...handRecent, ...shownSnoozed, ...listedSettled]
    : needsOnly
      ? needingYou
      : [...pinned, ...active, ...shownWorking, ...shownSnoozed, ...listedSettled];
  const order = visible.map((thread) => thread.id);
  /** Rows each in their own section, whatever group draws them. */
  const placed = (rows: readonly Thread[]): ListItem[] =>
    rows.map(({ id }) => ({ kind: "thread", id, section: sectionOf.get(id) ?? "active" }));
  const group = (name: Marker, rows: readonly Thread[]) =>
    rows.length === 0 ? [] : [marker(name), ...placed(rows)];
  const shelved = (shelf: "snoozed" | "settled", all: number, rows: readonly Thread[]) =>
    all === 0 ? [] : [marker(`${shelf}-header`), ...rowsOf(shelf, rows)];
  const items: readonly ListItem[] =
    threads.length === 0
      ? []
      : hand
        ? [
            ...group("needs-group", needingYou),
            ...group("pinned-group", handPinned),
            // Alone, the threads need no name over them.
            ...(needingYou.length + handPinned.length === 0
              ? placed(handRecent)
              : group("recent-group", handRecent)),
            ...shelved("snoozed", snoozed.length, shownSnoozed),
            ...shelved("settled", settled.length, listedSettled),
            ...(hiddenSettled > 0 ? [marker("settled-more")] : []),
          ]
        : needsOnly
          ? needingYou.map((thread) => ({
              kind: "thread",
              id: thread.id,
              section: thread.place._tag === "pinned" ? "pinned" : "active",
            }))
          : [
              marker("pinned-header"),
              ...rowsOf("pinned", pinned),
              marker("pinned-divider"),
              marker("active-placeholder"),
              ...rowsOf("active", active),
              ...(working.length > 0
                ? [marker("working-header"), ...rowsOf("working", shownWorking)]
                : []),
              ...(snoozed.length > 0
                ? [marker("snoozed-header"), ...rowsOf("snoozed", shownSnoozed)]
                : []),
              marker("settled-header"),
              marker("settled-placeholder"),
              ...rowsOf("settled", listedSettled),
              ...(hiddenSettled > 0 ? [marker("settled-more")] : []),
            ];
  /** A row of a computer that is away: not picked, swept, acted on or gone on to. */
  const isAway = (id: ThreadId) => held.get(id)?.computer.away === true;
  /** Read before an act parks `ids` (settles or snoozes them), and called
   * once it answered ok: where the window goes once they are put away, when
   * the open thread is among them (T3's `planForwardNavigation`): the next
   * active, pinned or working row after it that the act leaves, wrapping
   * from the top, whichever computer it is on (another's opens there, by
   * the kit's navigate) but one that is away; else a new thread in its first repository. Nothing
   * for other threads. */
  const forwardOf = (ids: readonly ThreadId[]) => {
    if (current === undefined || !ids.includes(current)) return () => {};
    const open = byKey.get(current);
    const awake = [...pinned, ...active, ...working]
      .map((thread) => thread.id)
      .filter((id) => !isAway(id));
    const next = forwardFrom(
      awake.includes(current) ? awake : [current, ...awake],
      current,
      new Set(ids),
    );
    const repository = open?.repositories[0]?.repositoryId;
    const found = next === null ? undefined : held.get(next);
    return () => {
      if (found === undefined)
        return navigate("start", repository === undefined ? {} : { repository });
      if (found.computer.own) return navigate("thread", { id: found.thread.id });
      pickedHere();
      callsOf(found.computer).open("thread", { id: found.thread.id });
    };
  };
  const reachable = visible.filter(({ id }) => !isAway(id));
  const picked = pickedIn(selection, reachable);
  const set: SetMenu | null =
    picked.length < 2
      ? null
      : {
          label: `${picked.length} threads`,
          // Read as the row draws its menu: each row's naming as it is then.
          groups: () =>
            setMenu({
              threads: picked,
              offs: (thread) =>
                offsOf({
                  working: isWorking(agentOf(thread)),
                  snoozable: canSnooze(statusFor(thread)),
                }),
              now: Date.now(),
              nameable: picked.filter((thread) => namers.get(thread.id)?.disabled === false),
              unreadable: picked.filter((thread) =>
                marksUnread(statusFor(thread), thread.id === current),
              ),
              acting,
              acts: setActs,
            }),
        };

  /** Puts `thread` at `spot`, drawn there at once, and offers Undo to put
   * it back where it was. */
  const put = (thread: Thread, spot: Spot) => {
    const found = held.get(thread.id);
    if (found === undefined) return;
    const { computer } = found;
    const was = spotOf(found.thread);
    const go = spot.to === "settled" ? forwardOf([thread.id]) : () => {};
    setPending({ id: thread.id, spot, over: null });
    void callsOf(computer)
      .place({ threadId: found.thread.id, to: spot.to, position: spot.position })
      .then((ran) => {
        setPending((now) =>
          now?.id === thread.id ? (ran.ok ? { ...now, over: listedNow.current } : null) : now,
        );
        report(ran);
        if (ran.ok) go();
        // A settle offers its own Undo.
        if (!ran.ok || spot.to === "settled") return;
        const at = Date.now();
        setMoved({
          title: thread.title,
          at,
          until: at + MOVE_UNDO_MS,
          // Asked of its computer as it is then: one gone since says so.
          undo: () => {
            setMoved(null);
            const on = callsOf(computer);
            void (
              "snoozed" in was
                ? on.move({
                    threadId: found.thread.id,
                    to: { _tag: "snoozed", until: was.snoozed },
                  })
                : on.place({ threadId: found.thread.id, to: was.to, position: was.position })
            ).then(report);
          },
        });
      });
  };

  /** Lays the rows out for the drag at the pointer's `clientY`, using the
   * list's cached start top adjusted for scroll instead of reading layout. */
  const dragTo = (id: ThreadId, from: Section, clientY: number) => {
    const start = dragStart.current;
    if (start === null) return;
    const scrolled = (scroller.current?.scrollTop ?? 0) - start.initialScrollTop;
    const offset = clientY - (start.listTop - scrolled) - start.y;
    const ownTop = start.base.tops.get(id) ?? 0;
    const ownHeight = start.base.heights.get(id) ?? 0;
    const target = targetAt({
      items: start.items,
      base: start.base,
      dragged: id,
      y: ownTop + ownHeight / 2 + offset,
    });
    const layout = layoutOf({
      items: start.items,
      boxes: start.boxes,
      dragged: id,
      target: target ?? start.own,
      settledOpen: start.settledOpen,
      sizes,
    });
    const shifts = new Map<string, number>();
    for (const [key, box] of start.boxes) {
      const top = layout.tops.get(key);
      shifts.set(key, top === undefined ? 0 : top - box.top);
    }
    shifts.set(id, ownTop - (start.boxes.get(id)?.top ?? ownTop) + offset);
    draggingNow.current = { id, from, target, shifts };
    setDragging(draggingNow.current);
  };

  /** A press on a row that may become its drag. */
  const dragPress = (thread: Thread, from: Section) => (event: PointerEvent) => {
    if (gesture.current !== null || pending !== null) return;
    let frame = 0;
    let moveFrame = 0;
    let pendingY = 0;
    // As far down as the list went when the drag began: the dragged row,
    // carried along as the list scrolls, would otherwise lengthen it.
    let most = 0;
    const scroll = () => {
      const box = scroller.current;
      const point = gesture.current?.point;
      const area = dragStart.current?.scrollerRect ?? null;
      if (box !== null && area !== null && point !== undefined) {
        const edge = area.height * SCROLL_EDGE;
        const step =
          point.y < area.top + edge
            ? -SCROLL_SPEED
            : point.y > area.bottom - edge
              ? SCROLL_SPEED
              : 0;
        const to = Math.max(0, Math.min(most, box.scrollTop + step));
        if (to !== box.scrollTop) {
          box.scrollTop = to;
          dragTo(thread.id, from, point.y);
        }
      }
      frame = requestAnimationFrame(scroll);
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      if (moveFrame !== 0) {
        cancelAnimationFrame(moveFrame);
        moveFrame = 0;
      }
      gesture.current = null;
      dragStart.current = null;
    };
    gesture.current = new PointerGesture({
      event,
      distance: DRAG_DISTANCE,
      onStart: ({ y }) => {
        const ul = list.current;
        if (ul === null) return;
        const boxes = new Map<string, Box>();
        for (const child of ul.children) {
          if (!(child instanceof HTMLElement)) continue;
          const key =
            child.dataset.threadItem ?? (child.dataset.marker && `marker:${child.dataset.marker}`);
          if (key) boxes.set(key, { top: child.offsetTop, height: child.offsetHeight });
        }
        const own = ownTarget(items, thread.id);
        if (own === null) return;
        const base = layoutOf({
          items,
          boxes,
          dragged: thread.id,
          target: own,
          settledOpen,
          sizes,
        });
        motion.current?.suspend();
        const box = scroller.current;
        most = box === null ? 0 : box.scrollHeight - box.clientHeight;
        const listTop = ul.getBoundingClientRect().top;
        const rect = box?.getBoundingClientRect() ?? null;
        dragStart.current = {
          items,
          boxes,
          base,
          own,
          y: y - listTop,
          listTop,
          initialScrollTop: box?.scrollTop ?? 0,
          scrollerRect:
            rect === null ? null : { top: rect.top, bottom: rect.bottom, height: rect.height },
          settledOpen,
        };
        frame = requestAnimationFrame(scroll);
      },
      onMove: ({ y }) => {
        pendingY = y;
        if (moveFrame !== 0) return;
        moveFrame = requestAnimationFrame(() => {
          moveFrame = 0;
          dragTo(thread.id, from, pendingY);
        });
      },
      onEnd: () => {
        if (moveFrame !== 0) {
          cancelAnimationFrame(moveFrame);
          moveFrame = 0;
          dragTo(thread.id, from, pendingY);
        }
        const start = dragStart.current;
        const target = draggingNow.current?.target ?? null;
        // Rows go on from where the drag left them to where they land, in
        // the same commit as the move is drawn.
        motion.current?.release();
        if (start !== null && target !== null && DROPPABLE.has(target.section)) {
          const unchanged =
            target.section === start.own.section &&
            (target.section === "settled" || target.index === start.own.index);
          const group = start.items.filter(
            (item) =>
              item.kind === "thread" && item.section === target.section && item.id !== thread.id,
          );
          // Between the rows it was dropped between, whichever computers they are on.
          const others = group.flatMap((item) => {
            const row = item.kind === "thread" ? byKey.get(item.id) : undefined;
            return row === undefined ? [] : [row];
          });
          if (!unchanged)
            put(
              thread,
              dropAt(
                others,
                target.index,
                thread,
                target.section === "settled"
                  ? "settled"
                  : target.section === "pinned"
                    ? "pinned"
                    : "active",
              ),
            );
        }
        draggingNow.current = null;
        setDragging(null);
        stop();
      },
      onCancel: () => {
        if (dragStart.current !== null) motion.current?.release();
        draggingNow.current = null;
        setDragging(null);
        stop();
      },
    });
  };

  /** A press on a row's Settle, Un-settle or Wake that may sweep the rows
   * of its section it crosses (T3's `startActionSweep`). */
  const sweepPress = (thread: Thread) => (act: SweepAct, event: PointerEvent) => {
    if (gesture.current !== null) return;
    const origin = thread.id;
    const section = sectionOf.get(origin);
    const canApply = (id: ThreadId) => sectionOf.get(id) === section && !isAway(id);
    let target: ThreadId | null = null;
    let swept: ThreadId[] = [];
    const sweepTo = (id: ThreadId | null) => {
      if (id === null || id === target) return;
      target = id;
      swept = sweepKeys(order, origin, id, canApply);
      setSweep({ act, keys: new Set(swept) });
    };
    const rowAt = (clientY: number): ThreadId | null => {
      let found: ThreadId | null = null;
      for (const row of list.current?.querySelectorAll<HTMLElement>("li[data-thread-item]") ?? []) {
        if (found !== null && row.getBoundingClientRect().top > clientY) break;
        found = (row.dataset.threadItem as ThreadId | undefined) ?? null;
      }
      return found;
    };
    gesture.current = new PointerGesture({
      event,
      distance: DRAG_DISTANCE,
      onStart: () => sweepTo(origin),
      onMove: ({ y }) => sweepTo(rowAt(y)),
      onEnd: () => {
        const targets = visible.filter((each) => swept.includes(each.id));
        setSweep(null);
        gesture.current = null;
        if (act === "settle") settleAll(targets);
        else if (act === "unsettle") unsettleAll(targets);
        else
          void forEach("wake", "Waking", targets, (each) =>
            onItsComputer(each, (on, threadId) => on.move({ threadId, to: { _tag: "active" } })),
          );
      },
      onCancel: () => {
        setSweep(null);
        gesture.current = null;
      },
    });
  };
  const scrollFrame = useRef(0);
  useEffect(
    () => () => {
      gesture.current?.cancel();
      if (scrollFrame.current !== 0) cancelAnimationFrame(scrollFrame.current);
    },
    [],
  );

  // Where rows lie changes only with which rows show, in what order and
  // shape, under which headings, folded or not: the list measures itself
  // again for that alone, never for a push that changed only what a row
  // says (the list is always on screen).
  const folds = `${workingOpen}${snoozedOpen}${settledOpen}${settledShown}`;
  const isDragging = dragging !== null;
  const isSweeping = sweep !== null;
  const geometry = useMemo(
    () =>
      [
        current ?? "",
        folds,
        searching,
        isDragging ? "dragging" : "",
        isSweeping ? "sweeping" : "",
        ...items.map((item) => {
          if (item.kind !== "thread") return itemKey(item);
          const thread = byKey.get(item.id);
          const computer = thread === undefined ? undefined : held.get(thread.id)?.computer;
          // A card has its third line with a branch or a pull request.
          const third =
            thread !== undefined &&
            (branchesOf(thread) !== null ||
              (computer !== undefined &&
                prItemsOf(thread, computer.kept, computer.live).length > 0));
          return `${item.id}:${item.section}:${third ? 3 : 2}`;
        }),
      ].join("|"),
    [current, folds, searching, isDragging, isSweeping, items, byKey, held],
  );

  // The open thread's row stays where it was on screen as the rows around it
  // change. Read before the rows' motion moves them, and not while a drag
  // moves them aside; once it ends, the list stays where the drag left it.
  const dragged = useRef(false);
  const anchoredFor = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (anchoredFor.current === geometry) return;
    anchoredFor.current = geometry;
    if (scrollFrame.current !== 0) {
      cancelAnimationFrame(scrollFrame.current);
      scrollFrame.current = 0;
    }
    if (dragging !== null) {
      dragged.current = true;
      return;
    }
    const box = scroller.current;
    const row = box?.querySelector<HTMLElement>('[data-row][aria-current="page"]');
    if (!box || !row || current === undefined) {
      anchor.current = null;
      return;
    }
    const top = row.getBoundingClientRect().top;
    if (dragged.current) {
      dragged.current = false;
      anchor.current = { id: current, top };
      return;
    }
    const shifted = anchor.current?.id !== current || anchor.current.top !== top;
    if (anchor.current?.id === current) box.scrollTop += top - anchor.current.top;
    // A clock tick must not pull the person back while they browse other rows.
    if (shifted) row.scrollIntoView?.({ block: "nearest" });
    anchor.current = { id: current, top: row.getBoundingClientRect().top };
  });

  // Rows slide, arrive and leave (T3's list motion); a row something else
  // moved is deaf to a press for a moment (T3's shift guard).
  const motion = useRef<ReturnType<typeof createSidebarListMotion> | null>(null);
  const guard = useRef<ReturnType<typeof createSidebarShiftGuard> | null>(null);
  const hasList = items.length > 0 && searching === "";
  useLayoutEffect(() => {
    const ul = list.current;
    if (!hasList || ul === null) return;
    motion.current = createSidebarListMotion(ul);
    guard.current = createSidebarShiftGuard(ul);
    return () => {
      motion.current?.dispose();
      guard.current?.dispose();
      motion.current = null;
      guard.current = null;
    };
  }, [hasList]);
  const lastFolds = useRef(folds);
  const movedFor = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (movedFor.current === geometry) return;
    movedFor.current = geometry;
    // Shelf rows would travel over the headers below a bottom-anchored
    // shelf: a fold or unfold doesn't animate.
    const folded = lastFolds.current !== folds;
    lastFolds.current = folds;
    if (dragging === null) motion.current?.update(!folded && sweep === null && items.length > 0);
    guard.current?.update();
  });

  /** How many threads have each title. */
  const titles = useMemo(() => {
    const map = new Map<string, number>();
    for (const thread of threads) map.set(thread.title, (map.get(thread.title) ?? 0) + 1);
    return map;
  }, [threads]);
  const titleOf = (key: ThreadId, id: string) => titleIn(held.get(key)?.computer, id);
  const dragVerb =
    dragging === null ? null : dropVerbOf(dragging.from, dragging.target?.section ?? null);
  const shiftOf = (key: string) => dragging?.shifts.get(key) ?? 0;
  const targetSection = dragging?.target?.section ?? null;

  /** Where `thread` can step to in its group, up and down. */
  const stepsFor = (thread: Thread, section: Section) => {
    if (section !== "pinned" && section !== "active") return { up: null, down: null };
    const group = section === "pinned" ? pinned : active;
    return stepsOf(group, group.indexOf(thread), section);
  };
  // What every row asks of the list, read as each is used: one object for
  // the list's life, so a row is drawn again only for its own facts.
  const forRows = {
    // Opened from Needs you, a thread takes the person to what it waits on.
    navigate: ((...to: Parameters<typeof navigate>) => {
      const [view, params] = to as [string, { id?: ThreadId }];
      if (needsOnly && view === "thread" && params.id !== undefined) focusWaitingOnOpen(params.id);
      navigate(...to);
    }) as typeof navigate,
    opened: pickedHere,
    report,
    press: (id: ThreadId, how: Press) => {
      if (how !== "alone" && isAway(id)) return;
      const among = reachable.map((each) => each.id);
      setSelection((was) => pressed(was, id, how, among, current));
    },
    setMenu: () => set,
    step: (id: ThreadId, way: "up" | "down") => {
      const thread = byKey.get(id);
      const section = sectionOf.get(id);
      if (thread === undefined || section === undefined) return;
      const spot = stepsFor(thread, section)[way];
      if (spot !== null) put(thread, spot);
    },
    titleOf,
    kept: (key: ThreadId) => held.get(key)?.computer.kept ?? {},
    dragPress: (id: ThreadId, section: Section, event: PointerEvent) => {
      const thread = byKey.get(id);
      if (thread !== undefined) dragPress(thread, section)(event);
    },
    sweep: (id: ThreadId, act: SweepAct, event: PointerEvent) => {
      const thread = byKey.get(id);
      if (thread !== undefined) sweepPress(thread)(act, event);
    },
    forward: forwardOf,
    deleteHere: () => {
      if (deletedHere === null) return false;
      deletedHere.run();
      return true;
    },
  };
  // Set as the list draws: its rows draw after it, and read it as they do.
  const latestRef = useRef(forRows);
  latestRef.current = forRows;
  const handlers = useRef<RowHandlers>({
    navigate: ((...to: Parameters<typeof navigate>) =>
      latestRef.current.navigate(...to)) as typeof navigate,
    opened: () => latestRef.current.opened(),
    report: (ran) => latestRef.current.report(ran),
    press: (id, how) => latestRef.current.press(id, how),
    setMenu: () => latestRef.current.setMenu(),
    step: (id, way) => latestRef.current.step(id, way),
    titleOf: (key, id) => latestRef.current.titleOf(key, id),
    kept: (key) => latestRef.current.kept(key),
    dragPress: (id, section, event) => latestRef.current.dragPress(id, section, event),
    sweep: (id, act, event) => latestRef.current.sweep(id, act, event),
    forward: (ids) => latestRef.current.forward(ids),
    deleteHere: () => latestRef.current.deleteHere(),
  }).current;

  const row = (thread: Thread, section: Section) => {
    // A phone lists by time: there is no place up or down to go to.
    const { up, down } = hand ? { up: null, down: null } : stepsFor(thread, section);
    const shown =
      thread.id === current && statusFor(thread)?.kind === "completed" ? null : statusFor(thread);
    const drag: RowDrag | null =
      dragging === null
        ? null
        : {
            shift: shiftOf(thread.id),
            lifted: dragging.id === thread.id,
            verb: dragging.id === thread.id ? dragVerb : null,
          };
    const sweptVerb: DropVerb | null = sweep?.keys.has(thread.id) ? sweep.act : null;
    const found = held.get(thread.id);
    if (found === undefined) return null;
    const { computer } = found;
    const badge = {
      name: computer.name,
      icon: computer.icon,
      own: computer.own,
      away: computer.away,
      said: others,
    };
    return (
      <On key={thread.id} on={computer.on}>
        <Row
          thread={pending?.id === thread.id ? { ...thread, id: found.thread.id } : found.thread}
          rowKey={thread.id}
          computer={badge}
          section={section}
          agent={agentOf(thread)}
          top={topStatusOf(
            shown,
            turnOf(thread),
            thread.id !== current && wokeOf(thread, statusFor(thread), now, wakesSeen),
          )}
          current={thread.id === current}
          picked={selection.picked.has(thread.id) && !computer.away}
          namers={namers}
          pickedNote={pickedNote}
          twin={(titles.get(thread.title) ?? 0) > 1}
          repositories={thread.repositories.map((member) => titleIn(computer, member.repositoryId))}
          canUp={up !== null}
          canDown={down !== null}
          prs={prsOf(thread)}
          drag={drag}
          swept={sweptVerb}
          dragging={dragging !== null || sweep !== null}
          // Working rows are the agent's: they take no drops and move by
          // themselves (T3's).
          draggable={section !== "working" && !needsOnly && !hand}
          unreadable={marksUnread(statusFor(thread), thread.id === current)}
          // The page's Delete is read here, once: a row reads no context,
          // which the page gives anew with each of its updates.
          deletingHere={thread.id === current && deletedHere?.busy === true}
          handlers={handlers}
        />
      </On>
    );
  };

  const settledCount = settled.length;
  const anchoredShelf = working.length > 0 ? "working" : snoozed.length > 0 ? "snoozed" : "settled";
  const drawn = items.map((item) => {
    if (item.kind === "thread") {
      const thread = byKey.get(item.id);
      if (thread === undefined) return null;
      return row(thread, item.section);
    }
    const shift = shiftOf(itemKey(item));
    switch (item.marker) {
      case "needs-group":
      case "pinned-group":
      case "recent-group":
        return (
          <li key={item.marker} className="code-group" data-marker={item.marker}>
            <h2>{GROUPS[item.marker]}</h2>
          </li>
        );
      case "pinned-header":
        return (
          <DragLabel
            key="pinned-header"
            marker="pinned-header"
            label="Pinned"
            shift={shift}
            visible={dragging !== null}
            target={targetSection === "pinned"}
          />
        );
      case "pinned-divider":
        return (
          <DragLabel
            key="pinned-divider"
            marker="pinned-divider"
            label="Active"
            shift={shift}
            visible={dragging !== null}
            target={targetSection === "active"}
          />
        );
      case "active-placeholder":
        return (
          <DropBox
            key="active-placeholder"
            marker="active-placeholder"
            label="Active"
            shift={shift}
            visible={
              dragging !== null &&
              (active.length === 0 ||
                (dragging.from === "active" &&
                  active.length === 1 &&
                  targetSection !== null &&
                  targetSection !== "active"))
            }
            target={targetSection === "active"}
          />
        );
      case "working-header":
        return (
          <ShelfHeader
            key="working-header"
            shelf="working"
            label="Working"
            shift={shift}
            count={String(working.length)}
            open={workingOpen}
            toggle={() => setWorkingOpen(!workingOpen)}
            anchored={anchoredShelf === "working"}
          />
        );
      case "snoozed-header":
        return (
          <ShelfHeader
            key="snoozed-header"
            shelf="snoozed"
            label="Snoozed"
            shift={shift}
            count={String(snoozed.length)}
            open={snoozedOpen}
            toggle={() => setSnoozedOpen(!snoozedOpen)}
            anchored={anchoredShelf === "snoozed"}
          />
        );
      case "settled-header":
        return (
          <ShelfHeader
            key="settled-header"
            shelf="settled"
            label="Settled"
            shift={shift}
            // The copy holds the last 50 settled; past that there are more.
            count={settledCount >= SETTLED_SHOWN ? `${settledCount}+` : String(settledCount)}
            open={settledOpen}
            toggle={() => {
              setSettledOpen(!settledOpen);
              setSettledShown(SETTLED_FIRST);
            }}
            anchored={anchoredShelf === "settled"}
            dragging={dragging !== null}
            target={targetSection === "settled"}
          />
        );
      case "settled-placeholder":
        return (
          <DropBox
            key="settled-placeholder"
            marker="settled-placeholder"
            label="Settled"
            shift={shift}
            visible={
              dragging !== null &&
              (listedSettled.length === 0 ||
                (dragging.from === "settled" &&
                  listedSettled.length === 1 &&
                  targetSection !== null &&
                  targetSection !== "settled"))
            }
            target={targetSection === "settled"}
          />
        );
      case "settled-more":
        return (
          <li
            key="settled-more"
            className="code-more-item"
            data-marker="settled-more"
            style={moved_(shift)}
          >
            <button
              type="button"
              className="code-more"
              onClick={() => setSettledShown(settledShown + SETTLED_PAGE)}
            >
              <Icon name="chevronDown" />
              Show {Math.min(hiddenSettled, SETTLED_PAGE)} more
            </button>
          </li>
        );
      default:
        return null;
    }
  });

  /** The arrow keys walk the rows and shelf headings, as T3's tree does;
   * Left and Right fold and unfold a shelf. Keys a row's own control keeps
   * aren't heard. */
  const walk = (event: KeyboardEvent<HTMLUListElement>) => {
    const from = event.target;
    if (!(from instanceof HTMLElement) || event.altKey || event.metaKey || event.ctrlKey) return;
    const shelf = from.matches(".code-shelf-button") ? from : null;
    if (!from.matches("[data-row]") && shelf === null) return;
    if (shelf !== null && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      const open = shelf.getAttribute("aria-expanded") === "true";
      if (open === (event.key === "ArrowLeft")) {
        event.preventDefault();
        shelf.click();
      }
      return;
    }
    const stops = [
      ...event.currentTarget.querySelectorAll<HTMLElement>("[data-row], .code-shelf-button"),
    ];
    const at = stops.indexOf(from);
    const to =
      event.key === "ArrowDown"
        ? stops[at + 1]
        : event.key === "ArrowUp"
          ? stops[at - 1]
          : event.key === "Home"
            ? stops[0]
            : event.key === "End"
              ? stops.at(-1)
              : undefined;
    if (to === undefined) return;
    event.preventDefault();
    to.focus();
    to.scrollIntoView?.({ block: "nearest" });
  };

  /** Each computer listed whose threads couldn't be read, said in the list's quiet way. */
  const unread = computers.flatMap((computer) =>
    computer.read.state === "failed" ? [{ computer, problem: computer.read.problem }] : [],
  );
  // Said only from reads that came back empty: none while one is on its way,
  // failed or isn't bound at all, nor while a computer that may hold threads
  // isn't read (Matter's line above says which).
  const none =
    computers.length > 0 &&
    unreached.length === 0 &&
    computers.every((computer) => computer.read.state === "ready" && computer.threads.length === 0);
  /** The window's own computer's rows in the list's order, by their IDs
   * there: what the thread shortcuts move among. */
  const ownOrder = visible.flatMap((thread) => {
    const found = held.get(thread.id);
    return found?.computer.own === true ? [found.thread.id] : [];
  });

  const notice =
    acting !== null
      ? { text: acting, full: acting, undo: null }
      : latest?.kind === "move" && moved !== null
        ? { text: "Moved", full: `Moved ${moved.title}`, undo: moved.undo }
        : undoLine !== undefined && undoLine.length > 0
          ? {
              text:
                undoLine.length > 1
                  ? `Settled ${undoLine.length}`
                  : undoLine[0]?.place._tag === "settled" && undoLine[0].place.reason === "idle"
                    ? "Settled after 7 quiet days"
                    : "Settled",
              full: `Settled ${undoLine.map((thread) => thread.title).join(", ")}`,
              undo: () => unsettleAll(undoLine),
            }
          : null;

  const search = (
    <SearchField
      variant="quiet"
      className="code-sidebar-search"
      label="Search threads"
      placeholder={compact ? "Search threads" : "Search"}
      maxLength={200}
      value={query}
      onValue={setQuery}
    />
  );
  const needsYou = (needsOnly || needingYou.length > 0) && (
    <Tooltip label={needsOnly ? "Show all threads" : "Show only the threads waiting on you"}>
      <Button
        size="sm"
        variant="ghost"
        className="code-needs-you"
        aria-pressed={needsOnly}
        onClick={() => setNeedsOnly(!needsOnly)}
      >
        Needs you <span className="code-needs-you-count">{needingYou.length}</span>
      </Button>
    </Tooltip>
  );

  // On a phone, Needs you is a word in the places' row.
  const needsYouWords = (needsOnly || needingYou.length > 0) && (
    <button
      type="button"
      className="code-places-needs"
      aria-pressed={needsOnly}
      onClick={() => setNeedsOnly(!needsOnly)}
    >
      Needs you {needingYou.length}
    </button>
  );

  const undoNotice = (
    <UndoNotice
      text={notice?.text ?? null}
      full={notice?.full ?? ""}
      undo={notice?.undo ?? null}
      alone={compact}
    />
  );

  return (
    <>
      {compact ? (
        <WindowDock
          label="Search or start a thread"
          lead={{
            label: "New thread",
            icon: hand ? "add" : "edit",
            onSelect: () => navigate("start", {}),
          }}
        >
          {search}
        </WindowDock>
      ) : (
        <header className="code-sidebar-head">
          {search}
          {needsYou}
          <Tooltip label={shortcutHint("New thread", commands.newThread)}>
            <Button
              variant="ghost"
              className="code-sidebar-icon"
              icon={<ChromeIcon name="compose" />}
              aria-label="New thread"
              aria-current={starting ? "page" : undefined}
              onClick={() => navigate("start", {})}
            />
          </Tooltip>
        </header>
      )}
      <section
        ref={scroller}
        className="code-threads"
        aria-label="Threads"
        data-compact={(compact && !hand) || undefined}
        data-sweeping={sweep !== null || undefined}
        onKeyDown={(event) => {
          // Escape lets the picked threads go; a menu drawn from a row keeps its own.
          if (event.key !== "Escape" || selection.picked.size === 0) return;
          if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target))
            return;
          event.preventDefault();
          event.stopPropagation();
          setSelection(NOTHING_PICKED);
        }}
        onScroll={() => {
          if (scrollFrame.current !== 0) return;
          scrollFrame.current = requestAnimationFrame(() => {
            scrollFrame.current = 0;
            const current_ = scroller.current?.querySelector<HTMLElement>(
              '[data-row][aria-current="page"]',
            );
            if (current_ && current !== undefined)
              anchor.current = { id: current, top: current_.getBoundingClientRect().top };
          });
        }}
      >
        {compact && !hand && searching === "" && (
          <header className="code-list-head">
            {typeof places === "function" ? places(needsYouWords) : places}
          </header>
        )}
        <CallsOn computers={computers} calls={calls} />
        <ThreadShortcuts
          current={seeingId}
          navigate={navigate}
          order={ownOrder}
          forward={(ids) => forwardOf(own === undefined ? [] : ids.map((id) => rowKey(own.on, id)))}
          threads={own?.threads ?? []}
        />
        <ProblemNotice problem={problem} className="code-threads-problem" />
        {unread.map(({ computer, problem: why }) => (
          <p key={computer.on} className="code-threads-none" role="status">
            {others ? `${computer.name}'s threads couldn't be read: ` : ""}
            {why.message}
          </p>
        ))}
        <span id={pickedNote} hidden>
          Picked
        </span>
        {threads.length === 0 ? (
          none &&
          (hand ? (
            <p className="code-threads-none">The threads you start show here.</p>
          ) : (
            <ListState className="code-threads-empty">No threads yet</ListState>
          ))
        ) : needsOnly && !hand && needingYou.length === 0 && searching === "" ? (
          <ListState className="code-threads-empty">Nothing waits on you</ListState>
        ) : searching !== "" ? (
          <SearchResults
            query={searching}
            computers={computers}
            current={current}
            navigate={navigate}
            picked={pickedHere}
          />
        ) : (
          // The arrow keys walk its rows, as T3's tree does.
          <ul
            ref={list}
            className="code-thread-list"
            aria-label="Threads"
            data-dragging={dragging !== null || undefined}
            onKeyDown={walk}
          >
            {drawn}
            {settledOpen && settledShown >= settled.length && settledCount >= SETTLED_SHOWN && (
              <li className="code-threads-none" data-marker="settled-older">
                Older settled threads are found by search.
              </li>
            )}
          </ul>
        )}
      </section>
      {snoozingUntil !== null && (
        <SnoozeDialog
          what={`${snoozingUntil.length} threads`}
          onClose={() => setSnoozingUntil(null)}
          onSnooze={(until) => setActs.snooze(snoozingUntil, until)}
        />
      )}
      {compact ? (
        undoNotice
      ) : (
        <nav className="code-sidebar-foot" aria-label="Code's places">
          {typeof places === "function" ? null : places}
          {undoNotice}
        </nav>
      )}
    </>
  );
}
