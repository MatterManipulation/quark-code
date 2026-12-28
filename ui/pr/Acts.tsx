// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/{PullRequestDetailActions,PullRequestActionsMenu}.tsx and PullRequestDetailPanel.tsx (perform, finishAction)
//
// The header's acts: T3's primary control (Resolve conflicts, Ready for
// review, Merge by its method, Auto-merge, or the Merged or Closed badge)
// and its actions menu in T3's order, with Watch PR beside them. One act
// runs at a time. Merge, auto-merge, close and revert confirm in place:
// the first click asks "Confirm merge?", the second does it. Matter's menus
// close on a pick, so an item that confirms opens the menu again with that
// item asking. Deleting a branch asks in a dialog, as T3's native confirm.
// Matter has no toasts: what an act did, or why it was refused (T3's title
// and hint), says so under the header, where the person acted.
import { useCall, useLive } from "@matter/sdk/window";
import {
  ActionMenu,
  Button,
  ConfirmModal,
  type MenuGroups,
  Pill,
  Tooltip,
  useActionMenu,
} from "@matter/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { hostName } from "../../src/domain/hosts/repo.ts";
import {
  canDeleteBranch,
  canEditMaintainerEdits,
  type PrAction,
  type PrDetail,
} from "../../src/domain/prs/detail.ts";
import {
  BITBUCKET_MERGE_GAP,
  MERGE_METHOD_LABELS,
  type MergeMethod,
  type PrRef,
  type PrStatus,
  prKey,
  prPage,
} from "../../src/domain/prs/model.ts";
import { type Finding, findingKey, findingWhat, handOffKey } from "../../src/prs/findings.ts";
import { type PrAt, prService } from "../../src/prs/service.ts";
import { commands } from "../../src/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { WatchLine } from "../git/WatchLine.tsx";
import { useInlineConfirm } from "./confirm.ts";
import { Glyph } from "./glyphs.tsx";
import {
  ACT_FAILURES,
  allowedMergeMethods,
  type ChecksState,
  can,
  checkoutCommand,
  failureLines,
  menuShows,
  mergeMethodOf,
  primaryControlOf,
  UPDATE_BRANCH_REBASE_FAILURE_HINT,
} from "./logic.ts";
import { StateGlyph, stateLabel, stateTone, useOpen } from "./parts.tsx";

export const AUTO_MERGE_WORDS =
  "GitHub merges once checks and reviews pass, including later pushes.";

/** The method the person last merged by, while this window lasts; T3's starts at merge. */
const last: { method: MergeMethod } = { method: "merge" };

/** How long what an act did stays said: Code's outcomes, ten seconds. */
const SAID_MS = 10_000;

/** What the header says of the latest act: done, or refused with T3's title and hint. */
export type ActSaid =
  | {
      readonly kind: "done";
      readonly words: string;
      readonly open?: PrRef;
      /** From the page: the thread a hand-off went to. */
      readonly thread?: ThreadId;
    }
  | { readonly kind: "failed"; readonly title: string; readonly lines: readonly string[] };

/** Why the page offers no hand-off that pushes for a fork's pull request. */
export const FROM_FORK = "This pull request comes from a fork, which Code can't push to.";

/** The acts the header and the tab run on `pr`, the membership's pull
 * request or the page's, one at a time, with what each did. From the page a
 * hand-off goes to the thread on its head branch, or starts one there, and
 * `openThread` opens it. */
