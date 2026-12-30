// The review panel beside a thread's conversation: what the whole thread
// changed, or one turn, in each repository, drawn as the person reads diffs
// (Code's three diff settings, which the panel changes in Matter's rows).
// Put away, it reads nothing.
import { useLive, useRead, useSetting } from "@matter/sdk/window";
import {
  Button,
  ListState,
  type MenuEntry,
  MenuField,
  ProblemNotice,
  Segmented,
  Switch,
  Tooltip,
  useCompact,
  useInHand,
  usePopover,
  useSidebar,
  WindowActions,
} from "@matter/ui";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { gitService } from "../../src/git/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { reviewService, type Section } from "../../src/review/service.ts";
import { settings } from "../../src/service.ts";
import type { Failure } from "../../src/stored/repositories.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { ActLink } from "../git/act-link.ts";
import { sharedPrefix, splitName } from "../git/switcher.ts";
import { readKey, threadReads } from "../kept-reads.ts";
import { ReadFailed } from "../ReadFailed.tsx";
import { usePlainRows } from "../thread/HandMenu.tsx";
import { useThreadLocation, useThreadParam } from "../thread/location.tsx";
import { ChangesDock, CountFiles } from "./ChangesDock.tsx";
import { ChangedCountSlot, FileChooser, FileJump, makeFileChooser } from "./FileJump.tsx";
import { GoToFile } from "./Files.tsx";
import { FileReadPanel } from "./file-admission.tsx";
import { History } from "./History.tsx";
import { OneCommit } from "./OneCommit.tsx";
import { useReadAgainAt, useReviewValue, useSpaced, useThreadMoves } from "./reading.ts";
import { Sections, type Shown, type View } from "./Sections.tsx";
import { SinceReview } from "./SinceReview.tsx";
import { type TurnRow, turnRows } from "./turns.ts";
import "./review.css";
import "./phone.css";
import "./hand.css";

export type Scope = "thread" | "turn" | "commit" | "since" | "history";
export const SCOPES: readonly { readonly value: Scope; readonly label: string }[] = [
  { value: "thread", label: "Whole thread" },
  { value: "turn", label: "One turn" },
  { value: "commit", label: "One commit" },
  { value: "since", label: "Since your review" },
  { value: "history", label: "History" },
];
/** What Changes' page is called in the hand: what it shows, or for the whole
 * thread how many files that is, once they are listed. */
export const changesName = (scope: Scope, files: number | null): string | undefined =>
  scope !== "thread"
    ? SCOPES.find((each) => each.value === scope)?.label
    : files === null
      ? undefined
      : `${files} ${files === 1 ? "file" : "files"} changed`;
const LAYOUTS = [
  { value: "stacked", label: "Stacked" },
  { value: "split", label: "Side by side" },
] as const;

/** On a compact page, where the panel's tabs keep a place for Changes'
 * options, at their row's end. */
export const ChangesOptionsSlot = createContext<HTMLElement | null>(null);

