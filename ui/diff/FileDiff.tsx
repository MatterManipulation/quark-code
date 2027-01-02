// One changed file drawn: its header (where it is, what happened to it, the
// lines added and removed) and its lines, stacked or side by side, from what
// it is given. It reads nothing itself: whoever shows it (the review panel,
// the commit dialog) reads the file and passes what came back.
import type { Read } from "@matter/sdk/window";
import { Button, Icon, ProblemNotice, Tooltip, useInHand } from "@matter/ui";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { DiffFile, FileDiff as FileLines } from "../../src/domain/diffs/shapes.ts";
import type { LineAt } from "./diff-rows.ts";
import {
  type Commenting,
  type Layout,
  Lines,
  type Shown,
  type UndoHunk,
  type Unfolding,
} from "./Lines.tsx";
import "./diff.css";

export type { Commenting, Layout, UndoHunk, Unfolding } from "./Lines.tsx";

const UNDRAWN: Record<"binary" | "symlink" | "submodule" | "large" | "whitespace", string> = {
  binary: "A binary file: it isn't drawn as lines.",
  symlink: "A symbolic link: where it points changed.",
  submodule: "A submodule: the commit it points at changed.",
  large: "Too large to show here.",
  whitespace: "Only whitespace changed.",
};

const STATUS: Record<DiffFile["status"], string | null> = {
  added: "Added",
  deleted: "Deleted",
  renamed: "Renamed",
  type_changed: "Type changed",
  modified: null,
};

/** What a text file with no changed lines changed. */
export function unchangedLines(file: Pick<DiffFile, "status">): string {
  if (file.status === "renamed") return "Moved, its lines unchanged.";
  if (file.status === "added" || file.status === "deleted") return "An empty file.";
  return "Only its file mode changed.";
}