export function usePrActs(writes: PrAt, pr: PrRef, openThread?: (id: ThreadId) => void) {
  const merge = useCall(prService.merge);
  const act = useCall(prService.act);
  const update = useCall(prService.updateBranch);
  const deleteBranch = useCall(prService.deleteBranch);
  const approve = useCall(prService.approveWorkflows);
  const revert = useCall(prService.revert);
  const fixFindings = useCall(prService.fixFindings);
  const resolve = useCall(prService.resolveConflicts);
  const explain = useCall(prService.explain);
  const fixFinding = useCall(prService.fixFinding);
  const [pending, setPending] = useState<string | null>(null);
  const [said, setSaid] = useState<ActSaid | null>(null);
  /** The head a merge from here merged, confirmed by the host. */
  const [mergedHead, setMergedHead] = useState<string | null>(null);
  const key = prKey(pr);
  const [shownFor, setShownFor] = useState(key);
  if (shownFor !== key) {
    setShownFor(key);
    setSaid(null);
    setMergedHead(null);
  }
  useEffect(() => {
    if (said?.kind !== "done") return;
    const timer = setTimeout(() => setSaid(null), SAID_MS);
    return () => clearTimeout(timer);
  }, [said]);

  /** Runs one act, refusing a second while one runs. */
  const run = <A,>(
    name: string,
    call: () => Promise<
      | { readonly ok: true; readonly value: A }
      | {
          readonly ok: false;
          readonly problem?: { readonly code: string; readonly message: string } | undefined;
        }
    >,
    failure: { readonly title: string; readonly hint: string },
    done?: (value: A) => ActSaid | null,
  ) => {
    if (pending !== null) return;
    setPending(name);
    setSaid(null);
    void call().then((ran) => {
      setPending(null);
      if (!ran.ok) {
        // A run that never started, or that the window left, says nothing.
        if (ran.problem === undefined) return;
        return setSaid({
          kind: "failed",
          title: failure.title,
          lines: failureLines(ran.problem, failure.hint),
        });
      }
      setSaid(done?.(ran.value) ?? null);
    });
  };
  const failure = (action: PrAction) => ACT_FAILURES[action];
  const handOffFailure = {
    title: "Could not hand this to the agent",
    hint: "Try again once the thread's agent is there.",
  };
  const handedOff = useLive(prService.handedOff);
  /** Whether the hand-off `key` was sent already. */
  const handedOver = (key: string) => handedOff.includes(key);
  const inThread = writes.threadId !== undefined;
  const sent = (to: { readonly threadId: ThreadId; readonly started: boolean }): ActSaid =>
    inThread
      ? { kind: "done", words: "Sent to this thread's agent." }
      : {
          kind: "done",
          words: to.started
            ? "Started a thread on its branch with this."
            : "Sent to the thread on its branch.",
          thread: to.threadId,
        };

  return {
    writes,
    inThread,
    openThread,
    pending,
    said,
    mergedHead,
    handedOver,
    dismiss: () => setSaid(null),
    /** Says what an act didn't do, where acts say what they did. */
    say: (words: ActSaid) => setSaid(words),
    copyCheckout: (command: string) =>
      run(
        "copy-checkout",
        async () => {
          try {
            await navigator.clipboard.writeText(command);
            return { ok: true, value: undefined };
          } catch {
            return {
              ok: false,
              problem: {
                code: "CLIPBOARD_WRITE_FAILED",
                message: "Couldn’t write to the clipboard.",
              },
            };
          }
        },
        { title: "Could not copy checkout command", hint: "Try copying the command again." },
        () => ({ kind: "done", words: "Checkout command copied" }),
      ),
    merge: (head: string, method: MergeMethod, auto: boolean) => {
      last.method = method;
      run(
        auto ? "enable-auto-merge" : "merge",
        () => merge.run({ ...writes, head, method, auto }),
        failure(auto ? "enable-auto-merge" : "merge"),
        ({ outcome }) => {
          if (outcome === "merged") setMergedHead(head);
          return outcome === "merged"
            ? null
            : {
                kind: "done",
                words:
                  outcome === "auto"
                    ? "Auto-merge is on: it merges once it may."
                    : "Queued: it merges when the queue reaches it.",
              };
        },
      );
    },
    act: (action: "ready" | "draft" | "close" | "reopen" | "disable-auto-merge") =>
      run(action, () => act.run({ ...writes, action }), failure(action)),
    updateBranch: (head: string, method: "merge" | "rebase") =>
      run("update-branch", () => update.run({ ...writes, head, method }), {
        title: failure("update-branch").title,
        hint:
          method === "rebase" ? UPDATE_BRANCH_REBASE_FAILURE_HINT : failure("update-branch").hint,
      }),
    deleteBranch: (head: string) =>
      run(
        "delete-branch",
        () => deleteBranch.run({ ...writes, head }),
        failure("delete-branch"),
        () => ({ kind: "done", words: "Branch deleted" }),
      ),
    approveWorkflows: (head: string) =>
      run(
        "approve-workflows",
        () => approve.run({ ...writes, head }),
        failure("approve-workflows"),
      ),
    revert: () =>
      run(
        "revert",
        () => revert.run(writes),
        failure("revert"),
        (opened) => ({ kind: "done", words: "Revert pull request opened", open: opened }),
      ),
    fixFindings: () => run("findings", () => fixFindings.run(writes), handOffFailure, sent),
    resolveConflicts: () => run("conflicts", () => resolve.run(writes), handOffFailure, sent),
    explain: () => run("explain", () => explain.run(writes), handOffFailure, sent),
    fixFinding: (finding: Finding) =>
      run(
        `finding:${findingKey(finding)}`,
        () =>
          fixFinding.run({
            ...writes,
            finding:
              finding.kind === "thread"
                ? { _tag: "thread", id: finding.thread.id }
                : finding.kind === "comment"
                  ? { _tag: "comment", id: finding.comment.id }
                  : { _tag: "check", name: finding.check.name, url: finding.check.url },
          }),
        handOffFailure,
        sent,
      ),
  };
}

