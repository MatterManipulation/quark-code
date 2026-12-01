// A thread on several repositories, in its header's one line: the switcher
// (the chosen repository's name, the shared start of the names faint, the
// count beside a stacked glyph), the branch once or how many, and pills
// counting the repositories that wait on the person. The switcher opens a
// popover listing every repository by what waits on the person; picking
// one moves the Git button, Open in, Changes and the terminal drawer to it,
// as the thread's one choice. Every present repository's standing is read
// here in one call, as the thread opens, at each turn's edges and as the
// switcher opens.
import { useCall, useComputer, useLive, useRead, useSetting } from "@matter/sdk/window";
import {
  Button,
  Icon,
  IconFrame,
  ListState,
  ProblemNotice,
  SearchField,
  Tooltip,
  useFinger,
  usePopover,
  useWindowInSight,
} from "@matter/ui";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Comparison } from "../../src/domain/diffs/shapes.ts";
import { gitService, type Standing } from "../../src/git/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { reviewService } from "../../src/review/service.ts";
import { settings } from "../../src/service.ts";
import type { MembershipId } from "../../src/stored/ids.ts";
import type { Membership, Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { withKeptPr } from "../git/button.ts";
import { choose, useChosen } from "../git/chosen.ts";
import { Dot, Lines, MarkOf, Turning } from "../git/Mark.tsx";
import { tellMarks } from "../git/marks.ts";
import {
  branchesOf,
  GROUPS,
  type Group,
  groupOfPill,
  type Known,
  lineCountsLabel,
  matches,
  type Pill,
  pillsOf,
  prOf,
  type Row,
  rowOf,
  sharedPrefix,
  splitName,
  waitingLabel,
} from "../git/switcher.ts";
import { MiddleTruncate } from "../middle.tsx";
import { useHeld, useReadAgainAt, useThreadMoves } from "../review/reading.ts";
import { useStat } from "../review/use-stat.ts";
import { AddRepositoryDialog } from "./AddRepository.tsx";
import { Part, useCountsArrived } from "./arrived.tsx";
import { standingOf } from "./setup-state.ts";
import "./many.css";

/** How long the switcher's leaving motion lasts at most (Matter's leave is 120 ms). */
const LEAVING_MS = 160;

/** Where a repository's branch stands, as Git's last read said it, and why
 * the latest read failed, if it did. */
interface Read {
  readonly standing: Standing | undefined;
  readonly unread: string | undefined;
}

/** Every present repository's standing, read from Git in one call for the
 * thread: as the header is drawn, each time Code checks the thread again
 * (an agent may have switched a worktree's branch), and each time the
 * switcher opens. Each read also writes down the branch Git has the
 * worktree on. A repository keeps its last standing beside a failure. */
function useStandings(thread: Thread, opened: number): Readonly<Record<string, Read>> | undefined {
  const read = useRead(gitService.standings, { threadId: thread.id, localOnly: true });
  const { again } = read;
  useEffect(() => {
    if (opened > 0) again();
  }, [opened, again]);
  useReadAgainAt(useThreadMoves(thread), read);
  // Read as the thread opens: a read kept from an earlier look is read again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as it is drawn
  useEffect(() => {
    if (read.kind === "ready") again();
  }, []);
  const held = useHeld(read);
  const [last, setLast] = useState<Readonly<Record<string, Standing>>>({});
  useEffect(() => {
    if (held === undefined) return;
    setLast((before) => {
      const next = { ...before };
      for (const [id, each] of Object.entries(held))
        if (each._tag === "read") next[id] = each.standing;
      return JSON.stringify(next) === JSON.stringify(before) ? before : next;
    });
  }, [held]);
  const lastRead =
    read.kind === "ready" ? read.value : read.kind === "loading" ? (read.last ?? held) : held;
  if (lastRead === undefined && read.kind !== "failed") return undefined;
  const whole = read.kind === "failed" ? read.problem.message : undefined;
  return Object.fromEntries(
    thread.repositories.map((membership) => {
      const each = lastRead?.[membership.id];
      return [
        membership.id,
        {
          standing: each?._tag === "read" ? each.standing : last[membership.id],
          unread: whole ?? (each?._tag === "failed" ? each.failure.reason : undefined),
        },
      ];
    }),
  );
}

/** The width of a line whose width follows its column, not its content:
 * as it is drawn and as it changes. */
function useLineRoom() {
  const line = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState<number>();
  useLayoutEffect(() => {
    const element = line.current;
    if (element === null || typeof ResizeObserver === "undefined") return;
    const fit = () => setWidth(element.clientWidth || undefined);
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  return { line, width };
}

/** The stacked-repositories glyph. */
function Stack() {
  return (
    <IconFrame className="code-switcher-glyph">
      <path d="m12 3 9 4.5-9 4.5-9-4.5z" />
      <path d="m3 12 9 4.5 9-4.5" />
      <path d="m3 16.5 9 4.5 9-4.5" />
    </IconFrame>
  );
}

/** A name with its shared start faint, which gives way first. */
function Name({ prefix, own }: { prefix: string; own: string }) {
  return (
    <span className="code-switcher-name">
      {prefix !== "" && <span className="code-switcher-prefix">{prefix}</span>}
      <span className="code-switcher-own">{own}</span>
    </span>
  );
}

export function ManyRepositories({ thread, narrow }: { thread: Thread; narrow: boolean }) {
  const titles = useLive(repositoriesService.repositories);
  const settingUp = useLive(threadsService.settingUp);
  const kept = useLive(gitService.pullRequests);
  const statuses = useLive(gitService.prStatuses);
  const keep = useCall(gitService.choose);
  const { membership: chosen } = useChosen(thread);
  const [opened, setOpened] = useState(0);
  const reads = useStandings(thread, opened);
  // The Git button's look for each repository's pull request, shared.
  const discovery = useRead(gitService.discoverPrs, { threadId: thread.id });
  const looked = discovery.kind === "ready" ? discovery.value : undefined;
  // The popover: open on a group, or shut (closing while its motion ends).
  const [open, setOpen] = useState<{ readonly on: Group | null } | null>(null);
  const [closing, setClosing] = useState(false);
  const [adding, setAdding] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);

  const titleOf = (membership: Membership) =>
    titles.find((row) => row.id === membership.repositoryId)?.title ?? "";
  const prefix = sharedPrefix(thread.repositories.map(titleOf));
  const branchOf = (membership: Membership) =>
    membership.worktree._tag === "planned" ? null : membership.worktree.branch;
  const repositoryBranches = thread.repositories.map(branchOf);
  const branches = branchesOf(repositoryBranches);
  const showBranches = branches?.all.length !== 1 || repositoryBranches.includes(null);

  const [now, setNow] = useState(() => Date.now());
  const known: Known[] = thread.repositories.map((membership) => {
    // Only while the worktree is on its branch, as Git has it now.
    const pr = prOf(membership, kept, statuses, reads?.[membership.id]?.standing);
    const running = settingUp[membership.id];
    return {
      id: membership.id,
      title: titleOf(membership),
      branch: branchOf(membership),
      present: membership.worktree._tag === "present",
      setup: standingOf(membership, running),
      stepSince: running?.stepSince,
      // The pull request the look keeps is the row's as soon as it is kept.
      standing: withKeptPr(reads?.[membership.id]?.standing, pr.kept, pr.live),
      unread: reads?.[membership.id]?.unread,
      notLooked: looked?.[membership.id]?.reason,
      kept: pr.kept,
      live: pr.live,
    };
  });
  const rows = known.map((each) => rowOf(each, now));
  const pills = pillsOf(rows);
  // The Changes overview marks each repository as its row here does.
  const markKey = JSON.stringify(rows.map((row) => [row.id, row.mark]));
  // biome-ignore lint/correctness/useExhaustiveDependencies: `markKey` says when the marks changed
  useEffect(() => {
    tellMarks(thread.id, Object.fromEntries(rows.map((row) => [row.id, row.mark])));
  }, [thread.id, markKey]);
  useEffect(() => () => tellMarks(thread.id, undefined), [thread.id]);
  // Pills wait for the first read.
  const allRead = reads !== undefined;

  const shown = open !== null || closing;
  useLayoutEffect(() => {
    const panel = popover.current;
    const stage = panel?.closest(".code-stage");
    const anchor = panel?.offsetParent;
    if (!shown || !panel || !stage || !anchor) return;
    // The viewport spans Matter's stage. This switcher ends inside its tile.
    const fit = () => {
      const top = anchor.getBoundingClientRect().top + panel.offsetTop;
      const room = stage.getBoundingClientRect().bottom - top - 8;
      panel.style.setProperty("--code-switcher-room", `${Math.max(0, room)}px`);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(stage);
    observer.observe(anchor);
    return () => observer.disconnect();
  }, [shown, narrow]);
  const inSight = useWindowInSight();
  const counting = open !== null && inSight && rows.some((row) => row.mark === "working");
  // The setting-up line counts its seconds while the switcher is open and seen.
  useEffect(() => {
    if (!counting) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [counting]);

  // Its leaving motion plays, then it goes: a timer, which ends it also
  // where no animation runs.
  useEffect(() => {
    if (!closing) return;
    const gone = setTimeout(() => setClosing(false), LEAVING_MS);
    return () => clearTimeout(gone);
  }, [closing]);
  const close = useCallback((focus: boolean) => {
    setOpen(null);
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
    setClosing(!still);
    if (focus) button.current?.focus();
  }, []);
  const show = (on: Group | null) => {
    setOpen({ on });
    setClosing(false);
    setOpened((count) => count + 1);
  };
  usePopover(
    [button, popover],
    open !== null,
    () => close(false),
    () => close(true),
  );

  const pick = (id: string) => {
    const membership = thread.repositories.find((each) => each.id === id);
    if (membership?.worktree._tag !== "present") return;
    choose(thread.id, membership.id);
    void keep.run({ threadId: thread.id, membershipId: membership.id });
    close(true);
  };

  // The switcher's least width: all of it but the shared start, so the part
  // of the name that tells repositories apart never truncates.
  useLayoutEffect(() => {
    const switcher = button.current;
    const name = switcher?.querySelector<HTMLElement>(".code-switcher-name");
    const prefix = switcher?.querySelector<HTMLElement>(".code-switcher-prefix");
    if (!switcher || !name) return;
    switcher.style.minWidth = "";
    const least = switcher.scrollWidth - (prefix?.offsetWidth ?? 0);
    switcher.style.minWidth = `${least}px`;
  });
  const chosenTitle = chosen === undefined ? "" : titleOf(chosen);
  const name = splitName(chosenTitle, prefix);
  // With every worktree removed there is none to read: the list is the switcher's.
  const shownName = thread.repositories.some((each) => each.worktree._tag !== "removed")
    ? "Reading…"
    : "Repositories";
  // Named by what it shows.
  const label =
    chosenTitle === ""
      ? shownName
      : narrow && branches !== null
        ? `${chosenTitle} · ${branches.all.join(", ")}`
        : chosenTitle;

  return (
    <div className="code-many">
      <Tooltip label={label}>
        <button
          ref={button}
          type="button"
          className="code-switcher"
          aria-haspopup="dialog"
          aria-expanded={open !== null}
          data-open={open !== null || undefined}
          onClick={() => (open === null ? show(null) : close(false))}
        >
          <span className="code-switcher-stack">
            <Stack />
            <span className="code-switcher-count">{thread.repositories.length}</span>
          </span>
          {chosenTitle === "" ? (
            <span className="code-switcher-name code-switcher-reading">{shownName}</span>
          ) : (
            <Name prefix={name.prefix} own={name.own} />
          )}
          <Icon name="chevronDown" className="code-switcher-chevron" />
        </button>
      </Tooltip>
      {branches !== null &&
        (branches.all.length === 1 ? (
          <span className="code-thread-branch code-many-branch" title={branches.label}>
            {branches.label}
          </span>
        ) : (
          <Tooltip label={branches.all.join(", ")}>
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: its tooltip names the branches */}
            <span className="code-thread-branch code-many-branch code-many-branches" tabIndex={0}>
              {branches.label}
            </span>
          </Tooltip>
        ))}
      {allRead && pills.length > 0 && (
        <Pills pills={pills} narrow={narrow} open={(group) => show(group)} />
      )}
      {shown && (
        <div
          ref={popover}
          className="code-switcher-pop"
          role="dialog"
          aria-label="Repositories"
          data-closing={closing || undefined}
          aria-hidden={closing || undefined}
          inert={closing || undefined}
        >
          <Part
            waits={useCountsArrived}
            fallback={<ListState tone="loading">Reading the repositories…</ListState>}
          >
            <SwitcherList
              thread={thread}
              rows={rows}
              known={known}
              prefix={prefix}
              showBranches={showBranches}
              chosen={chosen?.id}
              on={open?.on ?? null}
              active={open !== null}
              pick={pick}
              add={() => {
                close(false);
                setAdding(true);
              }}
              dismiss={() => close(true)}
            />
          </Part>
        </div>
      )}
      {adding && (
        <AddRepositoryDialog
          thread={thread}
          onClose={() => {
            setAdding(false);
            button.current?.focus();
          }}
        />
      )}
    </div>
  );
}

/** The header's pills: each opens the switcher on its group; narrow, one
 * pill says how many wait. */
function Pills({
  pills,
  narrow,
  open,
}: {
  pills: readonly Pill[];
  narrow: boolean;
  open(group: Group): void;
}) {
  const shown: readonly (Pill & { readonly words: string })[] = narrow
    ? [{ ...(pills[0] as Pill), words: waitingLabel(pills) ?? "" }]
    : pills.map((pill) => ({ ...pill, words: pill.label }));
  return (
    <span className="code-many-pills">
      {shown.map((pill) => (
        <button
          key={pill.kind}
          type="button"
          className="code-many-pill"
          aria-label={`${pill.words}: show them`}
          onClick={() => open(narrow ? "waits" : groupOfPill(pill.kind))}
        >
          {narrow ? (
            <Dot tone="warn" />
          ) : pill.kind === "setup" ? (
            <Turning />
          ) : (
            <Dot tone={pill.kind === "failing" ? "danger" : "warn"} />
          )}
          <span className="code-many-pill-words">{pill.words}</span>
        </button>
      ))}
    </span>
  );
}

/** The popover's search, groups and foot. Arrow keys move through the rows
 * that can be chosen, Enter picks, Escape empties the search, then closes. */
function SwitcherList({
  thread,
  rows,
  known,
  prefix,
  showBranches,
  chosen,
  on,
  active: isOpen,
  pick,
  add,
  dismiss,
}: {
  thread: Thread;
  rows: readonly Row[];
  known: readonly Known[];
  prefix: string;
  showBranches: boolean;
  chosen: string | undefined;
  on: Group | null;
  active: boolean;
  pick(id: string): void;
  add(): void;
  /** Closes it, the focus back on the switcher. */
  dismiss(): void;
}) {
  const listId = useId();
  const finger = useFinger();
  const [typed, setTyped] = useState("");
  const [unfolded, setUnfolded] = useState(on === "nothing");
  const list = useRef<HTMLDivElement>(null);
  const [whitespace] = useSetting(settings.diffWhitespace);
  const [hideTests] = useSetting(settings.diffHideTests);
  const sections = useHeld(
    useRead(reviewService.thread, isOpen ? { threadId: thread.id } : undefined),
  );
  const comparisons = useMemo(
    () =>
      new Map(
        (sections ?? []).flatMap((section) =>
          section.shown._tag === "compared"
            ? [[section.membershipId as string, section.shown.comparison] as const]
            : [],
        ),
      ),
    [sections],
  );
  const byId = new Map(known.map((each) => [each.id, each]));
  const found = rows.filter((row) => {
    const each = byId.get(row.id);
    return each !== undefined && matches(splitName(each.title, prefix).own, each.branch, typed);
  });
  const searching = typed.trim() !== "";
  const groups = GROUPS.map(({ group, label }) => ({
    group,
    label,
    rows: found.filter((row) => row.group === group),
  })).filter((each) => each.rows.length > 0);
  const grouped = groups.length > 1;
  const folded = (group: Group) => grouped && group === "nothing" && !searching && !unfolded;
  const choosable = groups.flatMap((each) =>
    folded(each.group) ? [] : each.rows.filter((row) => byId.get(row.id)?.present === true),
  );
  const [active, setActive] = useState<string | undefined>(() => {
    const first =
      on === null
        ? undefined
        : rows.find((row) => row.group === on && byId.get(row.id)?.present === true)?.id;
    return first ?? chosen;
  });
  const current = choosable.some((row) => row.id === active) ? active : choosable[0]?.id;
  const optionId = (id: string) => `${listId}-${id}`;

  // Opened on a group: bring it into view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as it opens
  useLayoutEffect(() => {
    if (on === null) return;
    list.current
      ?.querySelector<HTMLElement>(`[data-group="${on}"]`)
      ?.scrollIntoView({ block: "start" });
  }, []);
  useLayoutEffect(() => {
    if (current === undefined) return;
    document.getElementById(optionId(current))?.scrollIntoView({ block: "nearest" });
  });

  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (choosable.length === 0) return;
      const at = choosable.findIndex((row) => row.id === current);
      const next =
        (at + (event.key === "ArrowDown" ? 1 : -1) + choosable.length) % choosable.length;
      setActive(choosable[next]?.id);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (current !== undefined) pick(current);
    } else if (event.key === "Escape") {
      // The search was empty (the field empties it first): the popover closes.
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }
  };

  return (
    <>
      <div className="code-switcher-search">
        <SearchField
          label="Find a repository"
          value={typed}
          onValue={setTyped}
          onKeyDown={keys}
          // Under a finger its keyboard would rise over the rows.
          autoFocus={!finger}
          role="combobox"
          aria-expanded={true}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={current === undefined ? undefined : optionId(current)}
        />
      </div>
      <div
        ref={list}
        id={listId}
        className="code-switcher-list"
        role="listbox"
        aria-label="Repositories"
      >
        {groups.length === 0 && (
          <ListState className="code-switcher-empty">No repository matches.</ListState>
        )}
        {groups.map(({ group, label, rows: inGroup }) => (
          // biome-ignore lint/a11y/useAriaPropsSupportedByRole: only a named group has aria-labelledby
          <div
            key={group}
            role={grouped ? "group" : undefined}
            aria-labelledby={grouped ? `${listId}-${group}` : undefined}
            data-group={group}
          >
            {grouped && (
              <div className="code-switcher-group" id={`${listId}-${group}`}>
                <span>{label}</span>
                <span className="code-switcher-group-count">{inGroup.length}</span>
              </div>
            )}
            {folded(group) ? (
              <button
                type="button"
                className="code-switcher-fold"
                onClick={() => setUnfolded(true)}
              >
                <Icon name="chevronRight" className="code-switcher-fold-mark" />
                <span className="code-switcher-fold-names">
                  {inGroup
                    .map((row) => splitName(byId.get(row.id)?.title ?? "", prefix).own)
                    .join(", ")}
                </span>
              </button>
            ) : (
              inGroup.map((row) => {
                const each = byId.get(row.id);
                if (each === undefined) return null;
                return (
                  <SwitcherRow
                    key={row.id}
                    id={optionId(row.id)}
                    thread={thread}
                    row={row}
                    known={each}
                    prefix={prefix}
                    branch={showBranches ? each.branch : null}
                    chosen={row.id === chosen}
                    active={row.id === current}
                    comparison={comparisons.get(row.id)}
                    view={{ whitespace: whitespace ? "hidden" : "shown", hideTests }}
                    hover={() => {
                      if (each.present) setActive(row.id);
                    }}
                    pick={() => pick(row.id)}
                  />
                );
              })
            )}
          </div>
        ))}
      </div>
      <div className="code-switcher-foot">
        <span className="code-switcher-keys">↑ ↓ to move · Enter to pick</span>
        <Button size="sm" onClick={add}>
          Add repository
        </Button>
      </div>
    </>
  );
}

function SwitcherRow({
  id,
  thread,
  row,
  known,
  prefix,
  branch,
  chosen,
  active,
  comparison,
  view,
  hover,
  pick,
}: {
  id: string;
  thread: Thread;
  row: Row;
  known: Known;
  prefix: string;
  branch: string | null;
  chosen: boolean;
  active: boolean;
  comparison: Comparison | undefined;
  view: { readonly whitespace: "shown" | "hidden"; readonly hideTests: boolean };
  hover(): void;
  pick(): void;
}) {
  const { stat } = useStat(thread.id, comparison, view);
  const restore = useCall(threadsService.runSetup);
  const unreached = useComputer()?.reached === false;
  const own = splitName(known.title, prefix).own;
  const room = useLineRoom();
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the search field holds the focus and names the active option
    // biome-ignore lint/a11y/useKeyWithClickEvents: its keys are the search field's
    <div
      id={id}
      role="option"
      aria-selected={chosen}
      aria-disabled={!known.present || undefined}
      className="code-switcher-row"
      data-chosen={chosen || undefined}
      data-active={active || undefined}
      title={branch === null ? known.title : `${known.title} · ${branch}`}
      onMouseMove={hover}
      onClick={pick}
    >
      <span className="code-switcher-row-mark">
        {row.mark !== null && <MarkOf mark={row.mark} />}
      </span>
      <span className="code-switcher-row-text">
        {/* The name tells rows apart: it may take the whole line, cut in its
            middle so its end stays, and the branch gives way first. */}
        <span ref={room.line} className="code-switcher-row-name">
          <MiddleTruncate text={own} room={room.width} className="code-switcher-row-own" />
          {branch !== null && <span className="code-switcher-row-branch">{branch}</span>}
        </span>
        <span className="code-switcher-row-why">{row.why}</span>
      </span>
      {/* With no pull request, what ends the row takes its place at the right edge. */}
      {known.setup.kind === "removed" ? (
        <span className="code-switcher-row-restore" data-alone={row.pr === null || undefined}>
          <Button
            size="xs"
            busy={restore.busy}
            disabled={unreached}
            onClick={(event) => {
              event.stopPropagation();
              void restore.run({ membershipId: known.id as MembershipId });
            }}
          >
            Restore
          </Button>
        </span>
      ) : stat !== undefined && (stat.additions > 0 || stat.deletions > 0) ? (
        <Tooltip label={lineCountsLabel(stat.additions, stat.deletions)}>
          <span className="code-switcher-row-stat" data-alone={row.pr === null || undefined}>
            <Lines additions={stat.additions} deletions={stat.deletions} />
          </span>
        </Tooltip>
      ) : null}
      {row.pr !== null && (
        <span className="code-switcher-row-pr">
          #{row.pr.number}
          {row.pr.tone !== null && <Dot tone={row.pr.tone} />}
        </span>
      )}
      {restore.problem !== undefined && (
        <span className="code-switcher-row-problem">
          <ProblemNotice problem={restore.problem} />
        </span>
      )}
    </div>
  );
}