export function ReviewPanel({
  thread,
  front = true,
}: {
  thread: Thread;
  /** Its tab is the panel's, so the panel's foot is its. */
  front?: boolean;
}) {
  const { endPanelCollapsed } = useSidebar();
  const compact = useCompact();
  const hand = useInHand();
  const rows = usePlainRows();
  const [scope, setScope] = useThreadParam("comparison", "thread");
  const [layout, setLayout] = useSetting(settings.diffLayout);
  const [wrap, setWrap] = useSetting(settings.diffWrap);
  const [hideWhitespace, setHideWhitespace] = useSetting(settings.diffWhitespace);
  const [hideTests, setHideTests] = useSetting(settings.diffHideTests);
  const [colors, setColors] = useSetting(settings.diffColors);
  const [viewing, setViewing] = useState(false);
  const options = useRef<HTMLDivElement>(null);
  usePopover([options], viewing, () => setViewing(false));
  const active = front && !endPanelCollapsed;
  const view: View = useMemo(
    () => ({
      // Two sides have no room in the hand.
      layout: hand ? "stacked" : layout,
      wrap,
      whitespace: hideWhitespace ? "hidden" : "shown",
      hideTests,
      colors,
    }),
    [hand, layout, wrap, hideWhitespace, hideTests, colors],
  );
  const [countSlot, setCountSlot] = useState<HTMLElement | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const [counts, setCounts] = useState<
    Readonly<Record<string, { readonly files: number; readonly viewed: number }>>
  >({});
  const count = useCallback(
    (id: string, files: number, viewed: number) =>
      setCounts((before) => ({ ...before, [id]: { files, viewed } })),
    [],
  );
  const link = useContext(ActLink);
  const slot = useCallback((said: HTMLElement | null) => link.say({ slot: said }), [link]);
  // On a compact page a repository's tree of files is opened from the options.
  const [trees, setTrees] = useState<readonly string[]>([]);
  const [tree, setTree] = useState<string | null>(null);
  const offer = useCallback(
    (id: string, has: boolean) =>
      setTrees((before) => [...before.filter((each) => each !== id), ...(has ? [id] : [])]),
    [],
  );
  const goTo = useMemo(() => ({ open: tree, offer }), [tree, offer]);
  const viewButton = useRef<HTMLButtonElement>(null);
  const goToFile = (id: string) => {
    setViewing(false);
    setTree(tree === id ? null : id);
    if (tree === id) viewButton.current?.focus();
  };
  // On a desktop, the file chooser and the files it names and takes you to.
  const [chooser] = useState(makeFileChooser);
  const optionsSlot = useContext(ChangesOptionsSlot);
  const all = Object.values(counts);
  const files = all.reduce((sum, each) => sum + each.files, 0);
  // The page's head in the hand says how many.
  useEffect(
    () => link.say({ files: scope === "thread" && files > 0 ? files : null }),
    [link, scope, files],
  );
  const viewed = all.reduce((sum, each) => sum + each.viewed, 0);
  const optionsBox = (
    <div className="code-review-options" ref={options}>
      <Tooltip label="View">
        <Button
          ref={viewButton}
          size="sm"
          variant="ghost"
          aria-label="View"
          icon={<ChromeIcon name="view" />}
          aria-expanded={viewing}
          onClick={() => setViewing(!viewing)}
        />
      </Tooltip>
      {viewing && (
        <div className="code-review-view">
          <div className="code-review-layout">
            <span>Layout</span>
            <Segmented
              label="Layout"
              value={layout}
              options={LAYOUTS}
              onChange={(next) => void setLayout(next)}
            />
          </div>
          <Toggle label="Wrap" checked={wrap} set={setWrap} />
          <Toggle label="Hide whitespace" checked={hideWhitespace} set={setHideWhitespace} />
          <Toggle label="Hide tests" checked={hideTests} set={setHideTests} />
          <Toggle
            label="Colour-blind colours"
            checked={colors === "blue-orange"}
            set={(on) => setColors(on ? "blue-orange" : "red-green")}
          />
          {compact && (
            <CompactGoToFiles thread={thread} trees={trees} tree={tree} goToFile={goToFile} />
          )}
        </div>
      )}
    </div>
  );
  const bar = (
    <div className="code-review-bar">
      <ScopePicker
        scope={scope ?? "thread"}
        pick={(next) => {
          // Another scope lists other files: a file held lets go.
          chooser.moved(null);
          setScope(next);
        }}
      />
      <FileJump body={body} on={active} />
      {/* How many files are viewed, or with several repositories how many
          changed (`RepositoryFiles`, `Sections`). */}
      <span ref={setCountSlot} className="code-review-count-slot" />
      {optionsBox}
    </div>
  );
  return (
    <FileReadPanel>
      <FileChooser.Provider value={chooser}>
        {!compact && bar}
        {/* On a compact page what it shows is the tab's to choose, and its
            options are at the tabs' end. */}
        {compact && front && optionsSlot !== null && createPortal(optionsBox, optionsSlot)}
        {/* In the hand both are in the page's "…". */}
        {hand && front && (
          <HandActions
            thread={thread}
            trees={trees}
            goToFile={goToFile}
            more={[
              [
                {
                  kind: "submenu",
                  label: "Show",
                  groups: [
                    SCOPES.map((each) => ({
                      kind: "choice" as const,
                      label: each.label,
                      checked: each.value === scope,
                      onSelect: () => setScope(each.value),
                    })),
                  ],
                },
                ...[
                  ["Wrap", wrap, () => setWrap(!wrap)] as const,
                  [
                    "Hide whitespace",
                    hideWhitespace,
                    () => setHideWhitespace(!hideWhitespace),
                  ] as const,
                  ["Hide tests", hideTests, () => setHideTests(!hideTests)] as const,
                  [
                    "Colour-blind colours",
                    colors === "blue-orange",
                    () => setColors(colors === "blue-orange" ? "red-green" : "blue-orange"),
                  ] as const,
                ].map(([label, checked, toggle]) => ({
                  kind: "choice" as const,
                  label,
                  checked,
                  onSelect: () => void toggle(),
                })),
              ],
              ...rows,
            ]}
          />
        )}
        <ChangedCountSlot.Provider value={countSlot}>
          <CountFiles.Provider value={count}>
            <GoToFile.Provider value={goTo}>
              <div ref={body} className="code-review-body">
                {endPanelCollapsed ? null : scope === "thread" ? (
                  <WholeThread thread={thread} view={view} active={active} />
                ) : scope === "turn" ? (
                  <ThisTurn thread={thread} view={view} active={active} />
                ) : scope === "commit" ? (
                  <OneCommit thread={thread} view={view} />
                ) : scope === "since" ? (
                  <SinceReview thread={thread} view={view} />
                ) : (
                  <History thread={thread} />
                )}
              </div>
            </GoToFile.Provider>
          </CountFiles.Provider>
          {compact && front && !endPanelCollapsed && (
            <>
              <div ref={slot} className="code-act-said" />
              <ChangesDock
                body={body}
                files={files}
                viewed={viewed}
                several={thread.repositories.length > 1}
              />
            </>
          )}
        </ChangedCountSlot.Provider>
      </FileChooser.Provider>
    </FileReadPanel>
  );
}