export type PrActsState = ReturnType<typeof usePrActs>;

/** What a sent hand-off's control says. */
export const sentLabel = (acts: PrActsState) =>
  acts.inThread ? "Sent to this thread's agent" : "Sent to the thread on its branch";

/** What the latest act did, or why it was refused, under the header. */
export function ActSaidLine({ acts }: { acts: PrActsState }) {
  const open = useOpen();
  const { said } = acts;
  if (said === null) return null;
  if (said.kind === "done")
    return (
      <div className="code-pr-act-said" role="status">
        <Glyph name="check" />
        <span>{said.words}</span>
        {said.thread !== undefined && acts.openThread !== undefined && (
          <button
            type="button"
            className="code-pr-link"
            onClick={() => acts.openThread?.(said.thread as ThreadId)}
          >
            Open thread
          </button>
        )}
        {said.open !== undefined && (
          <button
            type="button"
            className="code-pr-link"
            onClick={() => open(prPage(said.open as PrRef))}
          >
            #{said.open.number}
          </button>
        )}
      </div>
    );
  return (
    <div className="code-pr-act-said" data-failed="" role="alert">
      <Glyph name="alert" />
      <span className="code-pr-act-said-words">
        <strong>{said.title}</strong>
        {said.lines.map((line) => (
          <span key={line}>{line}</span>
        ))}
      </span>
      <Tooltip label="Dismiss">
        <Button
          size="xs"
          variant="ghost"
          aria-label="Dismiss"
          icon={<Glyph name="close" />}
          onClick={acts.dismiss}
        />
      </Tooltip>
    </div>
  );
}

function Steady({ words, now }: { words: readonly string[]; now: string }) {
  return (
    <span className="code-pr-steady">
      {words.map((each) => (
        <span key={each} aria-hidden="true" className="code-pr-steady-twin">
          {each}
        </span>
      ))}
      <span className="code-pr-steady-now">{now}</span>
    </span>
  );
}

