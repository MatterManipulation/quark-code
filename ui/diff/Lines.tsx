// A changed file's lines, stacked or side by side: its hunks with the
// unchanged runs folded between them, each line marked where it changed, and
// each hunk's Undo where hunks can be taken back. On a compact page (`plain`)
// a hunk's Undo is at its first line's end, and a line's number comments on it.
import { Button, Tooltip } from "@matter/ui";
import {
  createContext,
  Fragment,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { DiffLine, FileDiff as FileLines, Hunk } from "../../src/domain/diffs/shapes.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import {
  atKey,
  changePlace,
  diffRows,
  drawnAts,
  type HunkRun,
  hunkRuns,
  type LineAt,
  lineAt,
  linesOf,
  type Picked,
  type Row,
  type RowStretch,
  rowKey,
  type Span,
  type SplitRow,
  splitKey,
  splitRows,
  stretchesOf,
} from "./diff-rows.ts";
import { stretchPools, useNear } from "./FileDiff.tsx";
import { highlight, languageOf, type Token } from "./highlight.ts";

export type Layout = "stacked" | "split";

/** A failure as the file shows it: its own words. */
export type Shown = { readonly message: string; readonly guidance?: string | undefined };

/** Unchanged lines unfolded, by the first new line of their fold, and how to
 * read more of them. */
export interface Unfolding {
  readonly unfolded: Readonly<Record<number, readonly string[]>>;
  /** Why the last unfold failed, until the next. */
  readonly problem: Shown | undefined;
  unfold(from: number, to: number): Promise<void>;
}

/** Takes one hunk back, by its id in the diff drawn, named for the person
 * by where its change is ("lines 4–6"). */
export type UndoHunk = (hunk: string, place: string) => void;

/** Comments on a file's lines: the lines picked, picking (with `extend`,
 * from those picked to it), and the box drawn under the picked lines. */
export interface Commenting {
  readonly picked: Picked | null;
  pick(at: LineAt, extend: boolean): void;
  readonly box: ReactNode;
  /** What the + by a line says it does; the agent's comment otherwise. */
  readonly hint?: string;
  /** Which lines take a comment, where not every drawn one does: the + is
   * drawn only by those. */
  readonly can?: (at: LineAt) => boolean;
  /** Conversations on lines, by the place of the line each ends on
   * (`atKey`): drawn under it, or above the lines when it isn't drawn. */
  readonly threads?: ReadonlyMap<string, ReactNode>;
}

/** The lines a link names in a file under it: drawn wherever they are from the
 * view, so they are there to be shown. */
export const LinkedLines = createContext<(Picked & { readonly path: string }) | null>(null);

const NOTHING_UNFOLDED: Unfolding["unfolded"] = {};

const STRETCH = 100;
const LINE_HEIGHT = 20;
/** A file's header, which stays over its lines. */
const HEADER = 36;
/** Whether a file is drawn in stretches, each as it nears the view: far from it
 * the file is a few empty boxes, so it can stay. Not where a browser can't say
 * what nears the view inside a scroller (older Safari): it would show them. */
export const isLong = (diff: FileLines | undefined): boolean =>
  diff?.kind === "text" &&
  diff.hunks.reduce((count, hunk) => count + hunk.lines.length, 0) > 4 * STRETCH &&
  typeof IntersectionObserver === "function" &&
  "scrollMargin" in IntersectionObserver.prototype;

/** Whether something can be typed on its lines, picked or talked on: only then
 * is a file drawn again as it was last, long or not and in the same stretches. */
export const isTypedOn = (commenting: Commenting | undefined): boolean =>
  commenting?.picked != null || (commenting?.threads?.size ?? 0) > 0;