export function FileDiff({
  anchor,
  sectionRef,
  foldedWhen,
  startsFolded = false,
  revealLine,
  reach,
  colors = "red-green",
  file,
  diff,
  again,
  layout,
  wrap,
  unfolding,
  onNear,
  actions,
  notice,
  undoHunk,
  commenting,
  openFile,
  kept = false,
  folded: foldedAs,
  onFold,
  replaced,
  plain = false,
  after,
}: {
  /** Its name among the files beside it, for a list of files to take the view
   * to it: a data attribute, since two windows may draw the same file. */
  anchor?: string;
  /** Its element, for whoever shows it to reveal it. */
  sectionRef?: RefObject<HTMLElement | null>;
  /** Folds it when this turns true and unfolds it when false, as Viewed does. */
  foldedWhen?: boolean;
  /** Folded until the person unfolds it, or this turns false as they go to it:
   * a file further down a phone's list. */
  startsFolded?: boolean;
  revealLine?: number;
  /** A line to draw a long file to at once, such as one a link names. */
  reach?: LineAt | undefined;
  /** Added and removed lines in green and red, or blue and orange. */
  colors?: "red-green" | "blue-orange";
  file: DiffFile;
  /** The file's lines as read; idle until whoever shows it asks. */
  diff: Read<FileLines, Shown>;
  again(): void;
  layout: Layout;
  wrap: boolean;
  /** None where unchanged lines can't be read. */
  unfolding?: Unfolding;
  /** Whether the unfolded file is within a screen or so of the view. */
  onNear?(near: boolean, element: HTMLElement): void;
  /** What its header offers beside its name, such as Undo. */
  actions?: ReactNode;
  /** A word over its lines, such as why an Undo failed. */
  notice?: ReactNode;
  /** Takes one hunk back: none where hunks can't be. */
  undoHunk?: UndoHunk;
  /** Comments on its lines: none where lines take no comment. */
  commenting?: Commenting;
  /** Opens the file at its first changed line: its path in the header is a
   * button where this is given. */
  openFile?: (line: number | undefined) => void;
  /** Drawn wherever it is from the view. */
  kept?: boolean;
  /** Folded as whoever shows it says, which `onFold` asks to change: in
   * place of its own fold and `foldedWhen`. */
  folded?: boolean;
  onFold?(folded: boolean): void;
  /** What it shows in place of its lines, such as why a host left them out. */
  replaced?: ReactNode;
  /** As a phone's: its row its name, which folds it, then its folder, and no
   * row or sign of its lines beside them. */
  plain?: boolean;
  /** After its lines, such as Undo. */
  after?: ReactNode;
}) {
  const own = useRef<HTMLElement>(null);
  const section = sectionRef ?? own;
  const [ownFold, setFolded] = useState(startsFolded || (foldedWhen ?? false));
  const folded = foldedAs ?? ownFold;
  const foldedFor = useRef(foldedWhen);
  useEffect(() => {
    if (foldedWhen === undefined || foldedFor.current === foldedWhen) return;
    foldedFor.current = foldedWhen;
    setFolded(foldedWhen);
  }, [foldedWhen]);
  const waited = useRef(startsFolded);
  useEffect(() => {
    if (waited.current && !startsFolded) setFolded(false);
    waited.current = startsFolded;
  }, [startsFolded]);
  useEffect(() => {
    if (revealLine !== undefined) setFolded(false);
  }, [revealLine]);
  // Away from the view its lines aren't drawn, in the room they took, unless
  // lines are picked or talked on there, whose boxes keep what is typed, or
  // whoever shows it keeps it (a file a link names, until its line is shown).
  // With its lines already loaded it starts away, at an estimated height, so files
  // off the screen don't highlight and draw thousands of lines before the first look.
  // A folded one has it too, for when it unfolds: Expand all unfolds every file
  // at once.
  const room = () =>
    onNear !== undefined &&
    !kept &&
    replaced === undefined &&
    diff.kind === "ready" &&
    diff.value.kind === "text"
      ? estimateHeight(diff.value)
      : null;
  const [away, setAway] = useState(room);
  // Come to from below, its last lines are seen first: none may be missing.
  const [fromBelow, setFromBelow] = useState(false);
  const revealed = useMemo<LineAt | undefined>(
    () => (revealLine === undefined ? undefined : { side: "new", line: revealLine }),
    [revealLine],
  );
  const keepsDrawn = commenting?.picked != null || (commenting?.threads?.size ?? 0) > 0;
  useNear(
    section,
    onNear &&
      ((near, element) => {
        onNear(near, element);
        setFromBelow(near && element.getBoundingClientRect().top < 0);
        // The focus stays where it is, drawn.
        const focused = !folded && element.contains(document.activeElement);
        // Its lines' height, or that of the room kept for them.
        const height = folded ? 0 : element.lastElementChild?.getBoundingClientRect().height;
        setAway((before) => {
          if (near || focused) return null;
          if (height) return height;
          return before ?? (folded ? room() : null);
        });
      }),
    !folded,
  );
  // Unfolded in view, its lines come with it: the observer says so a frame late.
  useLayoutEffect(() => {
    const at = folded ? undefined : section.current?.getBoundingClientRect();
    if (at && at.bottom > 0 && at.top < window.innerHeight) setAway(null);
  }, [folded, section]);
  // Folded it is its header alone, whatever room its lines took.
  const undrawn = !folded && away !== null && !keepsDrawn && !kept;
  return (
    <section
      ref={section}
      data-anchor={anchor}
      tabIndex={anchor === undefined ? undefined : -1}
      className="code-file"
      data-colors={colors}
      aria-label={file.path}
      data-folded={folded || undefined}
      data-away={undrawn || undefined}
    >
      <FileHead
        file={file}
        folded={folded}
        plain={plain}
        toggle={() => (onFold ? onFold(!folded) : setFolded(!folded))}
        actions={actions}
        open={
          openFile && (() => openFile(diff.kind === "ready" ? firstNewLine(diff.value) : undefined))
        }
      />
      {!folded && !undrawn && (
        <div className="code-file-body">
          {notice}
          {replaced ?? (
            <FileBody
              file={file}
              diff={diff}
              again={again}
              layout={layout}
              wrap={wrap}
              unfolding={unfolding}
              undoHunk={undoHunk}
              commenting={commenting}
              plain={plain}
              whole={fromBelow}
              reach={reach ?? revealed}
            />
          )}
          {after}
        </div>
      )}
      {/* Not a height on the section: changing one there turns off the
          browser's scroll anchoring, and Expand all would lose the place. */}
      {undrawn && <div style={{ height: away }} />}
    </section>
  );
}

function estimateHeight(diff: Extract<FileLines, { kind: "text" }>): number {
  let lines = 0;
  for (const hunk of diff.hunks) lines += hunk.lines.length + (hunk.folded > 0 ? 1 : 0);
  // 20px per line, clamped to avoid runaway scrollbar estimates.
  return Math.max(20, Math.min(2_400, lines * 20));
}

type NearListener = (near: boolean) => void;

const nearListeners = new Map<Element, NearListener>();
let nearObserver: IntersectionObserver | undefined;

/** Hears of `target` coming near the view and leaving it, through one
 * observer for every file, made as the first is drawn. */
function observeNear(target: Element, listener: NearListener): () => void {
  nearObserver ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) nearListeners.get(entry.target)?.(entry.isIntersecting);
    },
    { rootMargin: "900px 0px" },
  );
  nearListeners.set(target, listener);
  nearObserver.observe(target);
  return () => {
    nearListeners.delete(target);
    nearObserver?.unobserve(target);
  };
}

/** Calls `near` while the element is within a screen or so of the view. */
function useNear(
  element: RefObject<HTMLElement | null>,
  near: ((near: boolean, element: HTMLElement) => void) | undefined,
  unfolded: boolean,
) {
  const onNear = useEffectEvent((value: boolean) => {
    const target = element.current;
    if (target) near?.(value, target);
  });
  const watching = near !== undefined && unfolded;
  useEffect(() => {
    const target = element.current;
    if (!watching || !target) return;
    const stop = observeNear(target, (value) => onNear(value));
    return () => {
      stop();
      onNear(false);
    };
  }, [element, watching]);
}

