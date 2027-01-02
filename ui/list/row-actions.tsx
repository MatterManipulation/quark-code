// Adapted from T3 Code (MIT, © T3 Tools Inc.): components/sidebar/SidebarThreadRow.tsx
// and threadActionMenu.logic.ts
// What a thread's row offers: under the pointer, its slot's quick controls
// (Snooze and Settle on a card, Wake now or Un-settle on a shelf's row), and
// the whole menu on a right click, the menu key or its "…", in T3's order
// and words.
import type { Navigate } from "@matter/sdk/window";
import {
  ActionMenu,
  type IconName,
  type MenuAction,
  type MenuEntry,
  type MenuGroups,
  Tooltip,
  useActionMenu,
  useCommandKeys,
} from "@matter/ui";
import { useEffect } from "react";
import { prName, prPage } from "../../src/domain/prs/model.ts";
import { commands } from "../../src/service.ts";
import type { RepositoryId } from "../../src/stored/ids.ts";
import type { KeptPr } from "../../src/stored/prs.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { offersOf, offsOf, snoozeGroups, VERBS } from "../acts/place.ts";
import type { views } from "../views.ts";
import { Glyph, type GlyphName } from "./glyphs.tsx";
import { startsGesture } from "./pointer.ts";

/** The thread menu's actions each have a sign. */
type Signed = { readonly icon: IconName };

/** What a row does to where its thread is. */
export interface RowActs {
  readonly pin: () => void;
  readonly unpin: () => void;
  /** Snoozes it until `until`. */
  readonly snooze: (until: number) => void;
  /** Asks for a day and time to snooze it until (T3's Custom…). */
  readonly snoozeCustom: () => void;
  readonly wake: () => void;
  readonly settle: () => void;
  readonly unsettle: () => void;
  /** Makes its removed worktrees again, each on its branch. */
  readonly restore: () => void;
}

/** What a row's slot offers under the pointer, as T3's rows do: a card
 * Snooze and Settle, a snoozed row Wake now, a settled one Un-settle. */
export type QuickAct = "snooze" | "settle" | "wake" | "unsettle";

/** The acts a sweep across rows can carry: Settle, Un-settle and Wake. */
export type SweepAct = Exclude<QuickAct, "snooze">;

interface QuickPart {
  readonly act: QuickAct;
  /** Its tooltip and, with the title, its name. */
  readonly name: string;
  readonly glyph: GlyphName;
  readonly word?: string;
}

const quickParts = (
  variant: "card" | "slim",
  thread: Thread,
  snoozable: boolean,
): readonly QuickPart[] =>
  variant === "card"
    ? [
        // T3 hides Snooze while the agent waits on an approval.
        ...(snoozable ? [{ act: "snooze", name: "Snooze thread", glyph: "clock" } as const] : []),
        {
          act: "settle",
          name: `${VERBS.settle.verb} thread`,
          glyph: "check",
          word: VERBS.settle.verb,
        },
      ]
    : offersOf(thread).settle === "unsettle"
      ? [{ act: "unsettle", name: `${VERBS.unsettle.verb} thread`, glyph: "undo" }]
      : [{ act: "wake", name: `${VERBS.wake.verb} thread now`, glyph: "alarmOff" }];

/** The row's quick controls, over its slot while it is reached for. A press
 * on Settle, Un-settle or Wake that travels sweeps the rows it crosses
 * (`onSweep`); one that doesn't is a click. */