export const Lines = memo(function Lines({
  path,
  hunks,
  layout,
  wrap,
  unfolding,
  undoHunk,
  commenting,
  plain,
}: {
  path: string;
  hunks: readonly Hunk[];
  layout: Layout;
  wrap: boolean;
  unfolding: Unfolding | undefined;
  undoHunk: UndoHunk | undefined;
  commenting: Commenting | undefined;
  plain: boolean;
}) {
  const unfolded = unfolding?.unfolded ?? NOTHING_UNFOLDED;
  const rows = useMemo(() => diffRows(hunks, unfolded), [hunks, unfolded]);
  const split = useMemo(() => (layout === "split" ? splitRows(rows) : null), [layout, rows]);
  const typedOn = isTypedOn(commenting);
  const drawnLast = useRef<{ layout: Layout; stretches: RowStretch<Row | SplitRow>[] | null }>(
    null,
  );
  const stretches = useMemo(() => {
    const last = typedOn && drawnLast.current?.layout === layout ? drawnLast.current : null;
    if (last ? last.stretches === null : !isLong({ kind: "text", hunks })) return null;
    return stretchesOf<Row | SplitRow>(split ?? rows, STRETCH, last?.stretches ?? null);
  }, [typedOn, hunks, layout, split, rows]);
  useEffect(() => {
    drawnLast.current = { layout, stretches };
  }, [layout, stretches]);
  const own = useRef<HTMLDivElement>(null);
  // The line at the top of the view while the last layout is still drawn: lines
  // not drawn are a guess at their height, so it is put back where it was seen.
  const seen = useMemo(() => lineInView(own.current), [layout, wrap]);
  useLayoutEffect(() => {
    const row = seen && own.current?.querySelector(`[data-${seen.side}-line="${seen.line}"]`);
    if (row) seen.view.scrollTop += row.getBoundingClientRect().top - seen.top;
  }, [seen]);
  const linked = useContext(LinkedLines);
  const drawnHere = useMemo(() => drawnAts(rows), [rows]);
  const language = languageOf(path);
  const picked = commenting?.picked;
  const threads = commenting?.threads;
  const pick = commenting?.pick;
  const hint = commenting?.hint;
  const can = commenting?.can;
  const box = commenting?.box ?? null;
  const fold = (row: Extract<Row, { kind: "fold" }>) => (
    <Fold key={rowKey(row)} unfold={unfolding && (() => unfolding.unfold(row.from, row.to))} />
  );
  const drawn = (row: Row | SplitRow, undo: ReactNode = null) => {
    if (row.kind === "fold") return fold(row);
    if (row.kind === "pair") {
      const old = row.old?.line.kind === "del" ? lineAt(row.old.line) : null;
      const next = row.new ? lineAt(row.new.line, "new") : null;
      const oldKey = old === null ? null : atKey(old);
      const newKey = next === null ? null : atKey(next);
      return (
        <PairRow
          key={splitKey(row)}
          row={row}
          language={language}
          plain={plain}
          undo={undo}
          oldPicked={isPicked(picked, old)}
          newPicked={isPicked(picked, next)}
          canOld={commenting !== undefined && old !== null && (can?.(old) ?? true)}
          canNew={commenting !== undefined && next !== null && (can?.(next) ?? true)}
          pick={pick}
          hint={hint}
          oldThread={oldKey === null ? undefined : threads?.get(oldKey)}
          newThread={newKey === null ? undefined : threads?.get(newKey)}
          box={ends(picked, old) || ends(picked, next) ? box : null}
        />
      );
    }
    const at = lineAt(row.line);
    const key = at === null ? null : atKey(at);
    return (
      <StackedRow
        key={rowKey(row)}
        row={row}
        language={language}
        plain={plain}
        undo={undo}
        picked={isPicked(picked, at)}
        canComment={commenting !== undefined && at !== null && (can?.(at) ?? true)}
        pick={pick}
        hint={hint}
        threadNode={key === null ? undefined : threads?.get(key)}
        box={ends(picked, at) ? box : null}
      />
    );
  };
  const undoButton = (run: HunkRun<Row | SplitRow> | undefined) => {
    const hunk = run?.hunk === undefined ? undefined : hunks[run.hunk];
    // At the hunk's first line, not where a stretch goes on with it.
    const first = run?.rows[0] && linesOf(run.rows[0])[0];
    if (hunk === undefined || first !== hunk.lines[0] || !undoHunk) return null;
    const place = changePlace(hunk.lines);
    return (
      <Tooltip label="Undo these lines">
        <Button
          variant="ghost"
          size="xs"
          icon={<ChromeIcon name="undo" />}
          className="code-hunk-undo"
          aria-label={`Undo the change at ${place} of ${path}`}
          onClick={() => undoHunk(hunk.id, place)}
        />
      </Tooltip>
    );
  };
  const drawnRows = (some: readonly (Row | SplitRow)[]) =>
    hunkRuns(some).flatMap((run, index, runs) => {
      if (run.hunk === undefined || undoHunk === undefined)
        return run.rows.map((row) =>
          row.kind === "fold" && !plain ? (
            <div key={rowKey(row)} className="code-hunk-tools">
              {fold(row)}
              {undoButton(runs[index + 1])}
            </div>
          ) : (
            drawn(row)
          ),
        );
      if (plain)
        return (
          <div key={`hunk:${run.hunk}`} className="code-hunk">
            {run.rows.map((row, at) => drawn(row, at === 0 ? undoButton(run) : null))}
          </div>
        );
      const hasFold = runs[index - 1]?.rows.some((row) => row.kind === "fold");
      const undo = undoButton(run);
      return (
        <div key={`hunk:${run.hunk}`} className="code-hunk">
          {!hasFold && undo && <div className="code-hunk-tools">{undo}</div>}
          {run.rows.map((row) => drawn(row))}
        </div>
      );
    });
  // Lines picked or talked on keep what is typed there. A link's are there to be
  // shown, as is the stretch above them, which would move them once drawn; so is
  // the line put back in view, with the stretch below it too, in view as well.
  const isLinked = (row: Row | SplitRow) =>
    linked?.path === path &&
    linesOf(row).some((line) => isPicked(linked, lineAt(line, linked.side)));
  const isSeen = (row: Row | SplitRow) =>
    seen !== null && linesOf(row).some((line) => line[seen.side] === seen.line);
  const isKept = (row: Row | SplitRow) =>
    isLinked(row) ||
    isSeen(row) ||
    linesOf(row).some((line) => {
      const at = lineAt(line);
      return isPicked(picked, at) || (at !== null && threads?.has(atKey(at)) === true);
    });
  const elsewhere = useMemo(() => {
    if (!threads || threads.size === 0) return [];
    const list: [string, ReactNode][] = [];
    for (const entry of threads) {
      if (!drawnHere.has(entry[0])) list.push(entry);
    }
    return list;
  }, [threads, drawnHere]);
  return (
    <>
      {elsewhere.length > 0 && (
        <div className="code-line-threads" data-elsewhere="">
          {elsewhere.map(([key, node]) => (
            <Fragment key={key}>{node}</Fragment>
          ))}
        </div>
      )}
      <div
        ref={own}
        className="code-lines"
        data-layout={layout}
        data-wrap={wrap || undefined}
        data-plain={plain || undefined}
      >
        {stretches === null ? (
          drawnRows(split ?? rows)
        ) : (
          <>
            {!wrap && <Widest rows={rows} layout={layout} />}
            {stretches.map(({ at, rows }, index) => (
              <Stretch
                key={`${layout}:${at}`}
                rows={rows.length}
                kept={
                  rows.some(isKept) ||
                  stretches[index + 1]?.rows.some((row) => isLinked(row) || isSeen(row)) === true ||
                  stretches[index - 1]?.rows.some(isSeen) === true
                }
                draw={() => drawnRows(rows)}
              />
            ))}
          </>
        )}
      </div>
    </>
  );
});

