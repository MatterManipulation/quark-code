// On a phone, what the thread has changed, as one row after the last answer,
// which opens Changes. It makes and holds Changes' own calls, so both show one
// answer: read as the thread opens, after each turn and each check of its
// worktrees (a commit, a merge, a restore), with the conversation in sight.
// While it reads, or can't, there is no row.
import { useRead, useSetting } from "@matter/sdk/window";
import { HandRow, Icon, useInHand, useSidebar, useWindowInSight } from "@matter/ui";
import { useCallback, useEffect, useState } from "react";
import { reviewService } from "../../src/review/service.ts";
import { settings } from "../../src/service.ts";
import type { Membership, Thread } from "../../src/stored/threads.ts";
import { Lines } from "../git/Mark.tsx";
import { useReviewValue, useThreadMoves } from "../review/reading.ts";
import { filesWords, statOf } from "../review/stat.ts";
import { useStat } from "../review/use-stat.ts";
import { Part, useCountsArrived } from "./arrived.tsx";
import { useThreadLocation } from "./location.tsx";

const NOTHING = statOf([], false, () => false, false);
type Counted = Readonly<Record<string, typeof NOTHING | null>>;

/** Hands up one repository's count, null while it isn't known. It draws nothing. */
function Count(props: {
  thread: Thread;
  input: { threadId: Thread["id"]; membershipId: Membership["id"] };
  resting: boolean;
  report: (counted: Counted) => void;
}) {
  const { thread, input, resting, report } = props;
  const inSight = useWindowInSight();
  const [held, setHeld] = useState<"none" | "read" | "old">("none");
  const moves = useThreadMoves(thread);
  const [readAt, setReadAt] = useState(moves);
  if (held === "read" && (!resting || readAt !== moves)) setHeld("old");
  const read = useRead(reviewService.thread, held === "none" ? undefined : input);
  const { again } = read;
  const reading = read.kind === "loading";
  useEffect(() => {
    if (!resting || !inSight || held === "read" || reading) return;
    setHeld("read");
    setReadAt(moves);
    if (held === "old") again();
  }, [resting, inSight, held, reading, moves, again]);
  const kept = useReviewValue(reviewService.thread, input, read)?.[0]?.shown;
  const shown = held === "none" ? undefined : kept;
  const [hidden] = useSetting(settings.diffWhitespace);
  const [hideTests] = useSetting(settings.diffHideTests);
  const comparison = shown?._tag === "compared" ? shown.comparison : undefined;
  const view = { whitespace: hidden ? "hidden" : "shown", hideTests } as const;
  const { stat = null } = useStat(input.threadId, comparison, view);
  const now = comparison || shown?._tag === "failed" ? stat : NOTHING;
  const known = held === "read" && read.kind === "ready" ? now : null;
  // By value: each draw adds the files up anew.
  const said = JSON.stringify({ [input.membershipId]: known });
  useEffect(() => report(JSON.parse(said)), [report, said]);
  return null;
}

/** The row, once every repository is counted and something changed, and what counts them. */
export function useChangedCard(thread: Thread, resting: boolean) {
  const { id: threadId, repositories } = thread;
  const hand = useInHand();
  const { showEndPanel } = useSidebar();
  const { change } = useThreadLocation();
  const [counted, setCounted] = useState<Counted>({});
  const report = useCallback((now: Counted) => setCounted((all) => ({ ...all, ...now })), []);
  if (!hand) return {};
  const stats = repositories.flatMap(({ id }) => counted[id] ?? []);
  const sum = (of: "files" | "additions" | "deletions") => stats.reduce((n, at) => n + at[of], 0);
  const files = { files: sum("files"), more: stats.some(({ more }) => more) };
  const card = stats.length === repositories.length && files.files > 0 && (
    <HandRow
      className="code-changed-card"
      icon={<Icon name="fileDiff" />}
      name={`${filesWords(files)} changed`}
      value={
        <span className="code-details-lines">
          <Lines additions={sum("additions")} deletions={sum("deletions")} />
        </span>
      }
      onClick={() => {
        change?.({ panel: "changes", held: undefined, comparison: undefined });
        showEndPanel();
      }}
    />
  );
  const counts = repositories.map(({ id: membershipId }) => (
    <Count key={membershipId} {...{ thread, input: { threadId, membershipId }, resting, report }} />
  ));
  return { card, counts: <Part waits={useCountsArrived}>{counts}</Part> };
}