/** The header's acts: Watch, the primary control and the menu. */
export function HeaderActs({
  thread,
  detail,
  status,
  checksState,
  acts,
  refresh,
  refreshing,
  writeGuide,
}: {
  /** None beside the Pull requests page: no Watch there. */
  thread: Thread | undefined;
  detail: PrDetail;
  status: PrStatus | null;
  checksState: ChecksState | null;
  acts: PrActsState;
  refresh: () => void;
  refreshing: boolean;
  /** Write guide: starts the pull request's review guide and shows its Guide. */
  writeGuide: () => void;
}) {
  const ref = detail.ref;
  const {
    primary,
    method,
    allowed,
    pick,
    mergeConfirmation,
    methodLabel,
    armedMethod,
    blocker,
    gap,
  } = usePrimary(detail, status, checksState);
  const confirm = useInlineConfirm(mergeConfirmation);
  const pendingAutoLabel = `Auto-merge (${methodLabel.toLowerCase()})`;
  const armedLabel =
    armedMethod === null
      ? "Auto-merge"
      : `Auto-merge (${MERGE_METHOD_LABELS[armedMethod].toLowerCase()})`;
  const armed =
    (detail.state === "open" || detail.state === "draft") && detail.autoMerge?._tag === "on";
  const busy = acts.pending !== null;
  const conflictsKey = handOffKey(ref, detail.head, `conflicts:${detail.base}`);
  const armedBadge = (
    <Tooltip label={AUTO_MERGE_WORDS}>
      <Pill className="code-pr-armed" variant="accent" size="md" role="img" aria-label={armedLabel}>
        <Glyph name="merged" />
        <span className="code-pr-narrow-hides">{armedLabel}</span>
      </Pill>
    </Tooltip>
  );

  let control: ReactNode = null;
  if (primary === "resolve") {
    const done = acts.handedOver(conflictsKey);
    const fork = !acts.inThread && detail.fork !== null;
    const words = acts.pending === "conflicts" ? "Sending…" : "Resolve conflicts";
    control = (
      <Tooltip label={fork ? FROM_FORK : done ? sentLabel(acts) : "Resolve conflicts"}>
        <Button
          size="sm"
          className="code-pr-danger-outline"
          disabled={busy || done || fork}
          aria-label={words}
          icon={<Glyph name="alert" />}
          onClick={acts.resolveConflicts}
        >
          <span className="code-pr-narrow-hides">{words}</span>
        </Button>
      </Tooltip>
    );
  } else if (primary === "ready") {
    control = (
      <Tooltip label="Ready for review">
        <Button
          size="sm"
          variant="primary"
          disabled={busy}
          aria-label="Ready for review"
          icon={<Glyph name="pullRequest" />}
          onClick={() => acts.act("ready")}
        >
          <span className="code-pr-narrow-hides">Ready for review</span>
        </Button>
      </Tooltip>
    );
  } else if (primary === "enable-auto-merge" || primary === "merge") {
    const action = primary;
    const auto = action === "enable-auto-merge";
    const resting = auto ? pendingAutoLabel : methodLabel;
    // The armed control names the commit it merges: the head shown now.
    const short = detail.head.slice(0, 7);
    const asking = auto ? "Confirm auto-merge?" : `Confirm merge at ${short}?`;
    const running = auto ? "Enabling…" : "Merging…";
    const isArmed = confirm.isArmed(action);
    const now = acts.pending === action ? running : isArmed ? asking : resting;
    control = (
      <Tooltip
        label={
          auto && isArmed && blocker
            ? `${blocker} · ${AUTO_MERGE_WORDS}`
            : (blocker ?? gap ?? (auto ? AUTO_MERGE_WORDS : now))
        }
      >
        <Button
          size="sm"
          variant="primary"
          disabled={busy}
          // Narrow, an armed or running control says its words over its glyph.
          className={isArmed || acts.pending === action ? "code-pr-says" : undefined}
          aria-label={now}
          aria-description={
            [blocker, gap, auto ? AUTO_MERGE_WORDS : null]
              .filter((each) => each !== null)
              .join(" ") || undefined
          }
          icon={<Glyph name={isArmed ? "check" : "merged"} />}
          // The head merged is the one this window shows as the person confirms.
          {...confirm.props(action, () => acts.merge(detail.head, method, auto))}
        >
          <span className="code-pr-narrow-hides">
            <Steady words={[resting]} now={now} />
          </span>
        </Button>
      </Tooltip>
    );
  } else if (primary === "auto-merge-armed") {
    control = armedBadge;
  } else if (primary === "merged" || primary === "closed") {
    control = (
      <span className="code-pr-state-badge" data-tone={stateTone(detail.state)}>
        <StateGlyph state={detail.state} />
        {stateLabel(detail.state)}
      </span>
    );
  }

  return (
    <span className="code-pr-acts">
      {thread !== undefined && <WatchLine thread={thread} />}
      {armed && primary !== "auto-merge-armed" && armedBadge}
      {control}
      <ActionsMenu
        detail={detail}
        primary={primary}
        method={method}
        mergeConfirmation={mergeConfirmation}
        allowed={allowed}
        pick={pick}
        acts={acts}
        refresh={refresh}
        writeGuide={writeGuide}
        refreshing={refreshing}
      />
    </span>
  );
}