/** The first line of these at the top of the view they scroll in, if they are there. */
function lineInView(lines: HTMLElement | null) {
  const view = lines?.closest<HTMLElement>(".code-pr-code-scroll, .code-review-body");
  if (!lines || !view) return null;
  const edge = view.getBoundingClientRect().top + HEADER;
  const { top, bottom } = lines.getBoundingClientRect();
  if (top > edge || bottom <= edge) return null;
  for (const row of lines.querySelectorAll<HTMLElement>("[data-new-line], [data-old-line]")) {
    const at = row.getBoundingClientRect();
    if (at.bottom <= edge) continue;
    const side = row.dataset.newLine === undefined ? "old" : "new";
    return { view, side, line: Number(row.dataset[`${side}Line`]), top: at.top } as const;
  }
  return null;
}

/** Whether the focus, the caret or selected text is in it. */
const isHeld = (element: HTMLElement) =>
  element.contains(document.activeElement) ||
  document.getSelection()?.containsNode(element, true) === true;

/** A stretch of a long file: its rows while near the view or held, else the
 * room they took, or about what they will. */
function Stretch({ rows, kept, draw }: { rows: number; kept: boolean; draw: () => ReactNode }) {
  const own = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState<number | null>(rows * LINE_HEIGHT);
  useNear(
    own,
    (near, element) => {
      const isDrawn = near || isHeld(element);
      const { height } = element.getBoundingClientRect();
      // Hidden with its tab it has no height, and stays as it was.
      setAway((before) => (isDrawn ? null : height || before));
    },
    true,
    stretchPools,
  );
  // In the window from the start, it is never seen empty.
  useLayoutEffect(() => {
    const at = own.current?.getBoundingClientRect();
    if (at && at.bottom > 0 && at.top < window.innerHeight) setAway(null);
  }, []);
  // Selected text is copied whole: what of it isn't drawn is, first.
  useEffect(() => {
    const drawHeld = () => own.current && isHeld(own.current) && setAway(null);
    document.addEventListener("copy", drawHeld);
    return () => document.removeEventListener("copy", drawHeld);
  }, []);
  // The room is a box inside it: a browser holds the page still as lines above
  // the view are drawn only while no box around the view changes its own size.
  return <div ref={own}>{away === null || kept ? draw() : <div style={{ height: away }} />}</div>;
}