export function QuickActions({
  thread,
  variant,
  working,
  current,
  acts,
  onSweep,
  onMenu,
  snoozable,
}: {
  thread: Thread;
  variant: "card" | "slim";
  working: boolean;
  /** Snooze is offered (T3's `canSnooze`): not while the agent waits on an approval. */
  snoozable: boolean;
  /** The open thread, which the commands' keys act on. */
  current: boolean;
  acts: RowActs;
  onSweep: (act: SweepAct, event: PointerEvent) => void;
  /** Snooze's menu opened or closed: the row keeps its controls shown. */
  onMenu: (open: boolean) => void;
}) {
  const snooze = useActionMenu();
  const settleKeys = useCommandKeys(current ? commands.settleThread : undefined);
  const { open } = snooze;
  // A thread that stops being snoozable closes its Snooze menu (T3's).
  const { close } = snooze.state;
  useEffect(() => {
    if (!snoozable && open) close();
  }, [snoozable, open, close]);
  useEffect(() => onMenu(open), [open, onMenu]);
  const { title } = thread;
  return (
    <span className="code-trow-quick">
      {quickParts(variant, thread, snoozable).map((part) => {
        const { act } = part;
        const why = act === "settle" ? offsOf({ working, snoozable }).settle : undefined;
        const waits = why !== undefined;
        return (
          <Tooltip
            key={act}
            label={why ?? part.name}
            shortcut={act === "settle" && !waits ? settleKeys : undefined}
          >
            <button
              {...(act === "snooze" ? snooze.button : {})}
              type="button"
              className="code-quick"
              aria-label={`${part.name.replace(/ thread( now)?$/, "")} ${title}`}
              aria-disabled={waits || undefined}
              onPointerDown={(event) => {
                // A press here never starts the row's own drag.
                event.stopPropagation();
                if (act !== "snooze" && !waits && startsGesture(event.nativeEvent))
                  onSweep(act, event.nativeEvent);
              }}
              onDoubleClick={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                if (act === "snooze") snooze.button.onClick(event);
                else if (!waits) acts[act]();
              }}
            >
              <Glyph name={part.glyph} />
              {part.word && <span className="code-quick-word">{part.word}</span>}
            </button>
          </Tooltip>
        );
      })}
      {/* The menu is drawn over the window, yet its events reach the row in
          React's tree: they stop here, so a choice never opens the thread. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: it only keeps the menu's events from the row */}
      <span
        className="code-trow-quick-menu"
        onClick={stop}
        onDoubleClick={stop}
        onKeyDown={stop}
        onPointerDown={stop}
        onContextMenu={stop}
      >
        {snoozable && (
          <ActionMenu
            menu={snooze}
            label={`Snooze ${title}`}
            groups={snooze.open ? snoozeGroups(Date.now(), acts) : []}
          />
        )}
      </span>
    </span>
  );
}

/** An act on where one thread is, as a menu's entry. */
const entry = (act: keyof typeof VERBS, onSelect: () => void, hand = false) => ({
  label: hand ? VERBS[act].verb : `${VERBS[act].verb} thread`,
  icon: VERBS[act].icon,
  onSelect,
});

/** Where a thread can go from where it is: Pin, Settle and Snooze, or back.
 * In the hand each is its word alone. */
export const placeEntries = ({
  thread,
  offs,
  now,
  acts,
  hand = false,
  ours = () => undefined,
}: {
  thread: Thread;
  /** Why each act that waits does. */
  offs: ReturnType<typeof offsOf>;
  now: number;
  acts: Omit<RowActs, "restore">;
  hand?: boolean;
  /** An act's keys, on the open thread's. */
  ours?: <C>(command: C) => C | undefined;
}): MenuEntry<Signed>[] => {
  const offers = offersOf(thread);
  if (offers.settle === "unsettle") return [entry("unsettle", acts.unsettle, hand)];
  return [
    { ...entry(offers.pin, acts[offers.pin], hand), keys: ours(commands.pinThread) },
    {
      ...entry("settle", acts.settle, hand),
      ...(hand ? {} : { detail: "Puts the thread away and removes its clean worktrees" }),
      disabled: offs.settle,
      keys: ours(commands.settleThread),
    },
    offers.snooze === "wake"
      ? entry("wake", acts.wake, hand)
      : {
          kind: "submenu",
          label: VERBS.snooze.verb,
          icon: VERBS.snooze.icon,
          disabled: offs.snooze,
          groups: snoozeGroups(now, acts),
        },
  ];
};

/** The thread's whole menu, in T3's order: a new thread beside it, where
 * it is, its name and reading state, what to take from it, and Delete…
 * last. */
