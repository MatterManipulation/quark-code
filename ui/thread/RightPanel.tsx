// The panel beside a thread, one strip of tabs as T3 Code's right panel has:
// its Changes, when it has a repository; its folder's Files, where a path in
// the agent's answer shows with no editor chosen; then each item the thread
// holds (a page of Browser's, a device, a terminal), drawn by its owner at
// the panel's size, or a video file, which Code plays; and + for adding one. Changes stays drawn while
// hidden, so a diff read keeps its place, and so does Files once first shown
// on the thread, not read before; a held item is drawn while shown,
// its owner keeping its own state. An item newly held, by the person or an
// agent, comes forward, bringing the panel into view. The panel owns the
// calls that change what the thread holds (`hold-changes.tsx`), so they
// outlive the + place and run in the order asked.
import {
  ActionMenu,
  Button,
  GluonBox,
  Icon,
  ListState,
  type MenuGroups,
  ProblemNotice,
  Tooltip,
  useActionMenu,
  useCompact,
  useInHand,
  useSidebar,
  WindowActions,
} from "@matter/ui";
import {
  type ContextType,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  type Held,
  type HeldItem,
  heldKey,
  heldTitle,
  isVideo,
  type Shown,
} from "../../src/stored/holds.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { FilesPanel, type ShownFile } from "../files/FilesPanel.tsx";
import { Glyph } from "../pr/glyphs.tsx";
import { PrPanel, usePullRequests } from "../pr/PrPanel.tsx";
import { ChangesOptionsSlot, ReviewPanel, SCOPES } from "../review/ReviewPanel.tsx";
import { AddBeside } from "./AddBeside.tsx";
import { Part, useChangesArrived } from "./arrived.tsx";
import { PanelRows, tabRows } from "./HandMenu.tsx";
import { useHoldChanges } from "./hold-changes.tsx";
import { useThreadParam } from "./location.tsx";
import {
  afterLettingGo,
  fixedTabs,
  heldOf,
  heldTab,
  type PanelTab,
  prTabLabel,
  tabShown,
} from "./panel-tabs.ts";
import { VideoCard } from "./VideoCard.tsx";

const LABELS = { changes: "Changes", files: "Files" } as const;

