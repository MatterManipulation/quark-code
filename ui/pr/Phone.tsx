// A pull request on a phone, where the screen is room: the title (where the
// page has none of its own), one line only when something holds it up, which
// opens the details sheet (else a quiet Details), the tabs and the body. Its
// one act is worded in the dock beside Write a comment; the rest is in the
// window title's menu, and in a thread the title's menu holds them after the
// thread's own. Merge, auto-merge, close and revert ask in Matter's dialog.
import { useCall, useLive } from "@matter/sdk/window";
import {
  Button,
  ConfirmModal,
  Icon,
  type MenuGroups,
  ModalBackdrop,
  WindowActions,
  type WindowLead,
} from "@matter/ui";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { PrDetail } from "../../src/domain/prs/detail.ts";
import { type Check, type PrStatus, prKey } from "../../src/domain/prs/model.ts";
import { gitService } from "../../src/git/service.ts";
import { handOffKey } from "../../src/prs/findings.ts";
import { prService } from "../../src/prs/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { keepTabIn } from "../details/ThreadDetails.tsx";
import { watchLineOf } from "../git/button.ts";
import {
  ApproveWorkflows,
  AUTO_MERGE_WORDS,
  DeleteBranchDialog,
  FROM_FORK,
  menuGroupsOf,
  type PrActsState,
  sentLabel,
  UpdateButtons,
  usePrimary,
} from "./Acts.tsx";
import { type CommentDraft, Composer } from "./Composer.tsx";
import { Glyph } from "./glyphs.tsx";
import {
  type ChecksState,
  checksSummary,
  freshnessOf,
  holdOf,
  orderedChecks,
  reviewerEntries,
} from "./logic.ts";
import { Actor, BreakdownStat, ChecksGlyph, Copyable, useOpen, When } from "./parts.tsx";
import { CheckList, LabelsRow, ReviewersRow } from "./Summary.tsx";
import "./phone.css";
import { usePrScope } from "./scope.ts";
import { setThreadActs } from "./thread-acts.ts";

type Asked = "merge" | "enable-auto-merge" | "close" | "revert";

/** The dock's act, the one the header's big button offers, worded; none for
 * a pull request merged, closed, or with auto-merge on (its menu turns it off). */
function leadOf(
  primary: ReturnType<typeof usePrimary>,
  detail: PrDetail,
  acts: PrActsState,
  ask: (action: Asked, take: () => void) => void,
): WindowLead | undefined {
  const busy = acts.pending !== null;
  const off = (action: string) => busy && acts.pending !== action;
  switch (primary.primary) {
    case "resolve": {
      const done = acts.handedOver(handOffKey(detail.ref, detail.head, `conflicts:${detail.base}`));
      const fork = !acts.inThread && detail.fork !== null;
      return {
        label: acts.pending === "conflicts" ? "Sending…" : "Resolve conflicts",
        busy: acts.pending === "conflicts",
        disabled: fork ? FROM_FORK : done ? sentLabel(acts) : off("conflicts"),
        onSelect: acts.resolveConflicts,
      };
    }
    case "ready":
      return {
        label: "Ready for review",
        busy: acts.pending === "ready",
        disabled: off("ready"),
        onSelect: () => acts.act("ready"),
      };
    case "merge":
      return {
        label: acts.pending === "merge" ? "Merging…" : primary.methodLabel,
        busy: acts.pending === "merge",
        disabled: off("merge"),
        onSelect: () => ask("merge", () => acts.merge(detail.head, primary.method, false)),
      };
    case "enable-auto-merge":
      return {
        label: acts.pending === "enable-auto-merge" ? "Enabling…" : "Enable auto-merge",
        busy: acts.pending === "enable-auto-merge",
        disabled: off("enable-auto-merge"),
        onSelect: () =>
          ask("enable-auto-merge", () => acts.merge(detail.head, primary.method, true)),
      };
    default:
      return undefined;
  }
}

/** What each act that asks says, with why the host may refuse it. */
function askedWords(
  action: Asked,
  detail: PrDetail,
  primary: ReturnType<typeof usePrimary>,
): { title: string; body: string; confirm: string; destructive: boolean } {
  const n = `#${detail.ref.number}`;
  const why = [primary.blocker, primary.gap].filter((each) => each !== null).join(" ");
  const said = (words: string) => (why.length > 0 ? `${words} ${why}` : words);
  const bitbucket = detail.ref.repo.host === "bitbucket.org";
  switch (action) {
    case "merge":
      return {
        title: `Merge ${n}?`,
        body: said(`${primary.methodLabel} at ${detail.head.slice(0, 7)} into ${detail.base}.`),
        confirm: primary.methodLabel,
        destructive: false,
      };
    case "enable-auto-merge":
      return {
        title: `Enable auto-merge on ${n}?`,
        body: said(AUTO_MERGE_WORDS),
        confirm: "Enable auto-merge",
        destructive: false,
      };
    case "close":
      return {
        title: bitbucket ? `Decline ${n}?` : `Close ${n}?`,
        body: `Its branch ${detail.headBranch} stays as it is.`,
        confirm: bitbucket ? "Decline pull request" : "Close pull request",
        destructive: true,
      };
    case "revert":
      return {
        title: `Revert ${n}?`,
        body: `This opens a pull request that undoes its changes to ${detail.base}.`,
        confirm: "Revert changes",
        destructive: true,
      };
  }
}

