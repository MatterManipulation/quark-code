// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/{PullRequestDetailPanel,PullRequestDetailCrumbs,PullRequestDetailLayout,PullRequestTitleEditor,PullRequestBaseBranch,PullRequestGhosts,PullRequestsUnavailableState}.tsx
//
// One pull request whole, in its thread's panel or beside the Pull requests
// page's list: T3's detail. Its header
// (crumbs, the title with Edit title, who opened it and when,
// base ← head, the files and lines with their split by kind, the
// base's freshness), Summary and Timeline, and the comment button. The
// header condenses to the number and title as the body scrolls. Its acts are
// T3's primary control and actions menu (`Acts.tsx`), beside Watch PR in a
// thread; beside the Pull requests page, its hand-offs start a thread.
// On a phone it is laid out for a thumb (`Phone.tsx`): no crumbs, header acts
// or meta rows; what holds it up in one line, its facts in a sheet, its acts
// in the dock and the window title's menu.
import { useCall, useComputer, useRead } from "@matter/sdk/window";
import {
  Button,
  ListState,
  type MenuGroups,
  Segmented,
  TextField,
  Tooltip,
  useCompact,
  useInHand,
  useWindowInSight,
} from "@matter/ui";
import {
  type ReactNode,
  type UIEvent,
  useCallback,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { hostName } from "../../src/domain/hosts/repo.ts";
import {
  can,
  canEditChangeRequest,
  type PrDetail as Detail,
  takes,
} from "../../src/domain/prs/detail.ts";
import { type PrRef, type PrState, prKey, prPage } from "../../src/domain/prs/model.ts";
import { guidesService } from "../../src/guides/service.ts";
import { type PrAt, prService } from "../../src/prs/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import type { KeptPr } from "../../src/stored/prs.ts";
import type { Membership, Thread } from "../../src/stored/threads.ts";
import { ClientContext } from "../client.ts";
import { useFloat, useHoverOpen } from "../floating.ts";
import {
  answerOf,
  followRevision,
  prReads,
  readKey,
  useKeptValue,
  usePrReadCache,
} from "../kept-reads.ts";
import { commentDraftOf } from "../pulls/kept.ts";
import { Part, useChangesArrived } from "../thread/arrived.tsx";
import { useThreadLocation, useThreadParam } from "../thread/location.tsx";
import { ActSaidLine, ApproveWorkflows, HeaderActs, UpdateButtons, usePrActs } from "./Acts.tsx";
import { BitbucketScopeRecovery, isBitbucketScopeFailure } from "./BitbucketScopeRecovery.tsx";
import { CodeTab, type Reveal } from "./Code.tsx";
import { type CommentDraft, Composer } from "./Composer.tsx";
import { Glyph } from "./glyphs.tsx";
import { GuideTab, type GuideWrite } from "./guide/GuideTab.tsx";
import { diffLinkOf, digestOfPath } from "./link.ts";
import { approvalsOf, checksStateOf, checksSummary, freshnessOf } from "./logic.ts";
import { DetailsSheet, HoldLine, PhoneActs } from "./Phone.tsx";
import {
  Actor,
  Avatar,
  BreakdownStat,
  ChecksGlyph,
  Copyable,
  EditButton,
  InTabContext,
  MetaLine,
  useOpen,
  When,
} from "./parts.tsx";
import { answered, usePrShown } from "./reading.ts";
import { ActivityUnavailable, Summary } from "./Summary.tsx";
import { PrScopeContext, usePrScope } from "./scope.ts";
import { Timeline, TimelineGhost } from "./Timeline.tsx";

const repositoryPage = (ref: KeptPr["ref"]) =>
  `https://${ref.repo.host}/${encodeURIComponent(ref.repo.owner)}/${encodeURIComponent(ref.repo.name)}`;

type Tab = "summary" | "guide" | "timeline" | "code";
const TABS: readonly { value: Tab; label: string }[] = [
  { value: "summary", label: "Summary" },
  { value: "guide", label: "Guide" },
  { value: "timeline", label: "Timeline" },
  { value: "code", label: "Code" },
];

/** The crumbs: the repository, then `#n` that opens it on its host; the
 * number and title once condensed. With Back to the thread's list where it
 * has several. */
function Crumbs({
  kept,
  repository,
  title,
  state,
  condensed,
  back,
}: {
  kept: KeptPr;
  repository: string;
  title: string | null;
  state: PrState | null;
  condensed: boolean;
  back: (() => void) | undefined;
}) {
  const open = useOpen();
  const page = prPage(kept.ref);
  const backButton =
    back === undefined ? null : (
      <Tooltip label="Back to pull requests">
        <Button
          size="xs"
          variant="ghost"
          aria-label="Back to this thread's pull requests"
          icon={<Glyph name="back" />}
          onClick={back}
        />
      </Tooltip>
    );
  const number = (
    <Tooltip label={`Open on ${hostName(kept.ref.repo.host)}`}>
      <button
        type="button"
        className="code-pr-number"
        data-tone={state ?? undefined}
        aria-label={`Open pull request #${kept.ref.number} on ${hostName(kept.ref.repo.host)}`}
        onClick={() => open(page)}
        onAuxClick={(event) => {
          if (event.button === 1) open(page);
        }}
      >
        #{kept.ref.number}
        <Glyph name="external" />
      </button>
    </Tooltip>
  );
  return (
    <div className="code-pr-crumbs" data-condensed={condensed || undefined}>
      {backButton}
      {condensed ? (
        <>
          {number}
          {title !== null && (
            <Tooltip label={title}>
              <span className="code-pr-crumb-title code-truncate">{title}</span>
            </Tooltip>
          )}
        </>
      ) : (
        <>
          <Tooltip label={`Open ${repository} repository`}>
            <button
              type="button"
              className="code-pr-crumb-repo code-truncate"
              onClick={() => open(repositoryPage(kept.ref))}
            >
              {repository}
            </button>
          </Tooltip>
          {number}
        </>
      )}
    </div>
  );
}

/** The title, renamed in place where the host lets the viewer: Enter saves,
 * Escape cancels. The new title shows at once and stays until a read after
 * the save; a refusal opens the editor again with what was typed. */
function TitleEditor({
  detail,
  readAt,
  phone,
}: {
  detail: Detail;
  readAt: number | null;
  /** On a phone: Edit title is in the title's menu, each `asked` once; where
   * the page names it already (`titled` false, a thread) only the editor shows. */
  phone?: { readonly titled: boolean; readonly asked: number } | undefined;
}) {
  const { at } = usePrScope();
  const save = useCall(prService.edit);
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ title: string; since: number | null } | null>(null);
  const [answered, setAnswered] = useState(0);
  if (saved !== null && readAt !== saved.since && !save.busy) setSaved(null);
  const title = saved?.title ?? detail.title;
  if (phone !== undefined && phone.asked !== answered) {
    setAnswered(phone.asked);
    // Asked again while editing, what is typed stays.
    if (draft === null && canEditChangeRequest(detail)) setDraft(title);
  }
  const commit = (next: string) => {
    const wanted = next.trim();
    if (wanted.length === 0 || wanted === detail.title) return setDraft(null);
    setDraft(null);
    setSaved({ title: wanted, since: readAt });
    void save.run({ ...at, title: wanted }).then((ran) => {
      if (ran.ok) return;
      setSaved(null);
      setDraft(wanted);
    });
  };
  if (draft === null)
    return phone !== undefined ? (
      phone.titled ? (
        <h2 className="code-pr-title code-pr-phone-title">{title}</h2>
      ) : null
    ) : (
      <div className="code-pr-title-row code-pr-editable">
        <Tooltip label={title}>
          <h2 className="code-pr-title">{title}</h2>
        </Tooltip>
        {canEditChangeRequest(detail) && (
          <EditButton label="Edit title" onClick={() => setDraft(title)} />
        )}
      </div>
    );
  return (
    <div className="code-pr-title-edit">
      <TextField
        autoFocus
        size="sm"
        value={draft}
        disabled={save.busy}
        aria-label="Pull request title"
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") {
            event.preventDefault();
            commit(draft);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setDraft(null);
          }
        }}
      />
      {save.problem && (
        <p className="code-pr-said" role="status">
          The title could not be saved. {save.problem.message}
        </p>
      )}
      <div className="code-pr-editor-actions">
        <Button size="xs" variant="ghost" disabled={save.busy} onClick={() => setDraft(null)}>
          Cancel
        </Button>
        <Button
          size="xs"
          busy={save.busy}
          disabled={draft.trim().length === 0}
          onClick={() => commit(draft)}
        >
          {save.busy ? "Saving…" : "Save"}
        </Button>
      </div>
    </div>
  );
}

