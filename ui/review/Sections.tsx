// One view's repositories, in the thread's order: each one's changed files in
// pages, each file read as it nears the view, or why the repository has none
// to show. With several, the overview comes first and each repository has a
// header that stays in view (`Overview.tsx`); one where nothing changed has
// no section.
import { useCall, useLive, useRead } from "@matter/sdk/window";
import { Button, ListState, ProblemNotice } from "@matter/ui";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { viewedKey } from "../../src/domain/diffs/review.ts";
import type { Comparison, DiffFile, Whitespace } from "../../src/domain/diffs/shapes.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { reviewService, type Section } from "../../src/review/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import type { Failure } from "../../src/stored/repositories.ts";
import type { Membership, Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import type { Layout } from "../diff/FileDiff.tsx";
import { problemOf } from "../failure.ts";
import { takePick, useChosen, usePicked } from "../git/chosen.ts";
import { useMarks } from "../git/marks.ts";
import { sharedPrefix, splitName } from "../git/switcher.ts";
import { standingOf as setupStanding } from "../thread/setup-state.ts";
import { useRefusedForTrust } from "../thread/trust-wait.ts";
import { BarCount, ChangedCountSlot, FileChooser } from "./FileJump.tsx";
import { RepositoryFiles, ThreadsAway } from "./Files.tsx";
import { LineThreadsRead } from "./LineThreads.tsx";
import { type Changed, jumpTo, Overview, SectionHead, sectionAnchor } from "./Overview.tsx";
import { useReviewValue } from "./reading.ts";
import { useStat } from "./use-stat.ts";

/** How the person reads diffs: Code's diff settings. */
export interface View {
  readonly layout: Layout;
  readonly wrap: boolean;
  readonly whitespace: Whitespace;
  readonly hideTests: boolean;
  readonly colors: "red-green" | "blue-orange";
}

/** A repository's section as the panel has it: as read, or still being read. */
export interface Shown {
  readonly membershipId: Section["membershipId"];
  readonly shown: Section["shown"] | { readonly _tag: "reading" };
}

export function Sections({
  thread,
  sections,
  view,
  again,
  nothing,
  active = true,
}: {
  thread: Thread;
  sections: readonly Shown[];
  view: View;
  /** Reads the view again. */
  again(): void;
  /** What a repository with no changed files says. */
  nothing: string;
  /** Whether the Changes tab is currently visible in front. */
  active?: boolean;
}) {
  const titles = useLive(repositoriesService.repositories);
  const titleOf = (membership: Membership) =>
    titles.find((each) => each.id === membership.repositoryId)?.title ?? "";
  const shown = sections.flatMap((section) => {
    const membership = thread.repositories.find((each) => each.id === section.membershipId);
    return membership === undefined || section.shown._tag === "removed"
      ? []
      : [{ section, membership }];
  });
  const removed = sections.filter((section) => section.shown._tag === "removed").length;
  // Several repositories: an overview, a header over each one's files, and
  // no section for one where nothing changed.
  const many = thread.repositories.length > 1 && shown.length > 1;
  const prefix = sharedPrefix(thread.repositories.map(titleOf));
  // How many files each compared repository lists: one with none has no
  // section and no row; one still being read keeps its place.
  const [counts, setCounts] = useState<Readonly<Record<string, number>>>({});
  const counted = useCallback(
    (id: string, files: number) =>
      setCounts((before) => (before[id] === files ? before : { ...before, [id]: files })),
    [],
  );
  const empty = (section: Shown) =>
    section.shown._tag === "unchanged" ||
    (section.shown._tag === "compared" && counts[section.membershipId] === 0);
  // Not read yet: neither changed nor unchanged, and counted apart.
  const unread = (section: Shown) =>
    section.shown._tag === "reading" ||
    (section.shown._tag === "compared" && counts[section.membershipId] === undefined);
  const reading = many ? shown.filter(({ section }) => unread(section)) : [];
  // Whose setup waits on the person: said apart from unchanged.
  const settingUp = useLive(threadsService.settingUp);
  const waitsSetup = (membership: Membership) =>
    !["ready", "running", "removed"].includes(
      setupStanding(membership, settingUp[membership.id]).kind,
    );
  // A repository with conversations on its lines keeps its section, where
  // they show, even once its changes are put back.
  const input = { threadId: thread.id };
  const lineThreads = useRead(reviewService.lineThreads, active ? input : undefined);
  const conversations = useReviewValue(reviewService.lineThreads, input, lineThreads);
  const discussed = new Set((conversations ?? []).map((each) => each.repositoryId));
  const changed: Changed[] = shown.flatMap(({ section, membership }) =>
    section.shown._tag === "compared" && !(many && (empty(section) || unread(section)))
      ? [
          {
            membershipId: membership.id,
            title: titleOf(membership),
            own: splitName(titleOf(membership), prefix).own,
            branch: membership.worktree._tag === "planned" ? null : membership.worktree.branch,
            comparison: section.shown._tag === "compared" ? section.shown.comparison : undefined,
          },
        ]
      : [],
  );
  const listed = many
    ? shown.filter(
        ({ section, membership }) =>
          !unread(section) && (!empty(section) || discussed.has(membership.repositoryId)),
      )
    : shown;
  const setup = shown.filter(
    ({ section, membership }) => empty(section) && waitsSetup(membership),
  ).length;
  const unchanged = shown.filter(
    ({ section, membership }) => empty(section) && !waitsSetup(membership),
  ).length;
  const marks = useMarks(thread.id);
  const { membership: chosen } = useChosen(thread);
  const viewedRead = useRead(reviewService.viewed, active ? input : undefined);
  const viewed = new Set(
    (useReviewValue(reviewService.viewed, input, viewedRead) ?? []).map((mark) =>
      viewedKey(mark.repositoryId, mark),
    ),
  );
  const isViewed = (repository: string, file: DiffFile) => viewed.has(viewedKey(repository, file));
  const countSlot = useContext(ChangedCountSlot);
  // A repository picked in the details card: its section comes to the top
  // once Changes is in front and has drawn it. Until then the pick waits:
  // made while Files or a held item was in front, Changes put away, or its
  // repository still being read, it is taken as its section shows, or once
  // read with none. The focus stays where it was picked.
  const sectionsRef = useRef<HTMLDivElement>(null);
  const picked = usePicked(thread.id);
  const chooser = useContext(FileChooser);
  const pickedListed =
    picked !== undefined && listed.some((each) => each.membership.id === picked.membership);
  const pickedShown = shown.find((each) => each.membership.id === picked?.membership);
  const pickedReading = !pickedListed && pickedShown !== undefined && unread(pickedShown.section);
  useEffect(() => {
    const root = sectionsRef.current;
    if (picked === undefined || pickedReading || root === null) return;
    if (root.closest("[hidden]") !== null) return;
    if (pickedListed) chooser.moved(jumpTo(root, picked.membership, false));
    takePick(thread.id, picked);
  });
  return (
    <LineThreadsRead thread={thread} active={active}>
      {many &&
        reading.length === 0 &&
        countSlot !== null &&
        createPortal(
          <BarCount count={changed.length} of={thread.repositories.length} words="changed" />,
          countSlot,
        )}
      {many &&
        shown.map(({ section }) =>
          section.shown._tag === "compared" ? (
            <FileCount
              key={section.membershipId}
              threadId={thread.id}
              id={section.membershipId}
              comparison={section.shown.comparison}
              view={view}
              report={counted}
            />
          ) : null,
        )}
      <div ref={sectionsRef} className="code-review-sections" data-many={many || undefined}>
        {/* Until every repository is read, one line says how far, its
            repositories one step away; then what each is. */}
        {reading.length > 0 && (
          <details className="code-review-progress">
            <summary>
              Reading {reading.length} of {shown.length} repositories…
            </summary>
            <p className="code-hint">
              {reading
                .map(({ membership }) => splitName(titleOf(membership), prefix).own)
                .join(", ")}
            </p>
          </details>
        )}
        {many && reading.length === 0 && changed.length > 1 && (
          <Overview
            threadId={thread.id}
            changed={changed}
            unchanged={unchanged}
            setup={setup}
            chosen={chosen?.id}
            marks={marks}
            view={view}
            isViewed={isViewed}
          />
        )}
        {/* Every worktree removed (a merged thread's, cleaned up): said, not blank. */}
        {shown.length === 0 && removed > 0 && (
          <ListState>
            {removed === 1
              ? "Worktree removed. Sending a message brings it back."
              : "Worktrees removed. Sending a message brings them back."}
          </ListState>
        )}
        {many && reading.length === 0 && listed.length === 0 && (
          <ListState>
            No changes in {unchanged} {unchanged === 1 ? "repository" : "repositories"}
            {setup > 0 ? ` · ${setup} ${setup === 1 ? "needs" : "need"} setup` : ""}.
          </ListState>
        )}
        {listed.map(({ section, membership }) => {
          const title = titleOf(membership);
          const at = changed.findIndex((each) => each.membershipId === membership.id);
          const own = changed[at];
          return (
            <section
              key={section.membershipId}
              className="code-review-section"
              aria-label={title}
              data-section={sectionAnchor(membership.id)}
              data-membership={membership.id}
            >
              {many &&
                (own !== undefined ? (
                  <SectionHead
                    threadId={thread.id}
                    changed={own}
                    view={view}
                    isViewed={isViewed}
                    previous={changed[at - 1]}
                    next={changed[at + 1]}
                  />
                ) : (
                  <header className="code-section-head">
                    <h3 className="code-section-name" title={title}>
                      {splitName(title, prefix).own}
                    </h3>
                  </header>
                ))}
              <SectionBody
                threadId={thread.id}
                membership={membership}
                shown={section.shown}
                view={view}
                again={again}
                nothing={nothing}
                many={many}
                name={many ? splitName(title, prefix).own : undefined}
                active={active}
              />
            </section>
          );
        })}
      </div>
    </LineThreadsRead>
  );
}

/** How many files a compared repository lists, handed up. It draws nothing. */
function FileCount({
  threadId,
  id,
  comparison,
  view,
  report,
}: {
  threadId: ThreadId;
  id: string;
  comparison: Comparison;
  view: View;
  report(id: string, files: number): void;
}) {
  // Hidden tests are changes still: a repository with only those keeps its section.
  const { stat } = useStat(threadId, comparison, { ...view, hideTests: false });
  const files = stat === undefined ? undefined : stat.files + (stat.more ? 1 : 0);
  useEffect(() => {
    if (files !== undefined) report(id, files);
  }, [report, id, files]);
  return null;
}

function SectionBody({
  threadId,
  membership,
  shown,
  view,
  again,
  nothing,
  many,
  name,
  active,
}: {
  threadId: ThreadId;
  membership: Membership;
  shown: Shown["shown"];
  view: View;
  again(): void;
  nothing: string;
  /** One of several: its header says how many files are viewed. */
  many: boolean;
  /** Its name among several, over its files in the file chooser. */
  name: string | undefined;
  active: boolean;
}) {
  const restore = useCall(threadsService.runSetup);
  const state = (() => {
    switch (shown._tag) {
      case "compared":
        return (
          <RepositoryFiles
            threadId={threadId}
            membershipId={membership.id}
            comparison={shown.comparison}
            view={view}
            nothing={nothing}
            counted={!many}
            name={name}
            active={active}
          />
        );
      case "reading":
        return <ListState tone="loading">Reading the changes…</ListState>;
      case "planned":
        return <ListState tone="loading">Making its worktree…</ListState>;
      case "unchanged":
        return <ListState>{nothing}</ListState>;
      case "absent":
        return <ListState>It joined the thread after this turn.</ListState>;
      case "removed":
        return (
          <div className="code-review-state">
            <p className="code-hint">This worktree was removed.</p>
            <ProblemNotice problem={restore.problem} />
            <Button
              size="sm"
              busy={restore.busy}
              onClick={() => void restore.run({ membershipId: membership.id })}
            >
              Restore
            </Button>
          </div>
        );
      case "failed":
        return (
          <Failed
            threadId={threadId}
            membership={membership}
            failure={shown.failure}
            again={again}
          />
        );
    }
  })();
  // A repository with nothing to compare here still shows its conversations.
  return shown._tag === "compared" || shown._tag === "reading" ? (
    state
  ) : (
    <>
      {state}
      <ThreadsAway threadId={threadId} repository={membership.repositoryId} listed={[]} />
    </>
  );
}

/** Why a repository has nothing to show, with Try again. A refusal that
 * only the person's trust ends is the thread's banner's to say, not this. */
function Failed({
  threadId,
  membership,
  failure,
  again,
}: {
  threadId: ThreadId;
  membership: Membership;
  failure: Failure;
  again(): void;
}) {
  const forTrust = useRefusedForTrust(threadId, membership.repositoryId, failure);
  const readAgain = useCall(reviewService.readAgain);
  if (forTrust) return null;
  return (
    <div className="code-review-state">
      <ProblemNotice problem={problemOf(failure)} />
      {/* Code checks the thread again: the header reads with the panels. */}
      <Button
        size="sm"
        onClick={() => {
          again();
          void readAgain.run({ threadId });
        }}
      >
        Try again
      </Button>
    </div>
  );
}