/** On a phone: the dock with Write a comment and the one act, the title's
 * menu (with `first` before the pull request's own), and the dialogs that ask. */
export function PhoneActs({
  status,
  checksState,
  refresh,
  refreshing,
  writeGuide,
  first,
  thread,
  reviewAsked,
  commentDraft,
}: {
  status: PrStatus | null;
  checksState: ChecksState | null;
  refresh: () => void;
  refreshing: boolean;
  writeGuide: () => void;
  first: MenuGroups;
  /** In a thread, the thread's title menu holds them after its own, Watch PR first. */
  thread: Thread | undefined;
  reviewAsked: number;
  commentDraft: CommentDraft | undefined;
}) {
  const { detail, acts } = usePrScope();
  const inThread = thread !== undefined;
  const watch = useWatchActs(thread);
  const open = useOpen();
  const primary = usePrimary(detail, status, checksState);
  const editMaintainers = useCall(prService.edit);
  const [asked, setAsked] = useState<{ action: Asked; take: () => void } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const ask = (action: Asked, take: () => void) => setAsked({ action, take });
  const groups: MenuGroups = [
    ...first,
    watch,
    ...menuGroupsOf({
      detail,
      primary: primary.primary,
      method: primary.method,
      allowed: primary.allowed,
      pick: primary.pick,
      acts,
      refresh,
      refreshing,
      writeGuide,
      asking: null,
      confirming: (action, take) => () => ask(action, take),
      deleteBranch: () => setDeleting(true),
      maintainers: {
        busy: editMaintainers.busy,
        set: (on) => void editMaintainers.run({ ...acts.writes, maintainerEdits: on }),
      },
      open,
    }),
  ] as MenuGroups;
  useEffect(() => {
    if (!inThread) return;
    setThreadActs(groups);
  });
  useEffect(() => (inThread ? () => setThreadActs([]) : undefined), [inThread]);
  const lead = leadOf(primary, detail, acts, ask);
  const words = asked === null ? null : askedWords(asked.action, detail, primary);
  return (
    <>
      {!inThread && <WindowActions more={groups} />}
      <Composer
        reviewAsked={reviewAsked}
        dock={{ lead }}
        {...(commentDraft === undefined ? {} : { commentDraft })}
      />
      {asked !== null && words !== null && (
        <ConfirmModal
          title={words.title}
          body={words.body}
          destructive={words.destructive}
          confirmLabel={words.confirm}
          onConfirm={() => {
            setAsked(null);
            asked.take();
          }}
          onCancel={() => setAsked(null)}
        />
      )}
      {deleting && (
        <DeleteBranchDialog detail={detail} acts={acts} close={() => setDeleting(false)} />
      )}
    </>
  );
}

/** In a thread, its Watch PR as the title's menu has it, and Resume while
 * it is paused; none with no open pull request. */
function useWatchActs(thread: Thread | undefined) {
  const id = thread?.id;
  const face = useLive(gitService.watches, (all) => (id === undefined ? undefined : all[id]));
  const statuses = useLive(gitService.prStatuses);
  const openPrs = useLive(gitService.pullRequests, (kept) =>
    thread === undefined
      ? 0
      : thread.repositories.filter((each) => {
          const pr = kept[each.id];
          return (
            pr !== undefined &&
            pr.mergedAt === null &&
            statuses[prKey(pr.ref)]?.status?.state !== "closed"
          );
        }).length,
  );
  const run = useCall(gitService.watch);
  const resume = useCall(gitService.resume);
  const line = watchLineOf(face, openPrs);
  if (id === undefined || line === null || openPrs === 0) return [];
  return [
    {
      label: "Watch PR",
      icon: (line.on ? "show" : "hide") as "show" | "hide",
      pressed: line.on,
      detail: line.words ?? "Wakes the agent on checks, comments, reviews and conflicts.",
      busy: run.busy,
      onSelect: () => void run.run({ threadId: id, on: !line.on }),
    },
    ...(line.paused
      ? [
          {
            label: "Resume watching",
            icon: "run" as const,
            busy: resume.busy,
            onSelect: () => void resume.run({ threadId: id }),
          },
        ]
      : []),
  ];
}

/** The one line under the title: what holds the pull request up, else a
 * quiet Details. Either opens the details sheet. */