export function RightPanel({
  thread,
  held,
  tab,
  pick,
  forward,
  shown,
}: {
  thread: Thread;
  /** What the thread holds. */
  held: Held;
  /** The tab picked, none yet being the thread's first. */
  tab: PanelTab | null;
  pick(tab: PanelTab): void;
  /** Brings a newly shown item in front: the thread's own event, not a pick,
   * written as the window's place all the same. */
  forward(tab: PanelTab): void;
  /** A file the agent's answer named, for Files to show. */
  shown: ShownFile | null;
}) {
  const prs = usePullRequests(thread);
  const numbers = prs.map(({ kept }) => kept.ref.number);
  const asked = tabShown(thread, held, tab, prs.length);
  const { endPanelCollapsed } = useSidebar();
  // In the hand the page's head names the tab in front, and the others are in
  // its "…", after what the tab itself puts there.
  const hand = useInHand();
  // There the panel put away goes back to its first tab, which the head's
  // glyph opens; its page keeps what it drew until it is next in sight.
  const [showing, setShowing] = useState(asked);
  if (showing !== asked && !(hand && endPanelCollapsed)) setShowing(asked);
  const front = showing === null ? undefined : heldOf(held, showing);
  const has = thread.repositories.length > 0;
  const first = has ? "changes" : "files";
  const toFirst = useEffectEvent(() => {
    if (hand && asked !== first) pick(first);
  });
  useEffect(() => {
    if (endPanelCollapsed) toFirst();
  }, [endPanelCollapsed]);
  useComingForward(held, forward, showing === "add");
  const compact = useCompact();
  const changes = useHoldChanges();
  const rows: ContextType<typeof PanelRows> = hand
    ? [
        ...(front === undefined
          ? []
          : [
              [
                {
                  label: "Remove from the thread",
                  icon: "close" as const,
                  onSelect: () => {
                    pick(afterLettingGo(thread, held, heldTab(front), prs.length));
                    changes.letGo(heldKey(front), heldTitle(front));
                  },
                },
              ],
            ]),
        [
          ...tabRows(thread, held, numbers, showing, pick),
          { label: "Add beside the thread", icon: "add", onSelect: () => pick("add") },
        ],
      ]
    : [];
  // Files reads its folder once first shown, then stays drawn behind the
  // other tabs, keeping its folders open.
  const [filesShown, setFilesShown] = useState(showing === "files");
  if (showing === "files" && !filesShown) setFilesShown(true);
  // On a compact page, where Changes puts its options: the tabs' row's end.
  const [optionsSlot, setOptionsSlot] = useState<HTMLElement | null>(null);
  // And where Files puts its hidden files' button.
  const [filesSlot, setFilesSlot] = useState<HTMLElement | null>(null);
  return (
    <PanelRows.Provider value={rows}>
      <div className="code-right" data-compact={compact || undefined}>
        {hand ? (
          (showing === null || showing === "add" || front !== undefined) && (
            <WindowActions more={rows as MenuGroups} />
          )
        ) : (
          <Strip
            thread={thread}
            held={held}
            showing={showing}
            pick={pick}
            prs={numbers}
            optionsSlot={compact && has ? setOptionsSlot : undefined}
            filesSlot={compact ? setFilesSlot : undefined}
          />
        )}
        <ChangesLine />
        {has && (
          <div className="code-right-body" hidden={showing !== "changes"}>
            <Part
              waits={useChangesArrived}
              fallback={<ListState tone="loading">Opening Changes…</ListState>}
            >
              <ChangesOptionsSlot.Provider value={optionsSlot}>
                <ReviewPanel thread={thread} front={showing === "changes"} />
              </ChangesOptionsSlot.Provider>
            </Part>
          </div>
        )}
        {showing === "pr" && (
          <div className="code-right-body">
            <PrPanel thread={thread} />
          </div>
        )}
        {filesShown && (
          <div className="code-right-body" hidden={showing !== "files"}>
            <FilesPanel
              thread={thread}
              shown={showing === "files" ? shown : null}
              front={showing === "files"}
              endSlot={filesSlot}
            />
          </div>
        )}
        {showing === "add" && (
          <div className="code-right-body code-right-scrolls">
            <Part fallback={<ListState tone="loading">Looking for what can go beside…</ListState>}>
              <AddBeside thread={thread} held={held} />
            </Part>
          </div>
        )}
        {showing === null && (
          <div className="code-right-body code-right-scrolls">
            <div className="code-gone">
              <ListState className="code-gone-line">
                That item isn't beside this thread any more.
              </ListState>
              <Button onClick={() => pick(first)}>Show {LABELS[first]}</Button>
            </div>
          </div>
        )}
        {front !== undefined && (
          <section className="code-right-body code-held" aria-label={heldTitle(front)}>
            {isVideo(front) ? (
              <VideoCard key={heldTab(front)} path={front.video} />
            ) : (
              <GluonBox key={heldTab(front)} gluon={front} fill />
            )}
          </section>
        )}
      </div>
    </PanelRows.Provider>
  );
}

/** Under the strip, whatever tab is in front: each change asked and not yet
 * done, quietly, by its act; each that failed under what it was about, in
 * the failure's own words, which say what went wrong, until put away. */
function ChangesLine() {
  const { asked, dismiss } = useHoldChanges();
  const going = asked.filter((each) => each.state !== "failed");
  const failed = asked.filter((each) => each.state === "failed");
  if (asked.length === 0) return null;
  return (
    <div className="code-changes" aria-live="polite">
      {going.length > 0 && (
        <p className="code-changes-going code-truncate" aria-busy="true">
          {going[0]?.what}…{going.length > 1 ? ` and ${going.length - 1} more` : ""}
        </p>
      )}
      {failed.map((each) => (
        <div key={each.id} className="code-changes-failed">
          <div className="code-changes-said">
            <span className="code-changes-what">{each.about}</span>
            <ProblemNotice problem={each.problem} />
          </div>
          <Tooltip label="Dismiss">
            <button
              type="button"
              className="code-panel-remove code-changes-dismiss"
              aria-label={`Dismiss ${each.about}`}
              onClick={() => dismiss(each.id)}
            >
              <Icon name="close" />
            </button>
          </Tooltip>
        </div>
      ))}
    </div>
  );
}