/** Go to a file, for each repository whose tree of files can open: its words
 * name the repository where the thread has several. */
function useGoToFiles(thread: Thread, trees: readonly string[]) {
  const titles = useLive(repositoriesService.repositories);
  const names = thread.repositories.map(
    (each) => titles.find((row) => row.id === each.repositoryId)?.title ?? "",
  );
  const prefix = sharedPrefix(names);
  return thread.repositories.flatMap(({ id }, at) =>
    trees.includes(id)
      ? [
          {
            id,
            label:
              names.length > 1
                ? `Go to a file in ${splitName(names[at] ?? "", prefix).own}`
                : "Go to a file",
          },
        ]
      : [],
  );
}

/** In the hand, Changes' own "…": Go to a file, then `more`. */
function HandActions({
  thread,
  trees,
  goToFile,
  more,
}: {
  thread: Thread;
  trees: readonly string[];
  goToFile(id: string): void;
  more: readonly (readonly MenuEntry[])[];
}) {
  const files = useGoToFiles(thread, trees).map(({ id, label }) => ({
    id,
    label,
    onSelect: () => goToFile(id),
  }));
  return <WindowActions more={[...(files.length === 0 ? [] : [files]), ...more]} />;
}

/** On a compact page, the Go to a file buttons inside the View popover:
 * subscribes to repository titles only while the popover is actually open. */
function CompactGoToFiles({
  thread,
  trees,
  tree,
  goToFile,
}: {
  thread: Thread;
  trees: readonly string[];
  tree: string | null;
  goToFile(id: string): void;
}) {
  return useGoToFiles(thread, trees).map(({ id, label }) => (
    <button
      key={id}
      type="button"
      className="code-review-go"
      aria-expanded={tree === id}
      onClick={() => goToFile(id)}
    >
      {label}
    </button>
  ));
}

/** Which changes the panel shows: a menu, since the scopes outgrow a row. */
function ScopePicker({ scope, pick }: { scope: Scope; pick(scope: Scope): void }) {
  return (
    <span className="code-review-scope">
      <MenuField
        size="sm"
        label="Show"
        value={scope}
        options={SCOPES}
        onChange={(value) => pick(SCOPES.find((each) => each.value === value)?.value ?? "thread")}
      />
    </span>
  );
}

/** A switch with its name beside it. */
function Toggle({
  label,
  checked,
  set,
}: {
  label: string;
  checked: boolean;
  set(checked: boolean): Promise<unknown>;
}) {
  return (
    <span className="code-review-toggle">
      <span aria-hidden="true">{label}</span>
      <Switch label={label} checked={checked} onChange={(next) => void set(next)} />
    </span>
  );
}

/** How often, at most, a turn's changes to the worktrees read the whole
 * thread again: each read compares every repository. */
export const CHANGES_SPACING = 3000;

/** What the agent's work and Code's checks say has happened, as one key that
 * moves with each: what the whole thread's diff follows. */
function useNews(thread: Thread, active: boolean): string {
  const moves = useThreadMoves(thread);
  const running = useLive(threadsService.agents, (agents) => {
    const agent = agents[thread.agentKey];
    return agent?._tag === "open" && agent.running;
  });
  const local = useRead(gitService.localChanges, active ? { threadId: thread.id } : undefined);
  const revision = local.kind === "ready" ? local.value : undefined;
  // While a turn runs and Changes is in front, each tool call that may change
  // files, at most one read in CHANGES_SPACING; at rest, nothing more, and a
  // turn's end is a check.
  const [heard, setHeard] = useState(0);
  const seen = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!active || revision === undefined) return;
    if (running && seen.current !== undefined && revision !== seen.current)
      setHeard((count) => count + 1);
    seen.current = revision;
  }, [active, running, revision]);
  const changed = useSpaced(heard, CHANGES_SPACING);
  return `${moves}:${changed}`;
}