export function HoldLine({
  checksState,
  open,
}: {
  checksState: ChecksState | null;
  open: () => void;
}) {
  const { detail, activity } = usePrScope();
  const reviewers = useMemo(() => reviewerEntries(detail, activity), [detail, activity]);
  const hold = holdOf(detail, checksState, reviewers);
  return (
    <button
      type="button"
      className="code-pr-hold"
      data-tone={hold?.tone}
      aria-haspopup="dialog"
      onClick={open}
    >
      <span className="code-truncate">{hold?.words ?? "Details"}</span>
      <Glyph name="chevronDown" />
    </button>
  );
}

/** A row of the sheet that opens what is under it. */
function Folding({
  icon,
  words,
  aside,
  children,
}: {
  icon: ReactNode;
  words: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="code-pr-sheet-fold" data-open={open || undefined}>
      <button
        type="button"
        className="code-details-row code-pr-sheet-row"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {icon}
        <span className="code-pr-sheet-words">{words}</span>
        {aside}
        <Glyph name="chevronDown" className="code-pr-sheet-chevron" />
      </button>
      {open && <div className="code-pr-sheet-under">{children}</div>}
    </div>
  );
}

/** The details sheet, from the bottom: who opened it and when, the checks,
 * the branch and how far behind with its update, the files and lines, the
 * reviewers and the labels. Matter's details sheet's look. */
export function DetailsSheet({
  checks,
  checksState,
  checksStale,
  showsApprove,
  breakdown,
  refresh,
  close,
}: {
  checks: readonly Check[] | null;
  checksState: ChecksState | null;
  checksStale: boolean;
  showsApprove: boolean;
  breakdown: Parameters<typeof BreakdownStat>[0]["breakdown"];
  refresh: () => void;
  close: () => void;
}) {
  const { ref, detail, acts } = usePrScope();
  const card = useRef<HTMLDivElement>(null);
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => card.current?.focus({ preventScroll: true }), []);
  const ordered = useMemo(() => (checks === null ? null : orderedChecks(checks)), [checks]);
  const behind = detail.behindBy ?? 0;
  const freshness = freshnessOf(detail);
  const files = detail.changedFiles;
  // Matter's scrim, over the window's body as its dialogs are; Escape and Back close it.
  return (
    <ModalBackdrop onClose={close} label="Close pull request details">
      <div
        className="code-details code-pr-sheet"
        data-mode="sheet"
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) close();
        }}
      >
        <div
          ref={card}
          className="code-details-card"
          role="dialog"
          aria-modal="true"
          aria-label="Pull request details"
          tabIndex={-1}
          onKeyDown={keepTabIn}
        >
          <div className="code-details-grab" aria-hidden="true" />
          <div className="code-details-head">
            <h2 className="code-details-title">Pull request details</h2>
            <Button
              size="sm"
              variant="ghost"
              icon={<Icon name="close" />}
              aria-label="Close pull request details"
              onClick={close}
            />
          </div>
          <div className="code-details-row code-pr-sheet-row">
            <Glyph name="userRound" />
            <span className="code-pr-sheet-words">
              <Actor pr={ref} actor={detail.author} />, updated <When at={detail.updatedAt} />
            </span>
          </div>
          {(ordered !== null || showsApprove) && (
            <Folding
              icon={
                checksState !== null ? (
                  <ChecksGlyph state={checksState} />
                ) : (
                  <Glyph name="circleDot" />
                )
              }
              words={ordered === null ? "Checks" : checksSummary(ordered)}
            >
              {showsApprove && <ApproveWorkflows detail={detail} acts={acts} />}
              {ordered !== null && (
                <CheckList checks={ordered} stale={checksStale} refresh={refresh} />
              )}
            </Folding>
          )}
          <Folding
            icon={<Glyph name="commit" />}
            words={
              behind > 0
                ? `Into ${detail.base}, ${behind.toLocaleString()} ${behind === 1 ? "commit" : "commits"} behind`
                : `Into ${detail.base}`
            }
          >
            {freshness !== null && <p className="code-pr-muted">{freshness}</p>}
            <UpdateButtons detail={detail} acts={acts} />
            <span className="code-pr-sheet-branch">
              From{" "}
              <Copyable
                value={detail.headBranch}
                copyLabel="Copy pull request branch"
                copiedLabel="Branch name copied"
              />
            </span>
          </Folding>
          {files !== null && (
            <div className="code-details-row code-pr-sheet-row">
              <Glyph name="fileDiff" />
              <span className="code-pr-sheet-words">
                {files.toLocaleString()} {files === 1 ? "file" : "files"}
              </span>
              {detail.additions !== null && detail.deletions !== null && (
                <BreakdownStat
                  additions={detail.additions}
                  deletions={detail.deletions}
                  breakdown={breakdown}
                />
              )}
            </div>
          )}
          <section className="code-pr-meta-rows code-pr-sheet-meta">
            <ReviewersRow onSaid={setSaid} />
            <LabelsRow onSaid={setSaid} />
            {said !== null && (
              <p className="code-pr-said" role="status">
                {said}
              </p>
            )}
          </section>
        </div>
      </div>
    </ModalBackdrop>
  );
}