/** The one act the header offers by where the pull request stands, and the
 * merge method it would take: the person's pick for this pull request, else
 * the last one picked. Why the host says it can't merge, and Bitbucket's
 * gap, are said with it; the act stays the host's to refuse. */
export function usePrimary(
  detail: PrDetail,
  status: PrStatus | null,
  checksState: ChecksState | null,
) {
  const key = prKey(detail.ref);
  const [picked, setPicked] = useState<{ key: string; method: MergeMethod } | null>(null);
  const allowed = allowedMergeMethods(detail);
  const armedMethod = detail.autoMerge?._tag === "on" ? detail.autoMerge.method : null;
  const method =
    armedMethod ?? mergeMethodOf(allowed, picked?.key === key ? picked.method : null, last.method);
  return {
    primary: primaryControlOf(detail, checksState),
    method,
    allowed,
    armedMethod,
    methodLabel: MERGE_METHOD_LABELS[method],
    mergeConfirmation: JSON.stringify([key, detail.head, method]),
    blocker: status?.merge.can === false ? status.merge.why : null,
    gap: detail.ref.repo.host === "bitbucket.org" ? BITBUCKET_MERGE_GAP : null,
    pick: (next: MergeMethod) => {
      last.method = next;
      setPicked({ key, method: next });
    },
  };
}

/** What the actions menu's groups are made from. `asking` is the act an
 * item asks to confirm now, and `confirming` how an item that confirms is
 * chosen: asking in the menu again on a desktop, in a dialog on a phone. */
interface MenuOf {
  readonly detail: PrDetail;
  readonly primary: ReturnType<typeof primaryControlOf>;
  readonly method: MergeMethod;
  readonly allowed: readonly MergeMethod[];
  readonly pick: (method: MergeMethod) => void;
  readonly acts: PrActsState;
  readonly refresh: () => void;
  readonly refreshing: boolean;
  readonly writeGuide: () => void;
  readonly asking: string | null;
  readonly confirming: (
    action: "merge" | "enable-auto-merge" | "close" | "revert",
    act: () => void,
  ) => () => void;
  readonly deleteBranch: () => void;
  readonly maintainers: { readonly busy: boolean; readonly set: (on: boolean) => void };
  readonly open: (url: string) => void;
}

