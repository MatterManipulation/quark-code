// One repository's changed files in a view: a tree of them, and the files
// themselves in pages, each read as it nears the view. The tree covers every
// page shown, and picking a file in it takes the view to that file. On a
// desktop the tree is in the bar's file chooser; on a phone, in the options.
import { useCall, useRead } from "@matter/sdk/window";
import { Button, ListState, ProblemNotice, Tooltip, useCompact, useInHand } from "@matter/ui";
import {
  createContext,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { RestoreTarget } from "../../src/domain/checkpoints/targets.ts";
import { viewedKey } from "../../src/domain/diffs/review.ts";
import type { Comparison, DiffFile } from "../../src/domain/diffs/shapes.ts";
import { QUOTED_LINES, reviewService } from "../../src/review/service.ts";
import type { MembershipId, RepositoryId, ThreadId } from "../../src/stored/ids.ts";
import { useOpenFile } from "../around/open-file.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { diffRows, type LineAt, type Picked, picked } from "../diff/diff-rows.ts";
import { type Commenting, FileDiff, type Unfolding } from "../diff/FileDiff.tsx";
import { ReadFailed } from "../ReadFailed.tsx";
import { useThreadLocation } from "../thread/location.tsx";
import { CountFiles } from "./ChangesDock.tsx";
import { CommentBox } from "./CommentBox.tsx";
import { BarCount, ChangedCountSlot, ChooserTree, FileChooser } from "./FileJump.tsx";
import { FileTree } from "./FileTree.tsx";
import { useFileAdmission } from "./file-admission.tsx";
import { LineThreadView, useLineThreads } from "./LineThreads.tsx";
import { fileThreads, threadPlaces } from "./line-places.ts";
import { useHeld, useReviewValue } from "./reading.ts";
import type { View } from "./Sections.tsx";
import { shownFiles } from "./turns.ts";

/** Which file's diff a section is, for the tree to take the view there. It is
 * looked up within the repository's files, never the document: two windows
 * on one thread draw the same file. */
const anchorOf = (membershipId: MembershipId, path: string) =>
  `code-file-${membershipId}-${encodeURIComponent(path)}`;

/** The files each page shown listed, by the cursor it was read from. */
type Pages = Readonly<Record<string, readonly DiffFile[]>>;

/** On a compact page: the repository whose tree the panel's options opened,
 * and whether one has a tree to open. */
export const GoToFile = createContext<{
  readonly open: string | null;
  readonly offer: (id: string, has: boolean) => void;
}>({ open: null, offer: () => {} });

export function RepositoryFiles({
  threadId,
  membershipId,
  comparison,
  view,
  nothing,
  counted = true,
  name,
  active = true,
}: {
  threadId: ThreadId;
  membershipId: MembershipId;
  comparison: Comparison;
  view: View;
  nothing: string;
  /** Says how many of its files are viewed; a repository's header says it instead. */
  counted?: boolean;
  /** Its repository's name, over its tree in the file chooser, where the view has several. */
  name?: string;
  active?: boolean;
}) {
  const { params, change } = useThreadLocation();
  const target =
    params.repository === undefined || params.repository === comparison.repository
      ? params.file
      : undefined;
  const [pages, setPages] = useState<Pages>({});
  const { shown, hidden } = shownFiles(Object.values(pages).flat(), view.hideTests, target);
  const marks = useRead(reviewService.viewed, active ? { threadId } : undefined);
  const marked = new Set(
    (useReviewValue(reviewService.viewed, { threadId }, marks) ?? []).map((mark) =>
      viewedKey(mark.repositoryId, mark),
    ),
  );
  const isViewed = (file: DiffFile) => marked.has(viewedKey(comparison.repository, file));
  const viewedCount = shown.filter(isViewed).length;
  // On a compact page the dock says the count (`ChangesDock.tsx`).
  const compact = useCompact();
  const count = useContext(CountFiles);
  useEffect(() => {
    if (!compact) return;
    count(membershipId, shown.length, viewedCount);
    return () => count(membershipId, 0, 0);
  }, [compact, count, membershipId, shown.length, viewedCount]);
  const root = useRef<HTMLDivElement>(null);
  const chooser = useContext(FileChooser);
  const countSlot = useContext(ChangedCountSlot);
  const listing = useCallback(
    (cursor: string, files: readonly DiffFile[] | null) =>
      setPages((before) => {
        if (before[cursor] === (files ?? undefined)) return before;
        if (files === null) {
          const { [cursor]: _gone, ...rest } = before;
          return rest;
        }
        return { ...before, [cursor]: files };
      }),
    [],
  );
  const paths = shown.map((file) => file.path);
  const viewedPaths = new Set(shown.filter(isViewed).map((file) => file.path));
  const pick = (path: string) => {
    change?.({
      file: path,
      repository: comparison.repository as RepositoryId,
      line: undefined,
    });
    const target = root.current?.querySelector<HTMLElement>(
      `[data-anchor="${CSS.escape(anchorOf(membershipId, path))}"]`,
    );
    target?.scrollIntoView({ block: "start" });
    target?.focus({ preventScroll: true });
    if (target != null) chooser.picked(target);
  };
  return (
    <div ref={root} className="code-repository-files">
      {/* On a desktop, the bar says the count, and its file chooser holds the tree. */}
      {counted &&
        !compact &&
        shown.length > 1 &&
        countSlot !== null &&
        createPortal(<BarCount count={viewedCount} of={shown.length} words="viewed" />, countSlot)}
      {!compact && shown.length > 0 && (
        <ChooserTree
          membership={membershipId}
          name={name}
          paths={paths}
          viewed={viewedPaths}
          pick={pick}
        />
      )}
      {hidden > 0 && (
        <p className="code-hint">
          {hidden === 1 ? "1 test file hidden" : `${hidden} test files hidden`}
        </p>
      )}
      {compact && shown.length > 6 && (
        <Tree membershipId={membershipId}>
          <FileTree paths={paths} viewed={viewedPaths} pick={pick} />
        </Tree>
      )}
      <FilePage
        threadId={threadId}
        membershipId={membershipId}
        comparison={comparison}
        view={view}
        nothing={nothing}
        listing={listing}
        viewing={{ isViewed, reread: marks.again }}
      />
      <ThreadsAway threadId={threadId} repository={comparison.repository} listed={shown} />
    </div>
  );
}

/** The files' tree on a compact page, which the panel's options open. */
function Tree({ membershipId, children }: { membershipId: MembershipId; children: ReactNode }) {
  const { open, offer } = useContext(GoToFile);
  const part = useRef<HTMLDivElement>(null);
  const shown = open === membershipId;
  useEffect(() => {
    offer(membershipId, true);
    return () => offer(membershipId, false);
  }, [offer, membershipId]);
  useEffect(() => {
    if (shown) part.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }, [shown]);
  return (
    <div ref={part} className="code-tree-opened" hidden={!shown}>
      {children}
    </div>
  );
}

/** The repository's conversations on files this view doesn't list, so none
 * is out of reach: a file put back as it was still has its conversations,
 * and a repository with nothing to compare in this view still shows its own. */
export function ThreadsAway({
  threadId,
  repository,
  listed,
}: {
  threadId: ThreadId;
  repository: string;
  listed: readonly DiffFile[];
}) {
  const conversations = useLineThreads();
  const shown = new Set(
    listed.flatMap((file) => fileThreads(conversations?.all ?? [], repository, file)),
  );
  const away = (conversations?.all ?? []).filter(
    (line) => line.repositoryId === repository && !shown.has(line),
  );
  if (away.length === 0) return null;
  return (
    <section className="code-line-threads-away" aria-label="On files not in this diff">
      <h4>On files not in this diff</h4>
      {away.map((line) => (
        <LineThreadView key={line.id} threadId={threadId} line={line} place={line.path} />
      ))}
    </section>
  );
}

/** Whether a file is marked Viewed, and how to read the marks again. */
interface Viewing {
  isViewed(file: DiffFile): boolean;
  reread(): void;
}

/** A file as it was shown when a comment on its lines was begun. */
interface Begun {
  readonly file: DiffFile;
  readonly comparison: Comparison;
}

/** A page of a comparison's files, and the next once the person asks. */
function FilePage({
  threadId,
  membershipId,
  comparison,
  view,
  nothing,
  listing,
  viewing,
  after,
}: {
  threadId: ThreadId;
  membershipId: MembershipId;
  comparison: Comparison;
  view: View;
  nothing: string;
  /** Says which files this page lists now, or none once it is gone. */
  listing(cursor: string, files: readonly DiffFile[] | null): void;
  viewing: Viewing;
  after?: string;
}) {
  const input = {
    threadId,
    comparison,
    whitespace: view.whitespace,
    ...(after === undefined ? {} : { after }),
  };
  const read = useRead(reviewService.files, input);
  const { params } = useThreadLocation();
  const target =
    params.repository === undefined || params.repository === comparison.repository
      ? params.file
      : undefined;
  const [more, setMore] = useState(false);
  const hand = useInHand();
  // A file being commented on stays as it was begun on until its box closes:
  // the agent's edit would take the box, and the lines it is about, away.
  const [begun, setBegun] = useState<Readonly<Record<string, Begun | undefined>>>({});
  const begin = useCallback(
    (path: string, on: Begun | undefined) => setBegun((all) => ({ ...all, [path]: on })),
    [],
  );
  const keptPage = useReviewValue(reviewService.files, input, read);
  const inPlace = useHeld(read);
  const page = keptPage ?? inPlace;
  const listedFiles = page?.files;
  const cursor = after ?? "";
  useEffect(() => {
    if (listedFiles !== undefined) listing(cursor, listedFiles);
  }, [listing, cursor, listedFiles]);
  useEffect(() => () => listing(cursor, null), [listing, cursor]);
  if (read.kind === "failed") return <ReadFailed problem={read.problem} again={read.again} />;
  if (page === undefined)
    return (
      <p className="code-hint" aria-busy="true">
        Reading…
      </p>
    );
  const { files, next } = page;
  // One that left the listing (put back, renamed) stays in its place, in path order.
  const left = Object.values(begun).flatMap((on) =>
    on === undefined || files.some((file) => file.path === on.file.path) ? [] : [on],
  );
  const rows = left.reduce<readonly Begun[]>(
    (all, on) => {
      const next = all.findIndex(({ file }) => file.path > on.file.path);
      return all.toSpliced(next < 0 ? all.length : next, 0, on);
    },
    shownFiles(files, view.hideTests, target).shown.map((file) => ({ file, comparison })),
  );
  if (after === undefined && files.length + left.length === 0)
    return (
      <ListState>
        {target === undefined ? nothing : "That file has no changes in this comparison."}
      </ListState>
    );
  return (
    <>
      {target !== undefined &&
        (after === undefined || target > after) &&
        (next === null || target <= next) &&
        !files.some((file) => file.path === target) && (
          <ListState>That file has no changes in this comparison.</ListState>
        )}
      {rows.map((now, at) => {
        const kept = begun[now.file.path];
        const { file, comparison: on } =
          kept !== undefined && kept.file.pair !== now.file.pair ? kept : now;
        return (
          <ChangedFile
            key={`${file.path}:${file.pair}`}
            // In the hand the files are rows, the first unfolded.
            startsFolded={hand && (at > 0 || after !== undefined)}
            anchor={anchorOf(membershipId, file.path)}
            viewed={viewing.isViewed(file)}
            reread={viewing.reread}
            threadId={threadId}
            membershipId={membershipId}
            comparison={on}
            file={file}
            view={view}
            begin={begin}
          />
        );
      })}
      {next !== null &&
        (more || (target !== undefined && target > next) ? (
          <FilePage
            threadId={threadId}
            membershipId={membershipId}
            comparison={comparison}
            view={view}
            nothing={nothing}
            listing={listing}
            viewing={viewing}
            after={next}
          />
        ) : (
          <Button size="sm" onClick={() => setMore(true)}>
            Show more files
          </Button>
        ))}
    </>
  );
}

/** Whether two objects of plain values say the same. */
const sameFields = <T extends object>(a: T, b: T) =>
  (Object.keys({ ...a, ...b }) as (keyof T)[]).every((key) => Object.is(a[key], b[key]));

/** Each read of the thread answers the same files and comparison as new
 * objects: a file is drawn again when what they say moved. */
const sameFile = <P extends { readonly file: DiffFile; readonly comparison: Comparison }>(
  before: P,
  now: P,
) =>
  sameFields(before.file, now.file) &&
  sameFields(before.comparison, now.comparison) &&
  sameFields({ ...before, file: now.file, comparison: now.comparison }, now);

/** One file of the page. What its lines are given stays the same from one
 * draw to the next, so an edit elsewhere draws none of them again. */
const ChangedFile = memo(function ChangedFile({
  anchor,
  startsFolded,
  viewed,
  reread,
  threadId,
  membershipId,
  comparison,
  file,
  view,
  begin,
}: {
  anchor: string;
  startsFolded: boolean;
  /** The worktree the file is in now, which its path opens in. */
  membershipId: MembershipId;
  viewed: boolean;
  /** Reads the thread's Viewed marks again, once one changed. */
  reread(): void;
  threadId: ThreadId;
  comparison: Comparison;
  file: DiffFile;
  view: View;
  /** Keeps the file as it is shown now, or lets it go. */
  begin(path: string, on: Begun | undefined): void;
}) {
  const { params, change } = useThreadLocation();
  const compact = useCompact();
  const requested =
    params.file === file.path &&
    (params.repository === undefined || params.repository === comparison.repository);
  // Read for the comparison it was first listed in: the row is keyed by its
  // pair of sides, which alone decide its diff, so a comparison that moved
  // on (the agent changed another file) is no reason to read it again.
  const [listedIn] = useState(comparison);
  const input = { threadId, comparison: listedIn, file, whitespace: view.whitespace };
  const admission = useFileAdmission(input, () => read);
  const read = useRead(reviewService.file, admission.allowed ? input : undefined);
  const unfolding = useUnfolding(threadId, comparison, file.path);
  const section = useRef<HTMLElement>(null);
  const chooser = useContext(FileChooser);
  const admitRequested = useEffectEvent(() => {
    const element = section.current;
    if (requested && element !== null) admission.near(true, element);
  });
  useEffect(() => {
    admitRequested();
  }, [requested, anchor]);
  // Its key is its pair of sides: lines read for an earlier comparison are this file's too.
  const keptLines = useReviewValue(reviewService.file, input, read);
  const inPlace = useHeld(read);
  const lines = keptLines ?? inPlace;
  const revealRequested = useEffectEvent(() => {
    if (!requested || lines?.kind !== "text") return;
    const element = section.current;
    if (
      params.line !== undefined &&
      !diffRows(lines.hunks, unfolding.unfolded).some(
        (row) => row.kind === "line" && row.line.new === params.line,
      )
    ) {
      const from = Math.max(1, params.line - 3);
      if (unfolding.unfolded[from] === undefined) void unfolding.unfold(from, params.line + 3);
      return;
    }
    const row =
      params.line === undefined
        ? null
        : element?.querySelector<HTMLElement>(`[data-new-line="${params.line}"]`);
    if (row != null) row.scrollIntoView({ block: "center" });
    else element?.scrollIntoView({ block: "start" });
    // The file asked for is the one the chooser names.
    if (element != null) chooser.moved(element);
    // A line picked here is shown too, with the focus in its comment's box.
    if (!element?.contains(document.activeElement)) element?.focus({ preventScroll: true });
  });
  useEffect(() => {
    revealRequested();
  }, [requested, params.line, lines, unfolding.unfolded, anchor]);
  const missingLine =
    requested &&
    params.line !== undefined &&
    lines?.kind === "text" &&
    unfolding.unfolded[Math.max(1, params.line - 3)] !== undefined &&
    !diffRows(lines.hunks, unfolding.unfolded).some(
      (row) => row.kind === "line" && row.line.new === params.line,
    );
  const restore = useCall(reviewService.restore);
  // It opens as it is in the worktree now, at its first changed line.
  const opening = useOpenFile(threadId, membershipId, file.path);
  const undo = (target: RestoreTarget) => void restore.run({ threadId, target });
  const [chosen, setPicked] = useState<Picked | null>(null);
  const writing = chosen !== null;
  const beginNow = useEffectEvent(() => begin(file.path, { file, comparison }));
  useEffect(() => {
    if (!writing) return;
    beginNow();
    return () => begin(file.path, undefined);
  }, [writing, begin, file.path]);
  const conversations = useLineThreads();
  const { path, from, pair } = file;
  const { repository } = comparison;
  const threads = useMemo(() => {
    const places = threadPlaces(
      fileThreads(conversations?.all ?? [], repository, { path, from }),
      { pair },
      lines?.kind === "text" ? lines.hunks : [],
    );
    return new Map(
      [...places].map(([key, here]) => [
        key,
        here.map((line) => <LineThreadView key={line.id} threadId={threadId} line={line} />),
      ]),
    );
  }, [conversations, repository, path, from, pair, lines, threadId]);
  const pickNow = useEffectEvent((at: LineAt, extend: boolean) => {
    change?.({ file: path, repository: repository as RepositoryId, line: at.line });
    setPicked((before) => picked(before, at, extend, QUOTED_LINES));
  });
  const pick = useCallback((at: LineAt, extend: boolean) => pickNow(at, extend), []);
  const box = chosen && (
    <CommentBox
      threadId={threadId}
      comparison={comparison}
      path={chosen.side === "old" ? (from ?? path) : path}
      pair={pair}
      range={chosen}
      close={() => setPicked(null)}
    />
  );
  const commenting: Commenting = useMemo(
    () => ({ picked: chosen, pick, box, threads }),
    [chosen, pick, box, threads],
  );
  const undoHunkNow = useEffectEvent((hunk: string) =>
    undo({
      kind: "hunk",
      comparison,
      path,
      renamedFrom: from,
      hunk,
      // As the lines were read: a hunk is found by its id in that diff alone.
      whitespace: view.whitespace,
    }),
  );
  const undoHunk = useCallback((hunk: string) => undoHunkNow(hunk), []);
  // A rename's two paths would come back as one: it is undone with its repository.
  const undoFile = file.status !== "renamed" && (
    <Tooltip label="Undo file…">
      <Button
        size="xs"
        variant="ghost"
        className="code-undo-file"
        busy={restore.busy}
        aria-label={`Undo file ${file.path}`}
        onClick={() =>
          undo({
            kind: "file",
            repository: comparison.repository,
            source: comparison.from,
            path: file.path,
          })
        }
      >
        {/* Its icon alone where its words have no room. */}
        <ChromeIcon name="undo" />
        <span>Undo file…</span>
      </Button>
    </Tooltip>
  );
  return (
    <FileDiff
      anchor={anchor}
      sectionRef={section}
      foldedWhen={requested ? false : viewed}
      startsFolded={startsFolded && !requested}
      // The file a link names stays drawn, so its line is there to be shown.
      kept={requested}
      revealLine={requested ? params.line : undefined}
      file={file}
      diff={read.kind !== "ready" && lines !== undefined ? { kind: "ready", value: lines } : read}
      again={admission.again}
      colors={view.colors}
      layout={view.layout}
      wrap={view.wrap}
      unfolding={unfolding}
      onNear={admission.near}
      notice={
        <>
          <ProblemNotice problem={shownProblem(restore.problem)} />
          <ProblemNotice problem={opening.problem} />
          {missingLine && (
            <p className="code-hint">Line {params.line} is not on this comparison's new side.</p>
          )}
        </>
      }
      // A file the change deleted isn't there to open; away from the
      // thread's computer, it opens only by a link to an editor here.
      openFile={file.status === "deleted" ? undefined : opening.open}
      actions={
        <>
          <ViewedBox
            threadId={threadId}
            repositoryId={comparison.repository}
            file={file}
            viewed={viewed}
            reread={reread}
          />
          {!compact && undoFile}
        </>
      }
      // On a compact page its row is its name, its lines and its tick.
      plain={compact}
      after={compact && undoFile}
      commenting={commenting}
      undoHunk={undoHunk}
    />
  );
}, sameFile);

/** The file's Viewed box: marks it for the pair of sides shown, or unmarks
 * it, then the marks are read again. */
function ViewedBox({
  threadId,
  repositoryId,
  file,
  viewed,
  reread,
}: {
  threadId: ThreadId;
  repositoryId: string;
  file: DiffFile;
  viewed: boolean;
  reread(): void;
}) {
  const mark = useCall(reviewService.markViewed);
  return (
    <label className="code-viewed" title={mark.problem?.message}>
      <input
        type="checkbox"
        className="matter-checkbox"
        checked={viewed}
        disabled={mark.busy}
        aria-label={`Viewed ${file.path}`}
        onChange={(event) =>
          void mark
            .run({
              threadId,
              repositoryId: repositoryId as RepositoryId,
              path: file.path,
              pair: file.pair,
              viewed: event.target.checked,
            })
            .then((ran) => {
              if (ran.ok) reread();
            })
        }
      />
      <span className="code-viewed-word">Viewed</span>
    </label>
  );
}

/** A restore's failure as the file shows it: none for the person's own no. */
const shownProblem = <P extends { readonly code?: string }>(problem: P | undefined) =>
  problem?.code === "DECLINED" ? undefined : problem;

/** A file's unchanged lines as the person unfolds them, read from its new side. */
function useUnfolding(threadId: ThreadId, comparison: Comparison, path: string): Unfolding {
  const lines = useCall(reviewService.lines);
  const [unfolded, setUnfolded] = useState<Unfolding["unfolded"]>({});
  const unfoldNow = useEffectEvent((from: number, to: number) =>
    lines.run({ threadId, comparison, path, from, to }).then((ran) => {
      if (ran.ok) setUnfolded((before) => ({ ...before, [from]: ran.value }));
    }),
  );
  const unfold = useCallback((from: number, to: number) => unfoldNow(from, to), []);
  return useMemo(
    () => ({ unfolded, problem: lines.problem, unfold }),
    [unfolded, lines.problem, unfold],
  );
}