/** The base branch, warning where it moved on past the head (GitHub): its
 * card, T3's hover popover, floats over the window (`ui/floating.ts`). */
function BaseBranch({
  base,
  freshness,
  update,
}: {
  base: string;
  /** How far it is behind, said only while its changes merge cleanly. */
  freshness: string | null;
  update: ReactNode;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const card = useRef<HTMLSpanElement>(null);
  const { open, props } = useHoverOpen();
  useFloat(card, anchor, open && freshness !== null);
  if (freshness === null)
    return (
      <Tooltip label={base}>
        <code className="code-pr-base code-truncate">{base}</code>
      </Tooltip>
    );
  return (
    // The warning's words show on hover and focus alike, under it.
    <span
      ref={anchor}
      className="code-pr-base code-truncate code-pr-fresh"
      role="note"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the warning shows to the keyboard too.
      tabIndex={0}
      aria-label={freshness}
      {...props}
    >
      <code>{base}</code>
      <Glyph name="alert" />
      {open && (
        // biome-ignore lint/a11y/useSemanticElements: the card's words and its update buttons, named together; a fieldset is a form's
        <span
          ref={card}
          popover="manual"
          className="code-pr-fresh-card"
          role="group"
          aria-label={`Base branch ${base}`}
        >
          <span>{freshness}</span>
          <span className="code-pr-muted">Changes can be cleanly merged.</span>
          {update}
        </span>
      )}
    </span>
  );
}

/** The detail's ghost, seeded from what the status read already says. */
function DetailGhost({
  kept,
  repository,
  title,
  back,
}: {
  kept: KeptPr;
  repository: string;
  title: string | null;
  back?: () => void;
}) {
  return (
    <div className="code-pr-detail" aria-busy="true">
      <div className="code-pr-head">
        <div className="code-pr-crumbs-row">
          <Crumbs
            kept={kept}
            repository={repository}
            title={title}
            state={null}
            condensed={false}
            back={back}
          />
        </div>
        <div className="code-pr-fold-wrap" data-shown="">
          <div className="code-pr-fold">
            <div className="code-pr-editable code-pr-title-row">
              {title !== null ? (
                <h2 className="code-pr-title">{title}</h2>
              ) : (
                <span className="code-pr-ghost-bar" data-width="title" />
              )}
            </div>
            <div className="code-pr-line">
              <span className="code-pr-ghost-dot" />
              <span className="code-pr-ghost-bar" data-width="short" />
            </div>
            <div className="code-pr-line code-pr-branches">
              <span className="code-pr-ghost-bar" data-width="mid" />
            </div>
          </div>
        </div>
        <div className="code-pr-tabbar">
          <Segmented
            className="code-pr-tabs"
            label="Pull request tabs"
            value="summary"
            disabled
            options={TABS}
            onChange={() => {}}
          />
        </div>
      </div>
      <div className="code-pr-scroll">
        <div className="code-pr-meta-rows">
          <span className="code-pr-ghost-bar" data-width="mid" />
          <span className="code-pr-ghost-bar" data-width="short" />
        </div>
      </div>
    </div>
  );
}

/** What Code can't read of it, in T3's words, with Try again and Open on the host. */
function Unavailable({
  kept,
  notFound,
  failure,
  retry,
  busy,
}: {
  kept: KeptPr;
  notFound: boolean;
  failure: { code: string; reason: string; needs?: string };
  retry: () => void;
  busy: boolean;
}) {
  const open = useOpen();
  const client = useContext(ClientContext);
  const host = hostName(kept.ref.repo.host);
  const { reason, needs } = failure;
  const scopeRefused = isBitbucketScopeFailure(kept.ref.repo.host, failure);
  return (
    <div className="code-pr-unavailable code-pr-unavailable-page">
      <Glyph name="pullRequest" />
      <p className="code-pr-unavailable-title">
        {notFound ? `Pull request #${kept.ref.number} not found` : "Could not load pull requests"}
      </p>
      {scopeRefused ? (
        <BitbucketScopeRecovery page={prPage(kept.ref)} />
      ) : (
        <>
          <p className="code-pr-muted">
            {notFound
              ? "It may be an issue rather than a pull request, or this account can't see it."
              : needs !== undefined
                ? `Code's ${host} token lacks ${needs}, so it can't read this pull request. Replace the token with one that has this scope.`
                : reason}
          </p>
          <div className="code-pr-unavailable-actions">
            {needs !== undefined ? (
              <Button size="sm" onClick={() => void client?.openSettings("connections")}>
                Fix {host} connection
              </Button>
            ) : (
              <Button size="sm" busy={busy} onClick={retry} icon={<Glyph name="refresh" />}>
                Try again
              </Button>
            )}
            <Button
              size="sm"
              onClick={() => open(prPage(kept.ref))}
              icon={<Glyph name="external" />}
            >
              Open on {hostName(kept.ref.repo.host)}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

interface HeaderScroll {
  readonly subscribe: (listener: () => void) => () => void;
  readonly get: (tab: Tab) => boolean;
  readonly fold: { current: HTMLDivElement | null };
  readonly scrollers: Partial<Record<Tab, HTMLDivElement | null>>;
  readonly compensation: { current: { tab: Tab; target: number } | null };
  readonly onScroll: (tab: Tab, event: UIEvent<HTMLDivElement>) => void;
}

function makeHeaderScroll(): HeaderScroll {
  let condensed: Partial<Record<Tab, boolean>> = {};
  const listeners = new Set<() => void>();
  const fold: { current: HTMLDivElement | null } = { current: null };
  const scrollers: Partial<Record<Tab, HTMLDivElement | null>> = {};
  const compensation: { current: { tab: Tab; target: number } | null } = { current: null };
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // Only Summary has the whole header, with its title and branches to edit,
    // until it scrolls; the others start short.
    get: (tab) => tab !== "summary" || (condensed[tab] ?? false),
    fold,
    scrollers,
    compensation,
    onScroll: (current, event) => {
      if (current !== "summary") return;
      const scroller = scrollers[current];
      if (event.target !== scroller || scroller == null) return;
      const top = scroller.scrollTop;
      const foldHeight = fold.current?.scrollHeight ?? 0;
      const was = condensed[current] ?? false;
      let next = was;
      if (was) {
        if (top < 4) next = false;
      } else if (foldHeight > 0 && top > foldHeight + 32) {
        compensation.current = { tab: current, target: top - foldHeight };
        next = true;
      }
      if (next !== was) {
        condensed = { ...condensed, [current]: next };
        for (const listener of listeners) listener();
      }
    },
  };
}

/** Isolated header component: subscribes to `condensed` state so scrolling
 * past the fold never re-renders Summary, Guide, Code, or Timeline. */
function PrHeader({
  headerScroll,
  current,
  kept,
  repository,
  detailReadAt,
  breakdown,
  thread,
  live,
  again,
  refreshing,
  writeGuide,
  back,
  showScopeRecovery,
  readFailure,
  detailScopeRefused,
  setTab,
  showsApprove,
  checks,
  checksState,
  checksStale,
  activityFailure,
  commentCount,
  approvals,
  order,
  setOrder,
  phone,
}: {
  headerScroll: HeaderScroll;
  current: Tab;
  kept: KeptPr;
  repository: string;
  detailReadAt: number | null;
  breakdown: Parameters<typeof BreakdownStat>[0]["breakdown"];
  thread: Thread | undefined;
  live: {
    readonly status: Parameters<typeof HeaderActs>[0]["status"];
    readonly readAt: number | null;
  } | null;
  again: () => void;
  refreshing: boolean;
  writeGuide: () => void;
  back: (() => void) | undefined;
  showScopeRecovery: boolean;
  readFailure: { readonly reason: string } | null;
  detailScopeRefused: boolean;
  setTab: (next: Tab | undefined) => void;
  showsApprove: boolean;
  checks: Parameters<typeof checksSummary>[0] | null;
  checksState: ReturnType<typeof checksStateOf> | null;
  checksStale: boolean;
  activityFailure: unknown;
  commentCount: number | null;
  approvals: number;
  order: "newest" | "oldest";
  setOrder: (order: "newest" | "oldest") => void;
  /** On a phone: whether it shows the title, each ask of Edit title, and the details sheet's opening. */
  phone?:
    | { readonly titled: boolean; readonly titleAsked: number; readonly openSheet: () => void }
    | undefined;
}) {
  const { acts, activity, detail } = usePrScope();
  const isCondensed = useSyncExternalStore(headerScroll.subscribe, () => headerScroll.get(current));
  useLayoutEffect(() => {
    const wanted = headerScroll.compensation.current;
    headerScroll.compensation.current = null;
    const scroller = headerScroll.scrollers[current];
    if (wanted === null || wanted.tab !== current || !isCondensed || scroller == null) return;
    scroller.scrollTop = Math.max(0, wanted.target);
  }, [headerScroll, isCondensed, current]);
  const freshness = freshnessOf(detail);
  const files = detail.changedFiles;
  const stat =
    detail.additions !== null && detail.deletions !== null ? (
      <BreakdownStat
        additions={detail.additions}
        deletions={detail.deletions}
        breakdown={breakdown}
      />
    ) : null;
  const stale = (
    <>
      {showScopeRecovery && (
        <div className="code-pr-stale" role="status">
          <BitbucketScopeRecovery compact />
        </div>
      )}
      {readFailure !== null && !detailScopeRefused && (
        <div className="code-pr-stale" role="status">
          <span>
            {live?.readAt != null || detailReadAt != null ? (
              <>
                Showing what was read{" "}
                <When at={new Date(live?.readAt ?? detailReadAt ?? 0).toISOString()} />.{" "}
              </>
            ) : null}
            {readFailure.reason}
          </span>
          <Button size="xs" variant="ghost" busy={refreshing} onClick={again}>
            Try again
          </Button>
        </div>
      )}
    </>
  );
  const tabbar = (
    <nav className="code-pr-tabbar" aria-label="Pull request tabs">
      <Segmented
        className="code-pr-tabs"
        label="Pull request tabs"
        value={current}
        options={TABS}
        onChange={(next) => setTab(next === "summary" ? undefined : next)}
      />
      {current === "code" || current === "guide" ? null : current === "summary" ? (
        phone !== undefined ? null : showsApprove ? (
          <ApproveWorkflows detail={detail} acts={acts} />
        ) : (
          checks !== null && (
            <span
              role="status"
              className="code-pr-checks-line"
              aria-label={`Checks: ${checksStale && checksState !== null ? "out of date" : checksSummary(checks)}`}
            >
              {checksState !== null ? (
                <ChecksGlyph state={checksState} />
              ) : (
                <Glyph name="circleDot" />
              )}
              <span>{checksSummary(checks)}</span>
            </span>
          )
        )
      ) : (
        <span className="code-pr-timeline-tools code-inline-row">
          <MetaLine className="code-pr-small">
            <span
              role="img"
              className="code-pr-count"
              aria-label={
                activityFailure !== null && activity === null
                  ? "Comments unavailable"
                  : `${commentCount ?? 0} ${commentCount === 1 ? "comment" : "comments"}`
              }
            >
              <Glyph name="message" />
              {activityFailure !== null && activity === null
                ? "-"
                : commentCount === null
                  ? "…"
                  : commentCount}
            </span>
            <span
              role="img"
              className="code-pr-count"
              aria-label={`${activity?.commits.length ?? 0} ${activity?.commits.length === 1 ? "commit" : "commits"}`}
            >
              <Glyph name="commit" />
              {activityFailure !== null && activity === null
                ? "-"
                : activity === null
                  ? "…"
                  : activity.commits.length}
            </span>
            {approvals > 0 && (
              <span className="code-pr-count" data-outcome="approved">
                <Glyph name="circleCheck" />
                {approvals}
                <span className="code-sr">{approvals === 1 ? "approval" : "approvals"}</span>
              </span>
            )}
          </MetaLine>
          <Button
            size="xs"
            variant="ghost"
            className="code-pr-quiet"
            aria-label={
              order === "newest" ? "Show oldest activity first" : "Show newest activity first"
            }
            icon={<Glyph name="order" />}
            onClick={() => setOrder(order === "newest" ? "oldest" : "newest")}
          >
            {order === "newest" ? "Newest first" : "Oldest first"}
          </Button>
        </span>
      )}
    </nav>
  );
  // On a phone: the title where the page has none, what holds it up (on
  // Summary), and the tabs; the rest is in the details sheet and the menu.
  if (phone !== undefined)
    return (
      <div className="code-pr-head" data-phone="">
        <TitleEditor
          detail={detail}
          readAt={detailReadAt}
          phone={{ titled: phone.titled, asked: phone.titleAsked }}
        />
        <ActSaidLine acts={acts} />
        {current === "summary" && <HoldLine checksState={checksState} open={phone.openSheet} />}
        {stale}
        {tabbar}
      </div>
    );
  return (
    <div className="code-pr-head" data-condensed={isCondensed || undefined}>
      <div className="code-pr-crumbs-row">
        <Crumbs
          kept={kept}
          repository={repository}
          title={detail.title}
          state={detail.state}
          condensed={isCondensed}
          back={back}
        />
        <span className="code-pr-head-tools code-inline-row">
          <HeaderActs
            thread={thread}
            detail={detail}
            status={live?.status ?? null}
            checksState={checksState}
            acts={acts}
            refresh={again}
            refreshing={refreshing}
            writeGuide={writeGuide}
          />
        </span>
      </div>
      <ActSaidLine acts={acts} />
      <div className="code-pr-fold-wrap" data-shown={!isCondensed || undefined}>
        <div ref={headerScroll.fold} className="code-pr-fold" inert={isCondensed || undefined}>
          <TitleEditor detail={detail} readAt={detailReadAt} />
          <div className="code-pr-line">
            <MetaLine>
              <Actor pr={kept.ref} actor={detail.author} />
              <span>
                updated <When at={detail.updatedAt} />
              </span>
            </MetaLine>
          </div>
          <div className="code-pr-line code-pr-branches">
            <span className="code-pr-branch-pair">
              <BaseBranch
                base={detail.base}
                freshness={freshness}
                update={<UpdateButtons detail={detail} acts={acts} />}
              />
              <span aria-label="receives changes from" role="img" className="code-pr-arrow">
                ←
              </span>
              <Copyable
                value={detail.headBranch}
                copyLabel="Copy pull request branch"
                copiedLabel="Branch name copied"
              />
            </span>
            <span className="code-pr-files">
              {files !== null && (
                <span
                  role="img"
                  className="code-pr-file-count"
                  aria-label={`${files.toLocaleString()} changed ${files === 1 ? "file" : "files"}`}
                >
                  <Glyph name="fileDiff" />
                  {files.toLocaleString()} {files === 1 ? "file" : "files"}
                </span>
              )}
              {stat}
            </span>
          </div>
        </div>
      </div>
      <div
        className="code-pr-condensed"
        data-shown={isCondensed || undefined}
        inert={!isCondensed || undefined}
      >
        <Avatar pr={kept.ref} actor={detail.author} />
        <When at={detail.updatedAt} />
        <span className="code-pr-divider" aria-hidden="true" />
        <span className="code-pr-condensed-branches">
          <code>{detail.base}</code>
          <span aria-hidden="true">←</span>
          <code>{detail.headBranch}</code>
        </span>
        <span className="code-pr-files">
          {files !== null && (
            <span className="code-pr-file-count">
              <Glyph name="fileDiff" />
              {files.toLocaleString()}
            </span>
          )}
          {stat}
        </span>
      </div>
      {stale}
      {tabbar}
    </div>
  );
}

/** The Pull requests page's hold on the detail beside its list: which pull
 * request, its tab and commit as the page keeps them, and its acts. */
export interface PageDetail {
  readonly pr: PrRef;
  readonly tab: Tab | undefined;
  readonly setTab: (tab: Tab | undefined) => void;
  readonly commit: string | undefined;
  readonly setCommit: (commit: string | undefined) => void;
  /** Opens the Code tab on a commit, or on all of them, at once. */
  readonly openCode: (commit: string | undefined) => void;
  /** Opens the thread a hand-off went to. */
  readonly openThread: (id: ThreadId) => void;
  /** It fills the window: Code shows the file tree beside the diff at first. */
  readonly whole?: boolean;
  /** Per-page general comment draft, kept while the Pull requests page stays open. */
  readonly commentDraft?: CommentDraft;
}

export function PrDetail({
  thread,
  membership,
  page,
  kept,
  repository,
  back,
}: {
  kept: KeptPr;
  repository: string;
  back?: () => void;
} & (
  | { thread: Thread; membership: Membership; page?: undefined }
  | { page: PageDetail; thread?: undefined; membership?: undefined }
)) {
  // On a phone: the page laid out for a thumb (`Phone.tsx`).
  const phone = useCompact();
  const [sheet, setSheet] = useState(false);
  const [titleAsked, setTitleAsked] = useState(0);
  const [describeAsked, setDescribeAsked] = useState(0);
  const openPage = useOpen();
  const pr = page?.pr;
  const threadId = thread?.id;
  const membershipId = membership?.id;
  const at = useMemo<PrAt>(
    () => (pr === undefined ? { threadId, membershipId } : { pr }),
    [pr, threadId, membershipId],
  );
  // Before the reads: its wait for a state would let them go and begin them again.
  const acts = usePrActs(at, kept.ref, page?.openThread);
  // In the hand it stays drawn behind the thread's conversation: out of sight it reads nothing.
  const inSight = useWindowInSight();
  const covered = useInHand() && !inSight;
  const { read: shown, value } = usePrShown(at, kept.ref, !covered);
  const cache = usePrReadCache();
  const key = prKey(kept.ref);
  const computer = useComputer();
  const commentDraft = page?.commentDraft ?? commentDraftOf(computer?.on, key);
  const revision = followRevision(cache, `status:${key}`);
  const shownPr = useRead(prService.live, covered ? undefined : { ...at, ...revision });
  const status = answerOf(shownPr);
  const lastLive = useKeptValue(
    prReads,
    key,
    readKey(prService.live.member, revision),
    status != null &&
      answered(status) &&
      (status.status === null || prKey(status.status.ref) === key)
      ? status
      : undefined,
    undefined,
    prService.live.member,
  );
  const live = shownPr.kind === "failed" ? null : (lastLive ?? null);
  const refresh = useCall(prService.refresh);
  const writeGuide = useCall(guidesService.write);
  const [threadTab, setThreadTab] = useThreadParam("prTab", "summary");
  const [threadCommit, setThreadCommit] = useThreadParam("prCommit", undefined);
  const [tab, setTab] = page === undefined ? [threadTab, setThreadTab] : [page.tab, page.setTab];
  const [prCommit, setPrCommit] =
    page === undefined ? [threadCommit, setThreadCommit] : [page.commit, page.setCommit];
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [order, setOrder] = useState<"newest" | "oldest">("newest");
  // The guide's Finish review opens the review form, as T3's does.
  const [reviewAsked, setReviewAsked] = useState(0);
  const [mounted, setMounted] = useState<ReadonlySet<Tab>>(new Set([tab ?? "summary"]));
  const current: Tab = tab ?? "summary";
  if (!mounted.has(current)) setMounted(new Set([...mounted, current]));
  const read = value?.detail?.value ?? null;
  // A merge confirmed here, or the thread's kept merge, is the state at once;
  // the read catches up in the background.
  const detail = useMemo(
    () =>
      read !== null &&
      read.state !== "merged" &&
      (acts.mergedHead === read.head || kept.mergedAt !== null)
        ? { ...read, state: "merged" as const }
        : read,
    [read, acts.mergedHead, kept.mergedAt],
  );
  const againEvent = useEffectEvent(() => void refresh.run(at));
  const again = useCallback(() => againEvent(), []);
  // The header condenses once its fold has scrolled away, each tab as its own
  // scroll left it; kept in an isolated store so scrolling never re-renders
  // the tab bodies below.
  const [headerScroll] = useState(makeHeaderScroll);
  const scrollers = useMemo(
    () => ({
      summary: (node: HTMLDivElement | null) => {
        headerScroll.scrollers.summary = node;
      },
      code: (node: HTMLDivElement | null) => {
        headerScroll.scrollers.code = node;
      },
      timeline: (node: HTMLDivElement | null) => {
        headerScroll.scrollers.timeline = node;
      },
    }),
    [headerScroll],
  );
  // The Code tab on `commit` in one move, the page's or the thread's: its
  // place holds both, and a second move would start from the first's.
  const threadPlace = useThreadLocation().change;
  const toCodeEvent = useEffectEvent((commit: string | undefined) => {
    if (page !== undefined) return page.openCode(commit);
    if (threadPlace !== undefined) return threadPlace({ prTab: "code", prCommit: commit });
    setPrCommit(commit);
    setTab("code");
  });
  const openCommit = useCallback((oid: string) => toCodeEvent(oid), []);
  // A link into the pull request's own changes opens them here, as T3's do.
  const inTabEvent = useEffectEvent((url: string) => {
    const link = diffLinkOf(url, kept.ref);
    if (link === null) return false;
    toCodeEvent(link.commit ?? undefined);
    setReveal({ link });
    return true;
  });
  const inTab = useCallback((url: string) => inTabEvent(url), []);
  const openFileEvent = useEffectEvent((path: string, line: number | null) => {
    void digestOfPath(path).then((digest) => {
      // One move to Code on every commit: the page's place holds both.
      toCodeEvent(undefined);
      setReveal({
        link: {
          commit: null,
          digest,
          range: line === null ? null : { start: line, end: line, side: "right" },
        },
      });
    });
  });
  const openFile = useCallback(
    (path: string, line: number | null) => openFileEvent(path, line),
    [],
  );
  const startGuideEvent = useEffectEvent(() => {
    setTab("guide");
    if (!writeGuide.busy) void writeGuide.run({ pr: kept.ref });
  });
  const startGuide = useCallback(() => startGuideEvent(), []);
  const guideWrite: GuideWrite = useMemo(
    () => ({
      start: startGuide,
      busy: writeGuide.busy,
      problem: writeGuide.problem,
    }),
    [startGuide, writeGuide.busy, writeGuide.problem],
  );
  const activity = value?.activity?.value ?? null;
  const scope = useMemo(
    () =>
      detail === null
        ? null
        : {
            at,
            ref: kept.ref,
            detail,
            activity,
            breaks: kept.ref.repo.host === "github.com",
            openCommit,
            acts,
          },
    [at, kept.ref, detail, activity, openCommit, acts],
  );
  const clearReveal = useCallback(() => setReveal(null), []);
  const openReview = useCallback(() => setReviewAsked((count) => count + 1), []);
  const pickCommit = useCallback(
    (oid: string | null) => setPrCommit(oid ?? undefined),
    [setPrCommit],
  );
  const title = detail?.title ?? live?.status?.title ?? kept.summary?.title ?? null;
  if (detail === null || scope === null) {
    const failure =
      value?.detail?.failure ??
      (shown.kind === "failed"
        ? { code: shown.problem.code, reason: shown.problem.message }
        : null);
    if (failure !== null)
      return (
        <div className="code-pr-detail">
          <div className="code-pr-head">
            <div className="code-pr-crumbs-row">
              <Crumbs
                kept={kept}
                repository={repository}
                title={title}
                state={null}
                condensed={false}
                back={back}
              />
            </div>
          </div>
          <Unavailable
            kept={kept}
            notFound={failure.code === "NOT_ON_HOST"}
            failure={failure}
            retry={again}
            busy={refresh.busy}
          />
        </div>
      );
    return (
      <DetailGhost
        kept={kept}
        repository={repository}
        title={title}
        {...(back === undefined ? {} : { back })}
      />
    );
  }
  const canReview = detail.capabilities.review.verdicts.some((verdict) =>
    detail.viewer.permissions.verdicts.includes(verdict),
  );
  // None before the status is read: no checks is a host's answer, not a wait.
  const checks = live?.status?.checks ?? null;
  const checksState = checks === null ? null : checksStateOf(checks);
  // The status read failed since: its checks are what was read before.
  const checksStale = live?.failure != null;
  const activityFailure = value?.activity?.failure ?? null;
  const readFailure = live?.failure ?? value?.detail?.failure ?? null;
  const detailScopeRefused = isBitbucketScopeFailure(kept.ref.repo.host, readFailure);
  const activityScopeRefused =
    activity !== null && isBitbucketScopeFailure(kept.ref.repo.host, activityFailure);
  const showScopeRecovery =
    detailScopeRefused ||
    (activityScopeRefused && (current === "summary" || current === "timeline"));
  // T3's: fork workflows wait for approval, its checks are current, and the viewer may.
  const showsApprove =
    takes("approve-workflows", detail) &&
    !checksStale &&
    can(detail.capabilities, detail.viewer.permissions, "approve-workflows");
  const commentCount =
    activity === null
      ? null
      : activity.comments.length +
        activity.threads.reduce((sum, each) => sum + each.commentCount, 0);
  const approvals = activity === null ? 0 : approvalsOf(activity);
  // On a phone, the title's menu starts with what moved there from the page.
  const first: MenuGroups = !phone
    ? []
    : [
        back === undefined
          ? []
          : [{ label: "All of this thread's pull requests", icon: "arrowLeft", onSelect: back }],
        [
          {
            label: `Open ${repository} on ${hostName(kept.ref.repo.host)}`,
            icon: "ownWindow",
            onSelect: () => openPage(repositoryPage(kept.ref)),
          },
        ],
        canEditChangeRequest(detail)
          ? [
              { label: "Edit title", icon: "pencil", onSelect: () => setTitleAsked((n) => n + 1) },
              {
                label: "Edit description",
                icon: "pencil",
                onSelect: () => {
                  setTab(undefined);
                  setDescribeAsked((n) => n + 1);
                },
              },
            ]
          : [],
      ];
  return (
    <InTabContext.Provider value={inTab}>
      <PrScopeContext.Provider value={scope}>
        <div className="code-pr-detail">
          <PrHeader
            headerScroll={headerScroll}
            current={current}
            kept={kept}
            repository={repository}
            detailReadAt={value?.detail?.readAt ?? null}
            breakdown={value?.breakdown?.value}
            thread={thread}
            live={live}
            again={again}
            refreshing={refresh.busy}
            writeGuide={guideWrite.start}
            back={back}
            showScopeRecovery={showScopeRecovery}
            readFailure={readFailure}
            detailScopeRefused={detailScopeRefused}
            setTab={setTab}
            showsApprove={showsApprove}
            checks={checks}
            checksState={checksState}
            checksStale={checksStale}
            activityFailure={activityFailure}
            commentCount={commentCount}
            approvals={approvals}
            order={order}
            setOrder={setOrder}
            phone={
              phone
                ? { titled: page !== undefined, titleAsked, openSheet: () => setSheet(true) }
                : undefined
            }
          />
          <div
            className="code-pr-bodies"
            onScrollCapture={(event) => headerScroll.onScroll(current, event)}
          >
            {mounted.has("summary") && (
              <div className="code-pr-body-tab" hidden={current !== "summary"}>
                <Summary
                  checks={checks}
                  checksStale={checksStale}
                  activityFailure={activityScopeRefused ? null : activityFailure}
                  refresh={again}
                  scroller={scrollers.summary}
                  phone={phone ? { describe: describeAsked } : undefined}
                />
              </div>
            )}
            {mounted.has("guide") && (
              <div className="code-pr-body-tab" hidden={current !== "guide"}>
                <GuideTab
                  active={current === "guide" && !covered}
                  write={guideWrite}
                  onOpenFile={openFile}
                  onFinishReview={canReview ? openReview : null}
                />
              </div>
            )}
            {mounted.has("code") && (
              <div className="code-pr-body-tab" hidden={current !== "code"}>
                {/* What it waits for holds back the tab alone: the page's reads go on. */}
                <Part
                  waits={useChangesArrived}
                  fallback={<ListState tone="loading">Loading pull request diff…</ListState>}
                >
                  <CodeTab
                    active={current === "code" && !covered}
                    reveal={reveal}
                    revealed={clearReveal}
                    openReview={openReview}
                    scroller={scrollers.code}
                    commit={prCommit ?? null}
                    pickCommit={pickCommit}
                    treeFirst={page?.whole === true}
                  />
                </Part>
              </div>
            )}
            {mounted.has("timeline") && (
              <div className="code-pr-body-tab" hidden={current !== "timeline"}>
                {activity === null ? (
                  activityFailure !== null ? (
                    <ActivityUnavailable failure={activityFailure} retry={again} />
                  ) : (
                    <TimelineGhost />
                  )
                ) : (
                  <Timeline order={order} scroller={scrollers.timeline} />
                )}
              </div>
            )}
          </div>
          {phone ? (
            <Part>
              <PhoneActs
                status={live?.status ?? null}
                checksState={checksState}
                refresh={again}
                refreshing={refresh.busy}
                writeGuide={guideWrite.start}
                first={first}
                thread={thread}
                reviewAsked={reviewAsked}
                commentDraft={commentDraft}
              />
            </Part>
          ) : (
            <Composer reviewAsked={reviewAsked} commentDraft={commentDraft} />
          )}
          {sheet && (
            <DetailsSheet
              checks={checks}
              checksState={checksState}
              checksStale={checksStale}
              showsApprove={showsApprove}
              breakdown={value?.breakdown?.value}
              refresh={again}
              close={() => setSheet(false)}
            />
          )}
        </div>
      </PrScopeContext.Provider>
    </InTabContext.Provider>
  );
}
