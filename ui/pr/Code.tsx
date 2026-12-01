import { hostName } from "../../src/domain/hosts/repo.ts";
// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestCodeTab.tsx
//
// The PR tab's Code: the host's diff of the pushed branch, All commits or
// one, drawn with Code's own diff part. T3's toolbar (the scope, the files
// and how many are viewed, whitespace, Stacked or Split, wrap, Collapse all,
// Hide test files, the file tree; one menu when narrow), files in T3's
// order, paged as they scroll near, each with its Viewed box; review
// threads on their lines and the rest above the diff; a line or a range
// (GitHub) opens a draft that waits, dashed, for the review.

import { useCall, useRead, useSetting } from "@matter/sdk/window";
import { ActionMenu, Button, ListState, Tooltip, useActionMenu } from "@matter/ui";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { DiffLine } from "../../src/domain/diffs/shapes.ts";
import type { PrReviewThread } from "../../src/domain/prs/detail.ts";
import {
  anchorOf,
  hunkOf,
  type PrDiffFile,
  type PrDiffPage,
  type PrReviewPosition,
} from "../../src/domain/prs/diff.ts";
import { orderDiffFiles, orderLikeTree } from "../../src/domain/prs/file-order.ts";
import { prKey, prPage } from "../../src/domain/prs/model.ts";
import { prService } from "../../src/prs/service.ts";
import { settings } from "../../src/service.ts";
import type { Failure } from "../../src/stored/repositories.ts";
import { type LineAt, type Picked, picked } from "../diff/diff-rows.ts";
import { type Commenting, FileDiff, type Unfolding } from "../diff/FileDiff.tsx";
import {
  answerOf,
  currentPrAccess,
  followRevision,
  prReads,
  readKey,
  useKeptValue,
  usePrReadCache,
} from "../kept-reads.ts";
import { FileTree } from "../review/FileTree.tsx";
import { BitbucketScopeRecovery, isBitbucketScopeFailure } from "./BitbucketScopeRecovery.tsx";
import { Glyph } from "./glyphs.tsx";
import { type DiffLink, digestOfPath, type LinkRange } from "./link.ts";
import { useOpen } from "./parts.tsx";
import { answered, usePrDiff } from "./reading.ts";
import {
  nextPendingId,
  type PendingComment,
  reviewStore,
  usePendingComments,
} from "./review-store.ts";
import { usePrScope } from "./scope.ts";
import { DraftBox, LineThreads, PendingCard, ThreadCard } from "./Threads.tsx";
import { useViewedTicks, viewedRange } from "./viewed.ts";
import "../review/review.css";
import "./code.css";

/** Commits the scope menu lists before "Show more": T3's `COMMIT_PAGE_SIZE`. */
const COMMIT_PAGE = 10;

/** The place a line comment or thread is drawn under: a removed line on the
 * old side, any other where it is now, on the new. */
const placeOf = (file: PrDiffFile, side: "left" | "right", line: number): string | null => {
  if (file.lines.kind !== "text") return null;
  for (const hunk of file.lines.hunks)
    for (const each of hunk.lines) {
      if (side === "right" && each.new === line) return `new:${line}`;
      if (side === "left" && each.kind !== "add" && each.old === line)
        return each.kind === "del" ? `old:${line}` : `new:${each.new}`;
    }
  return null;
};

/** A drawn line by its place, for the position a comment on it names. */
const lineAtPlace = (file: PrDiffFile, at: LineAt): DiffLine | undefined => {
  if (file.lines.kind !== "text") return undefined;
  for (const hunk of file.lines.hunks)
    for (const each of hunk.lines)
      if ((at.side === "new" ? each.new : each.kind === "del" ? each.old : null) === at.line)
        return each;
  return undefined;
};

const positionOf = (line: DiffLine): PrReviewPosition | null =>
  line.kind === "add" && line.new !== null
    ? { _tag: "added", newLine: line.new }
    : line.kind === "del" && line.old !== null
      ? { _tag: "deleted", oldLine: line.old }
      : line.old !== null && line.new !== null
        ? { _tag: "context", oldLine: line.old, newLine: line.new, side: "right" }
        : null;

/** A page of the diff as it last landed, and whether it is reading. */
interface Landed {
  readonly page?: PrDiffPage;
  readonly failure?: Failure | null;
  readonly problem?: string;
  readonly reading: boolean;
}

/** One page's read, handed up as it lands; it draws nothing. */
function PageRead({
  cursor,
  head,
  commit,
  whitespace,
  active,
  land,
}: {
  cursor: string | null;
  head: string;
  commit: string | null;
  whitespace: "shown" | "hidden";
  /** Read only while the tab shows: hidden, what landed stays as it was. */
  active: boolean;
  land: (cursor: string | null, landed: Landed) => void;
}) {
  const { at, ref } = usePrScope();
  const { read, value } = usePrDiff(ref, { ...at, head, commit, cursor, whitespace }, active);
  const page = value?.value ?? undefined;
  const failure = value?.failure ?? null;
  const problem = read.kind === "failed" ? read.problem.message : undefined;
  const reading =
    read.kind !== "failed" && (value === undefined || value.readAt === null) && failure === null;
  useLayoutEffect(() => {
    if (!active) return;
    land(cursor, {
      ...(page === undefined ? {} : { page }),
      failure,
      ...(problem === undefined ? {} : { problem }),
      reading,
    });
  }, [active, land, cursor, page, failure, problem, reading]);
  return null;
}

