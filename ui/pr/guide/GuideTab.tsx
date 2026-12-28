// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/PullRequestGuideTab.tsx and guide/useReviewGuideWriter.ts.
//
// The PR tab's Guide: no guide yet with Write guide, writing, failed with the
// writer's last words, or T3's tour, under a banner while it is rewritten,
// stale after a push, or failed to rewrite. Reading it is the guide's follow,
// so a run that ends while it shows tells no one. T3's toast for a run that
// couldn't start is a line under its button here: Matter has no toasts.
import { useRead } from "@matter/sdk/window";
import { Button, ListState, ProblemNotice, useWindowInSight } from "@matter/ui";
import { type ReactNode, useContext, useSyncExternalStore } from "react";
import { type PrRef, prKey } from "../../../src/domain/prs/model.ts";
import { guidesService } from "../../../src/guides/service.ts";
import { isStale } from "../../../src/guides/shapes.ts";
import { ClientContext } from "../../client.ts";
import {
  answerOf,
  followRevision,
  prReads,
  readKey,
  useKeptValue,
  usePrReadCache,
} from "../../kept-reads.ts";
import { Glyph } from "../glyphs.tsx";
import { usePrScope } from "../scope.ts";
import { GuideTour } from "./Tour.tsx";
import "./guide.css";

const FAILURE_HINT = "Check the review guide's engine and model.";

/** Asking for a guide: one for the Guide's buttons and the actions menu's
 * Write guide, so a start that failed shows here whichever asked. */
export type GuideWrite = {
  readonly start: () => void;
  readonly busy: boolean;
  readonly problem: { readonly message: string } | undefined;
};

const pageVisible = {
  subscribe: (changed: () => void) => {
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  },
  now: () => document.visibilityState === "visible",
};

/** Holds `seen: true` on `guidesService.guide` only while a write is actively
 * running and the window is in sight/visible, so focus/blur never tears down
 * or re-subscribes the main `GuideTab` read. */
function GuideSeen({ pr, revision }: { pr: PrRef; revision: ReturnType<typeof followRevision> }) {
  const inSight = useWindowInSight();
  const visible = useSyncExternalStore(pageVisible.subscribe, pageVisible.now);
  useRead(guidesService.guide, inSight && visible ? { pr, seen: true, ...revision } : undefined);
  return null;
}

export function GuideTab({
  active,
  write,
  onOpenFile,
  onFinishReview,
}: {
  active: boolean;
  write: GuideWrite;
  onOpenFile: (path: string, line: number | null) => void;
  onFinishReview: (() => void) | null;
}) {
  const { ref } = usePrScope();
  const revision = followRevision(usePrReadCache());
  // Keep the primary read decoupled from `seen` so window focus/blur never
  // tears down and re-subscribes `guides.shown`.
  const read = useRead(
    guidesService.guide,
    active ? { pr: ref, seen: false, ...revision } : undefined,
  );
  const kept = useKeptValue(
    prReads,
    prKey(ref),
    readKey(guidesService.guide.member, revision),
    answerOf(read) ?? undefined,
    undefined,
    true,
    guidesService.guide.member,
  );
  const data = read.kind === "failed" ? undefined : kept;
  const running = write.busy || data?.run?._tag === "Running";
  const seenPresence = active && running ? <GuideSeen pr={ref} revision={revision} /> : null;
  const startFailed =
    write.problem === undefined
      ? undefined
      : { message: "Could not start a review guide", guidance: write.problem.message };
  const writeButton = (label: string, size: "sm" | "xs") => (
    <Button
      size={size}
      disabled={running}
      busy={running}
      icon={<Glyph name="scroll" />}
      onClick={write.start}
    >
      {running ? "Reading the change…" : label}
    </Button>
  );

  if (data === undefined) {
    if (read.kind === "failed")
      return (
        <div className="code-pr-unavailable">
          <p className="code-pr-unavailable-title">Could not read the review guide</p>
          <p className="code-pr-muted">{read.problem.message}</p>
          <Button size="sm" icon={<Glyph name="refresh" />} onClick={read.again}>
            Try again
          </Button>
        </div>
      );
    return <ListState tone="loading">Reading the review guide…</ListState>;
  }

  const guide = data.guide;
  const run = data.run;
  const stale = isStale(data);
  const failure = run?._tag === "Failed" && run.headSha === data.currentHeadSha ? run.detail : null;

  if (guide === null)
    return (
      <div className="code-guide-empty">
        {seenPresence}
        <p className="code-guide-empty-title">
          {running
            ? "Writing a review guide"
            : failure === null
              ? "No review guide yet"
              : "Could not write a review guide"}
        </p>
        <p className="code-pr-muted code-guide-empty-text">
          {running
            ? "An agent is reading the change. A large one takes a few minutes. You can leave; you will be told when it is ready."
            : failure === null
              ? "A guide is a tour of the change: stops through the code in reading order, with the calls only a maintainer can make."
              : FAILURE_HINT}
        </p>
        <span className="code-guide-empty-actions">
          {writeButton(failure === null ? "Write guide" : "Try again", "sm")}
          {failure === null || running ? null : <OpenSettings size="sm" />}
        </span>
        <ProblemNotice problem={startFailed} />
        {failure === null || running ? null : <FailureDetails detail={failure} />}
      </div>
    );

  const banner: ReactNode =
    stale || failure !== null || running || startFailed !== undefined ? (
      <div className="code-guide-banner" data-tone={running ? "info" : "warn"} role="status">
        <Glyph name={running ? "circleDashed" : "alert"} className="code-guide-mark" />
        <div className="code-guide-banner-text">
          {running ? (
            "Rewriting this guide. You will be told when the new one is ready."
          ) : failure === null ? (
            stale ? (
              "Written before the latest push."
            ) : null
          ) : (
            <>
              {`Could not rewrite this guide. ${FAILURE_HINT}`}
              <OpenSettings size="xs" />
              <FailureDetails detail={failure} />
            </>
          )}
          <ProblemNotice problem={startFailed} />
        </div>
        {running ? null : writeButton("Rewrite", "xs")}
      </div>
    ) : null;

  return (
    <>
      {seenPresence}
      <GuideTour
        guide={guide}
        banner={banner}
        active={active}
        onOpenFile={onOpenFile}
        onFinish={onFinishReview}
      />
    </>
  );
}

/** Settings → Review guides, where the engine and model are chosen. */
function OpenSettings({ size }: { size: "sm" | "xs" }) {
  const client = useContext(ClientContext);
  return (
    <Button size={size} variant="ghost" onClick={() => client?.openSettings("guides")}>
      Open Review guide settings
    </Button>
  );
}

function FailureDetails({ detail }: { detail: string }) {
  return (
    <details className="code-guide-details">
      <summary>Technical details</summary>
      <pre>{detail}</pre>
    </details>
  );
}