/** The widest line, with no height: a file that scrolls sideways is as wide
 * whichever stretches are drawn. */
function Widest({ rows, layout }: { rows: readonly Row[]; layout: Layout }) {
  const texts = rows.map((row) => (row.kind === "line" ? row.line.text : ""));
  const widest = texts.reduce((most, text) => (text.length > most.length ? text : most), "");
  return (
    <div className={`code-widest ${layout === "split" ? "code-pair" : ""}`} aria-hidden="true">
      <div className="code-line">
        <span />
        {layout === "stacked" && <span />}
        <code className="code-text">{widest}</code>
      </div>
    </div>
  );
}

type Language = ReturnType<typeof languageOf>;
type LineRow = Extract<Row, { kind: "line" }>;

const isPicked = (range: Picked | null | undefined, at: LineAt | null) =>
  range != null &&
  at !== null &&
  at.side === range.side &&
  at.line >= range.from &&
  at.line <= range.to;
const ends = (range: Picked | null | undefined, at: LineAt | null) =>
  range != null && at !== null && at.side === range.side && at.line === range.to;

/** A line stacked: both numbers, its text, and the comment box under it
 * when the picked lines end here. */
const StackedRow = memo(function StackedRow({
  row,
  language,
  plain,
  undo,
  picked,
  canComment,
  pick,
  hint,
  threadNode,
  box,
}: {
  row: LineRow;
  language: Language;
  plain: boolean;
  undo: ReactNode;
  picked: boolean;
  canComment: boolean;
  pick: Commenting["pick"] | undefined;
  hint: string | undefined;
  threadNode: ReactNode | undefined;
  box: ReactNode;
}) {
  const at = lineAt(row.line);
  return (
    <>
      <div
        className="code-line"
        data-new-line={row.line.new ?? undefined}
        data-old-line={row.line.old ?? undefined}
        data-kind={row.line.kind}
        data-picked={picked || undefined}
        data-undo={undo === null ? undefined : ""}
      >
        <Numbers
          numbers={[row.line.old, row.line.new]}
          at={at}
          canComment={canComment}
          pick={pick}
          hint={hint}
          plain={plain}
        />
        <LineText line={row.line} span={row.span} language={language} />
        {undo}
      </div>
      {threadNode !== undefined && <div className="code-line-threads">{threadNode}</div>}
      {box !== null && <div className="code-comment-box">{box}</div>}
    </>
  );
});