/** Repositories whose whole-thread read is in flight at once, in the
 * thread's order: each is a call, and Matter takes a few dozen of a quark's
 * at once, the page's other reads among them. */
const REPOSITORIES_AT_ONCE = 4;

/** A repository's whole-thread read as it last landed: its section, or the
 * call's failure; and whether it is reading, or due to read. */
interface Landed {
  readonly section?: Section;
  readonly problem?: Parameters<typeof ProblemNotice>[0]["problem"];
  readonly reading: boolean;
  readonly due: boolean;
}

/** The whole thread, each repository read in a call of its own, a few at a
 * time in the order they came due (a repository read and due again goes
 * after those still waiting), and shown in its place as it lands; the rest
 * say they're being read. */
function WholeThread({ thread, view, active }: { thread: Thread; view: View; active: boolean }) {
  const news = useNews(thread, active);
  // Try again: every repository due once more, through the same queue.
  const [tries, setTries] = useState(0);
  const [landed, setLanded] = useState<Readonly<Record<string, Landed>>>({});
  const land = useCallback(
    (id: string, now: Landed) => setLanded((before) => ({ ...before, [id]: now })),
    [],
  );
  const reading = thread.repositories
    .filter((each) => landed[each.id]?.reading === true)
    .map((each) => each.id);
  const waiting = thread.repositories
    .filter((each) => {
      const now = landed[each.id];
      return now === undefined || (now.due && !now.reading);
    })
    .map((each) => each.id);
  // In the order each came due: those already waiting keep their place.
  const queue = useRef<readonly string[]>([]);
  queue.current = [
    ...queue.current.filter((id) => (waiting as readonly string[]).includes(id)),
    ...waiting.filter((id: string) => !queue.current.includes(id)),
  ];
  // A turn is given to one waiting alone: one reading now gets none, so as
  // its read lands it can't start another before it has queued again.
  const turns = new Set(queue.current.slice(0, Math.max(0, REPOSITORIES_AT_ONCE - reading.length)));
  const again = () => setTries((count) => count + 1);
  const failed = thread.repositories.find((each) => landed[each.id]?.problem !== undefined);
  return (
    <>
      {thread.repositories.map((membership) => (
        <RepositoryRead
          key={membership.id}
          threadId={thread.id}
          membershipId={membership.id}
          news={`${news}:${tries}`}
          turn={turns.has(membership.id)}
          active={active}
          land={land}
        />
      ))}
      {failed !== undefined ? (
        <ReadFailed
          problem={landed[failed.id]?.problem}
          again={again}
          className="code-review-note"
        />
      ) : (
        <Sections
          thread={thread}
          sections={thread.repositories.map(
            (membership): Shown =>
              landed[membership.id]?.section ??
              threadReads
                .get<readonly Section[]>(
                  thread.id,
                  readKey(reviewService.thread.member, {
                    threadId: thread.id,
                    membershipId: membership.id,
                  }),
                )
                ?.find((each) => each.membershipId === membership.id) ?? {
                membershipId: membership.id,
                shown: { _tag: "reading" },
              },
          )}
          view={view}
          again={again}
          nothing="No changes yet."
          active={active}
        />
      )}
    </>
  );
}

/** One repository's whole-thread read: first when its `turn` comes, and
 * again, in its turn, at each piece of news; handed up as it lands. It
 * draws nothing. */
function RepositoryRead({
  threadId,
  membershipId,
  news,
  turn,
  active,
  land,
}: {
  threadId: Thread["id"];
  membershipId: Thread["repositories"][number]["id"];
  news: string;
  turn: boolean;
  active: boolean;
  land(id: string, landed: Landed): void;
}) {
  const [started, setStarted] = useState(active && turn);
  // The news its last read followed, none until one runs since Changes opened:
  // on a phone the conversation's row holds this read, so an answer there as
  // Changes opens shows at once, and may be older than the worktree.
  const [readAt, setReadAt] = useState<string>();
  const input = { threadId, membershipId };
  const read = useRead(reviewService.thread, active && started ? input : undefined);
  const { again } = read;
  // Asked and not yet answered counts as reading, as the read starts.
  const reading = active && (read.kind === "loading" || (started && read.kind === "idle"));
  const due = readAt !== news;
  useEffect(() => {
    if (!active) return setReadAt(undefined);
    if (reading && readAt === undefined) return setReadAt(news);
    if (!turn || reading || !due) return;
    if (!started) return setStarted(true);
    setReadAt(news);
    again();
  }, [active, turn, reading, readAt, due, news, started, again]);
  const held = useReviewValue(reviewService.thread, input, read);
  const problem = read.kind === "failed" ? read.problem : undefined;
  // A defect's problem is made anew at each draw: its words say it moved.
  const words = problem?.message;
  const landNow = useEffectEvent(() =>
    land(membershipId, {
      section: held?.find((each) => each.membershipId === membershipId),
      problem,
      reading,
      due,
    }),
  );
  useEffect(() => landNow(), [membershipId, held, words, reading, due]);
  return null;
}