/** Brings forward each item shown after the panel first read what the
 * thread holds, and the panel with it: one an agent showed, or one the
 * person just added. A show is Code's event (`shown`: the item and a count
 * only a show advances, in one run of Code, which starts with none); a
 * removal is none, and the window's clock is never read. In the hand it moves
 * the person only from the conversation, or from Add, which asked for it
 * (`adding`): elsewhere the item is a row of the thread's "…". */
function useComingForward(held: Held, forward: (tab: PanelTab) => void, adding: boolean) {
  const { collapsed, endPanelCollapsed, showEndPanel } = useSidebar();
  const hand = useInHand();
  // The latest show as the panel first read it: what was shown before stays.
  const seen = useRef(held.shown);
  const heard = useEffectEvent((shown: Shown | null) => {
    const before = seen.current;
    seen.current = shown;
    const isNew =
      shown !== null && (before === null || before.run !== shown.run || shown.count > before.count);
    if (!isNew) return;
    // An item shown and let go before the panel heard it isn't there to show.
    if (!held.items.some((item) => heldKey(item) === shown.key)) return;
    if (hand && !(collapsed && (endPanelCollapsed || adding))) return;
    forward(`held:${shown.key}`);
    showEndPanel();
  });
  const shown = held.shown;
  useEffect(() => {
    heard(shown);
  }, [shown]);
}

/** The strip: Changes and Files, each held item with Remove, then +. Arrow
 * keys move between the tabs, as in any tab strip. */
function Strip({
  thread,
  held,
  showing,
  pick,
  prs,
  optionsSlot,
  filesSlot,
}: {
  thread: Thread;
  held: Held;
  /** The tab in front: none when the one picked is gone. */
  showing: PanelTab | null;
  pick(tab: PanelTab): void;
  /** The numbers of the thread's pull requests. */
  prs: readonly number[];
  /** On a compact page: Changes is its own choice of what it shows, and its
   * options are at the row's end. */
  optionsSlot?: ((slot: HTMLElement | null) => void) | undefined;
  /** On a compact page: where Files puts its hidden files' button, while it is in front. */
  filesSlot?: ((slot: HTMLElement | null) => void) | undefined;
}) {
  const changes = useHoldChanges();
  // The tab the keyboard reaches the strip at: the first when none is in front.
  const reach = showing ?? fixedTabs(thread, prs.length)[0] ?? "add";
  const list = useRef<HTMLDivElement>(null);
  const arrows = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const tabs = [...(list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])];
    const at = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    const next = tabs[(at + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    next?.focus();
    next?.click();
  };
  // The tab shown is in view, however many the strip holds and however
  // narrow the panel is made.
  useEffect(() => {
    const strip = list.current;
    if (strip === null) return;
    const inView = () =>
      strip
        .querySelector('[role="tab"][aria-selected="true"]')
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    inView();
    const resized = new ResizeObserver(inView);
    resized.observe(strip);
    return () => resized.disconnect();
  }, [showing]);
  const remove = (item: HeldItem) => {
    const tab = heldTab(item);
    if (tab === showing) pick(afterLettingGo(thread, held, tab, prs.length));
    changes.letGo(heldKey(item), heldTitle(item));
  };
  return (
    <div className="code-right-tabs">
      <div
        ref={list}
        role="tablist"
        aria-label="Panel"
        className="code-panel-strip"
        onKeyDown={arrows}
      >
        {/* The tabs scroll past the panel's width; + stays where it is. */}
        <div role="presentation" className="code-panel-scroll">
          {fixedTabs(thread, prs.length).map((each) =>
            each === "pr" ? (
              <Tab key={each} tab={each} showing={showing} reach={reach} pick={pick}>
                <Glyph name="pullRequest" className="code-panel-tab-glyph" />
                {prTabLabel(prs)}
                {prs.length > 1 && <span className="code-panel-tab-count">{prs.length}</span>}
              </Tab>
            ) : each === "changes" && optionsSlot !== undefined ? (
              <ChangesTab key={each} showing={showing} reach={reach} pick={pick} />
            ) : (
              <Tab key={each} tab={each} showing={showing} reach={reach} pick={pick}>
                {LABELS[each as keyof typeof LABELS]}
              </Tab>
            ),
          )}
          {held.items.map((item) => (
            <HeldTab
              key={heldTab(item)}
              item={item}
              showing={showing}
              reach={reach}
              pick={pick}
              removing={changes.waiting(`remove:${heldKey(item)}`)}
              remove={() => remove(item)}
            />
          ))}
        </div>
        <Tooltip label="Open a page or add a gluon">
          <Tab tab="add" showing={showing} reach={reach} pick={pick} label="Add beside the thread">
            <Icon name="add" />
          </Tab>
        </Tooltip>
      </div>
      {optionsSlot !== undefined && (
        <span ref={optionsSlot} className="code-panel-end" hidden={showing !== "changes"} />
      )}
      {filesSlot !== undefined && (
        <span ref={filesSlot} className="code-panel-end" hidden={showing !== "files"} />
      )}
    </div>
  );
}