/** A split row's two halves, and the comment box under them when the
 * picked lines end on either. */
const PairRow = memo(function PairRow({
  row,
  language,
  plain,
  undo,
  oldPicked,
  newPicked,
  canOld,
  canNew,
  pick,
  hint,
  oldThread,
  newThread,
  box,
}: {
  row: Extract<SplitRow, { kind: "pair" }>;
  language: Language;
  plain: boolean;
  undo: ReactNode;
  oldPicked: boolean;
  newPicked: boolean;
  canOld: boolean;
  canNew: boolean;
  pick: Commenting["pick"] | undefined;
  hint: string | undefined;
  oldThread: ReactNode | undefined;
  newThread: ReactNode | undefined;
  box: ReactNode;
}) {
  // An unchanged line is one line, commented on where it is now: on the new side.
  const old = row.old?.line.kind === "del" ? lineAt(row.old.line) : null;
  const next = row.new && lineAt(row.new.line, "new");
  const hasThreads = oldThread !== undefined || newThread !== undefined;
  return (
    <>
      <div className="code-pair" data-undo={undo === null ? undefined : ""}>
        <Half
          row={row.old}
          side="old"
          at={old}
          language={language}
          picked={oldPicked}
          canComment={canOld}
          pick={pick}
          hint={hint}
          plain={plain}
        />
        <Half
          row={row.new}
          side="new"
          at={next}
          language={language}
          picked={newPicked}
          canComment={canNew}
          pick={pick}
          hint={hint}
          plain={plain}
        />
        {undo}
      </div>
      {hasThreads && (
        <div className="code-line-threads">
          {oldThread !== undefined && old !== null && (
            <Fragment key={atKey(old)}>{oldThread}</Fragment>
          )}
          {newThread !== undefined && next !== null && (
            <Fragment key={atKey(next)}>{newThread}</Fragment>
          )}
        </div>
      )}
      {box !== null && <div className="code-comment-box">{box}</div>}
    </>
  );
});

/** One side of a split row: the line it has there, or an empty half. */
function Half({
  row,
  side,
  at,
  language,
  picked,
  canComment,
  pick,
  hint,
  plain,
}: {
  row: { line: DiffLine; span: Span | null } | null;
  side: "old" | "new";
  at: LineAt | null;
  language: Language;
  picked: boolean;
  canComment: boolean;
  pick: Commenting["pick"] | undefined;
  hint: string | undefined;
  plain: boolean;
}) {
  if (row === null) return <div className="code-line" data-kind="none" />;
  return (
    <div
      className="code-line"
      data-new-line={side === "new" ? (row.line.new ?? undefined) : undefined}
      data-old-line={side === "old" ? (row.line.old ?? undefined) : undefined}
      data-kind={row.line.kind}
      data-picked={picked || undefined}
    >
      <Numbers
        numbers={[row.line[side]]}
        at={at}
        canComment={canComment}
        pick={pick}
        hint={hint}
        plain={plain}
      />
      <LineText line={row.line} span={row.span} language={language} />
    </div>
  );
}

/** A line's numbers: where it takes a comment, its + is on the first, or on
 * a compact page they are the press themselves. */
