// A changed file's lines, stacked or side by side: its hunks with the
// unchanged runs folded between them, each line marked where it changed, and
// each hunk's Undo where hunks can be taken back. On a compact page (`plain`)
// a hunk's Undo is at its first line's end, and a line's number comments on it.
import { Button, Tooltip } from "@matter/ui";
import { Fragment, type ReactNode, useMemo, useState } from "react";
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
  type Picked,
  type Row,
  rowKey,
  type Span,
  type SplitRow,
  splitKey,
  splitRows,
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

export function Lines({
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
  const language = languageOf(path);
  const fold = (row: Extract<Row, { kind: "fold" }>) => (
    <Fold key={rowKey(row)} unfold={unfolding && (() => unfolding.unfold(row.from, row.to))} />
  );
  const drawn = (row: Row | SplitRow, undo: ReactNode = null) => {
    const shared = { language, commenting, plain, undo };
    return row.kind === "fold" ? (
      fold(row)
    ) : row.kind === "pair" ? (
      <PairRow key={splitKey(row)} row={row} {...shared} />
    ) : (
      <StackedRow key={rowKey(row)} row={row} {...shared} />
    );
  };
  const runs = hunkRuns<Row | SplitRow>(split ?? rows);
  const undoButton = (run: (typeof runs)[number] | undefined) => {
    if (run?.hunk === undefined || !undoHunk) return null;
    const id = hunks[run.hunk]?.id;
    const place = changePlace(run.lines);
    return id === undefined ? null : (
      <Tooltip label="Undo these lines">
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
  };
  const drawnHere = drawnAts(rows);
  const elsewhere = [...(commenting?.threads ?? [])].filter(([key]) => !drawnHere.has(key));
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
          return (
            <div key={`hunk:${run.hunk}`} className="code-hunk">
              {!hasFold && <div className="code-hunk-tools">{undoButton(run)}</div>}
              {run.rows.map((row) => drawn(row))}
            </div>
          );
        })}
      </div>
    </>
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
function StackedRow({
  row,
  language,
  commenting,
  plain,
  undo,
}: {
  row: LineRow;
  language: Language;
  commenting: Commenting | undefined;
  plain: boolean;
  undo: ReactNode;
}) {
  const at = lineAt(row.line);
  return (
    <>
      <div
        className="code-line"
        data-new-line={row.line.new ?? undefined}
        data-old-line={row.line.old ?? undefined}
        data-kind={row.line.kind}
        data-picked={isPicked(commenting?.picked, at) || undefined}
        data-undo={undo === null ? undefined : ""}
      >
        <Numbers
          numbers={[row.line.old, row.line.new]}
          at={at}
          commenting={commenting}
          plain={plain}
        />
        <LineText line={row.line} span={row.span} language={language} />
        {undo}
      </div>
      <ThreadsUnder commenting={commenting} ats={[at]} />
      {ends(commenting?.picked, at) && <div className="code-comment-box">{commenting?.box}</div>}
    </>
  );
}

/** A split row's two halves, and the comment box under them when the
 * picked lines end on either. */
function PairRow({
  row,
  language,
  commenting,
  plain,
  undo,
}: {
  row: Extract<SplitRow, { kind: "pair" }>;
  language: Language;
  commenting: Commenting | undefined;
  plain: boolean;
  undo: ReactNode;
}) {
  // An unchanged line is one line, commented on where it is now: on the new side.
  const old = row.old?.line.kind === "del" ? lineAt(row.old.line) : null;
  const next = row.new && lineAt(row.new.line, "new");
  const shared = { language, commenting, plain };
  return (
    <>
      <div className="code-pair" data-undo={undo === null ? undefined : ""}>
        <Half row={row.old} side="old" at={old} {...shared} />
        <Half row={row.new} side="new" at={next} {...shared} />
        {undo}
      </div>
      <ThreadsUnder commenting={commenting} ats={[old, next]} />
      {(ends(commenting?.picked, old) || ends(commenting?.picked, next)) && (
        <div className="code-comment-box">{commenting?.box}</div>
      )}
    </>
  );
}

/** The conversations that end on these places, under their row. */
function ThreadsUnder({
  commenting,
  ats,
}: {
  commenting: Commenting | undefined;
  ats: readonly (LineAt | null)[];
}) {
  const here = ats.flatMap((at) => {
    const node = at === null ? undefined : commenting?.threads?.get(atKey(at));
    return node === undefined || at === null ? [] : [[atKey(at), node] as const];
  });
  if (here.length === 0) return null;
  return (
    <div className="code-line-threads">
      {here.map(([key, node]) => (
        <Fragment key={key}>{node}</Fragment>
      ))}
    </div>
  );
}

/** One side of a split row: the line it has there, or an empty half. */
function Half({
  row,
  side,
  at,
  language,
  commenting,
  plain,
}: {
  row: { line: DiffLine; span: Span | null } | null;
  side: "old" | "new";
  at: LineAt | null;
  language: Language;
  commenting: Commenting | undefined;
  plain: boolean;
}) {
  if (row === null) return <div className="code-line" data-kind="none" />;
  return (
    <div
      className="code-line"
      data-new-line={side === "new" ? (row.line.new ?? undefined) : undefined}
      data-old-line={side === "old" ? (row.line.old ?? undefined) : undefined}
      data-kind={row.line.kind}
      data-picked={isPicked(commenting?.picked, at) || undefined}
    >
      <Numbers numbers={[row.line[side]]} at={at} commenting={commenting} plain={plain} />
      <LineText line={row.line} span={row.span} language={language} />
    </div>
  );
}

/** A line's numbers: where it takes a comment, its + is on the first, or on
 * a compact page they are the press themselves. */
function Numbers({
  numbers,
  at,
  commenting,
  plain,
}: {
  numbers: readonly (number | null)[];
  at: LineAt | null;
  commenting: Commenting | undefined;
  plain: boolean;
}) {
  const takes =
    commenting !== undefined && at !== null && (commenting.can?.(at) ?? true)
      ? { at, pick: commenting.pick, hint: commenting.hint }
      : null;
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

function LineText({
  line,
  span,
  language,
}: {
  line: DiffLine;
  span: Span | null;
  language: ReturnType<typeof languageOf>;
}) {
  return (
    <code className="code-text">
      <Marked tokens={highlight(line.text, language)} span={span} />
    </code>
  );
}

/** A line's tokens with the span that changed marked. */
function Marked({ tokens, span }: { tokens: readonly Token[]; span: Span | null }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const token of tokens) {
    const end = at + token.text.length;
    // Cut where the mark begins or ends, within the token.
    const cuts = [...new Set([at, end, ...(span ?? [])].map((cut) => clamp(cut, at, end)))].sort(
      (a, b) => a - b,
    );
    for (let index = 0; index < cuts.length - 1; index += 1) {
      const from = cuts[index] as number;
      const to = cuts[index + 1] as number;
      if (from === to) continue;
      const text = token.text.slice(from - at, to - at);
      const piece =
        token.kind === "plain" ? text : <span className={`code-syntax-${token.kind}`}>{text}</span>;
      const marked = span !== null && span[0] < span[1] && from >= span[0] && to <= span[1];
      parts.push(<Fragment key={from}>{marked ? <mark>{piece}</mark> : piece}</Fragment>);
    }
    at = end;
  }
  return <>{parts}</>;
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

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
