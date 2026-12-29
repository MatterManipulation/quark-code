// The thread's history: every point, newest first, each with what puts the
// files back as they were then, and each turn's end that kept none, with why. Matter's card shows what a restore changes
// before anything is written.
import { useCall, useLive, useRead } from "@matter/sdk/window";
import { Button, ListState, ProblemNotice, relativeTime, useNow } from "@matter/ui";
import { useState } from "react";
import type { RestoreTarget } from "../../src/domain/checkpoints/targets.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { reviewService } from "../../src/review/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { useReadAgainAt, useReviewValue, useThreadMoves } from "./reading.ts";
import { type HistoryRow, historyRows } from "./turns.ts";

export function History({ thread }: { thread: Thread }) {
  const moves = useThreadMoves(thread);
  const read = useRead(reviewService.history, { threadId: thread.id });
  const turns = useRead(reviewService.turns, { threadId: thread.id });
  useReadAgainAt(moves, read);
  useReadAgainAt(moves, turns);
  const points = useReviewValue(reviewService.history, { threadId: thread.id }, read);
  const turnList = useReviewValue(reviewService.turns, { threadId: thread.id }, turns);
  if (read.kind === "failed") return <ProblemNotice problem={read.problem} />;
  if (turns.kind === "failed") return <ProblemNotice problem={turns.problem} />;
  if (points === undefined || turnList === undefined)
    return <ListState tone="loading">Reading the history…</ListState>;
  const rows = historyRows(points, turnList);
  if (rows.length === 0)
    return <ListState>No checkpoint yet: one is kept as each turn ends.</ListState>;
  return (
    <ol className="code-history" aria-label="History">
      {rows.map((row) =>
        row.point === null ? (
          <NoPoint key={`missed-${row.label}`} row={row} />
        ) : (
          <Point key={row.point} thread={thread} row={{ ...row, point: row.point }} />
        ),
      )}
    </ol>
  );
}

/** A turn's end that kept no checkpoint: what happened, with nothing to do. */
function NoPoint({ row }: { row: HistoryRow }) {
  return (
    <li className="code-history-point">
      <Head row={row} />
      <p className="code-hint">No checkpoint was kept: {row.missed}</p>
    </li>
  );
}

/** A row's name on one line with its time at the end; under it, quietly, what
 * the turn changed and whether the files are as they were then. */
function Head({ row }: { row: HistoryRow }) {
  const now = useNow();
  return (
    <div className="code-history-head">
      <span className="code-history-label code-truncate" title={row.label}>
        {row.label}
      </span>
      <time className="code-history-time" dateTime={new Date(row.at).toISOString()}>
        {relativeTime(row.at, now)}
      </time>
    </div>
  );
}

/** What a row says under its name: its changes, and Now where the files are. */
function Facts({ row }: { row: HistoryRow }) {
  if (row.facts === null && !row.now) return <span />;
  return (
    <span className="code-history-facts">
      {row.facts}
      {row.facts !== null && row.now ? " · " : ""}
      {row.now && <span className="code-history-now">Now</span>}
    </span>
  );
}

function Point({ thread, row }: { thread: Thread; row: HistoryRow & { readonly point: number } }) {
  const restore = useCall(reviewService.restore);
  const titles = useLive(repositoriesService.repositories);
  // Continue after this turn asks how: its choices take Restore's room.
  const [asked, setAsked] = useState(false);
  const choosing = asked && row.edit;
  const run = (target: RestoreTarget) => void restore.run({ threadId: thread.id, target });
  // With several repositories in it, each can go back alone.
  const alone = row.repositories.length > 1 ? row.repositories : [];
  return (
    <li className="code-history-point">
      <Head row={row} />
      <div className="code-history-controls">
        <Facts row={row} />
        {/* The files are already as they were at Now: nothing to restore. */}
        <div className="code-actions code-history-actions">
          {!row.now && !choosing && (
            <Button
              size="xs"
              busy={restore.busy}
              onClick={() => run({ kind: "thread", point: row.point })}
            >
              Restore…
            </Button>
          )}
          {(choosing ? [] : alone).map((repository) => (
            <Button
              key={repository}
              size="xs"
              variant="ghost"
              busy={restore.busy}
              onClick={() => run({ kind: "repository", repository, point: row.point })}
            >
              Restore {titles.find((each) => each.id === repository)?.title ?? "it"} only…
            </Button>
          ))}
          {row.edit && (
            <EditFromHere
              thread={thread}
              point={row.point}
              choosing={choosing}
              setChoosing={setAsked}
            />
          )}
        </div>
      </div>
      <ProblemNotice problem={shown(restore.problem)} />
    </li>
  );
}

/** A failure as a row shows it: none for the person's own no on the card. */
const shown = <P extends { readonly code?: string }>(problem: P | undefined) =>
  problem?.code === "DECLINED" ? undefined : problem;

/** The conversation back to the end of this turn, with the files or without:
 * Matter's card says which before anything changes. */
function EditFromHere({
  thread,
  point,
  choosing,
  setChoosing,
}: {
  thread: Thread;
  point: number;
  choosing: boolean;
  setChoosing: (choosing: boolean) => void;
}) {
  const edit = useCall(reviewService.editFrom);
  const run = async (files: boolean) => {
    const ran = await edit.run({ threadId: thread.id, point, files });
    if (ran.ok) setChoosing(false);
  };
  return (
    <>
      {choosing ? (
        <>
          <span className="code-hint">Continue after this turn:</span>
          <Button size="xs" variant="primary" busy={edit.busy} onClick={() => void run(true)}>
            With the files…
          </Button>
          <Button size="xs" busy={edit.busy} onClick={() => void run(false)}>
            Conversation only…
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setChoosing(false)}>
            Cancel
          </Button>
        </>
      ) : (
        <Button size="xs" variant="ghost" onClick={() => setChoosing(true)}>
          Continue after this turn…
        </Button>
      )}
      <ProblemNotice problem={shown(edit.problem)} />
    </>
  );
}
