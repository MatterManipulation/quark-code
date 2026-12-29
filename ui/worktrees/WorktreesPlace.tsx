// The Worktrees list: every worktree Code has on disk, subagents' own among
// them, with where its folder stands now (Active, or Kept after settling) and
// its changes, read from Git as the list opens; what settling and cleanup do
// is its details, on hover. One its thread's settling kept can be deleted
// now, by what was shown.
import { type PlaceProps, useCall, useNavigate, useRead } from "@matter/sdk/window";
import {
  ActionMenu,
  Button,
  ListState,
  ProblemNotice,
  SearchField,
  TextField,
  Tooltip,
  useActionMenu,
  useCompact,
  WindowDock,
} from "@matter/ui";
import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { threadsService, type WorktreeRow } from "../../src/threads/service.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { ClientContext } from "../client.ts";
import { Frame } from "../Frame.tsx";
import type { views } from "../views.ts";
import "./phone.css";
import {
  changeWords,
  deletable,
  matchingWorktrees,
  settlingWords,
  shortChangeWords,
  sizeWords,
  statusWords,
} from "./words.ts";

/** Maximum concurrent worktree size disk-walk reads at once. */
const SIZES_AT_ONCE = 4;

/** A worktree's size, which a large one takes a while to say: read after its
 * row shows, bounded so opening a long list doesn't walk every worktree at once. */
function Size({
  row,
  active,
  onSettled,
}: {
  row: WorktreeRow;
  active: boolean;
  onSettled?: ((membershipId: string) => void) | undefined;
}) {
  const size = useRead(
    threadsService.worktreeSize,
    active ? { membershipId: row.membershipId } : undefined,
  );
  const settled = active && (size.kind === "ready" || size.kind === "failed");
  useEffect(() => {
    if (settled) onSettled?.(row.membershipId);
  }, [settled, onSettled, row.membershipId]);
  const words =
    size.kind === "ready" && size.value !== null
      ? sizeWords(size.value.bytes, size.value.complete)
      : null;
  return words === null ? null : <span>{words}</span>;
}

/** Delete now on a kept worktree, bound to the revision its row showed;
 * the list is read again after. */
function useDeleteNow(row: WorktreeRow, again: () => void) {
  const remove = useCall(threadsService.removeKeptWorktree);
  return {
    busy: remove.busy,
    problem: remove.problem,
    press: () => {
      if (row.facts._tag !== "read" || row.facts.revision === undefined) return;
      void remove.run({ membershipId: row.membershipId, revision: row.facts.revision }).then(again);
    },
  };
}

/** It has Delete now: its thread settled and kept it for its work, or it is a
 * settled thread's subagent's. */
const isKept = (row: WorktreeRow) =>
  row.facts._tag === "read" && deletable(row.kept, row.facts, row.subagent !== undefined);

/** A worktree on a phone, in a card of its group: its title, why it is kept
 * in the warning's colour, its subagent, then quietly where it is and its
 * size; the row opens its thread. Delete now, or how many files it changes,
 * at its end. */
function PhoneRow({
  row,
  open,
  again,
  readSize,
  onSizeSettled,
}: {
  row: WorktreeRow;
  open: () => void;
  again: () => void;
  readSize: boolean;
  onSizeSettled: (membershipId: string) => void;
}) {
  const remove = useDeleteNow(row, again);
  const { facts } = row;
  const kept = isKept(row);
  const short = facts._tag === "read" && !kept ? shortChangeWords(facts) : null;
  return (
    <li className="code-wt-row">
      <div className="code-wt-line">
        <button type="button" className="code-wt-open" onClick={open}>
          <span className="code-wt-title">{row.title}</span>
          {facts._tag === "read" && kept && (
            <span
              className="code-wt-why"
              title={[settlingWords(row.kept, facts), row.cleanup].filter(Boolean).join(" ")}
            >
              {changeWords(facts)}
            </span>
          )}
          {row.subagent !== undefined && (
            <span className="code-wt-meta">Subagent · {row.subagent}</span>
          )}
          <span className="code-wt-meta code-wt-where">
            <span className="code-wt-repository">{row.repository}</span>
            <span className="code-wt-branch">{row.branch}</span>
            <Size row={row} active={readSize} onSettled={onSizeSettled} />
          </span>
        </button>
        {kept ? (
          <Button
            size="sm"
            variant="danger"
            className="code-wt-delete"
            busy={remove.busy}
            onClick={remove.press}
          >
            Delete now
          </Button>
        ) : (
          short !== null &&
          facts._tag === "read" && (
            <span
              className="code-wt-count"
              title={[changeWords(facts), settlingWords(row.kept, facts), row.cleanup]
                .filter(Boolean)
                .join(". ")}
            >
              {short}
            </span>
          )
        )}
      </div>
      {facts._tag !== "read" && (
        <>
          <pre className="code-reason">{facts.failure.reason}</pre>
          {facts.failure.guidance !== undefined && (
            <p className="code-hint">{facts.failure.guidance}</p>
          )}
        </>
      )}
      <ProblemNotice problem={remove.problem} />
    </li>
  );
}