/** The first line of the new side a file's diff shows, where it has one. */
export const firstNewLine = (diff: FileLines): number | undefined =>
  diff.kind === "text"
    ? (diff.hunks.flatMap((hunk) => hunk.lines).find((line) => line.new !== null)?.new ?? undefined)
    : undefined;

function FileHead({
  file,
  folded,
  plain,
  toggle,
  actions,
  open,
}: {
  file: DiffFile;
  folded: boolean;
  plain: boolean;
  toggle(): void;
  actions: ReactNode;
  open: (() => void) | undefined;
}) {
  const slash = file.path.lastIndexOf("/");
  // A new file's +n alone says it on a phone.
  const said = plain && file.status === "added" && file.additions > 0 && file.deletions === 0;
  const status = said ? null : STATUS[file.status];
  const fold = folded ? `Unfold ${file.path}` : `Fold ${file.path}`;
  // Where its name opens it in an editor, the fold keeps its own button; in the
  // hand the row folds it.
  const hand = useInHand();
  const byName = plain && (open === undefined || hand);
  return (
    <header className="code-file-head">
      {!byName && (
        <Tooltip label={fold}>
          <Button
            size="sm"
            className="code-fold"
            aria-label={fold}
            aria-expanded={!folded}
            onClick={toggle}
            icon={<Icon name="chevronRight" className="code-icon-small" />}
          />
        </Tooltip>
      )}
      {byName ? (
        <button
          type="button"
          className="code-file-path"
          data-plain
          title={pathTitle(file)}
          aria-label={fold}
          aria-expanded={!folded}
          onClick={toggle}
        >
          {hand && <Icon name="chevronRight" className="code-file-fold" />}
          <span className="code-file-name">{file.path.slice(slash + 1)}</span>
          <span className="code-file-where">
            {file.from !== null && `${file.from} → `}
            {file.path.slice(0, Math.max(0, slash))}
          </span>
        </button>
      ) : open === undefined ? (
        <span className="code-file-path" title={pathTitle(file)}>
          <PathWords file={file} slash={slash} />
        </span>
      ) : (
        <button
          type="button"
          className="code-file-path"
          title={`${pathTitle(file)}: open it in your editor`}
          aria-label={`Open ${file.path} in your editor`}
          onClick={open}
        >
          <PathWords file={file} slash={slash} />
        </button>
      )}
      {status !== null && <span className="code-file-status">{status}</span>}
      <span className="code-diffstat">
        {file.additions > 0 && <span data-kind="add">+{file.additions}</span>}
        {file.deletions > 0 && <span data-kind="del">−{file.deletions}</span>}
      </span>
      {actions}
    </header>
  );
}

const pathTitle = (file: DiffFile) =>
  file.from === null ? file.path : `${file.from} → ${file.path}`;

/** A path's folder and name: where it is shortens first, so the file's name
 * stays readable in a narrow window. */
function PathWords({ file, slash }: { file: DiffFile; slash: number }) {
  return (
    <>
      <span className="code-file-where">
        {file.from !== null && `${file.from} → `}
        {file.path.slice(0, slash + 1)}
      </span>
      <span className="code-file-name">{file.path.slice(slash + 1)}</span>
    </>
  );
}

function FileBody({
  file,
  diff,
  again,
  layout,
  wrap,
  unfolding,
  undoHunk,
  commenting,
  plain,
  whole,
  reach,
}: {
  file: DiffFile;
  diff: Read<FileLines, Shown>;
  again(): void;
  layout: Layout;
  wrap: boolean;
  unfolding: Unfolding | undefined;
  undoHunk: UndoHunk | undefined;
  commenting: Commenting | undefined;
  plain: boolean;
  whole: boolean;
  reach: LineAt | undefined;
}) {
  if (file.kind !== "text") return <p className="code-unshown">{UNDRAWN[file.kind]}</p>;
  if (diff.kind === "idle" || diff.kind === "loading")
    return (
      <p className="code-unshown" aria-busy="true">
        Reading…
      </p>
    );
  if (diff.kind === "failed")
    return (
      <div className="code-unshown">
        <ProblemNotice problem={diff.problem} />
        <Button onClick={again}>Try again</Button>
      </div>
    );
  const read = diff.value;
  if (read.kind !== "text") return <p className="code-unshown">{UNDRAWN[read.kind]}</p>;
  if (read.hunks.length === 0) return <p className="code-unshown">{unchangedLines(file)}</p>;
  return (
    <>
      <ProblemNotice problem={unfolding?.problem} />
      <Lines
        path={file.path}
        hunks={read.hunks}
        layout={layout}
        wrap={wrap}
        unfolding={unfolding}
        undoHunk={undoHunk}
        commenting={commenting}
        plain={plain}
        whole={whole}
        reach={reach}
      />
    </>
  );
}