function ThisTurn({ thread, view, active }: { thread: Thread; view: View; active: boolean }) {
  const read = useRead(reviewService.turns, active ? { threadId: thread.id } : undefined);
  // A turn's point lands after Matter says it ended: the list is read again at each check.
  useReadAgainAt(useThreadMoves(thread), read, active);
  const turns = useReviewValue(reviewService.turns, { threadId: thread.id }, read);
  const { params, change } = useThreadLocation();
  const [picked, setPicked] = useState<number | null>(null);
  const chooser = useContext(FileChooser);
  if (read.kind === "failed")
    return <ReadFailed problem={read.problem} again={read.again} className="code-review-note" />;
  if (turns === undefined) return <ListState tone="loading">Reading the turns…</ListState>;
  const rows = turnRows(turns);
  const row =
    params.point === undefined
      ? (rows.find((each) => each.number === picked) ?? rows.at(-1))
      : rows.find((each) => "point" in each.shown && each.shown.point === params.point);
  if (params.point !== undefined && row === undefined)
    return <ListState>That turn's checkpoint is not in this thread.</ListState>;
  if (row === undefined)
    return (
      <ListState>
        {thread.repositories.every((each) => each.worktree._tag === "removed")
          ? "Its worktrees were removed. Restore one to read its turns."
          : "No turn has ended yet."}
      </ListState>
    );
  return (
    <>
      <div className="code-review-turn">
        <span>Turn</span>
        <MenuField
          label="Turn"
          value={String(row.number)}
          onChange={(value) => {
            // Another turn lists other files: a file held lets go.
            chooser.moved(null);
            const selected = rows.find((each) => each.number === Number(value));
            // The newest turn is no pin: the panel follows the next one too.
            const newest = selected === rows.at(-1);
            const point =
              !newest && selected !== undefined && "point" in selected.shown
                ? selected.shown.point
                : undefined;
            change?.({ point });
            // One the place can't name (no checkpoint, or no place) is held here.
            setPicked(
              newest || (point !== undefined && change !== undefined) ? null : Number(value),
            );
          }}
          options={rows.map((each) => ({
            value: String(each.number),
            label: `${"point" in each.shown ? `Turn ${each.number}` : `Turn ${each.number}, no checkpoint`}${each.prompt ? ` · ${each.prompt}` : ""}`,
          }))}
        />
      </div>
      <TurnChanges thread={thread} row={row} view={view} active={active} />
    </>
  );
}

function TurnChanges({
  thread,
  row,
  view,
  active,
}: {
  thread: Thread;
  row: TurnRow;
  view: View;
  active: boolean;
}) {
  const point = "point" in row.shown ? row.shown.point : undefined;
  const input = { threadId: thread.id, point };
  const read = useRead(
    reviewService.turn,
    active && point !== undefined ? { ...input, point } : undefined,
  );
  const sections = useReviewValue(reviewService.turn, input, read);
  return (
    <>
      {row.before !== null && (
        <p className="code-hint">
          No checkpoint before this turn, so your edits from then show in it: {row.before.reason}
        </p>
      )}
      {"missed" in row.shown ? (
        <Missed reason={row.shown.missed} />
      ) : read.kind === "failed" ? (
        <ProblemNotice problem={read.problem} />
      ) : sections !== undefined ? (
        <Sections
          thread={thread}
          sections={sections}
          view={view}
          again={read.again}
          nothing="This turn changed nothing."
          active={active}
        />
      ) : (
        <ListState tone="loading">Reading the changes…</ListState>
      )}
    </>
  );
}

/** A turn whose end kept no checkpoint: what happened, said once and past. */
function Missed({ reason }: { reason: Failure }) {
  return <p className="code-hint">No checkpoint was kept as this turn ended: {reason.reason}</p>;
}
