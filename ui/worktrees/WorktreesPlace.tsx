// The Worktrees list: every worktree Code has on disk, subagents' own among
// them, with where its folder stands now (Active, or Kept after settling) and
// its changes, read from Git as the list opens; what settling and cleanup do
// is its details, on hover. One its thread's settling kept can be deleted
// now, by what was shown.
import { type PlaceProps, useCall, useNavigate, useRead } from "@matter/sdk/window";
import { Button, ListState, ProblemNotice, TextField, Tooltip } from "@matter/ui";
import { useContext, useState } from "react";
import { threadsService, type WorktreeRow } from "../../src/threads/service.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { ClientContext } from "../client.ts";
import { Frame } from "../Frame.tsx";
import type { views } from "../views.ts";
import { deletable, matchingWorktrees, settlingWords, sizeWords, statusWords } from "./words.ts";

/** A worktree's size, which a large one takes a while to say: read after its row shows. */
function Size({ row }: { row: WorktreeRow }) {
  const size = useRead(threadsService.worktreeSize, { membershipId: row.membershipId });
  const words =
    size.kind === "ready" && size.value !== null
      ? sizeWords(size.value.bytes, size.value.complete)
      : null;
  return words === null ? null : <span>{words}</span>;
}

export function Row({
  row,
  open,
  again,
}: {
  row: WorktreeRow;
  open: () => void;
  again: () => void;
}) {
  const remove = useCall(threadsService.removeKeptWorktree);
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
            <Size row={row} />
          </p>
        </div>
        {facts._tag === "read" && deletable(row.kept, facts, row.subagent !== undefined) && (
          <div className="code-actions">
            <Button
              size="sm"
              variant="danger"
              busy={remove.busy}
              onClick={() => {
                void remove
                  .run({ membershipId: row.membershipId, revision: facts.revision })
                  .then(again);
              }}
            >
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
  const fromContext = useContext(ClientContext);
  const client = props.client ?? fromContext;
  const list = useRead(threadsService.worktrees);
  const [query, setQuery] = useState("");
  const rows = list.kind === "ready" ? list.value : "last" in list ? list.last : undefined;
  const shown = rows === undefined ? undefined : matchingWorktrees(rows, query);
  return (
    <Frame at={{ place: "worktrees" }} navigate={navigate}>
      <header className="code-head">
        <h2>Worktrees</h2>
        {/* A search once the list is longer than a glance. */}
        {rows !== undefined && rows.length > SEARCHED_FROM && (
          <TextField
            type="search"
            size="sm"
            className="code-worktrees-search"
            aria-label="Search worktrees"
            placeholder="Search worktrees"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        )}
        <Button
          size="sm"
          variant="ghost"
          className="code-head-end"
          onClick={() => void client?.openSettings("storage")}
        >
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
      </header>
      <p className="code-hint">
        The folder each thread and subagent works in. A clean one goes when its thread settles.
      </p>
      {list.kind === "failed" && <ProblemNotice problem={list.problem} />}
      {rows === undefined ? (
        list.kind === "loading" && <ListState tone="loading">Reading the worktrees…</ListState>
      ) : rows.length === 0 ? (
        <ListState>No worktrees yet. A thread in a repository gets one when it starts.</ListState>
      ) : shown?.length === 0 ? (
        <ListState>No worktree matches “{query.trim()}”.</ListState>
      ) : (
        <ul className="code-list" aria-label="Worktrees">
          {shown?.map((row) => (
            <Row
              key={row.membershipId}
              row={row}
              again={list.again}
              open={() => navigate("thread", { id: row.threadId })}
            />
          ))}
        </ul>
      )}
    </Frame>
  );
}
