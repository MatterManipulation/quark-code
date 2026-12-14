// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/guide/{GuideTour,GuideRail,GuideStop, GuideExcerpt,GuideNotes,GuideProse,GuideFileDiff,guideRunStore, useGuideDiffFiles}.tsx.
//
// T3's tour: the rail with "k of n read" and Look closely, one stop at a time
// (Stop i of n, its attention, its excerpts with lettered notes, the other
// files it owns, its questions, Next and Finish review), drawn with Code's own
// diff part over the pull request's diff as the Code tab reads it. J and K
// don't come: no new shortcut was approved. A stop's question goes to the
// thread's agent with the stop as context; T3 puts it into the thread's
// draft, which Matter offers no way to (`docs/not-done.md`). Comments on an
// excerpt's lines are made in the Code tab: the tour has no comment box of
// its own.
import { useCall, useSetting } from "@matter/sdk/window";
import { Button, Pill, TextAreaField } from "@matter/ui";
import { type ReactNode, useRef, useState, useSyncExternalStore } from "react";
import type { PrDiffFile } from "../../../src/domain/prs/diff.ts";
import { prKey } from "../../../src/domain/prs/model.ts";
import { guidesService } from "../../../src/guides/service.ts";
import type { Guide, GuideExcerpt, GuideStop } from "../../../src/guides/shapes.ts";
import { settings } from "../../../src/service.ts";
import type { ThreadId } from "../../../src/stored/ids.ts";
import { atKey } from "../../diff/diff-rows.ts";
import { FileDiff } from "../../diff/FileDiff.tsx";
import {
  answerOf,
  followRevision,
  prReads,
  readKey,
  useKeptValue,
  usePrReadCache,
} from "../../kept-reads.ts";
import { Glyph } from "../glyphs.tsx";
import { Markdown } from "../Markdown.tsx";
import { useOpen } from "../parts.tsx";
import { usePrDiff } from "../reading.ts";
import { usePrScope } from "../scope.ts";
import {
  excerptHunks,
  letterStopNotes,
  stepTourPosition,
  stopFilePaths,
  stopSubline,
} from "./tour.ts";

const ATTENTION_LABELS = {
  tradeoff: "A tradeoff to weigh",
  contract: "A contract to check",
  product: "A product call",
  risk: "A risk to judge",
  accessibility: "An accessibility call",
} as const satisfies Record<NonNullable<GuideStop["attention"]>["kind"], string>;

/** Where the person is in each guide, and the stops they read: the window's
 * memory, as T3's store, by pull request and the head the guide was written at. */