function Numbers({
  numbers,
  at,
  canComment,
  pick,
  hint,
  plain,
}: {
  numbers: readonly (number | null)[];
  at: LineAt | null;
  canComment: boolean;
  pick: Commenting["pick"] | undefined;
  hint: string | undefined;
  plain: boolean;
}) {
  const takes = canComment && at !== null && pick !== undefined ? { at, pick, hint } : null;
  const [first, ...rest] = numbers;
  const drawn = (
    <>
      <span className="code-number">
        {takes && !plain && (
          <CommentButton {...takes} className="code-comment">
            +
          </CommentButton>
        )}
        {first}
      </span>
      {rest.map((number) => (
        <span key="new" className="code-number">
          {number}
        </span>
      ))}
    </>
  );
  return takes && plain ? (
    <CommentButton {...takes} className="code-number-press">
      {drawn}
    </CommentButton>
  ) : (
    drawn
  );
}

/** Picks a line to comment on; with Shift, the lines from those picked to it. */
function CommentButton({
  at,
  pick,
  hint = "Comment to the agent (Shift for several lines)",
  className,
  children,
}: {
  at: LineAt;
  pick: Commenting["pick"];
  hint?: string | undefined;
  className: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={className}
      aria-label={`Comment on ${at.side === "old" ? "removed " : ""}line ${at.line}`}
      title={hint}
      onClick={(event) => pick(at, event.shiftKey)}
    >
      {children}
    </button>
  );
}

const LineText = memo(function LineText({
  line,
  span,
  language,
}: {
  line: DiffLine;
  span: Span | null;
  language: ReturnType<typeof languageOf>;
}) {
  const tokens = useMemo(() => highlight(line.text, language), [line.text, language]);
  return (
    <code className="code-text">
      <Marked tokens={tokens} span={span} />
    </code>
  );
});

const renderPiece = (kind: Token["kind"], text: string) =>
  kind === "plain" ? text : <span className={`code-syntax-${kind}`}>{text}</span>;

/** A line's tokens with the span that changed marked. */
function Marked({ tokens, span }: { tokens: readonly Token[]; span: Span | null }) {
  const parts: ReactNode[] = [];
  const hasMark = span !== null && span[0] < span[1];
  const markStart = hasMark ? span[0] : 0;
  const markEnd = hasMark ? span[1] : 0;
  let at = 0;
  for (const token of tokens) {
    const end = at + token.text.length;
    if (!hasMark || markEnd <= at || markStart >= end) {
      parts.push(<Fragment key={at}>{renderPiece(token.kind, token.text)}</Fragment>);
    } else if (markStart <= at && markEnd >= end) {
      parts.push(
        <Fragment key={at}>
          <mark>{renderPiece(token.kind, token.text)}</mark>
        </Fragment>,
      );
    } else {
      if (markStart > at) {
        parts.push(
          <Fragment key={at}>
            {renderPiece(token.kind, token.text.slice(0, markStart - at))}
          </Fragment>,
        );
      }
      const from = Math.max(markStart, at);
      const to = Math.min(markEnd, end);
      parts.push(
        <Fragment key={from}>
          <mark>{renderPiece(token.kind, token.text.slice(from - at, to - at))}</mark>
        </Fragment>,
      );
      if (markEnd < end) {
        parts.push(
          <Fragment key={markEnd}>
            {renderPiece(token.kind, token.text.slice(markEnd - at))}
          </Fragment>,
        );
      }
    }
    at = end;
  }
  return <>{parts}</>;
}

function Fold({ unfold }: { unfold: (() => Promise<void>) | undefined }) {
  const [pending, setPending] = useState(false);
  if (unfold === undefined) return <div className="code-unfold" aria-hidden="true" />;
  return (
    <button
      type="button"
      className="code-unfold"
      disabled={pending}
      onClick={() => {
        setPending(true);
        unfold().finally(() => setPending(false));
      }}
    >
      {pending ? "Unfolding…" : "Show unchanged lines"}
    </button>
  );
}
