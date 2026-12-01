// Since your review: what changed after the point the person last marked
// reviewed, to the latest point, and Mark reviewed to move that point up to
// the latest one shown.
import { useCall, useRead } from "@matter/sdk/window";
import { Button, ListState, ProblemNotice, relativeTime, useNow } from "@matter/ui";
import { reviewService } from "../../src/review/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { useReadAgainAt, useReviewValue, useThreadMoves } from "./reading.ts";
import { Sections, type View } from "./Sections.tsx";

export function SinceReview({ thread, view }: { thread: Thread; view: View }) {
  const read = useRead(reviewService.sinceReview, { threadId: thread.id });
  const moves = useThreadMoves(thread);
  useReadAgainAt(moves, read);
  const since = useReviewValue(reviewService.sinceReview, { threadId: thread.id }, read);
  const mark = useCall(reviewService.markReviewed);
  const now = useNow();
  if (read.kind === "failed") return <ProblemNotice problem={read.problem} />;
  if (since === undefined) return <ListState tone="loading">Reading the changes…</ListState>;
  if (since.latest === null)
    return <ListState>No checkpoint yet: one is kept as each turn ends.</ListState>;
  const { latest } = since;
  const reviewedUpToNow = since.reviewed?.point === latest;
  return (
    <>
      <div className="code-review-turn">
        <span>
          {since.reviewed === null
            ? "Everything since the thread began."
            : `Since you marked it reviewed ${relativeTime(since.reviewed.at, now)}.`}
        </span>
        <Button
          size="xs"
          busy={mark.busy}
          disabled={reviewedUpToNow}
          onClick={() =>
            void mark.run({ threadId: thread.id, point: latest }).then((ran) => {
              if (ran.ok) read.again();
            })
          }
        >
          Mark reviewed
        </Button>
      </div>
      <ProblemNotice problem={mark.problem} />
      <Sections
        thread={thread}
        sections={since.sections}
        view={view}
        again={read.again}
        nothing="Nothing changed since your review."
      />
    </>
  );
}