/** The actions menu's groups, T3's `PullRequestActionsMenu` in its order. */
export function menuGroupsOf({
  detail,
  primary,
  method,
  allowed,
  pick,
  acts,
  refresh,
  refreshing,
  writeGuide,
  asking,
  confirming,
  deleteBranch,
  maintainers,
  open,
}: MenuOf): MenuGroups {
  const ref = detail.ref;
  const busy = acts.pending !== null;
  const shows = menuShows(detail, primary);
  const open_ = detail.state === "open" || detail.state === "draft";
  const explainKey = handOffKey(ref, detail.head, "explain");
  const explained = acts.handedOver(explainKey);
  const copy = (value: string) => void navigator.clipboard.writeText(value);
  // Code offers T3's checkout command here because hand-offs check out the branch for you.
  const checkout = checkoutCommand(ref, detail.headBranch);
  return [
    [
      {
        label: refreshing ? "Refreshing…" : "Refresh",
        icon: "reload",
        disabled: refreshing,
        onSelect: refresh,
      },
      {
        label: acts.pending === "explain" ? "Sending…" : "Explain this PR",
        icon: "read",
        detail: "A walk through the diff and what to read closely.",
        disabled: busy ? true : explained ? sentLabel(acts) : false,
        onSelect: acts.explain,
      },
      {
        label:
          acts.pending === "findings"
            ? "Sending…"
            : acts.inThread
              ? "Fix findings in this thread"
              : "Fix findings in a thread",
        icon: "tool",
        disabled: !acts.inThread && detail.fork !== null ? FROM_FORK : busy,
        onSelect: acts.fixFindings,
      },
      // T3's place for it: after Fix findings, before the draft toggle.
      { label: "Write guide", icon: "read", onSelect: writeGuide },
    ],
    canEditMaintainerEdits(detail)
      ? [
          {
            kind: "choice" as const,
            label: maintainers.busy ? "Saving…" : "Allow edits from maintainers",
            detail:
              "Maintainers can push to this branch. If your fork has workflows, this can also give access to its secrets.",
            checked: detail.fork?.maintainerEdits === true,
            disabled: maintainers.busy,
            onSelect: () => maintainers.set(detail.fork?.maintainerEdits !== true),
          },
        ]
      : [],
    open_
      ? [
          ...(shows.draftToggle
            ? [
                {
                  label: detail.state === "draft" ? "Ready for review" : "Convert to draft",
                  icon: (detail.state === "draft" ? "check" : "edit") as "check" | "edit",
                  disabled: busy,
                  onSelect: () => acts.act(detail.state === "draft" ? "ready" : "draft"),
                },
              ]
            : []),
          ...(shows.mergeNow
            ? [
                {
                  label: asking === "merge" ? "Confirm merge?" : "Merge now",
                  icon: (asking === "merge" ? "check" : "run") as "check" | "run",
                  disabled: busy,
                  onSelect: confirming("merge", () => acts.merge(detail.head, method, false)),
                },
              ]
            : []),
          ...(shows.disableAutoMerge
            ? [
                {
                  label: "Disable auto-merge",
                  icon: "stop" as const,
                  disabled: busy,
                  onSelect: () => acts.act("disable-auto-merge"),
                },
              ]
            : shows.enableAutoMerge
              ? [
                  {
                    label:
                      asking === "enable-auto-merge" ? "Confirm auto-merge?" : "Enable auto-merge",
                    icon: (asking === "enable-auto-merge" ? "check" : "clock") as "check" | "clock",
                    detail: AUTO_MERGE_WORDS,
                    disabled: busy,
                    onSelect: confirming("enable-auto-merge", () =>
                      acts.merge(detail.head, method, true),
                    ),
                  },
                ]
              : []),
        ]
      : [],
    shows.mergeMethods
      ? allowed.map((each) => ({
          kind: "choice" as const,
          label: MERGE_METHOD_LABELS[each],
          checked: each === method,
          disabled: busy,
          onSelect: () => pick(each),
        }))
      : [],
    [
      {
        label: `Open on ${hostName(ref.repo.host)}`,
        icon: "ownWindow",
        onSelect: () => open(prPage(ref)),
      },
      { label: "Copy link", icon: "link", onSelect: () => copy(prPage(ref)) },
      {
        label: "Copy PR number",
        icon: "copy",
        keys: commands.copyPrNumber,
        onSelect: () => copy(`#${ref.number}`),
      },
      ...(checkout === null
        ? []
        : [
            {
              label: "Copy checkout command",
              icon: "copy" as const,
              disabled: busy,
              onSelect: () => acts.copyCheckout(checkout),
            },
          ]),
    ],
    open_ && can(detail, "close")
      ? [
          {
            label:
              asking === "close"
                ? "Confirm close?"
                : ref.repo.host === "bitbucket.org"
                  ? "Decline pull request"
                  : "Close pull request",
            icon: "close",
            danger: true,
            disabled: busy,
            onSelect: confirming("close", () => acts.act("close")),
          },
        ]
      : detail.state === "closed" && can(detail, "reopen")
        ? [
            {
              label: "Reopen pull request",
              icon: "undo",
              disabled: busy,
              onSelect: () => acts.act("reopen"),
            },
          ]
        : detail.state === "merged" && can(detail, "revert")
          ? [
              {
                label: asking === "revert" ? "Confirm revert?" : "Revert changes",
                icon: "undo",
                danger: asking === "revert",
                disabled: busy,
                onSelect: confirming("revert", acts.revert),
              },
            ]
          : [],
    canDeleteBranch(detail)
      ? [
          {
            label: acts.pending === "delete-branch" ? "Deleting branch…" : "Delete branch",
            icon: "delete",
            detail: detail.headBranch,
            danger: true,
            disabled: busy,
            onSelect: deleteBranch,
          },
        ]
      : [],
  ];
}