export function threadMenu({
  thread,
  working,
  snoozable,
  current,
  now,
  hand = false,
  acts,
  naming,
  steps,
  titleOf,
  prs,
  navigate,
  remove,
  unread,
}: {
  thread: Thread;
  working: boolean;
  /** Snooze is offered (T3's `canSnooze`): not while the agent waits on an approval. */
  snoozable: boolean;
  current: boolean;
  now: number;
  /** In the hand: where it goes comes first, each act in its word alone. */
  hand?: boolean;
  acts: RowActs;
  /** Mark unread, where it changes what the row says. */
  unread?: (() => void) | undefined;
  /** Rename… and Generate name, from `useRename`. */
  naming: readonly [MenuAction, MenuAction];
  /** Move up and down, where the row can. */
  steps: readonly MenuAction<Signed>[];
  titleOf: (id: RepositoryId) => string;
  prs: Readonly<Record<string, KeptPr | undefined>>;
  navigate: Navigate<typeof views>;
  remove: () => void;
}): MenuGroups {
  const ours = <C,>(command: C) => (current ? command : undefined);
  const offs = offsOf({ working, snoozable });
  const marked: MenuEntry<Signed>[] =
    unread === undefined ? [] : [{ label: "Mark unread", icon: "current", onSelect: unread }];
  // By hand: the next message to the thread makes them again by itself.
  const restorable: MenuEntry<Signed>[] = thread.repositories.some(
    (member) => member.worktree._tag === "removed",
  )
    ? [
        {
          label: thread.repositories.length > 1 ? "Restore worktrees" : "Restore worktree",
          icon: "folder",
          detail: "Sending a message restores them too",
          onSelect: acts.restore,
        },
      ]
    : [];
  const placed = placeEntries({ thread, offs, now, acts, hand, ours });
  const members = thread.repositories;
  const several = members.length > 1;
  const copies: MenuAction[] = members.flatMap((member) => {
    const branch = member.worktree._tag === "planned" ? null : member.worktree.branch;
    const pr = prs[member.id];
    const title = titleOf(member.repositoryId);
    return [
      ...(branch === null
        ? []
        : [
            { label: several ? `Branch in ${title}` : "Branch name", onSelect: () => copy(branch) },
          ]),
      ...(pr === undefined
        ? []
        : [
            {
              label: several ? `Link to ${prName(pr.ref)}` : "Pull request link",
              onSelect: () => copy(prPage(pr.ref)),
            },
          ]),
    ];
  });
  // One thing to copy is a row of its own; several, a submenu.
  const [only] = copies;
  const around: MenuEntry<Signed>[] = [
    ...(copies.length === 0
      ? []
      : copies.length === 1 && only !== undefined
        ? [
            {
              ...only,
              label: `Copy ${only.label.charAt(0).toLowerCase()}${only.label.slice(1)}`,
              icon: "copy" as const,
            },
          ]
        : [{ kind: "submenu" as const, label: "Copy", icon: "copy" as const, groups: [copies] }]),
    ...members.map((member) => ({
      label: several ? `Show ${titleOf(member.repositoryId)}` : "Show repository",
      icon: "folder" as const,
      onSelect: () => navigate("repositories", { repository: member.repositoryId }),
    })),
    ...steps,
  ];
  const [byHand, byAgent] = naming;
  const beside = members.map((member) => ({
    label: `New thread in ${titleOf(member.repositoryId)}`,
    icon: "add" as const,
    onSelect: () => navigate("start", { repository: member.repositoryId }),
  }));
  return [
    ...(hand ? [] : [beside]),
    [...placed, ...restorable],
    [
      { ...byHand, label: hand ? "Rename" : "Rename thread", icon: "pencil" },
      { ...byAgent, icon: "naming" },
      ...marked,
    ],
    hand ? [...beside, ...around] : around,
    [
      {
        label: `${VERBS.delete.verb}…`,
        icon: VERBS.delete.icon,
        danger: true,
        // Refused while its agent works, so greyed with why, as Settle is.
        disabled: offs.delete,
        onSelect: remove,
      },
    ],
  ];
}

/** What the menu of several picked threads does to them: the list runs
 * each, one thread after another, with the call a single row makes. */
export interface SetActs {
  readonly pin: (threads: readonly Thread[]) => void;
  readonly unpin: (threads: readonly Thread[]) => void;
  /** Snoozes them until `until`. */
  readonly snooze: (threads: readonly Thread[], until: number) => void;
  /** Asks for a day and time to snooze them until. */
  readonly snoozeCustom: (threads: readonly Thread[]) => void;
  readonly settle: (threads: readonly Thread[]) => void;
  readonly unsettle: (threads: readonly Thread[]) => void;
  readonly name: (threads: readonly Thread[]) => void;
  readonly remove: (threads: readonly Thread[]) => void;
  readonly markUnread: (threads: readonly Thread[]) => void;
}

