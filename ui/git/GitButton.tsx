// A thread's one Git act, in its details card under the chosen repository's
// branch, and in Changes' dock on a compact page. Its label is read from Git
// when the thread opens, when the agent's turn ends and after each of its own
// actions, never stored.
// With several repositories it acts on the one the card has chosen
// (`chosen.ts`), and on that one alone. What it did
// stays as a plain line until its next action; what refused it stays in its
// place with the failure's words and its one next step.
import { useCall, useCommand, useComputer, useLive, useRead } from "@matter/sdk/window";
import {
  Button,
  Icon,
  ProblemNotice,
  Tooltip,
  useAgentConversation,
  useCompact,
  useInHand,
  useSidebar,
  type WindowLead,
} from "@matter/ui";
import {
  type ComponentProps,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { prKey } from "../../src/domain/prs/model.ts";
import { gitService } from "../../src/git/service.ts";
import { prService } from "../../src/prs/service.ts";
import { connectionsService, repositoriesService } from "../../src/repositories/service.ts";
import { reviewService } from "../../src/review/service.ts";
import { commands } from "../../src/service.ts";
import type { MembershipId } from "../../src/stored/ids.ts";
import type { Failure as KeptFailure } from "../../src/stored/repositories.ts";
import type { Membership, Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { gitAct } from "../acts/head.ts";
import { isWorking } from "../acts/place.ts";
import { DetailsOver, useDetailsReveal } from "../details/reveal.ts";
import { problemOf } from "../failure.ts";
import { followRevision, usePrReadCache } from "../kept-reads.ts";
import { isMerged } from "../list/thread-list-state.ts";
import { middleCut } from "../middle.tsx";
import { prOnScreen } from "../pr/logic.ts";
import { useReadAgainAt, useThreadMoves } from "../review/reading.ts";
import { useThreadLocation } from "../thread/location.tsx";
import { useRefusedForTrust } from "../thread/trust-wait.ts";
import { ActLink, useActLink } from "./act-link.ts";
import {
  asksTrust,
  faceOf,
  lookupWords,
  prOnBranchNow,
  prWordsOf,
  signInWords,
  withKeptPr,
} from "./button.ts";
import { CommitDialog, STILL_WAITING } from "./CommitDialog.tsx";
import { useChosen } from "./chosen.ts";
import { GitCommand } from "./GitCommand.tsx";
import { Dot } from "./Mark.tsx";
import { Merged } from "./Merged.tsx";
import { PrDialog } from "./PrDialog.tsx";
import { Running } from "./Running.tsx";
import { Said } from "./said.tsx";
import { sharedPrefix, splitName } from "./switcher.ts";
import "./git.css";

/** How many letters the act and a repository's name take in Changes' dock,
 * which has that room on a phone 320 wide. */
const DOCK_LETTERS = 18;

/** A focus and a page shown again within this long are one return to the window. */
const RETURN_MS = 1000;

type Failure = {
  readonly _tag: string;
  readonly message: string;
  readonly guidance?: string;
  /** What Git printed, and its command as the person would run it again. */
  readonly output?: string;
  readonly command?: string | null;
};

/** What went wrong around the act, and its one way on. */
function Failed({
  problem,
  children,
}: {
  problem: ComponentProps<typeof ProblemNotice>["problem"];
  children: ReactNode;
}) {
  return (
    <div className="code-git-line">
      <ProblemNotice problem={problem} />
      {children}
    </div>
  );
}

/** The Git act as the card draws it: as wide as the card, in Matter's quiet
 * fill, never the window's accent, so it is no louder than the card. Why it
 * is off, or what it does, is its tooltip; a pull request's checks are the
 * dot after its words. */
function GitAction({
  lead,
  checks,
}: {
  lead: WindowLead & { readonly icon?: string | undefined };
  /** Its pull request's checks: their tone and their words. */
  checks: { readonly tone: "ok" | "warn" | "danger" | null; readonly word: string } | null;
}) {
  const why = typeof lead.disabled === "string" ? lead.disabled : undefined;
  const off = lead.disabled !== undefined && lead.disabled !== false;
  const says = why ?? lead.detail ?? checks?.word;
  const button = (
    <Button
      size="sm"
      fill
      className="code-details-git"
      aria-description={says}
      aria-disabled={off || undefined}
      busy={lead.busy}
      icon={lead.icon === undefined ? undefined : <Icon name={lead.icon as never} />}
      onClick={off ? undefined : lead.onSelect}
    >
      {lead.label}
      {checks?.tone != null && <Dot tone={checks.tone} />}
    </Button>
  );
  return (
    <fieldset aria-label="Git" className="code-git-act">
      {says === undefined ? button : <Tooltip label={says}>{button}</Tooltip>}
    </fieldset>
  );
}

/** How long an act holds its repository as the one acted on: to its end
 * while it runs, and while Changes shows why it failed. */
type Hold = "running" | "failed" | null;

function OnRepository({
  thread,
  membership,
  name,
  hold,
  shown,
}: {
  thread: Thread;
  membership: Membership;
  /** What the act names it: none for a thread's only one, or on a computer. */
  name: string | null;
  hold: (membership: MembershipId, hold: Hold) => void;
  shown: boolean;
}) {
  const at = { threadId: thread.id, membershipId: membership.id };
  const owner = useAgentConversation(thread.agentKey).address;
  const hand = useInHand();
  const covered = useActLink("slot") !== null;
  const [dialog, setDialog] = useState<
    { readonly kind: "commit" } | { readonly kind: "pr"; readonly head: string } | null
  >(null);
  const [pushing, setPushing] = useState<string | null>(null);
  const [retryPush, setRetryPush] = useState<{ head: string; trustKey: string } | null>(null);
  const mergeOrigin = useCall(gitService.mergeOrigin);
  // Keep reads live when the card is visible, when Changes' dock displays the
  // Git act on a compact page, or while a dialog/push/merge is running.
  const active =
    shown ||
    covered ||
    dialog !== null ||
    pushing !== null ||
    mergeOrigin.busy ||
    retryPush !== null;
  // Keep local Git standing reads live even when the details card is closed
  // (popover mode) so branch moves stay tracked; gate host reads on `active`.
  const standing = useRead(gitService.standing, { ...at, localOnly: true });
  // Its computer isn't reached now: every act on it is off, Matter's line
  // over the window saying why.
  const unreached = useComputer()?.reached === false;
  // Every repository of the thread looked for on its host, through the lane
  // at its pace, with no Git: one read, shared with the details card.
  const discovery = useRead(gitService.discoverPrs, active ? { threadId: thread.id } : undefined);
  const lookAgain = useCall(gitService.discoverPrs);
  const title = useLive(
    repositoriesService.repositories,
    (rows) => rows.find((row) => row.id === membership.repositoryId)?.title ?? "",
  );
  const trustKey = useLive(repositoriesService.repositories, (rows) => {
    const row = rows.find((r) => r.id === membership.repositoryId);
    return JSON.stringify([row?.trust, row?.trustedSettings]);
  });
  useEffect(() => {
    if (retryPush !== null && retryPush.trustKey !== trustKey) {
      setRetryPush(null);
      setFailure(null);
      setPushing(retryPush.head);
    }
  }, [retryPush, trustKey]);
  const signsInWithGh = useLive(connectionsService.connections, (all) =>
    all.some(
      ({ authentication }) =>
        authentication._tag === "github" && authentication.credential === "gh",
    ),
  );
  const waiting = useLive(gitService.stillWaiting, (ids) => ids.includes(membership.id));
  const working = useLive(threadsService.agents, (agents) => isWorking(agents[thread.agentKey]));
  const trust = useCall(repositoriesService.trust);
  const readAgain = useCall(reviewService.readAgain);
  // Only while the worktree is on its branch, as Git has it now: another
  // branch, or none, has none kept.
  const keptAny = useLive(gitService.pullRequests, (all) => all[membership.id]);
  const kept = prOnBranchNow(
    keptAny,
    membership.worktree,
    standing.kind === "ready"
      ? standing.value
      : standing.kind === "idle"
        ? undefined
        : standing.last,
  );
  // ⌘⇧K, in Matter's Shortcuts: the number of the pull request on screen, the
  // PR tab's where it shows one, else this repository's.
  const location = useThreadLocation();
  const onScreen = useLive(gitService.pullRequests, (all) =>
    prOnScreen(thread, all, location.params),
  );
  useCommand(commands.copyPrNumber, () => {
    const number = onScreen ?? kept?.ref.number;
    if (number !== undefined) void navigator.clipboard.writeText(String(number));
  });
  // Read while shown and a PR exists: match `PrDetail`'s revision key so the
  // SDK deduplicates both subscriptions.
  const prCache = usePrReadCache();
  const prRevision =
    kept === undefined ? undefined : followRevision(prCache, `status:${prKey(kept.ref)}`);
  const shownPr = useRead(
    prService.live,
    active && kept !== undefined ? { ...at, ...prRevision } : undefined,
  );
  const live = shownPr.kind === "ready" ? (shownPr.value ?? undefined) : undefined;
  const [outcome, setOutcome] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const { again } = standing;
  const { showEndPanel } = useSidebar();
  const putSheetAway = useContext(DetailsOver);
  // The thread's banner is under Changes, or under the card's own sheet.
  const bannerCovered = covered || putSheetAway !== null;
  const reveal = useDetailsReveal();
  // Refused for the person's trust: the thread's banner says it, not this.
  const readRefused = useRefusedForTrust(
    thread.id,
    membership.repositoryId,
    standing.kind === "failed" ? standing.problem : undefined,
  );
  const actRefused = useRefusedForTrust(thread.id, membership.repositoryId, failure ?? undefined);
  // Read again when Code checks the thread again: a turn's start and end
  // (the agent may have changed files or committed), a commit or push, a yes
  // to its trust.
  useReadAgainAt(useThreadMoves(thread), standing, true);
  useReadAgainAt(live?.status?.state ?? "unread", standing, active);
  const local = useRead(gitService.localChanges, active ? { threadId: thread.id } : undefined);
  useReadAgainAt(local.kind === "ready" ? String(local.value) : "0", standing, active);
  // Back to the front: Git once, and the host for a pull request made
  // meanwhile, through the lane (held for its minute). The window's focus
  // and its page showing again come together: they are one return.
  const returned = useRef(Number.NEGATIVE_INFINITY);
  // The look waits for that read: it looks by the branch Git's read keeps,
  // which a switch made elsewhere moved.
  const looksAfterRead = useRef(false);
  const focused = useEffectEvent(() => {
    if (!active) return;
    const now = Date.now();
    if (now - returned.current < RETURN_MS) return;
    returned.current = now;
    looksAfterRead.current = true;
    again();
  });
  const [looks, setLooks] = useState(0);
  const lookNow = useEffectEvent(() => {
    if (active) discovery.again();
  });
  useEffect(() => {
    if (looks > 0 && active) lookNow();
  }, [looks, active]);
  useEffect(() => {
    if (!looksAfterRead.current || standing.kind === "loading") return;
    looksAfterRead.current = false;
    setLooks((before) => before + 1);
  }, [standing.kind]);
  // Any of the thread's repositories now on another branch, as a read of Git
  // keeps it (this one's, or the details card's of all): look again.
  const branches = thread.repositories
    .map((each) => (each.worktree._tag === "planned" ? "" : each.worktree.branch))
    .join("\n");
  const branchesSeen = useRef(branches);
  useEffect(() => {
    if (branchesSeen.current === branches) return;
    branchesSeen.current = branches;
    setLooks((before) => before + 1);
  }, [branches]);
  // Why this repository's pull request couldn't be looked for: Try again's
  // own answer, until the next look of them all.
  const looked = discovery.kind === "ready" ? discovery.value : undefined;
  const [tried, setTried] = useState<{ readonly failure: KeptFailure | undefined }>();
  useEffect(() => {
    if (looked !== undefined) setTried(undefined);
  }, [looked]);
  const notFound = tried === undefined ? looked?.[membership.id] : tried.failure;
  const lookup =
    lookAgain.problem !== undefined
      ? lookupWords(lookAgain.problem)
      : notFound === undefined
        ? null
        : lookupWords({ _tag: notFound.code, ...problemOf(notFound) });
  useEffect(() => {
    if (!active) return;
    const visible = () => {
      if (document.visibilityState === "visible") focused();
    };
    window.addEventListener("focus", focused);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("focus", focused);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [active]);

  // Read as the card first becomes active: a read kept from an earlier look is read again.
  const refreshedOnce = useRef(false);
  useEffect(() => {
    if (!active || refreshedOnce.current) return;
    refreshedOnce.current = true;
    if (standing.kind === "ready") again();
    if (discovery.kind === "ready") discovery.again();
  }, [active, standing.kind, again, discovery]);

  // What it did is the word until the agent's next turn starts, which may
  // change what it says (another commit, a branch that diverged).
  useEffect(() => {
    if (working) setOutcome(null);
  }, [working]);

  useEffect(() => {
    if (outcome === null) return;
    const timer = setTimeout(() => setOutcome(null), 10_000);
    return () => clearTimeout(timer);
  }, [outcome]);

  const acted = (said: string | null, failed: Failure | null) => {
    setOutcome(said);
    setFailure(failed);
    // What refused it is said in the details card: the card comes to show it.
    if (failed !== null && !covered) reveal();
    again();
  };
  // As soon as the look keeps a pull request for this branch, it is the button's.
  const now = withKeptPr(
    standing.kind === "ready"
      ? standing.value
      : standing.kind === "idle"
        ? undefined
        : standing.last,
    kept,
    live,
  );
  const face = now === undefined ? null : faceOf(now);
  const press = () => {
    if (now === undefined || face === null) return;
    setOutcome(null);
    setFailure(null);
    if (face.action === "mergeOrigin" && now._tag === "diverged" && now.head && now.remote)
      void mergeOrigin
        .run({ ...at, head: now.head, remote: now.remote, branch: now.branch })
        .then((ran) =>
          acted(ran.ok ? "Merged origin’s commits." : null, ran.ok ? null : (ran.problem ?? null)),
        );
    else if (face.action === "commit") setDialog({ kind: "commit" });
    else if (face.action === "createPr" && now._tag === "pushed")
      setDialog({ kind: "pr", head: now.head });
    else if (face.action === "viewPr" && now._tag === "pr") {
      // The pull request's own tab beside the thread; Open on GitHub is its number there.
      location.change?.({ panel: "pr", pr: membership.id, held: undefined });
      showEndPanel();
      putSheetAway?.();
    } else if (face.action === "push" && now._tag === "unpushed") setPushing(now.head);
  };
  const shownHead =
    now?._tag === "pushed" ? now.head : now?._tag === "changes" ? (now.pushed?.head ?? null) : null;

  const trustRepository = () =>
    void trust.run({ id: membership.repositoryId }).then((ran) => {
      if (ran.ok) acted(null, null);
      else if (ran.problem !== undefined && ran.problem.code !== "DECLINED")
        acted(null, ran.problem);
    });
  const act = gitAct({
    face,
    away: unreached,
    reading: standing.kind === "loading",
    pushing: pushing !== null,
    merging: mergeOrigin.busy,
  });
  const pressEvent = useEffectEvent(press);
  const stablePress = useCallback(() => pressEvent(), []);
  const named = name !== null && pushing === null && face !== null;
  const lead = {
    ...act,
    label: named ? `${act.label} ${name}` : act.label,
    onSelect: stablePress,
  };
  // In the dock it stands beside the count and the arrows.
  const short = named
    ? `${act.label} ${middleCut(name, DOCK_LETTERS - act.label.length, (each) => each.length)}`
    : act.label;
  const dockedDetail = act.detail ?? (short === lead.label ? undefined : lead.label);
  const { disabled, busy, waiting: waits, icon } = act;
  const whole = lead.label;
  const docked = useMemo((): WindowLead => {
    const said = { disabled, busy, waiting: waits, detail: dockedDetail, onSelect: stablePress };
    // In the hand the act has the bar's whole row, and a sign in the "…".
    return hand ? { ...said, label: whole, icon } : { ...said, label: short };
  }, [disabled, busy, waits, icon, hand, whole, short, dockedDetail, stablePress]);
  const link = useContext(ActLink);
  useLayoutEffect(() => link.say({ lead: docked }), [link, docked]);
  useLayoutEffect(() => () => link.say({ lead: null }), [link]);
  const holds: Hold =
    pushing !== null || mergeOrigin.busy || dialog !== null || retryPush !== null
      ? "running"
      : failure !== null
        ? "failed"
        : null;
  useEffect(() => {
    hold(membership.id, holds);
  }, [hold, membership.id, holds]);

  return (
    <div className="code-git">
      <GitAction lead={lead} checks={kept === undefined ? null : prWordsOf(kept, live)} />
      <div className="code-git-said">
        <Said>
          {face?.hint && now?._tag !== "nothing" && <p className="code-git-line">{face.hint}</p>}
          {face?.also != null && (
            // A commit of part of the work, with the rest still changed: its
            // commits can go now, Commit staying the button's act.
            <div className="code-git-line">
              <p>
                {face.also.action === "push"
                  ? `Commits on ${face.also.branch} aren’t pushed yet.`
                  : face.also.branch}
              </p>
              <Button
                size="sm"
                busy={pushing !== null}
                disabled={unreached}
                onClick={() => {
                  setOutcome(null);
                  setFailure(null);
                  if (face.also?.action === "push") setPushing(face.also.head);
                  else if (face.also?.action === "createPr")
                    setDialog({ kind: "pr", head: face.also.head });
                }}
              >
                {face.also.action === "push" ? "Push" : "Create PR"}
              </Button>
            </div>
          )}
          {lookup !== null && (
            <Failed problem={lookup}>
              <Button
                size="sm"
                busy={lookAgain.busy}
                disabled={unreached}
                onClick={() =>
                  void lookAgain
                    .run({ threadId: thread.id, membershipId: membership.id, again: true })
                    .then((ran) => {
                      if (ran.ok) setTried({ failure: ran.value[membership.id] });
                    })
                }
              >
                Try again
              </Button>
            </Failed>
          )}
          {standing.kind === "failed" && (!readRefused || bannerCovered) && (
            <Failed problem={standing.problem}>
              <Button
                size="sm"
                disabled={unreached}
                onClick={() => {
                  // Code checks the thread again: the card and the panels read alike.
                  again();
                  void readAgain.run({ threadId: thread.id });
                }}
              >
                Read again
              </Button>
            </Failed>
          )}
          {outcome !== null && (
            <p className="code-git-line" role="status">
              {outcome}
            </p>
          )}
          {/* What the act ended in, unless the banner that says it is over Changes. */}
          {failure !== null && (!actRefused || bannerCovered) && (
            <Failed
              problem={{
                message: failure.message,
                guidance: signInWords(failure._tag, signsInWithGh) ?? failure.guidance,
              }}
            >
              {failure.output && <pre className="code-git-output">{failure.output}</pre>}
              {failure.command != null && <GitCommand command={failure.command} owner={owner} />}
              {asksTrust(failure._tag) && (
                <Button
                  size="sm"
                  busy={trust.busy}
                  disabled={unreached}
                  onClick={trustRepository}
                >{`Trust ${title}…`}</Button>
              )}
            </Failed>
          )}
          {pushing !== null && waiting && (
            <div className="code-git-line">
              <p>{STILL_WAITING}</p>
              <Button size="sm" onClick={() => setPushing(null)}>
                Cancel
              </Button>
            </div>
          )}
        </Said>
      </div>
      {pushing !== null && (
        <Running
          method={gitService.push}
          input={{ ...at, head: pushing }}
          onEnd={(ran) => {
            setPushing(null);
            if (ran.ok) acted(`Pushed to origin's ${ran.value.branch}.`, null);
            else if (ran.problem !== undefined) {
              if (asksTrust(ran.problem._tag)) setRetryPush({ head: pushing, trustKey });
              acted(null, ran.problem);
            }
          }}
        />
      )}
      {dialog?.kind === "commit" && (
        <CommitDialog
          at={at}
          repository={{ id: membership.repositoryId, title }}
          onClose={(committed) => {
            setDialog(null);
            acted(committed === null ? null : "Committed.", null);
          }}
        />
      )}
      {dialog?.kind === "pr" && (
        <PrDialog
          at={at}
          head={dialog.head}
          currentHead={shownHead}
          onClose={(made) => {
            setDialog(null);
            acted(
              made === null
                ? null
                : made.made
                  ? `Pull request #${made.number} created.`
                  : `Pull request #${made.number} was already open for this branch.`,
              null,
            );
          }}
        />
      )}
    </div>
  );
}

export function GitButton({ thread, shown = true }: { thread: Thread; shown?: boolean }) {
  const { membership: chosen, present } = useChosen(thread);
  const compact = useCompact();
  const sheet = useContext(DetailsOver);
  const inChanges = useActLink("inView");
  // Over Changes, the card's sheet acts on the repository it shows.
  const inView = sheet === null ? inChanges : null;
  // The one in view in Changes, held there while its act runs or failed, so
  // a scroll ends and hides nothing; else the one the card has chosen.
  const [held, setHeld] = useState<{ readonly id: MembershipId; readonly hold: Hold } | null>(null);
  const link = useContext(ActLink);
  const hold = useCallback(
    (id: MembershipId, now: Hold) =>
      setHeld((was) =>
        now === null
          ? null
          : link.get().inView === null
            ? was?.id === id
              ? { id, hold: now }
              : null
            : { id, hold: now },
      ),
    [link],
  );
  const wanted = held !== null && (held.hold === "running" || inView !== null) ? held.id : inView;
  const membership = present.find((each) => each.id === wanted) ?? chosen;
  const name = useLive(repositoriesService.repositories, (rows) => {
    if (!compact || thread.repositories.length <= 1 || membership === undefined) return null;
    const titles = thread.repositories.map(
      (each) => rows.find((row) => row.id === each.repositoryId)?.title ?? "",
    );
    const at = thread.repositories.findIndex((each) => each.id === membership.id);
    return splitName(titles[at] ?? "", sharedPrefix(titles)).own;
  });
  if (isMerged(thread)) return <Merged thread={thread} />;
  if (membership === undefined) return null;
  return (
    <div className="code-git-bar">
      <OnRepository
        key={membership.id}
        thread={thread}
        membership={membership}
        name={name}
        hold={hold}
        shown={shown}
      />
    </div>
  );
}
