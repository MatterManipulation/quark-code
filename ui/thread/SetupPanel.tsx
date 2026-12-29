// One repository's worktree being made, in steps: fetch, the worktree, the
// ignored files, the repository's setup command with what it prints. A
// failure stays here, with the step it stopped at and Try again; commands
// the person hasn't trusted wait here for their yes, and so does any read of
// the thread (the Git button's, the review panel's) refused until they trust
// the repository's own Git settings: this is the one place that says it. On
// a compact page several are one line each, one open at a time.
import { useCall, useComputer, useLive, useRead } from "@matter/sdk/window";
import { Button, Icon, ProblemNotice, useCompact } from "@matter/ui";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { repositoriesService } from "../../src/repositories/service.ts";
import { type Membership, SETUP_STEPS, type Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { useReadAgainAt, useThreadMoves } from "../review/reading.ts";
import {
  needsLook,
  notesOf,
  noteWords,
  outputOf,
  plainOutput,
  STEP_TITLES,
  standingOf,
  standingWords,
  stepNumber,
  trustAsked,
} from "./setup-state.ts";
import { useWaitsForTrust } from "./trust-wait.ts";

/** What the command printed, kept scrolled to its end while it runs. */
function Output({ text, live }: { text: string; live: boolean }) {
  const block = useRef<HTMLPreElement>(null);
  // Follows the output as it grows.
  useEffect(() => {
    if (live && block.current) block.current.scrollTop = block.current.scrollHeight;
  }, [text, live]);
  if (text === "") return null;
  return (
    <pre ref={block} className="code-setup-output">
      {plainOutput(text)}
    </pre>
  );
}

function MembershipSetup({
  thread,
  membership,
  fold,
  shows,
}: {
  thread: Thread;
  membership: Membership;
  /** One of several on a compact page: a line, which opens it. */
  fold: { readonly open: boolean; toggle(): void } | undefined;
  /** Says whether it has something to show. */
  shows: (id: string, shown: boolean) => void;
}) {
  const running = useLive(threadsService.settingUp, (all) => all[membership.id]);
  const row = useLive(repositoriesService.repositories, (rows) =>
    rows.find((each) => each.id === membership.repositoryId),
  );
  const title = row?.title ?? "";
  const standing = standingOf(membership, running);
  const notes = notesOf(membership, running);
  // Trusted since (in the commit dialog, on Repositories): nothing is left to
  // review, only the setup to run. Read only while the setup waits for its
  // commands' trust, so a thread on many repositories asks nothing here.
  const commands = useRead(
    repositoriesService.commandsTrust,
    trustAsked(standing) === "commands" ? { id: membership.repositoryId } : undefined,
  );
  useReadAgainAt(`${useThreadMoves(thread)}:${JSON.stringify(row?.trust)}`, commands);
  const trustedSince = commands.kind === "ready" && commands.value?.trusted === true;
  const changed = commands.kind === "ready" && commands.value?.changed === true;
  const again = useCall(threadsService.runSetup);
  const trust = useCall(repositoriesService.trust);
  const unreached = useComputer()?.reached === false;
  const refused = useWaitsForTrust(thread.id, membership.repositoryId);
  // Restore lives with the repository in the details card, leaving the transcript clear.
  const shown = standing.kind !== "removed" && (needsLook(standing, notes) || refused);
  useLayoutEffect(() => {
    shows(membership.id, shown);
    return () => shows(membership.id, false);
  }, [shows, membership.id, shown]);
  if (!shown) return null;
  const waitedFor = trustAsked(standing);
  const ranLater = waitedFor === "commands" && trustedSince;
  const asked = ranLater ? undefined : (waitedFor ?? (refused ? "settings" : undefined));
  const retry =
    asked !== undefined
      ? undefined
      : ranLater
        ? "Run setup"
        : standing.kind === "failed" || standing.kind === "unmade"
          ? "Try again"
          : standing.kind === "unfinished"
            ? "Run setup"
            : undefined;
  const at = standing.kind === "running" ? stepNumber(standing.step) : 0;
  const [note] = notes;
  const line = ranLater
    ? "Setup not run"
    : standing.kind !== "ready"
      ? standingWords(standing)
      : refused
        ? "Git settings not trusted"
        : note && noteWords(note);
  const body = (
    <>
      {standing.kind === "running" && (
        <ol className="code-setup-steps">
          {SETUP_STEPS.map((step) => {
            const n = stepNumber(step);
            return (
              <li
                key={step}
                data-step={n < at ? "done" : n === at ? "now" : "next"}
                aria-current={n === at ? "step" : undefined}
              >
                {STEP_TITLES[step]}
              </li>
            );
          })}
        </ol>
      )}
      {standing.kind === "failed" && (
        <p className="code-setup-failed" role="alert">
          Stopped at step {stepNumber(standing.step)} of {SETUP_STEPS.length},{" "}
          {STEP_TITLES[standing.step].toLowerCase()}: {standing.reason}
        </p>
      )}
      {standing.kind === "failed" && standing.guidance !== undefined && (
        <p className="code-hint">{standing.guidance}</p>
      )}
      {standing.kind === "unmade" && <p>Code stopped before this worktree was made.</p>}
      {standing.kind === "unfinished" && <p>Code stopped before its setup finished.</p>}
      {ranLater && <p>Setup hasn't run in this worktree.</p>}
      {standing.kind === "untrusted" && !ranLater && (
        <p>
          {changed
            ? "Its commands changed. Read and trust them before setup can run."
            : "Read and trust this repository’s commands before setup can run."}
        </p>
      )}
      {standing.kind === "held" && !ranLater && (
        <p>
          Read and trust this repository's commands before Code can finish setting up the worktree.
        </p>
      )}
      {standing.kind === "invalid" && (
        <p>The commands file isn't valid. The worktree is ready, but setup hasn't run.</p>
      )}
      {refused && trustAsked(standing) === undefined && (
        <p>This repository has Git settings or hooks of its own that you haven't trusted.</p>
      )}
      {notes.map((note) => (
        <p key={noteWords(note)} className="code-hint">
          {noteWords(note)}
        </p>
      ))}
      <Output text={outputOf(membership, running)} live={running !== undefined} />
      <ProblemNotice problem={trust.problem ?? again.problem} />
      {(retry !== undefined || asked !== undefined) && (
        <div className="code-actions">
          {retry !== undefined ? (
            <Button
              size="sm"
              variant="primary"
              busy={again.busy}
              disabled={unreached}
              onClick={() => void again.run({ membershipId: membership.id })}
            >
              {retry}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              busy={trust.busy || again.busy}
              disabled={unreached}
              onClick={() =>
                void trust.run({ id: membership.repositoryId }).then((ran) => {
                  // A setup that waited runs; a read refused reads again on its own.
                  if (ran.ok && trustAsked(standing) !== undefined)
                    void again.run({ membershipId: membership.id });
                })
              }
            >
              {asked === "settings" ? "Review its Git settings…" : "Review commands…"}
            </Button>
          )}
        </div>
      )}
    </>
  );
  return (
    <section
      className="code-setup"
      aria-label={`${title} worktree`}
      data-state={standing.kind}
      data-folded={(fold && !fold.open) || undefined}
    >
      <h2>
        {fold === undefined ? (
          title
        ) : (
          <button
            type="button"
            className="code-setup-line"
            aria-expanded={fold.open}
            onClick={fold.toggle}
          >
            <span>{title}</span>
            <span
              className="code-setup-words code-truncate"
              role={standing.kind === "failed" && !fold.open ? "alert" : undefined}
            >
              {line}
            </span>
            <Icon name="chevronRight" className="code-setup-chevron" />
          </button>
        )}
      </h2>
      {(fold === undefined || fold.open) && body}
    </section>
  );
}

export function SetupPanel({ thread }: { thread: Thread }) {
  const compact = useCompact();
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const shows = useCallback(
    (id: string, now: boolean) =>
      setShown((before) =>
        before.has(id) === now
          ? before
          : new Set(now ? [...before, id] : [...before].filter((each) => each !== id)),
      ),
    [],
  );
  const [open, setOpen] = useState<string | null>(null);
  const folds = compact && shown.size > 1;
  if (thread.repositories.length === 0) return null;
  return (
    <div className="code-setups">
      {thread.repositories.map((each) => (
        <MembershipSetup
          key={each.id}
          thread={thread}
          membership={each}
          fold={
            folds
              ? {
                  open: open === each.id,
                  toggle: () => setOpen(open === each.id ? null : each.id),
                }
              : undefined
          }
          shows={shows}
        />
      ))}
    </div>
  );
}