/** How many an entry acts on, as T3 Code's menu says it. */
const counted = (label: string, threads: readonly Thread[]) => `${label} (${threads.length})`;

/** An act's verb, counted, and its sign. */
const signed = (act: keyof typeof VERBS, threads: readonly Thread[]) => ({
  label: counted(VERBS[act].verb, threads),
  icon: VERBS[act].icon,
});

/** The menu of several picked threads, in T3's order: only what holds for
 * a set, each counting the threads it acts on. Settled ones are only unsettled, all
 * together; a pin, snooze or settle passes them by, and Settle the ones
 * whose agent works. While an act on several runs, the list's acts wait
 * for it and say so; Generate names is each row's own and goes on. */
export function setMenu({
  threads,
  offs,
  now,
  nameable,
  unreadable,
  acting,
  acts,
}: {
  threads: readonly Thread[];
  /** Why each thread's acts that wait do. */
  offs: (thread: Thread) => ReturnType<typeof offsOf>;
  /** Those Mark unread changes: resting with nothing new, not open. */
  unreadable: readonly Thread[];
  now: number;
  /** Those whose row can generate a name now: not already naming. */
  nameable: readonly Thread[];
  /** The act on several under way, as it is said ("Settling 3 threads…"). */
  acting: string | null;
  acts: SetActs;
}): MenuGroups {
  const open = threads.filter((thread) => offersOf(thread).settle === "settle");
  const unpinned = open.filter((thread) => offersOf(thread).pin === "pin");
  const resting = open.filter((thread) => offs(thread).settle === undefined);
  const busy = open.length - resting.length;
  /** Those whose agent works, which Delete is refused for. */
  const busyAll = threads.filter((thread) => offs(thread).delete !== undefined).length;
  /** Why the list's acts aren't offered now: the act under way. */
  const waits = acting ?? undefined;
  const marked: MenuEntry<Signed>[] =
    unreadable.length === 0
      ? []
      : [
          {
            label: counted("Mark unread", unreadable),
            icon: "current",
            onSelect: () => acts.markUnread(unreadable),
          },
        ];
  const placed: MenuEntry<Signed>[] =
    open.length === 0
      ? [
          {
            ...signed("unsettle", threads),
            disabled: waits,
            onSelect: () => acts.unsettle(threads),
          },
        ]
      : [
          unpinned.length === 0
            ? {
                ...signed("unpin", open),
                disabled: waits,
                onSelect: () => acts.unpin(open),
              }
            : {
                ...signed("pin", unpinned),
                disabled: waits,
                onSelect: () => acts.pin(unpinned),
              },
          {
            ...signed("settle", resting),
            detail:
              busy === 0
                ? "Puts them away and removes their clean worktrees"
                : busy === 1
                  ? "1 working thread stays"
                  : `${busy} working threads stay`,
            disabled:
              waits ?? (resting.length === 0 && "Their agents are working: stop them first"),
            onSelect: () => acts.settle(resting),
          },
          // Offered only where each of them can be snoozed (T3's).
          ...(open.every((thread) => offs(thread).snooze === undefined)
            ? [
                {
                  kind: "submenu" as const,
                  ...signed("snooze", open),
                  disabled: waits,
                  groups: snoozeGroups(now, {
                    snooze: (until) => acts.snooze(open, until),
                    snoozeCustom: () => acts.snoozeCustom(open),
                  }),
                },
              ]
            : []),
        ];
  return [
    placed,
    [
      {
        label: nameable.length === 0 ? "Naming…" : counted("Generate names", nameable),
        icon: "naming",
        disabled: nameable.length === 0,
        onSelect: () => acts.name(nameable),
      },
      ...marked,
    ],
    [
      {
        label: `${counted(VERBS.delete.verb, threads)}…`,
        icon: VERBS.delete.icon,
        danger: true,
        // Greyed while any of them works, as one row's is: the card asks
        // about them all, and a delete is refused while an agent works.
        disabled:
          waits ??
          (busyAll === 0
            ? false
            : busyAll === 1
              ? "1 of them is working: stop it first"
              : `${busyAll} of them are working: stop them first`),
        onSelect: () => acts.remove(threads),
      },
    ],
  ];
}

/** Keeps an event from the row it is drawn inside. */
const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

/** What the person copies lands on the clipboard; the page owns no failure of it. */
const copy = (text: string) => void navigator.clipboard.writeText(text);