export function Row({
  row,
  open,
  again,
  readSize = true,
  onSizeSettled,
}: {
  row: WorktreeRow;
  open: () => void;
  again: () => void;
  readSize?: boolean;
  onSizeSettled?: (membershipId: string) => void;
}) {
  const remove = useDeleteNow(row, again);
  const { facts } = row;
  return (
    <li className="code-row code-worktree-row">
      <div className="code-row-main">
        {/* The thread names a worktree: its repository is often every row's. */}
        <div className="code-row-text">
          <h3 className="code-row-title code-worktree-title" title={row.title}>
            <Button variant="link" className="code-worktree-open" onClick={open}>
              {row.title}
            </Button>
          </h3>
          <p className="code-worktree-facts">
            <span>{row.repository}</span>
            <span className="code-worktree-branch" title={row.branch}>
              {row.branch}
            </span>
            {row.subagent !== undefined && <span>Subagent · {row.subagent}</span>}
            {facts._tag === "read" && (
              <span title={[settlingWords(row.kept, facts), row.cleanup].filter(Boolean).join(" ")}>
                {statusWords(row.kept, facts)}
              </span>
            )}
            <Size row={row} active={readSize} onSettled={onSizeSettled} />
          </p>
        </div>
        {facts._tag === "read" && deletable(row.kept, facts, row.subagent !== undefined) && (
          <div className="code-actions">
            <Button size="sm" variant="danger" busy={remove.busy} onClick={remove.press}>
              Delete now
            </Button>
          </div>
        )}
      </div>
      {facts._tag !== "read" && (
        <>
          <pre className="code-reason">{facts.failure.reason}</pre>
          {facts.failure.guidance !== undefined && (
            <p className="code-hint">{facts.failure.guidance}</p>
          )}
        </>
      )}
      <ProblemNotice problem={remove.problem} />
    </li>
  );
}

/** How many worktrees the list holds before it offers a search. */
const SEARCHED_FROM = 6;