/** Asks before deleting the pull request's branch, as T3's native confirm. */
export function DeleteBranchDialog({
  detail,
  acts,
  close,
}: {
  detail: PrDetail;
  acts: PrActsState;
  close: () => void;
}) {
  const ref = detail.ref;
  return (
    <ConfirmModal
      title={`Delete branch ${detail.headBranch}?`}
      body={`This deletes ${detail.headBranch} from ${detail.fork?.repository ?? `${ref.repo.owner}/${ref.repo.name}`}. Local branches and worktrees are not changed.`}
      destructive
      confirmLabel="Delete branch"
      onConfirm={() => {
        close();
        acts.deleteBranch(detail.head);
      }}
      onCancel={close}
    />
  );
}

/** The actions menu, T3's `PullRequestActionsMenu` in its order. */
function ActionsMenu({
  detail,
  primary,
  method,
  mergeConfirmation,
  allowed,
  pick,
  acts,
  refresh,
  refreshing,
  writeGuide,
}: {
  detail: PrDetail;
  primary: ReturnType<typeof primaryControlOf>;
  method: MergeMethod;
  mergeConfirmation: string;
  allowed: readonly MergeMethod[];
  pick: (method: MergeMethod) => void;
  acts: PrActsState;
  refresh: () => void;
  refreshing: boolean;
  writeGuide: () => void;
}) {
  const menu = useActionMenu();
  const open = useOpen();
  const editMaintainers = useCall(prService.edit);
  const [deleting, setDeleting] = useState(false);
  // An item that confirms: the menu opens again with it asking, for T3's three seconds.
  const [confirmation, setAsking] = useState<{
    readonly key: string;
    readonly action: string;
    readonly take: () => void;
  } | null>(null);
  const asking = confirmation?.key === mergeConfirmation ? confirmation.action : null;
  const reopening = useRef(false);
  useEffect(() => {
    if (asking === null) return;
    const timer = setTimeout(() => setAsking(null), 3000);
    return () => clearTimeout(timer);
  }, [asking]);
  useEffect(() => {
    if (menu.open) {
      reopening.current = false;
      return;
    }
    if (!reopening.current) setAsking(null);
  }, [menu.open]);
  const confirming = (action: string, act: () => void) => () => {
    if (asking === action && confirmation !== null) {
      setAsking(null);
      confirmation.take();
      return;
    }
    setAsking({ key: mergeConfirmation, action, take: act });
    reopening.current = true;
    requestAnimationFrame(() => menu.button.ref.current?.click());
  };
  const groups: MenuGroups = menuGroupsOf({
    detail,
    primary,
    method,
    allowed,
    pick,
    acts,
    refresh,
    refreshing,
    writeGuide,
    asking,
    confirming,
    deleteBranch: () => setDeleting(true),
    maintainers: {
      busy: editMaintainers.busy,
      set: (on) => void editMaintainers.run({ ...acts.writes, maintainerEdits: on }),
    },
    open,
  });
  return (
    <>
      <Tooltip label={refreshing ? "Refreshing pull request" : "More pull request actions"}>
        <Button
          {...menu.button}
          size="sm"
          variant="ghost"
          aria-label={refreshing ? "Refreshing pull request" : "More pull request actions"}
          icon={<Glyph name={refreshing ? "refresh" : "more"} />}
        />
      </Tooltip>
      <ActionMenu menu={menu} label="Pull request actions" groups={groups} />
      {deleting && (
        <DeleteBranchDialog detail={detail} acts={acts} close={() => setDeleting(false)} />
      )}
    </>
  );
}