/** On a compact page, Changes' tab: named for what it shows where that isn't
 * the whole thread; pressed while in front, it opens the choice of it. */
function ChangesTab({
  showing,
  reach,
  pick,
}: {
  showing: PanelTab | null;
  reach: PanelTab;
  pick(tab: PanelTab): void;
}) {
  const [scope, setScope] = useThreadParam("comparison", "thread");
  const menu = useActionMenu();
  const selected = showing === "changes";
  const shown = scope ?? "thread";
  const label = shown === "thread" ? "Changes" : SCOPES.find((each) => each.value === shown)?.label;
  return (
    <>
      <button
        ref={menu.button.ref}
        type="button"
        role="tab"
        className="code-panel-tab"
        aria-selected={selected}
        aria-haspopup={selected ? "menu" : undefined}
        aria-expanded={selected ? menu.open : undefined}
        tabIndex={reach === "changes" ? 0 : -1}
        onClick={(event) => (selected ? menu.button.onClick(event) : pick("changes"))}
      >
        {label}
        {selected && <ChromeIcon name="down" className="code-panel-tab-chevron" />}
      </button>
      <ActionMenu
        menu={menu}
        label="Show"
        groups={
          menu.open
            ? [
                SCOPES.map((each) => ({
                  kind: "choice" as const,
                  label: each.value === "thread" ? "Whole thread" : each.label,
                  checked: each.value === shown,
                  onSelect: () => setScope(each.value),
                })),
              ]
            : []
        }
      />
    </>
  );
}

function Tab({
  tab,
  showing,
  reach,
  pick,
  label,
  children,
}: {
  tab: PanelTab;
  showing: PanelTab | null;
  reach: PanelTab;
  pick(tab: PanelTab): void;
  label?: string;
  children: ReactNode;
}) {
  const selected = tab === showing;
  return (
    <button
      type="button"
      role="tab"
      className="code-panel-tab"
      data-add={tab === "add" || undefined}
      aria-selected={selected}
      aria-label={label}
      tabIndex={tab === reach ? 0 : -1}
      onClick={() => pick(tab)}
    >
      {children}
    </button>
  );
}

/** A held item's tab: its title as its owner gave it, or a video's name, and
 * Remove, which lets it go from the thread and leaves the item to its quark
 * (a video's file where it is). */
function HeldTab({
  item,
  showing,
  reach,
  pick,
  removing,
  remove,
}: {
  item: HeldItem;
  showing: PanelTab | null;
  reach: PanelTab;
  pick(tab: PanelTab): void;
  /** Its Remove is asked and not yet done: the tab says so until it goes. */
  removing: boolean;
  remove(): void;
}) {
  const tab = heldTab(item);
  const title = heldTitle(item);
  return (
    <span
      className="code-panel-held"
      data-selected={tab === showing || undefined}
      data-removing={removing || undefined}
      aria-busy={removing || undefined}
    >
      <Tooltip label={isVideo(item) ? item.video : `${title} · ${item.quark.title}`}>
        <Tab tab={tab} showing={showing} reach={reach} pick={pick}>
          <span className="code-panel-title">{title}</span>
        </Tab>
      </Tooltip>
      <Tooltip label="Remove">
        <button
          type="button"
          className="code-panel-remove"
          aria-label={`Remove ${title}`}
          aria-disabled={removing || undefined}
          onClick={() => {
            if (!removing) remove();
          }}
        >
          <Icon name="close" />
        </button>
      </Tooltip>
    </span>
  );
}