/** Matter hands a place its client; a test's window gives it by context. */
export function WorktreesPlace(props: Partial<PlaceProps<typeof views, "worktrees">> = {}) {
  const navigate = useNavigate<typeof views>();
  const compact = useCompact();
  const more = useActionMenu();
  const fromContext = useContext(ClientContext);
  const client = props.client ?? fromContext;
  const list = useRead(threadsService.worktrees);
  const [query, setQuery] = useState("");
  const rows = list.kind === "ready" ? list.value : "last" in list ? list.last : undefined;
  // On a phone, the kept ones first: their sizes are read first too.
  const shown = useMemo(() => {
    if (rows === undefined) return undefined;
    const found = matchingWorktrees(rows, query);
    return compact ? [...found.filter(isKept), ...found.filter((row) => !isKept(row))] : found;
  }, [rows, query, compact]);
  const [sized, setSized] = useState<ReadonlySet<string>>(() => new Set());
  const onSizeSettled = useCallback((membershipId: string) => {
    setSized((was) => (was.has(membershipId) ? was : new Set([...was, membershipId])));
  }, []);
  const reading = useMemo(() => {
    const allowed = new Set<string>();
    if (shown === undefined) return allowed;
    let inFlight = 0;
    for (const row of shown) {
      if (sized.has(row.membershipId)) {
        allowed.add(row.membershipId);
      } else if (inFlight < SIZES_AT_ONCE) {
        allowed.add(row.membershipId);
        inFlight++;
      }
    }
    return allowed;
  }, [shown, sized]);
  const rowOf = (row: WorktreeRow) => {
    const props = {
      row,
      again: list.again,
      readSize: reading.has(row.membershipId),
      onSizeSettled,
      open: () => navigate("thread", { id: row.threadId }),
    };
    return compact ? (
      <PhoneRow key={row.membershipId} {...props} />
    ) : (
      <Row key={row.membershipId} {...props} />
    );
  };
  const kept = compact ? (shown?.filter(isKept) ?? []) : [];
  const inUse = compact ? (shown?.filter((row) => !isKept(row)) ?? []) : [];
  return (
    <Frame
      at={{ place: "worktrees" }}
      navigate={navigate}
      // A phone has no title or head: the search and the rest at the thumb.
      head={
        compact ? undefined : (
          <>
            <h2>Worktrees</h2>
            {/* A search once the list is longer than a glance. */}
            {rows !== undefined && rows.length > SEARCHED_FROM && (
              <TextField
                type="search"
                size="sm"
                className="code-head-search"
                aria-label="Search worktrees"
                placeholder="Search worktrees"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            )}
            <Button size="sm" variant="ghost" onClick={() => void client?.openSettings("storage")}>
              Cleanup settings
            </Button>
            <Tooltip label="Refresh">
              <Button
                variant="ghost"
                icon={<ChromeIcon name="refresh" />}
                aria-label="Refresh"
                busy={list.kind === "loading"}
                onClick={list.again}
              />
            </Tooltip>
          </>
        )
      }
    >
      {compact ? (
        <WindowDock label="Search worktrees">
          <SearchField
            variant="quiet"
            label="Search worktrees"
            placeholder="Search worktrees"
            value={query}
            onValue={setQuery}
          />
          <Button
            {...more.button}
            variant="ghost"
            className="code-wt-more"
            icon={<ChromeIcon name="more" />}
            aria-label="More"
            active={more.open}
          />
          <ActionMenu
            menu={more}
            label="More"
            groups={
              more.open
                ? [
                    [
                      // Only Refresh waits while the list is read.
                      {
                        label: "Refresh",
                        disabled: list.kind === "loading" ? "Reading the worktrees…" : false,
                        onSelect: list.again,
                      },
                      {
                        label: "Cleanup settings",
                        onSelect: () => void client?.openSettings("storage"),
                      },
                    ],
                  ]
                : []
            }
          />
        </WindowDock>
      ) : (
        <p className="code-hint">
          The folder each thread and subagent works in. A clean one goes when its thread settles.
        </p>
      )}
      {list.kind === "failed" && <ProblemNotice problem={list.problem} />}
      {rows === undefined ? (
        list.kind === "loading" && <ListState tone="loading">Reading the worktrees…</ListState>
      ) : rows.length === 0 ? (
        <ListState>No worktrees yet. A thread in a repository gets one when it starts.</ListState>
      ) : shown?.length === 0 ? (
        <ListState>No worktree matches “{query.trim()}”.</ListState>
      ) : compact ? (
        // A group with nothing in it isn't drawn.
        <div className="code-wt-groups">
          {kept.length > 0 && (
            <section aria-labelledby="code-wt-kept">
              <h2 id="code-wt-kept" className="code-wt-head">
                Kept after settling
              </h2>
              <ul className="code-wt-rows">{kept.map(rowOf)}</ul>
            </section>
          )}
          {inUse.length > 0 && (
            <section aria-labelledby="code-wt-in-use">
              <h2 id="code-wt-in-use" className="code-wt-head">
                In use
              </h2>
              <ul className="code-wt-rows">{inUse.map(rowOf)}</ul>
            </section>
          )}
        </div>
      ) : (
        <ul className="code-list" aria-label="Worktrees">
          {shown?.map(rowOf)}
        </ul>
      )}
    </Frame>
  );
}