/** Update branch and Update with rebase, in the base's freshness card (GitHub). */
export function UpdateButtons({ detail, acts }: { detail: PrDetail; acts: PrActsState }) {
  const methods = (detail.capabilities.updateMethods ?? []).filter((each) =>
    (detail.viewer.permissions.updateMethods ?? []).includes(each),
  );
  if (!can(detail, "update-branch") || methods.length === 0) return null;
  const busy = acts.pending !== null;
  return (
    <span className="code-pr-fresh-actions">
      {methods.includes("merge") && (
        <Button size="xs" disabled={busy} onClick={() => acts.updateBranch(detail.head, "merge")}>
          {acts.pending === "update-branch" ? "Updating…" : "Update branch"}
        </Button>
      )}
      {methods.includes("rebase") && (
        <Button
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => acts.updateBranch(detail.head, "rebase")}
        >
          Update with rebase
        </Button>
      )}
    </span>
  );
}

/** T3's Approve workflows to run, on the Summary tab's bar. */
export function ApproveWorkflows({ detail, acts }: { detail: PrDetail; acts: PrActsState }) {
  const confirm = useInlineConfirm(prKey(detail.ref));
  const now =
    acts.pending === "approve-workflows"
      ? "Approving…"
      : confirm.isArmed("approve-workflows")
        ? "Confirm approve?"
        : "Approve workflows to run";
  return (
    <Tooltip label={now}>
      <Button
        size="xs"
        className="code-pr-warn-outline"
        disabled={acts.pending !== null}
        aria-label={now}
        icon={<Glyph name="run" />}
        {...confirm.props("approve-workflows", () => acts.approveWorkflows(detail.head))}
      >
        <Steady words={["Approve workflows to run", "Confirm approve?"]} now={now} />
      </Button>
    </Tooltip>
  );
}

/** Fix on one finding, T3's label beside this thread's chat: "Fix" on a
 * remark or thread, "Fix in this thread" on a check. Sent, it says so. */
export function FixButton({
  finding,
  label,
  acts,
  detail,
}: {
  finding: Finding;
  label: string;
  acts: PrActsState;
  detail: Pick<PrDetail, "ref" | "head" | "fork">;
}) {
  const sent = acts.handedOver(handOffKey(detail.ref, detail.head, findingWhat(finding)));
  const running = acts.pending === `finding:${findingKey(finding)}`;
  const fork = !acts.inThread && detail.fork !== null;
  // T3's labels from the page: "Fix in a thread" on a remark, "Fix" on a check.
  const shown = acts.inThread ? label : finding.kind === "check" ? "Fix" : "Fix in a thread";
  return (
    <Tooltip
      label={
        fork
          ? FROM_FORK
          : sent
            ? sentLabel(acts)
            : acts.inThread
              ? "Hand this to the thread's agent to fix"
              : "Hand this to a thread on its branch to fix"
      }
    >
      <Button
        size="xs"
        variant="ghost"
        className="code-pr-fix"
        disabled={acts.pending !== null || sent || fork}
        icon={<Glyph name={sent ? "check" : "tool"} />}
        onClick={() => acts.fixFinding(finding)}
      >
        {running ? "Sending…" : sent ? "Sent" : shown}
      </Button>
    </Tooltip>
  );
}