interface Progress {
  readonly position: number;
  readonly seen: ReadonlySet<number>;
}
const MAX_PROGRESS = 100;
const NO_PROGRESS: Progress = { position: 0, seen: new Set() };
let progress: Readonly<Record<string, Progress>> = {};
const listeners = new Set<() => void>();
const setProgress = (key: string, change: (current: Progress) => Progress) => {
  const { [key]: current, ...rest } = progress;
  const next: Record<string, Progress> = { ...rest, [key]: change(current ?? NO_PROGRESS) };
  const keys = Object.keys(next);
  if (keys.length > MAX_PROGRESS) {
    for (let i = 0; i < keys.length - MAX_PROGRESS; i += 1) {
      delete next[keys[i] as string];
    }
  }
  progress = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const useProgress = (key: string): Progress =>
  useSyncExternalStore(subscribe, () => progress[key] ?? NO_PROGRESS);

export function GuideTour({
  guide,
  banner,
  active,
  onOpenFile,
  onFinish,
}: {
  guide: Guide;
  banner: ReactNode;
  active: boolean;
  onOpenFile: (path: string, line: number | null) => void;
  onFinish: (() => void) | null;
}) {
  const { ref } = usePrScope();
  const key = `${prKey(ref)}:${guide.headSha}`;
  const tour = useProgress(key);
  const [railOpen, setRailOpen] = useState(false);
  const stopCount = guide.stops.length;
  const position = Math.max(Math.min(tour.position, stopCount - 1), 0);
  const stop = guide.stops[position] ?? null;
  const diff = useGuideFiles(stop === null ? [] : stopFilePaths(stop), active);
  const scrollRef = useRef<HTMLDivElement>(null);
  const goTo = (next: number) => {
    setProgress(key, (current) => ({
      position: next,
      seen: next > position ? new Set(current.seen).add(position) : current.seen,
    }));
    setRailOpen(false);
    if (scrollRef.current !== null) scrollRef.current.scrollTop = 0;
  };
  const step = (delta: 1 | -1) => goTo(stepTourPosition(position, delta, stopCount));
  const rail = (
    <GuideRail stops={guide.stops} position={position} seen={tour.seen} onSelect={goTo} />
  );
  return (
    <div ref={scrollRef} className="code-guide" tabIndex={-1}>
      <div className="code-guide-grid">
        <aside className="code-guide-rail-side">{rail}</aside>
        <main className="code-guide-main">
          {banner}
          {diff.error !== null && (
            <p className="code-pr-muted code-guide-small">
              The diff could not be loaded, so excerpts are missing: {diff.error}
            </p>
          )}
          {stop === null ? (
            <p className="code-pr-muted">This change has no files to tour.</p>
          ) : (
            <Stop
              key={position}
              stop={stop}
              index={position}
              stopCount={stopCount}
              railOpen={railOpen}
              onRailOpenChange={setRailOpen}
              stopList={rail}
              nextTitle={guide.stops[position + 1]?.title ?? null}
              files={diff.files}
              diffLoading={diff.loading}
              onStep={step}
              onFinish={
                onFinish === null
                  ? null
                  : () => {
                      setProgress(key, (current) => ({
                        ...current,
                        seen: new Set(current.seen).add(position),
                      }));
                      onFinish();
                    }
              }
              onOpenFile={onOpenFile}
            />
          )}
        </main>
      </div>
    </div>
  );
}

/** The files a stop names, from the pull request's diff as the Code tab
 * reads it, page by page until each is found or the diff ends: T3's
 * `useGuideDiffFiles`, one page read at a time. */
function useGuideFiles(wanted: readonly string[], active: boolean) {
  const { at, detail, ref } = usePrScope();
  const scope = prKey(ref);
  const key = readKey("guide-files", { head: detail.head, ...followRevision(usePrReadCache()) });
  const [loaded, setLoaded] = useState<{
    key: string;
    cursor: string | null;
    done: boolean;
    files: ReadonlyMap<string, PrDiffFile>;
  }>({ key, cursor: null, done: false, files: new Map() });
  const current =
    loaded.key === key ? loaded : { key, cursor: null, done: false, files: new Map() };
  const missing = wanted.some((path) => !current.files.has(path));
  const reading = active && missing && !current.done;
  const { read: page, value: part } = usePrDiff(
    ref,
    { ...at, head: detail.head, commit: null, cursor: current.cursor, whitespace: "shown" },
    reading,
  );
  const live = answerOf(page)?.value;
  if (reading && live != null) {
    const files = new Map(current.files);
    for (const file of live.files) files.set(file.path, file);
    setLoaded({ key, cursor: live.next, done: live.next === null, files });
  }
  const files =
    useKeptValue(
      prReads,
      scope,
      key,
      current.files.size > 0 || current.done ? current.files : undefined,
      (kept, live) => (current.done ? live : new Map([...kept, ...live])),
    ) ?? current.files;
  const error = page.kind === "failed" ? page.problem.message : (part?.failure?.reason ?? null);
  return {
    files,
    loading: reading && wanted.some((path) => !files.has(path)) && error === null,
    error: reading ? error : null,
  };
}

function GuideRail({
  stops,
  position,
  seen,
  onSelect,
}: {
  stops: readonly GuideStop[];
  position: number;
  seen: ReadonlySet<number>;
  onSelect: (position: number) => void;
}) {
  return (
    <nav aria-label="Review tour" className="code-guide-rail">
      <p className="code-pr-muted code-guide-small code-guide-read">
        {seen.size} of {stops.length} read
      </p>
      <ol className="code-guide-rail-list">
        {stops.map((stop, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a guide's stops are one fixed list, known by their place in it.
          <li key={index}>
            <button
              type="button"
              className="code-guide-rail-row"
              aria-current={position === index ? "step" : undefined}
              onClick={() => onSelect(index)}
            >
              <span className="code-guide-bullet" data-seen={seen.has(index) || undefined}>
                {seen.has(index) ? (
                  <Glyph
                    name="check"
                    className="code-guide-check"
                    label={`Stop ${index + 1}, read`}
                  />
                ) : (
                  index + 1
                )}
              </span>
              <span className="code-guide-rail-text">
                <span className="code-guide-rail-title">{stop.title}</span>
                <span className="code-guide-rail-detail">
                  {stop.attention !== null && (
                    <Pill variant="warn" size="xs">
                      Look closely
                    </Pill>
                  )}
                  <span>{stopSubline(stop)}</span>
                </span>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function Prose({ text }: { text: string }) {
  const open = useOpen();
  return <Markdown text={text} open={open} breaks={false} />;
}

function Stop({
  stop,
  index,
  stopCount,
  railOpen,
  onRailOpenChange,
  stopList,
  nextTitle,
  files,
  diffLoading,
  onStep,
  onFinish,
  onOpenFile,
}: {
  stop: GuideStop;
  index: number;
  stopCount: number;
  railOpen: boolean;
  onRailOpenChange: (open: boolean) => void;
  stopList: ReactNode;
  nextTitle: string | null;
  files: ReadonlyMap<string, PrDiffFile>;
  diffLoading: boolean;
  onStep: (delta: 1 | -1) => void;
  onFinish: (() => void) | null;
  onOpenFile: (path: string, line: number | null) => void;
}) {
  const { lettered, byExcerpt } = letterStopNotes(stop);
  const excerptPaths = new Set(stop.excerpts.map((excerpt) => excerpt.path));
  const otherFiles = stop.files.filter((file) => !excerptPaths.has(file.path));
  const hasNotes = lettered.length > 0;
  return (
    <div className="code-guide-stop" data-notes={hasNotes || undefined}>
      <article className="code-guide-article">
        <header className="code-guide-stop-head">
          <p className="code-pr-muted code-guide-small code-guide-count">
            Stop {index + 1} of {stopCount}
          </p>
          <Button
            size="xs"
            variant="ghost"
            className="code-guide-count-narrow"
            aria-expanded={railOpen}
            onClick={() => onRailOpenChange(!railOpen)}
          >
            Stop {index + 1} of {stopCount}
            <Glyph name="chevronDown" className={railOpen ? "code-guide-flip" : undefined} />
          </Button>
          <span className="code-guide-steps">
            <Button
              size="xs"
              aria-label="Previous stop"
              icon={<Glyph name="chevronUp" />}
              disabled={index === 0}
              onClick={() => onStep(-1)}
            />
            <Button
              size="xs"
              aria-label="Next stop"
              icon={<Glyph name="chevronDown" />}
              disabled={index === stopCount - 1}
              onClick={() => onStep(1)}
            />
          </span>
        </header>
        {railOpen && <div className="code-guide-rail-narrow">{stopList}</div>}

        <div className="code-guide-heading">
          <h2 className="code-guide-title">{stop.title}</h2>
          {stop.summary.trim() !== "" && (
            <div className="code-pr-muted code-guide-summary">
              <Prose text={stop.summary} />
            </div>
          )}
        </div>

        {stop.attention !== null && (
          <div className="code-guide-attention" role="note">
            <Glyph name="eye" className="code-guide-attention-mark" />
            <div>
              <p className="code-guide-attention-title">{ATTENTION_LABELS[stop.attention.kind]}</p>
              <Prose text={stop.attention.note} />
            </div>
          </div>
        )}

        {stop.excerpts.length > 0 && (
          <div className="code-guide-excerpts">
            {stop.excerpts.map((excerpt, excerptIndex) => (
              <Excerpt
                key={`${excerpt.path}:${excerpt.side}:${excerpt.start}-${excerpt.end}`}
                excerpt={excerpt}
                file={files.get(excerpt.path) ?? null}
                loading={diffLoading}
                notes={byExcerpt[excerptIndex] ?? []}
                onOpenFile={onOpenFile}
              />
            ))}
          </div>
        )}
        <Notes notes={lettered} className="code-guide-notes-inline" />

        {otherFiles.length > 0 && (
          <section className="code-guide-section">
            <h3 className="code-guide-section-title">
              {stop.excerpts.length > 0 ? "Also in this stop" : "Files in this stop"}
            </h3>
            <ul className="code-guide-files">
              {otherFiles.map((file) => (
                <StopFile
                  key={file.path}
                  path={file.path}
                  note={file.note ?? null}
                  diff={files.get(file.path) ?? null}
                  loading={diffLoading}
                  onOpenFile={onOpenFile}
                />
              ))}
            </ul>
          </section>
        )}

        <Questions stop={stop} index={index} />

        <footer className="code-guide-foot">
          {nextTitle !== null ? (
            <Button variant="primary" className="code-guide-next" onClick={() => onStep(1)}>
              <span className="code-guide-next-text">Next: {nextTitle}</span>
              <Glyph name="next" />
            </Button>
          ) : onFinish !== null ? (
            <Button variant="primary" icon={<Glyph name="message" />} onClick={onFinish}>
              Finish review
            </Button>
          ) : null}
        </footer>
      </article>
      {hasNotes && (
        <aside className="code-guide-notes-side">
          <Notes notes={lettered} />
        </aside>
      )}
    </div>
  );
}

function NoteMarker({ marker }: { marker: string }) {
  return (
    <span aria-hidden="true" className="code-guide-marker">
      {marker}
    </span>
  );
}

function Notes({
  notes,
  className,
}: {
  notes: ReturnType<typeof letterStopNotes>["lettered"];
  className?: string;
}) {
  if (notes.length === 0) return null;
  return (
    <section className={className ? `code-guide-notes ${className}` : "code-guide-notes"}>
      <h4 className="code-guide-notes-head">
        Notes on this stop
        <span className="code-pr-muted">
          {notes.length === 1 ? "1 note" : `${notes.length} notes`}
        </span>
      </h4>
      <ol className="code-guide-notes-list">
        {notes.map(({ marker, note }) => (
          <li key={marker} className="code-guide-note">
            <NoteMarker marker={marker} />
            <div className="code-guide-note-text">
              <p className="code-guide-note-title">
                <span>{note.title}</span>
                <span className="code-guide-note-at">
                  {note.path.split("/").at(-1)}:{note.line}
                </span>
              </p>
              {note.body.trim() !== "" && (
                <div className="code-pr-muted code-guide-small">
                  <Prose text={note.body} />
                </div>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Excerpt({
  excerpt,
  file,
  loading,
  notes,
  onOpenFile,
}: {
  excerpt: GuideExcerpt;
  file: PrDiffFile | null;
  loading: boolean;
  notes: readonly {
    readonly line: number;
    readonly markers: readonly { marker: string; title: string }[];
  }[];
  onOpenFile: (path: string, line: number | null) => void;
}) {
  const [layout] = useSetting(settings.diffLayout);
  const [wrap] = useSetting(settings.diffWrap);
  const [colors] = useSetting(settings.diffColors);
  const hunks = file === null ? null : excerptHunks(file, excerpt);
  const side = excerpt.side === "new" ? "new" : "old";
  // Each note's letter under its line, where Code's diff draws a line's conversation.
  const threads = new Map(
    notes.map(({ line, markers }) => [
      atKey({ side, line }),
      <div key={line} className="code-guide-line-notes">
        {markers.map((each) => (
          <span key={each.marker} className="code-guide-line-note">
            <NoteMarker marker={each.marker} />
            <span>{each.title}</span>
          </span>
        ))}
      </div>,
    ]),
  );
  return (
    <figure className="code-guide-excerpt">
      {excerpt.caption.trim() !== "" && (
        <figcaption className="code-pr-muted code-guide-small">{excerpt.caption}</figcaption>
      )}
      {hunks !== null && file !== null ? (
        <FileDiff
          file={file}
          diff={{ kind: "ready", value: { kind: "text", hunks } }}
          again={() => {}}
          layout={layout}
          wrap={wrap}
          colors={colors}
          kept
          openFile={(line) => onOpenFile(excerpt.path, line ?? excerpt.start)}
          commenting={{ picked: null, pick: () => {}, box: null, can: () => false, threads }}
        />
      ) : loading ? (
        <p className="code-guide-missing">Loading {excerpt.path}...</p>
      ) : (
        <div className="code-guide-missing">
          <span className="code-guide-missing-text code-truncate">
            <code>{excerpt.path}</code> lines {excerpt.start}-{excerpt.end} are not in the loaded
            diff.
          </span>
          <Button size="xs" onClick={() => onOpenFile(excerpt.path, excerpt.start)}>
            Open in Code
          </Button>
        </div>
      )}
    </figure>
  );
}

function StopFile({
  path,
  note,
  diff,
  loading,
  onOpenFile,
}: {
  path: string;
  note: string | null;
  diff: PrDiffFile | null;
  loading: boolean;
  onOpenFile: (path: string, line: number | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [layout] = useSetting(settings.diffLayout);
  const [wrap] = useSetting(settings.diffWrap);
  const [colors] = useSetting(settings.diffColors);
  return (
    <li className="code-guide-file">
      <button
        type="button"
        className="code-guide-file-row"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Glyph
          name="chevronRight"
          className={open ? "code-guide-file-mark code-guide-turned" : "code-guide-file-mark"}
        />
        <Glyph name="file" className="code-guide-file-mark" />
        <span className="code-guide-file-path code-truncate" title={path}>
          {path}
        </span>
        {note !== null && note.trim() !== "" && (
          <span className="code-pr-muted code-guide-file-note code-truncate" title={note}>
            {note}
          </span>
        )}
        {diff !== null && (
          <span className="code-guide-file-stat">
            <span data-sign="added">+{diff.additions}</span>
            <span data-sign="removed">−{diff.deletions}</span>
          </span>
        )}
      </button>
      {open &&
        (diff !== null ? (
          <FileDiff
            file={diff}
            diff={{ kind: "ready", value: diff.lines }}
            again={() => {}}
            layout={layout}
            wrap={wrap}
            colors={colors}
            kept
            openFile={(line) => onOpenFile(path, line ?? null)}
          />
        ) : (
          <p className="code-pr-muted code-guide-small code-guide-file-missing">
            {loading ? "Loading the diff..." : "This file is not in the loaded diff."}
          </p>
        ))}
    </li>
  );
}

/** The stop's questions, each asking the thread's agent, and one of the
 * person's own. */
function Questions({ stop, index }: { stop: GuideStop; index: number }) {
  const { at, ref, acts } = usePrScope();
  const ask = useCall(guidesService.ask);
  const [writing, setWriting] = useState(false);
  const [question, setQuestion] = useState("");
  // The thread it went to: the window's own, or from the page the one on its branch.
  const [sent, setSent] = useState<ThreadId | null>(null);
  const send = async (text: string, suggested: boolean) => {
    const ran = await ask.run({
      threadId: at.threadId,
      pr: ref,
      stop: index,
      question: text,
      suggested,
    });
    if (ran.ok) {
      setSent(ran.value.threadId);
      setWriting(false);
      setQuestion("");
    }
  };
  return (
    <section className="code-guide-section">
      {stop.questions.length > 0 && (
        <h3 className="code-guide-section-title">Questions to consider</h3>
      )}
      <div className="code-guide-questions">
        {stop.questions.map((each) => (
          <button
            key={each}
            type="button"
            className="code-guide-question"
            disabled={ask.busy}
            onClick={() => void send(each, true)}
          >
            <Glyph name="question" className="code-guide-question-mark" />
            <span className="code-sr">Ask an agent: </span>
            <span>{each}</span>
          </button>
        ))}
        {writing ? (
          <form
            className="code-guide-ask"
            onSubmit={(event) => {
              event.preventDefault();
              if (question.trim() !== "") void send(question.trim(), false);
            }}
          >
            <TextAreaField
              aria-label="Your question about this stop"
              placeholder="Ask about this stop"
              value={question}
              rows={2}
              maxLength={4000}
              onChange={(event) => setQuestion(event.target.value)}
            />
            <span className="code-guide-ask-actions">
              <Button size="xs" variant="ghost" onClick={() => setWriting(false)}>
                Cancel
              </Button>
              <Button
                size="xs"
                type="submit"
                variant="primary"
                busy={ask.busy}
                disabled={question.trim() === ""}
              >
                Ask
              </Button>
            </span>
          </form>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            icon={<Glyph name="question" />}
            onClick={() => setWriting(true)}
          >
            Ask about this stop
          </Button>
        )}
        {sent !== null && !ask.busy && ask.problem === undefined && (
          <p className="code-pr-muted code-guide-small" role="status">
            {acts.inThread ? "Asked this thread's agent." : "Asked the thread on its branch."}
            {!acts.inThread && acts.openThread !== undefined && (
              <>
                {" "}
                <button
                  type="button"
                  className="code-pr-link"
                  onClick={() => sent !== null && acts.openThread?.(sent)}
                >
                  Open thread
                </button>
              </>
            )}
          </p>
        )}
        {ask.problem !== undefined && (
          <p className="code-guide-small code-guide-failed" role="alert">
            {ask.problem.message}
          </p>
        )}
      </div>
    </section>
  );
}
