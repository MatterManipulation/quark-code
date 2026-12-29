// A changed file's lines, stacked or side by side: its hunks with the
// unchanged runs folded between them, each line marked where it changed, and
// each hunk's Undo where hunks can be taken back. On a compact page (`plain`)
// a hunk's Undo is at its first line's end, and a line's number comments on it.
import { Button, Tooltip } from "@matter/ui";
import {
  Fragment,
  memo,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import type { DiffLine, Hunk } from "../../src/domain/diffs/shapes.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import {
  atKey,
  changePlace,
  diffRows,
  drawnAts,
  hunkRuns,
  type LineAt,
  lineAt,
  lineOn,
  type Picked,
  type Row,
  rowKey,
  type Span,
  type SplitRow,
  type Stretch,
  splitKey,
  splitRows,
  stretchesOf,
} from "./diff-rows.ts";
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

const NOTHING_UNFOLDED: Unfolding["unfolded"] = {};

/** Rows drawn at once: a file of more is drawn from its top in steps of as
 * many, so the window never stands still while it opens. */
const STEP = 500;
/** Rows in a stretch of such a file at most: small, so a step is nearly full. */
const STRETCH = 100;
const LINE_HEIGHT = 20;

/** The place drawn to, a step after `last`; no end once that is the last. */
function placeAfter(last: number, stretches: readonly Stretch<unknown>[]): number {
  let fits = last;
  let count = 0;
  for (const [index, { place, rows }] of stretches.entries()) {
    if (place <= last) continue;
    count += rows.length;
    if (count > STEP && fits > last) return fits;
    if (stretches[index + 1]?.place !== place) fits = place;
  }
  return Number.POSITIVE_INFINITY;
}

export const Lines = memo(function Lines({
  path,
  hunks,
  layout,
  wrap,
  unfolding,
  undoHunk,
  commenting,
  plain,
  whole,
  reach,
}: {
  path: string;
  hunks: readonly Hunk[];
  layout: Layout;
  wrap: boolean;
  unfolding: Unfolding | undefined;
  undoHunk: UndoHunk | undefined;
  commenting: Commenting | undefined;
  plain: boolean;
  /** Its lines all at once, not in steps. */
  whole: boolean;
  /** A line to draw to at once, such as one a link names. */
  reach: LineAt | undefined;
}) {
  const unfolded = unfolding?.unfolded ?? NOTHING_UNFOLDED;
  const rows = useMemo(() => diffRows(hunks, unfolded), [hunks, unfolded]);
  const split = useMemo(() => (layout === "split" ? splitRows(rows) : null), [layout, rows]);
  const runs = useMemo(() => hunkRuns<Row | SplitRow>(split ?? rows), [split, rows]);
  // Set as the file opens: cut later, as it grew, it would lose what is typed in it.
  const [size] = useState(() =>
    (split ?? rows).length > STEP ? STRETCH : Number.POSITIVE_INFINITY,
  );
  const runStretches = useMemo(() => stretchesOf(runs, size), [runs, size]);
  const stretches = useMemo(() => runStretches.flat(), [runStretches]);
  // The place drawn to so far, which only grows: nothing drawn is taken away.
  const [last, setLast] = useState(() =>
    whole ? Number.POSITIVE_INFINITY : placeAfter(-1, stretches),
  );
  // Past the file's last line, to its end.
  const reached = useMemo(
    () =>
      reach &&
      (
        stretches.find(({ rows }) =>
          rows.some((row) => (lineOn(row, reach.side) ?? 0) >= reach.line),
        ) ?? stretches.at(-1)
      )?.place,
    [stretches, reach],
  );
  if (reached !== undefined && reached > last) setLast(reached);
  const rest = useRef<HTMLDivElement>(null);
  const step = useEffectEvent(() => setLast(placeAfter(last, stretches)));
  // By the place alone: the file read again puts no step off.
  useEffect(() => {
    if (last === Number.POSITIVE_INFINITY) return;
    const next = setTimeout(() => step());
    // A selection that goes on into lines to come is copied whole.
    const copied = () => {
      const selection = document.getSelection();
      if (!rest.current || !selection || selection.rangeCount === 0) return;
      if (selection.getRangeAt(0).intersectsNode(rest.current)) setLast(Number.POSITIVE_INFINITY);
    };
    document.addEventListener("copy", copied);
    return () => {
      clearTimeout(next);
      document.removeEventListener("copy", copied);
    };
  }, [last]);
  const toCome =
    last === Number.POSITIVE_INFINITY
      ? 0
      : stretches.reduce((sum, { place, rows }) => (place > last ? sum + rows.length : sum), 0);
  const drawnHere = useMemo(() => drawnAts(rows), [rows]);
  const language = languageOf(path);
  const threads = commenting?.threads;
  const undos = useMemo(
    () =>
      runs.map((run) => {
        if (run.hunk === undefined || !undoHunk) return null;
        const id = hunks[run.hunk]?.id;
        const place = changePlace(run.lines);
        return id === undefined ? null : (
          <Tooltip key={id} label="Undo these lines">
            <Button
              variant="ghost"
              size="xs"
              icon={<ChromeIcon name="undo" />}
              className="code-hunk-undo"
              aria-label={`Undo the change at ${place} of ${path}`}
              onClick={() => undoHunk(id, place)}
            />
          </Tooltip>
        );
      }),
    [runs, hunks, path, undoHunk],
  );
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
        className="code-lines"
        data-layout={layout}
        data-wrap={wrap || undefined}
        data-plain={plain || undefined}
      >
        {runs.map((run, index) => {
          const parts = runStretches[index]?.filter(({ place }) => place <= last) ?? [];
          if (parts.length === 0) return null;
          const inHunk = run.hunk !== undefined;
          const undo = inHunk === plain ? undos[inHunk ? index : index + 1] : null;
          const lines = parts.map(({ place, rows }, at) => (
            <Rows
              key={place}
              rows={rows}
              undo={inHunk && at > 0 ? null : undo}
              language={language}
              plain={plain}
              unfolding={unfolding}
              commenting={commenting}
            />
          ));
          if (!inHunk || undoHunk === undefined) return lines;
          const hasFold = runs[index - 1]?.rows.some((row) => row.kind === "fold");
          return (
            <div key={`hunk:${run.hunk}`} className="code-hunk">
              {!plain && !hasFold && <div className="code-hunk-tools">{undos[index]}</div>}
              {lines}
            </div>
          );
        })}
        {toCome > 0 && (
          <div ref={rest} className="code-lines-rest" style={{ height: toCome * LINE_HEIGHT }} />
        )}
      </div>
    </>
  );
});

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

/** Rows drawn together, once: a step of a long file draws its own alone. */
const Rows = memo(function Rows({
  rows,
  undo: undoOfRun,
  language,
  plain,
  unfolding,
  commenting,
}: {
  rows: readonly (Row | SplitRow)[];
  /** The hunk's Undo: beside the fold before it, or at its first line's end on a compact page. */
  undo: ReactNode;
  language: Language;
  plain: boolean;
  unfolding: Unfolding | undefined;
  commenting: Commenting | undefined;
}) {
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
  return rows.map((row, at) =>
    row.kind === "fold" && !plain ? (
      <div key={rowKey(row)} className="code-hunk-tools">
        {fold(row)}
        {undoOfRun}
      </div>
    ) : (
      drawn(row, plain && at === 0 ? undoOfRun : null)
    ),
  );
});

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
