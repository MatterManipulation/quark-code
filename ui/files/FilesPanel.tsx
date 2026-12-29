// A thread's Files, in its side panel: its folder, a folder read when it is
// opened, and a file shown read-only (text with the diff's colours, an image
// as one, anything else said for what it is), at a line when a path in the
// agent's answer named one. Read again when the panel opens and when a turn
// of the thread's agent ends; nothing polls.
import { problemOf } from "@matter/sdk";
import { useCall, useHere, useLive, useRead } from "@matter/sdk/window";
import {
  Button,
  Icon,
  ListState,
  ProblemNotice,
  Switch,
  Tooltip,
  useCompact,
  useSidebar,
} from "@matter/ui";
import { memo, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { openInService } from "../../src/around/service.ts";
import { filesService } from "../../src/files/service.ts";
import { threadListService } from "../../src/list/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { useRemoteFile } from "../around/remote.tsx";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { ClientContext } from "../client.ts";
import { highlight, languageOf } from "../diff/highlight.ts";
import { sharedPrefix, splitName } from "../git/switcher.ts";
import { MiddleTruncate } from "../middle.tsx";
import { useReadAgainAt } from "../review/reading.ts";
import { useThreadLocation } from "../thread/location.tsx";
import "../review/review.css";
import "./files.css";
import { entryWords, pathIn, sizeWords } from "./shown.ts";

/** A file a path in the agent's answer named: its place in the thread's
 * folder, its line, and which click asked, so the same path asked again is
 * shown again. */
export interface ShownFile {
  readonly path: string;
  readonly line: number | undefined;
  readonly asked: number;
}

export function FilesPanel({
  thread,
  shown,
  front = true,
  endSlot = null,
}: {
  thread: Thread;
  shown?: ShownFile | null;
  front?: boolean;
  /** On a compact page, the tabs' row's end: hidden files' button goes there. */
  endSlot?: HTMLElement | null;
}) {
  const compact = useCompact();
  const { change } = useThreadLocation();
  const { endPanelCollapsed } = useSidebar();
  const active = front && !endPanelCollapsed;
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  // Each ask shows its file, over whatever the panel showed.
  useEffect(() => {
    if (shown) setOpen(shown.path);
  }, [shown]);
  // Each ended turn reads again what the panel shows (a remount wouldn't:
  // Matter keeps a read's last answer for its input).
  const ended = useLive(threadListService.turns, (all) => {
    const turn = all[thread.agentKey];
    return String(turn?._tag === "done" ? turn.at : 0);
  });
  const back = (
    <Tooltip label="Back to files">
      <Button
        size="sm"
        variant="ghost"
        icon={<ChromeIcon name="back" />}
        aria-label="Back to files"
        onClick={() => {
          setOpen(null);
          change?.({ file: undefined, line: undefined });
        }}
      />
    </Tooltip>
  );
  // On a phone: no bar. Hidden files is an eye at the tabs' end while the
  // folder shows, saying what a press does; Back is in the file's own row.
  const eye = (
    <Tooltip label={hidden ? "Hide hidden files" : "Show hidden files"}>
      <Button
        variant="ghost"
        className="code-files-eye"
        icon={<Icon name={hidden ? "show" : "hide"} />}
        aria-label={hidden ? "Hide hidden files" : "Show hidden files"}
        onClick={() => setHidden(!hidden)}
      />
    </Tooltip>
  );
  return (
    <section className="code-review code-files" aria-label="Files">
      {compact ? (
        front && open === null && endSlot !== null && createPortal(eye, endSlot)
      ) : (
        <div className="code-review-bar">
          {open !== null && back}
          {open === null && (
            <span className="code-review-toggle">
              <span aria-hidden="true">Hidden files</span>
              <Switch label="Hidden files" checked={hidden} onChange={setHidden} />
            </span>
          )}
        </div>
      )}
      <div className="code-review-body">
        {open === null ? (
          <div className="code-files-tree" role="tree" aria-label="The thread's folder">
            <Folder
              thread={thread}
              path=""
              depth={0}
              hidden={hidden}
              ended={ended}
              active={active}
              pick={(file) => {
                setOpen(file);
                change?.({ panel: "files", file, line: undefined });
              }}
            />
          </div>
        ) : (
          <FileShown
            thread={thread}
            path={open}
            ended={ended}
            active={active}
            at={shown?.path === open ? shown : undefined}
            back={compact ? back : undefined}
          />
        )}
      </div>
    </section>
  );
}

function Folder({
  thread,
  path,
  depth,
  hidden,
  ended,
  active,
  pick,
}: {
  thread: Thread;
  path: string;
  depth: number;
  hidden: boolean;
  /** When the agent's last turn ended: read again then. */
  ended: string;
  active: boolean;
  pick(path: string): void;
}) {
  const listed = useRead(filesService.folder, { threadId: thread.id, path, hidden });
  useReadAgainAt(ended, listed, active);
  const [expanded, setExpanded] = useState<ReadonlyMap<string, boolean>>(new Map());
  // A repository's worktree at the top is named as the switcher names it:
  // its own part, cut in its middle so the end that tells it apart stays.
  const titles = useLive(repositoriesService.repositories);
  const titleOf = (repositoryId: string) =>
    titles.find((each) => each.id === repositoryId)?.title ?? "";
  const prefix = sharedPrefix(thread.repositories.map((each) => titleOf(each.repositoryId)));
  const repositoryAt = (name: string) => {
    if (depth !== 0) return undefined;
    const membership = thread.repositories.find((each) => each.folder === name);
    return membership === undefined ? undefined : titleOf(membership.repositoryId) || undefined;
  };
  const indent = { paddingInlineStart: `${10 + depth * 14}px` };
  if (listed.kind === "failed")
    return (
      <div className="code-review-state">
        <ProblemNotice problem={listed.problem} />
        <Button size="sm" onClick={listed.again}>
          Try again
        </Button>
      </div>
    );
  if (listed.kind !== "ready") return <ListState tone="loading">Reading the folder…</ListState>;
  const { entries, more } = listed.value;
  if (entries.length === 0 && depth === 0)
    return <ListState>The thread's folder is empty.</ListState>;
  return (
    <>
      {entries.map((entry) => {
        const at = pathIn(path, entry.name);
        const folder = entry.kind === "folder";
        const isOpen = expanded.get(at) ?? (depth === 0 && entries.length === 1 && folder);
        const words = entryWords(entry);
        const repository = repositoryAt(entry.name);
        return (
          <div key={entry.name} role="none">
            <button
              type="button"
              role="treeitem"
              aria-level={depth + 1}
              aria-expanded={folder ? isOpen : undefined}
              className="code-files-row"
              data-kind={entry.kind}
              title={repository === undefined ? at : `${repository} · ${at}`}
              style={indent}
              onClick={() => {
                if (!folder) return pick(at);
                setExpanded((before) => new Map(before).set(at, !isOpen));
              }}
            >
              {folder ? (
                <Icon name="chevronRight" className="code-icon-small" />
              ) : (
                <span className="code-files-spacer" aria-hidden="true" />
              )}
              {repository === undefined ? (
                <span className="code-files-name">{entry.name}</span>
              ) : (
                <MiddleTruncate
                  text={splitName(repository, prefix).own}
                  className="code-files-name"
                />
              )}
              {words !== null && <span className="code-files-size">{words}</span>}
            </button>
            {folder && isOpen && (
              <Folder
                thread={thread}
                path={at}
                depth={depth + 1}
                hidden={hidden}
                ended={ended}
                active={active}
                pick={pick}
              />
            )}
          </div>
        );
      })}
      {more > 0 && (
        <p className="code-files-more" style={indent}>
          and {more} more
        </p>
      )}
    </>
  );
}

/** Opens the file in the editor chosen in Code's settings, else in the
 * system's app: the same open a diff's path makes. Away from the thread's
 * computer, in an editor on the person's own, over SSH (`remote.tsx`). Its
 * button, none where it can't open, and its failure, which a phone says on
 * a line of its own. */
function useOpenFile(thread: Thread, path: string): { button: ReactNode; notice: ReactNode } {
  const client = useContext(ClientContext);
  const opening = useCall(openInService.openFile);
  // The editor opens on the thread's computer's screen: only for the person at it.
  const here = useHere();
  const remote = useRemoteFile();
  const [problem, setProblem] = useState<{
    readonly message: string;
    readonly guidance?: string;
  }>();
  if (!here && remote === undefined) return { button: null, notice: null };
  const press = () => {
    setProblem(undefined);
    if (remote !== undefined) {
      void remote(path, null).catch((error: unknown) => setProblem(problemOf(error)));
      return;
    }
    void opening.run({ threadId: thread.id, membershipId: null, path }).then((ran) => {
      if (ran.ok && !ran.value.opened)
        client?.openPath(ran.value.path).catch((error: unknown) => setProblem(problemOf(error)));
    });
  };
  return {
    button: (
      <Tooltip label="Open in editor">
        <Button
          size="sm"
          variant="ghost"
          icon={<ChromeIcon name="open" />}
          busy={opening.busy}
          aria-label={`Open ${path} in your editor`}
          onClick={press}
        />
      </Tooltip>
    ),
    notice: <ProblemNotice problem={opening.problem ?? problem} />,
  };
}

const HighlightedFile = memo(function HighlightedFile({
  text,
  path,
  markedAt,
  markedRef,
}: {
  text: string;
  path: string;
  markedAt: number | undefined;
  markedRef: React.RefObject<HTMLSpanElement | null>;
}) {
  const lines = useMemo(() => {
    const language = languageOf(path);
    return text.split("\n").map((line) => highlight(line, language));
  }, [text, path]);
  return (
    <pre className="code-files-text">
      {lines.map((tokens, index) => (
        // Lines have no identity of their own: their place is theirs.
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: a file's lines are its order
          key={index}
          className="code-files-line"
          ref={index + 1 === markedAt ? markedRef : undefined}
          data-marked={index + 1 === markedAt || undefined}
        >
          <span className="code-files-number" aria-hidden="true">
            {index + 1}
          </span>
          {tokens.map((token, at) =>
            token.kind === "plain" ? (
              token.text
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: tokens are a line's order
              <span key={at} className={`code-syntax-${token.kind}`}>
                {token.text}
              </span>
            ),
          )}
          {"\n"}
        </span>
      ))}
    </pre>
  );
});

function FileShown({
  thread,
  path,
  ended,
  active,
  at,
  back,
}: {
  thread: Thread;
  path: string;
  ended: string;
  active: boolean;
  /** The ask that showed it, whose line is marked and scrolled to. */
  at: ShownFile | undefined;
  /** On a phone, Back to files: first in the file's row, with its name, its
   * folder quietly, and Open in editor. */
  back?: ReactNode;
}) {
  const shown = useRead(filesService.file, { threadId: thread.id, path });
  useReadAgainAt(ended, shown, active);
  const marked = useRef<HTMLSpanElement>(null);
  const ready = shown.kind === "ready";
  // Each ask scrolls to its line once, when the file is there and the panel
  // shows: put away, nothing scrolls; the person's own scrolling after stays.
  const { endPanelCollapsed } = useSidebar();
  const scrolled = useRef<ShownFile>(undefined);
  useEffect(() => {
    if (!ready || !at || endPanelCollapsed || scrolled.current === at) return;
    scrolled.current = at;
    marked.current?.scrollIntoView({ block: "center" });
  }, [ready, at, endPanelCollapsed]);
  const markedAt = at?.line;
  const open = useOpenFile(thread, path);
  return (
    <article className="code-files-file" aria-label={path}>
      {back === undefined ? (
        <header className="code-files-head">
          <h3 className="code-files-path">{path}</h3>
          {open.button}
          {open.notice}
        </header>
      ) : (
        <div className="code-files-top">
          <header className="code-files-head" data-phone>
            {back}
            <h3 className="code-files-path" title={path}>
              <span className="code-files-file-name">{path.slice(path.lastIndexOf("/") + 1)}</span>
              {path.includes("/") && (
                <span className="code-files-folder">{path.slice(0, path.lastIndexOf("/"))}</span>
              )}
            </h3>
            {open.button}
          </header>
          {open.notice}
        </div>
      )}
      {shown.kind === "loading" && <ListState tone="loading">Reading the file…</ListState>}
      {shown.kind === "failed" && (
        <div className="code-review-state">
          <ProblemNotice problem={shown.problem} />
          <Button size="sm" onClick={shown.again}>
            Try again
          </Button>
        </div>
      )}
      {shown.kind === "ready" && shown.value._tag === "text" && (
        <>
          <HighlightedFile
            text={shown.value.text}
            path={path}
            markedAt={markedAt}
            markedRef={marked}
          />
          {shown.value.cut && (
            <p className="code-files-more">
              The file is {sizeWords(shown.value.size)}; the rest is in your editor.
            </p>
          )}
        </>
      )}
      {shown.kind === "ready" && shown.value._tag === "image" && (
        <img
          className="code-files-image"
          alt={path}
          src={`data:${shown.value.mediaType};base64,${shown.value.data}`}
        />
      )}
      {shown.kind === "ready" && shown.value._tag === "other" && (
        <ListState>
          {`A ${shown.value.kind}${shown.value.size > 0 ? `, ${sizeWords(shown.value.size)}` : ""}: Open shows it in your editor.`}
        </ListState>
      )}
    </article>
  );
}