/** "Couldn't load the changes", T3's words, with Try again and Open on the host. */
function Unavailable({ failure, again }: { failure: Failure | string; again: () => void }) {
  const { ref } = usePrScope();
  const open = useOpen();
  const host = hostName(ref.repo.host);
  const limited = typeof failure !== "string" && failure.code === "RATE_LIMITED";
  return (
    <div className="code-pr-unavailable" role="status">
      <span className="code-pr-unavailable-mark">
        <Glyph name="alert" />
      </span>
      <p className="code-pr-unavailable-title">
        {limited ? `${host} rate limit reached` : "Couldn't load the changes"}
      </p>
      {typeof failure !== "string" && isBitbucketScopeFailure(ref.repo.host, failure) ? (
        <BitbucketScopeRecovery page={prPage(ref)} />
      ) : (
        <>
          <p className="code-pr-muted">
            {limited
              ? `${host} is temporarily limiting requests, so this diff couldn't be loaded. Try again after the limit resets, or view the changes on ${host}.`
              : `Code couldn't load this pull request's diff. Try again, or view the changes on ${host}.`}
          </p>
          <p className="code-pr-small code-pr-muted">
            {typeof failure === "string" ? failure : failure.reason}
          </p>
          <div className="code-pr-unavailable-actions">
            <Button size="sm" onClick={again} icon={<Glyph name="refresh" />}>
              Try again
            </Button>
            <Button size="sm" onClick={() => open(prPage(ref))} icon={<Glyph name="external" />}>
              Open on {host}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** A mark in the toolbar whose words show on hover and focus alike. */
function HintMark({
  label,
  glyph,
  warn = false,
}: {
  label: string;
  glyph: Parameters<typeof Glyph>[0]["name"];
  warn?: boolean;
}) {
  return (
    <span
      className="code-pr-hint-mark"
      data-tone={warn ? "warn" : undefined}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: its words show to the keyboard too.
      tabIndex={0}
      role="img"
      aria-label={label}
    >
      <Glyph name={glyph} />
    </span>
  );
}

/** A file the host left out: Load diff reads it alone where it can be. */
function Withheld({
  status,
  load,
}: {
  status: "idle" | "loading" | "error" | "empty";
  load: (() => void) | undefined;
}) {
  return (
    <div className="code-pr-withheld">
      <Glyph name="alert" />
      <span>
        {status === "error"
          ? "Couldn't load this diff."
          : status === "empty"
            ? "No text diff for this file."
            : "Diff too large to display."}
      </span>
      {load !== undefined && status !== "empty" && (
        <Button size="xs" disabled={status === "loading"} onClick={load}>
          {status === "loading" ? "Loading..." : status === "error" ? "Retry" : "Load diff"}
        </Button>
      )}
    </div>
  );
}

/** A file's Viewed box, "Changed" once pushed to since it was ticked. Shift
 * ticks the files from the last ticked to this one. */
function ViewedToggle({
  path,
  viewed,
  stale,
  press,
}: {
  path: string;
  viewed: boolean;
  stale: boolean;
  /** Absent in one commit's scope, where the box only shows the mark. */
  press: ((viewed: boolean, range: boolean) => void) | undefined;
}) {
  const box = (
    <label className="code-viewed code-pr-viewed" data-stale={stale || undefined}>
      <input
        type="checkbox"
        checked={viewed}
        disabled={press === undefined}
        aria-label={stale ? `Changed ${path}` : `Viewed ${path}`}
        onChange={() => {}}
        onClick={(event) => press?.(event.currentTarget.checked, event.shiftKey)}
      />
      <span className="code-viewed-word">{stale ? "Changed" : "Viewed"}</span>
    </label>
  );
  // Departs from T3 on Bitbucket alone, where Code keeps the mark with the
  // head's revision of the file and a commit's diff shows another version.
  return press === undefined ? (
    <Tooltip label="Mark files viewed from All commits: Code keeps Bitbucket's marks for the file as the pull request has it now.">
      {box}
    </Tooltip>
  ) : stale ? (
    <Tooltip label="This file has been pushed to since you marked it viewed.">{box}</Tooltip>
  ) : (
    box
  );
}

/** A file's unchanged lines, read from the head (or the commit) as unfolded. */
function useUnfolding(head: string, commit: string | null, path: string): Unfolding {
  const { at } = usePrScope();
  const lines = useCall(prService.unfold);
  const [unfolded, setUnfolded] = useState<Unfolding["unfolded"]>({});
  return {
    unfolded,
    problem: lines.problem,
    unfold: (from, to) =>
      lines.run({ ...at, head, commit, path, from, to }).then((ran) => {
        if (ran.ok) setUnfolded((before) => ({ ...before, [from]: ran.value }));
      }),
  };
}

/** One file of the diff, its threads, pending comments and draft on its lines. */
function CodeFile({
  file,
  head,
  commit,
  folded,
  fold,
  viewedBox,
  threads,
  pending,
  draft,
  readable,
  layout,
  wrap,
  colors,
}: {
  file: PrDiffFile;
  head: string;
  commit: string | null;
  folded: boolean;
  fold: (folded: boolean) => void;
  viewedBox: ReactNode;
  threads: readonly PrReviewThread[];
  pending: readonly PendingComment[];
  draft: {
    readonly canPick: boolean;
    readonly ranges: boolean;
    readonly picked: Picked | null;
    readonly pick: (picked: Picked | null) => void;
  };
  readable: boolean;
  layout: "stacked" | "split";
  wrap: boolean;
  colors: "red-green" | "blue-orange";
}) {
  const { at, ref } = usePrScope();
  const key = prKey(ref);
  const unfolding = useUnfolding(head, commit, file.path);
  const load = useCall(prService.diffFile);
  const loadedKey = readKey(prService.diffFile.member, { head, commit, path: file.path });
  const access = usePrReadCache().scope;
  const [loaded, setLoaded] = useState(() => ({
    access,
    file: prReads.get<PrDiffFile>(key, loadedKey),
  }));
  const expanded = loaded.access === access ? loaded.file : undefined;
  const shown = file.withheld ? (expanded ?? file) : file;
  const withheld = shown.withheld;
  const places = new Map<string, ReactNode>();
  const add = (place: string | null, node: ReactNode) => {
    if (place === null) return;
    places.set(
      place,
      <>
        {places.get(place)}
        {node}
      </>,
    );
  };
  // Threads on one line together: their resolved ones fold as one.
  const byPlace = new Map<string, PrReviewThread[]>();
  for (const thread of threads) {
    if (thread.line === null) continue;
    const place = placeOf(shown, thread.side, thread.line);
    if (place === null) continue;
    byPlace.set(place, [...(byPlace.get(place) ?? []), thread]);
  }
  for (const [place, here] of byPlace) add(place, <LineThreads key={place} threads={here} />);
  for (const comment of pending) {
    const { line, side } = anchorOf(comment.position);
    add(
      placeOf(shown, side, line),
      <PendingCard
        key={comment.id}
        comment={comment}
        discard={() => reviewStore.remove(key, comment.id)}
      />,
    );
  }
  const chosen = draft.picked;
  // The one check for the + by a line and for what Add to review sends: a
  // line of a hunk (never one unfolded), a range within one.
  const anchored = (lineAt: LineAt) => {
    const line = lineAtPlace(shown, lineAt);
    const position = line === undefined ? null : positionOf(line);
    if (position === null) return null;
    const { line: number, side } = anchorOf(position);
    const hunk = hunkOf(shown.lines, number, side);
    return hunk === null ? null : { position, hunk };
  };
  /** The comment the picked lines and `body` make, where they anchor. */
  const commentOn = (lines: Picked, body: string) => {
    const end = anchored({ side: lines.side, line: lines.to });
    const start = lines.from === lines.to ? null : anchored({ side: lines.side, line: lines.from });
    if (end === null || (start !== null && start.hunk !== end.hunk)) return null;
    return {
      path: shown.path,
      position: end.position,
      ...(start === null ? {} : { start: start.position }),
      body,
      head,
    };
  };
  const commenting: Commenting | undefined = draft.canPick
    ? {
        picked: chosen,
        hint: draft.ranges
          ? "Comment on this line (Shift for several lines)"
          : "Comment on this line",
        can: (lineAt) => anchored(lineAt) !== null,
        pick: (lineAt, extend) => {
          if (anchored(lineAt) === null) return;
          const next = picked(chosen, lineAt, extend && draft.ranges, 1_000);
          const from = anchored({ side: next.side, line: next.from });
          const to = anchored({ side: next.side, line: next.to });
          draft.pick(
            from !== null && to !== null && from.hunk === to.hunk
              ? next
              : picked(null, lineAt, false, 1_000),
          );
        },
        box: chosen && (
          <DraftBox
            label={`${shown.path}:${chosen.to}`}
            cancel={() => draft.pick(null)}
            // Kept as it is written: a push that draws the diff anew makes it
            // a draft to place again, never lost.
            onText={(text) => {
              const comment = commentOn(chosen, text.trim());
              reviewStore.setEditing(key, text.trim() === "" ? null : comment);
            }}
            add={(body) => {
              const comment = commentOn(chosen, body);
              if (comment === null) return;
              reviewStore.add(key, { ...comment, id: nextPendingId() });
              draft.pick(null);
            }}
          />
        ),
        threads: places,
      }
    : places.size > 0
      ? { picked: null, pick: () => {}, box: null, threads: places }
      : undefined;
  const status = load.busy
    ? "loading"
    : load.problem
      ? "error"
      : expanded?.lines.kind === "text" && expanded.lines.hunks.length === 0
        ? "empty"
        : "idle";
  return (
    <FileDiff
      anchor={`code-pr-file-${encodeURIComponent(file.path)}`}
      file={shown}
      diff={{ kind: "ready", value: shown.lines }}
      again={() => {}}
      layout={layout}
      wrap={wrap}
      colors={colors}
      folded={folded}
      onFold={fold}
      onNear={() => {}}
      // A file whose long lines were cut has no unchanged lines to match them.
      {...(file.withheld || shown.status === "deleted" ? {} : { unfolding })}
      actions={viewedBox}
      {...(commenting === undefined ? {} : { commenting })}
      {...(withheld
        ? {
            replaced: (
              <Withheld
                status={status}
                load={
                  readable
                    ? () =>
                        void load.run({ ...at, head, commit, path: file.path }).then((ran) => {
                          if (ran.ok && currentPrAccess() === access) {
                            prReads.keep(key, loadedKey, ran.value);
                            setLoaded({ access, file: ran.value });
                          }
                        })
                    : undefined
                }
              />
            ),
          }
        : {})}
    />
  );
}

/** Conversations whose lines aren't on the diff shown, above it, folded. */
function Elsewhere({ threads, more }: { threads: readonly PrReviewThread[]; more: boolean }) {
  const [open, setOpen] = useState(false);
  if (threads.length === 0) return null;
  const byPath = new Map<string, PrReviewThread[]>();
  for (const thread of threads)
    byPath.set(thread.path, [...(byPath.get(thread.path) ?? []), thread]);
  return (
    <section className="code-pr-elsewhere" data-open={open || undefined}>
      <h3>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span>
            {more
              ? "Conversations not on the diff loaded so far"
              : "Conversations not on the current diff"}
          </span>
          <Glyph name="chevronRight" />
          <span aria-hidden="true" className="code-pr-count-number">
            {threads.length}
          </span>
          <span className="code-sr">
            {threads.length === 1 ? "1 conversation" : `${threads.length} conversations`}
          </span>
        </button>
      </h3>
      {open && (
        <div className="code-pr-elsewhere-list">
          {[...byPath].map(([path, here]) => (
            <div key={path} className="code-pr-elsewhere-file">
              <Tooltip label={path}>
                <p className="code-pr-path code-truncate">{path}</p>
              </Tooltip>
              {here.map((thread) => (
                <div key={thread.id}>
                  {thread.line !== null && (
                    <p className="code-pr-muted code-pr-small">Line {thread.line}</p>
                  )}
                  <ThreadCard thread={thread} />
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** The scope menu: All commits, or one, ten at a time. */
function ScopeMenu({
  commits,
  commit,
  pick,
}: {
  commits: readonly { readonly oid: string; readonly headline: string }[];
  commit: string | null;
  pick: (commit: string | null) => void;
}) {
  const menu = useActionMenu();
  const [count, setCount] = useState(COMMIT_PAGE);
  const chosen = commits.find((each) => each.oid === commit);
  const label = chosen?.headline || (chosen ? chosen.oid.slice(0, 7) : "All commits");
  return (
    <>
      <Tooltip label={label}>
        <Button
          size="xs"
          className="code-pr-scope"
          aria-label={`Diff scope: ${label}`}
          {...menu.button}
        >
          <span className="code-pr-scope-label">{label}</span>
          <Glyph name="chevronDown" />
        </Button>
      </Tooltip>
      <ActionMenu
        menu={menu}
        label="Diff scope"
        groups={[
          [
            {
              kind: "choice",
              label: "All commits",
              checked: commit === null,
              onSelect: () => pick(null),
            },
          ],
          commits.slice(0, count).map((each) => ({
            kind: "choice" as const,
            label: each.headline || each.oid.slice(0, 7),
            detail: each.oid.slice(0, 7),
            checked: each.oid === commit,
            onSelect: () => pick(each.oid),
          })),
          commits.length > count
            ? [
                {
                  label: `Show more (${commits.length - count} left)`,
                  onSelect: () => {
                    setCount(count + COMMIT_PAGE);
                    // It opens again with the rest, where it was.
                    setTimeout(() => menu.button.ref.current?.click(), 0);
                  },
                },
              ]
            : [],
        ]}
      />
    </>
  );
}

/** A toggle in the toolbar: an icon, pressed while on. */
function Toggle({
  label,
  pressed,
  glyph,
  onChange,
}: {
  label: string;
  pressed: boolean;
  glyph: Parameters<typeof Glyph>[0]["name"];
  onChange: (pressed: boolean) => void;
}) {
  return (
    <Tooltip label={label}>
      <Button
        size="xs"
        variant="ghost"
        className="code-pr-tool"
        aria-label={label}
        aria-pressed={pressed}
        icon={<Glyph name={glyph} />}
        onClick={() => onChange(!pressed)}
      />
    </Tooltip>
  );
}

/** Diff options when narrow: one menu for whitespace, wrap and layout. */
function OptionsMenu({
  whitespace,
  wrap,
  layout,
  setWhitespace,
  setWrap,
  setLayout,
}: {
  whitespace: boolean;
  wrap: boolean;
  layout: "stacked" | "split";
  setWhitespace: (hidden: boolean) => void;
  setWrap: (wrap: boolean) => void;
  setLayout: (layout: "stacked" | "split") => void;
}) {
  const menu = useActionMenu();
  return (
    <span className="code-pr-narrow-only">
      <Tooltip label="Diff options">
        <Button
          size="xs"
          variant="ghost"
          className="code-pr-tool"
          aria-label="Diff options"
          icon={<Glyph name="options" />}
          {...menu.button}
        />
      </Tooltip>
      <ActionMenu
        menu={menu}
        label="Diff options"
        groups={[
          [
            {
              kind: "choice",
              label: "Hide whitespace changes",
              checked: whitespace,
              onSelect: () => setWhitespace(!whitespace),
            },
            { kind: "choice", label: "Wrap lines", checked: wrap, onSelect: () => setWrap(!wrap) },
          ],
          [
            {
              kind: "choice",
              label: "Stacked",
              checked: layout === "stacked",
              onSelect: () => setLayout("stacked"),
            },
            {
              kind: "choice",
              label: "Split",
              checked: layout === "split",
              onSelect: () => setLayout("split"),
            },
          ],
        ]}
      />
    </span>
  );
}

/** Fold choices: a file's own, else Collapse all's or Expand all's, else
 * folded once viewed (T3's `isFileDiffCollapsed`). */
const isFolded = (
  path: string,
  override: "folded" | "expanded" | null,
  choices: ReadonlyMap<string, boolean>,
  viewed: boolean,
) => choices.get(path) ?? (override === null ? viewed : override === "folded");

/** A link into the pull request's changes to show, and when it was followed. */
export interface Reveal {
  readonly link: DiffLink;
  readonly asked: number;
}

export function CodeTab({
  active,
  reveal,
  revealed,
  openReview,
  scroller,
  commit: asked,
  pickCommit,
}: {
  /** The tab shows: hidden, it reads nothing and keeps what it had. */
  active: boolean;
  reveal: Reveal | null;
  revealed: () => void;
  /** Opens the review form, where the line comments drafted go. */
  openReview: () => void;
  scroller: (node: HTMLDivElement | null) => void;
  commit: string | null;
  pickCommit: (commit: string | null) => void;
}) {
  const { activity, detail } = usePrScope();
  const access = usePrReadCache().scope;
  const [hideWhitespace] = useSetting(settings.diffWhitespace);
  const [treeOpen, setTreeOpen] = useState(false);
  const commits = useMemo(
    () =>
      (activity?.commits ?? []).toSorted((one, other) => Date.parse(other.at) - Date.parse(one.at)),
    [activity],
  );
  // A commit no longer in the pull request (after a force-push) reads as All commits.
  const commit = asked !== null && commits.some((each) => each.oid === asked) ? asked : null;
  const whitespace = hideWhitespace ? "hidden" : "shown";
  return (
    <CodeScope
      // A scope of its own: switching commit or whitespace drops the draft,
      // the fold choices and the pages read, as T3's. So does a push: pages
      // read at two heads never mix, and line comments wait to be placed again.
      key={`${access}|${prKey(detail.ref)}|${detail.head}|${commit ?? ""}|${whitespace}`}
      active={active}
      reveal={reveal}
      revealed={revealed}
      openReview={openReview}
      scroller={scroller}
      commit={commit}
      commits={commits}
      pickCommit={pickCommit}
      whitespace={whitespace}
      treeOpen={treeOpen}
      setTreeOpen={setTreeOpen}
    />
  );
}

function CodeScope({
  active,
  reveal,
  revealed,
  openReview,
  scroller,
  commit,
  commits,
  pickCommit,
  whitespace,
  treeOpen,
  setTreeOpen,
}: {
  active: boolean;
  reveal: Reveal | null;
  revealed: () => void;
  openReview: () => void;
  scroller: (node: HTMLDivElement | null) => void;
  commit: string | null;
  commits: readonly { readonly oid: string; readonly headline: string; readonly at: string }[];
  pickCommit: (commit: string | null) => void;
  whitespace: "shown" | "hidden";
  treeOpen: boolean;
  setTreeOpen: (open: boolean) => void;
}) {
  const scope = usePrScope();
  const { at, detail, activity, ref } = scope;
  const key = prKey(ref);
  const [layout, setLayout] = useSetting(settings.diffLayout);
  const [wrap, setWrap] = useSetting(settings.diffWrap);
  const [, setHideWhitespace] = useSetting(settings.diffWhitespace);
  const [hideTests, setHideTests] = useSetting(settings.diffHideTests);
  // A test file a link opened shows while test files are hidden; the setting stays.
  const [shownTest, setShownTest] = useState<string | null>(null);
  const [colors] = useSetting(settings.diffColors);
  const [cursors, setCursors] = useState<readonly (string | null)[]>([null]);
  const [landed, setLanded] = useState<ReadonlyMap<string | null, Landed>>(new Map());
  const land = useCallback(
    (cursor: string | null, now: Landed) => setLanded((before) => new Map(before).set(cursor, now)),
    [],
  );
  const [tries, setTries] = useState(0);
  const refresh = useCall(prService.refresh);
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [override, setOverride] = useState<"folded" | "expanded" | null>(null);
  const [draft, setDraft] = useState<{ path: string; picked: Picked } | null>(null);
  const [lastTicked, setLastTicked] = useState<string | null>(null);
  const cache = usePrReadCache();
  const revision = followRevision(cache, `viewed:${key}`);
  const viewedRead = useRead(prService.viewed, active ? { ...at, ...revision } : undefined);
  const viewedNow = answerOf(viewedRead);
  const heldViewed = useKeptValue(
    prReads,
    key,
    readKey(prService.viewed.member, revision),
    viewedNow && answered(viewedNow) ? viewedNow : undefined,
  );
  const viewedValue = viewedRead.kind === "failed" ? undefined : heldViewed;
  const ticks = useViewedTicks(at, viewedValue);
  const drafted = usePendingComments(key);
  // Line comments written before a push may sit on other lines now: they wait
  // above the diff to be placed again, never on the lines they named.
  const pending = drafted.filter((comment) => comment.head === detail.head);
  const older = drafted.filter((comment) => comment.head !== detail.head);
  // A line comment still being written when a push drew this scope anew
  // waits with the others to be placed again; one from a scope switched by
  // the person (a commit, whitespace) goes with it, as T3's draft does.
  useEffect(() => {
    const editing = reviewStore.editing(key);
    if (editing === undefined) return;
    reviewStore.setEditing(key, null);
    if (editing.head !== detail.head) reviewStore.add(key, { ...editing, id: nextPendingId() });
  }, [key, detail.head]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const viewedStore = detail.capabilities.viewedFiles;

  const pages = cursors.map((cursor) => landed.get(cursor));
  const firstPage = pages[0];
  const loadedPages = useMemo(
    () => cursors.flatMap((cursor) => landed.get(cursor)?.page ?? []),
    [cursors, landed],
  );
  // T3's order: within each page by imports, then all of them as the tree lays them.
  const ordered = useMemo(
    () =>
      orderLikeTree(
        loadedPages.flatMap((page) =>
          orderDiffFiles(
            page.files.map((file) => ({
              file,
              path: file.path,
              changed:
                file.lines.kind === "text"
                  ? file.lines.hunks.flatMap((hunk) =>
                      hunk.lines.filter((line) => line.kind !== "context").map((line) => line.text),
                    )
                  : [],
            })),
          ),
        ),
      ).map((each) => each.file),
    [loadedPages],
  );
  const last = pages.at(-1);
  const next = last?.page?.next ?? null;
  const more = next !== null || pages.some((each) => each?.page === undefined);
  const lastFailed =
    last !== undefined &&
    last.page === undefined &&
    (last.failure != null || last.problem !== undefined);
  const canLoadNext = next !== null && !cursors.includes(next) && !lastFailed;
  const loadNext = useEffectEvent(() => {
    if (canLoadNext && next !== null) setCursors((before) => [...before, next]);
  });
  const sentinel = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = sentinel.current;
    if (node === null || !canLoadNext) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadNext();
      },
      { root: scrollRef.current, rootMargin: "240px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [canLoadNext]);

  const tests = ordered.filter((file) => file.test).length;
  const files = hideTests
    ? ordered.filter((file) => !file.test || file.path === shownTest)
    : ordered;
  const hidden = ordered.length - files.length;
  const paths = files.map((file) => file.path);
  const withheldPart = loadedPages.some((page) => page.withheldPart);
  const readable = loadedPages[0]?.withheldReadable === true;
  const viewing = viewedStore !== undefined;
  const marksKnown = viewedValue !== undefined || viewedRead.kind === "failed";
  const isViewedNotStale = (path: string) =>
    viewing && ticks.isViewed(path) && !ticks.isStale(path);
  const folded = (path: string) => isFolded(path, override, choices, isViewedNotStale(path));
  const allFolded = files.length > 0 && files.every((file) => folded(file.path));

  const review = detail.capabilities.review;
  const canComment = review.inlineComment && detail.viewer.permissions.comment;
  const canPick = canComment && commit === null;
  const threads = activity?.threads ?? [];
  const placed = new Set<string>();
  if (commit === null)
    for (const file of files)
      for (const thread of threads)
        if (
          thread.path === file.path &&
          thread.line !== null &&
          placeOf(file, thread.side, thread.line) !== null
        )
          placed.add(thread.id);
  const elsewhere = threads.filter((thread) => !placed.has(thread.id));

  const press = (file: PrDiffFile, viewed: boolean, range: boolean) => {
    const chosen = viewedRange(paths, file.path, range ? lastTicked : null);
    setLastTicked(file.path);
    ticks.press(
      chosen.map((path) => ({
        path,
        viewed,
        revision: files.find((each) => each.path === path)?.revision ?? null,
      })),
    );
    setChoices((before) => {
      const next = new Map(before);
      for (const path of chosen) {
        if (override === null) next.delete(path);
        else next.set(path, viewed);
      }
      return next;
    });
  };

  const showFile = (path: string) => {
    setChoices((before) => new Map(before).set(path, false));
    const target = scrollRef.current?.querySelector<HTMLElement>(
      `[data-anchor="${CSS.escape(`code-pr-file-${encodeURIComponent(path)}`)}"]`,
    );
    target?.scrollIntoView({ block: "start" });
    target?.focus({ preventScroll: true });
  };

  // A link into the changes (T3's reveal): the commit it names, the file by
  // its path's digest, paging on until it is read, then its lines, once
  // they are drawn (the diff draws a file's lines as it comes near).
  const everyPath = ordered.map((file) => file.path);
  const [digests, setDigests] = useState<ReadonlyMap<string, string>>(new Map());
  const unhashed =
    reveal?.link.digest == null ? [] : everyPath.filter((path) => !digests.has(path));
  const hashing = unhashed.join("\n");
  useEffect(() => {
    if (hashing === "") return;
    let gone = false;
    void Promise.all(
      hashing.split("\n").map(async (path) => [path, await digestOfPath(path)] as const),
    ).then((found) => {
      if (!gone) setDigests((before) => new Map([...before, ...found]));
    });
    return () => {
      gone = true;
    };
  }, [hashing]);
  const showLines = (path: string, range: LinkRange | null) => {
    let tries = 0;
    const look = () => {
      const file = scrollRef.current?.querySelector<HTMLElement>(
        `[data-anchor="${CSS.escape(`code-pr-file-${encodeURIComponent(path)}`)}"]`,
      );
      const attribute = range?.side === "left" ? "data-old-line" : "data-new-line";
      const rows =
        file === null || file === undefined || range === null
          ? []
          : [...file.querySelectorAll<HTMLElement>(`[${attribute}]`)].filter((row) => {
              const line = Number(row.getAttribute(attribute));
              return line >= range.start && line <= range.end;
            });
      const first = rows[0];
      if (first === undefined) {
        if (tries === 0 || range === null) file?.scrollIntoView({ block: "start" });
        tries += 1;
        if ((file == null || range !== null) && tries < 60) setTimeout(look, 50);
        return;
      }
      first.scrollIntoView({ block: "center" });
      for (const row of rows) row.dataset.revealed = "true";
      setTimeout(() => {
        for (const row of rows) delete row.dataset.revealed;
      }, 2_500);
    };
    look();
  };
  const revealNow = useEffectEvent(() => {
    if (reveal === null || !active) return;
    const { commit: named, digest, range } = reveal.link;
    // Its commit's scope first, once the commits are read to say it is one.
    if (
      named !== null &&
      commit !== named &&
      (commits.length === 0 || commits.some((each) => each.oid === named))
    )
      return;
    if (digest === null) {
      revealed();
      return;
    }
    const path = everyPath.find((each) => digests.get(each) === digest);
    if (path === undefined) {
      // Not read yet, or not hashed yet: wait. Read on until it is, or the
      // diff ends without it (a file of another version): the tab shows the diff.
      if (unhashed.length > 0 || pages.some((each) => each?.page === undefined)) return;
      if (canLoadNext) loadNext();
      else if (next === null) revealed();
      return;
    }
    if (hideTests && ordered.some((file) => file.path === path && file.test)) setShownTest(path);
    setChoices((before) => new Map(before).set(path, false));
    revealed();
    showLines(path, range);
  });
  useEffect(() => {
    if (reveal !== null) revealNow();
  }, [reveal, digests, loadedPages, active]);

  const viewedCount = ticks.viewedCount(paths);
  // While the first page is read, the count the header knows, or none:
  // never "0 files" for a diff not read yet.
  const read = firstPage?.page !== undefined;
  const counted = read ? files.length : detail.changedFiles;
  const toolbar = (
    <div className="code-pr-code-bar">
      <div className="code-pr-code-facts">
        {commits.length > 0 && <ScopeMenu commits={commits} commit={commit} pick={pickCommit} />}
        {counted !== null && (
          <span className="code-pr-code-count">
            {counted} {counted === 1 ? "file" : "files"}
            {read && next !== null ? "+" : ""}
          </span>
        )}
        {hidden > 0 && (
          <Button size="xs" variant="link" onClick={() => void setHideTests(false)}>
            {hidden} test {hidden === 1 ? "file" : "files"} hidden
          </Button>
        )}
        {viewing && marksKnown && files.length > 0 && (
          <span className="code-pr-code-viewed">
            <span className="code-pr-code-count">
              {viewedCount} / {files.length}
            </span>
            <span className="code-pr-code-viewed-word">
              {viewedStore === "environment" ? "viewed in Code" : "viewed"}
            </span>
            {viewedStore === "environment" && (
              <Tooltip label="This host keeps no shared record of which files you have read, so Code keeps these ticks. They follow you between Code's windows, but the host's own web page will not show them.">
                <HintMark label="These ticks are kept by Code, not on the host" glyph="info" />
              </Tooltip>
            )}
            {viewedValue?.failure != null && (
              <Tooltip
                label={`The boxes below are whatever was last read, and empty if nothing has been read yet. ${viewedValue.failure.reason}`}
              >
                <HintMark label="Your ticks could not be read" glyph="alert" warn />
              </Tooltip>
            )}
            {viewedValue?.value?.truncated === true && (
              <Tooltip label="This change has more files than the host will report ticks for in one read, so the count is short and some boxes below start empty.">
                <HintMark label="This count covers only part of the change" glyph="alert" warn />
              </Tooltip>
            )}
            {ticks.failed && (
              <span className="code-pr-said" role="status">
                Could not update viewed files
              </span>
            )}
          </span>
        )}
        {drafted.length > 0 && (
          // The review the drafts wait for, where the files' state is read:
          // a draft on a folded file is still counted here.
          <Button
            size="xs"
            className="code-pr-code-review"
            aria-label={`Review · ${drafted.length} ${drafted.length === 1 ? "draft" : "drafts"}`}
            onClick={openReview}
          >
            Review · {drafted.length}
            <span className="code-pr-code-review-word">
              {drafted.length === 1 ? " draft" : " drafts"}
            </span>
          </Button>
        )}
        {withheldPart && (
          <Tooltip label="The host withheld part of this diff: a binary file, or a change too large to inline.">
            <HintMark label="Some of this diff was not shown" glyph="alert" warn />
          </Tooltip>
        )}
        {commit !== null && review.inlineComment && (
          <Tooltip label="A comment is anchored to the whole change, so switch to All commits to write one.">
            <HintMark label="Line comments are written from the whole change" glyph="messageOff" />
          </Tooltip>
        )}
      </div>
      <div className="code-pr-code-tools">
        <OptionsMenu
          whitespace={whitespace === "hidden"}
          wrap={wrap}
          layout={layout}
          setWhitespace={(on) => void setHideWhitespace(on)}
          setWrap={(on) => void setWrap(on)}
          setLayout={(next) => void setLayout(next)}
        />
        <span className="code-pr-wide-only">
          <Toggle
            label={whitespace === "hidden" ? "Show whitespace changes" : "Hide whitespace changes"}
            pressed={whitespace === "hidden"}
            glyph="pilcrow"
            onChange={(on) => void setHideWhitespace(on)}
          />
          <span className="code-pr-layout">
            <Toggle
              label="Stacked diff view"
              pressed={layout === "stacked"}
              glyph="stacked"
              onChange={() => void setLayout("stacked")}
            />
            <Toggle
              label="Split diff view"
              pressed={layout === "split"}
              glyph="split"
              onChange={() => void setLayout("split")}
            />
          </span>
          <Toggle
            label={wrap ? "Disable line wrapping" : "Enable line wrapping"}
            pressed={wrap}
            glyph="wrap"
            onChange={(on) => void setWrap(on)}
          />
        </span>
        {files.length > 0 && (
          <Tooltip label={allFolded ? "Expand all files" : "Collapse all files"}>
            <Button
              size="xs"
              variant="ghost"
              className="code-pr-tool"
              aria-label={allFolded ? "Expand all files" : "Collapse all files"}
              icon={<Glyph name={allFolded ? "expandAll" : "collapseAll"} />}
              onClick={() => {
                setOverride(allFolded ? "expanded" : "folded");
                setChoices(new Map());
              }}
            />
          </Tooltip>
        )}
        {tests > 0 && (
          <Toggle
            label={hideTests ? "Show test files" : "Hide test files"}
            pressed={hideTests}
            glyph="testsOff"
            onChange={(on) => void setHideTests(on)}
          />
        )}
        {files.length > 0 && (
          <span className="code-pr-wide-only">
            <Toggle
              label={treeOpen ? "Hide file tree" : "Show file tree"}
              pressed={treeOpen}
              glyph="fileTree"
              onChange={setTreeOpen}
            />
          </span>
        )}
      </div>
    </div>
  );

  const reads = cursors.map((cursor) => (
    <PageRead
      key={`${cursor ?? ""}|${tries}`}
      cursor={cursor}
      head={detail.head}
      commit={commit}
      whitespace={whitespace}
      active={active}
      land={land}
    />
  ));
  const again = () => {
    void refresh.run(at);
    setLanded(new Map());
    setTries((count) => count + 1);
  };

  let body: ReactNode;
  if (firstPage?.page === undefined) {
    const failure = firstPage?.failure ?? firstPage?.problem;
    body =
      failure != null ? (
        <Unavailable failure={failure} again={again} />
      ) : (
        <ListState tone="loading">Loading pull request diff...</ListState>
      );
  } else if (files.length === 0 && next === null && ordered.length === 0)
    body = (
      <p className="code-pr-code-empty">
        {commit === null
          ? "This pull request has no file changes."
          : "This commit has no file changes."}
      </p>
    );
  else
    body = (
      <div className="code-pr-code-files">
        {files.map((file) => (
          <CodeFile
            key={file.path}
            file={file}
            head={detail.head}
            commit={commit}
            folded={folded(file.path)}
            fold={(value) => setChoices((before) => new Map(before).set(file.path, value))}
            viewedBox={
              viewing && (marksKnown || ticks.hasPress(file.path)) ? (
                <ViewedToggle
                  path={file.path}
                  viewed={ticks.isViewed(file.path)}
                  stale={ticks.isStale(file.path)}
                  press={
                    // Code keeps Bitbucket's marks with the head's revision of
                    // each file: a commit's diff shows another, so it only shows them.
                    commit !== null && viewedStore === "environment"
                      ? undefined
                      : (viewed, range) => press(file, viewed, range)
                  }
                />
              ) : null
            }
            threads={
              commit === null
                ? threads.filter((thread) => thread.path === file.path && placed.has(thread.id))
                : []
            }
            pending={commit === null ? pending.filter((comment) => comment.path === file.path) : []}
            draft={{
              canPick,
              ranges: review.rangeComment === true,
              picked: draft?.path === file.path ? draft.picked : null,
              pick: (chosen) => {
                reviewStore.setEditing(key, null);
                setDraft(chosen === null ? null : { path: file.path, picked: chosen });
              },
            }}
            readable={readable}
            layout={layout}
            wrap={wrap}
            colors={colors}
          />
        ))}
        {(next !== null || lastFailed) && (
          <div ref={sentinel} className="code-pr-code-more" role="status">
            {lastFailed ? (
              <>
                <span>The rest of this diff could not be loaded.</span>
                <Button size="xs" onClick={again}>
                  Retry
                </Button>
              </>
            ) : cursors.length > loadedPages.length ? (
              "Loading more files..."
            ) : null}
          </div>
        )}
      </div>
    );

  return (
    <div className="code-pr-code">
      {reads}
      {toolbar}
      <Elsewhere threads={commit === null ? elsewhere : threads} more={more} />
      {older.length > 0 && (
        <section className="code-pr-older" aria-label="Line comments written before the last push">
          {older.map((comment) => (
            <PendingCard
              key={comment.id}
              comment={comment}
              older={`${comment.path}:${anchorOf(comment.position).line}`}
              discard={() => reviewStore.remove(key, comment.id)}
            />
          ))}
        </section>
      )}
      <div className="code-pr-code-main">
        <div
          ref={(node) => {
            scrollRef.current = node;
            scroller(node);
          }}
          className="code-pr-code-scroll"
        >
          {body}
        </div>
        {treeOpen && files.length > 0 && (
          <aside className="code-pr-code-tree" aria-label={`Pull request #${ref.number} files`}>
            <FileTree
              paths={paths}
              viewed={new Set(paths.filter((path) => ticks.isViewed(path)))}
              pick={showFile}
            />
            {next !== null && (
              <div className="code-pr-code-tree-foot">
                <Button
                  size="xs"
                  disabled={cursors.length > loadedPages.length && !lastFailed}
                  onClick={() => (lastFailed ? again() : loadNext())}
                >
                  {lastFailed
                    ? "Retry"
                    : cursors.length > loadedPages.length
                      ? "Loading more files..."
                      : "Load more files"}
                </Button>
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
