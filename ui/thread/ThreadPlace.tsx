// A thread's page, put together from its parts, one file each: its details
// card with the title row's actions, its worktrees' setup while there is
// something to watch or do, and Matter's conversation for its agent. The
// frame and its sidebar stay as the window moves from thread to thread; the
// page's body and panel are its thread's, drawn anew for another thread, so
// nothing in them holds the thread before's state or a call still running
// for it.
import type { GluonRef } from "@matter/sdk";
import type { Navigate, PlaceProps, QuarkClient } from "@matter/sdk/window";
import {
  useCall,
  useComputer,
  useLive,
  useNavigate,
  useRead,
  useWindowName,
} from "@matter/sdk/window";
import { Button, ListState, ProblemNotice, useInHand, useSidebar } from "@matter/ui";
import {
  Fragment,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { holdsService } from "../../src/around/holds-service.ts";
import { gitService } from "../../src/git/service.ts";
import { threadListService } from "../../src/list/service.ts";
import { statusOf } from "../../src/list/status.ts";
import { prService } from "../../src/prs/service.ts";
import { NOTHING_HELD } from "../../src/stored/holds.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { RemoteFiles } from "../around/remote.tsx";
import { ClientContext } from "../client.ts";
import { ThreadDetails } from "../details/ThreadDetails.tsx";
import { Frame, Framed } from "../Frame.tsx";
import type { ShownFile } from "../files/FilesPanel.tsx";
import { FrameLink } from "../frame-link.ts";
import { ActLink, makeActLink } from "../git/act-link.ts";
import { prOnBranchNow } from "../git/button.ts";
import { answerOf, threadReads, useForgetDeletedThreads, useKeptValue } from "../kept-reads.ts";
import { sectionsOf, shownOf } from "../list/thread-list-state.ts";
import { changesName } from "../review/ReviewPanel.tsx";
import type { views } from "../views.ts";
import { Part, THREAD_ASKS, useShellArrived } from "./arrived.tsx";
import { Chat, type ShowFile } from "./Chat.tsx";
import { DeletedHere } from "./deleted-here.ts";
import { fileAcross } from "./file-across.ts";
import { HoldChangesContext, useHoldChangesOf } from "./hold-changes.tsx";
import { type LocationChange, ThreadLocation } from "./location.tsx";
import { type PanelTab, panelLabel } from "./panel-tabs.ts";
import { RightPanel } from "./RightPanel.tsx";
import { SetupPanel } from "./SetupPanel.tsx";
import { TerminalDrawer } from "./TerminalDrawer.tsx";

export function ThreadPlace(props: PlaceProps<typeof views, "thread">) {
  return (
    <Framed
      asks={props.params.panel === "pr" ? [...THREAD_ASKS, prService.handedOff] : THREAD_ASKS}
    >
      <ThreadPage {...props} />
    </Framed>
  );
}

const EMPTY_NUMBERS: readonly number[] = [];

/** Computes the next thread to open after deletion or when a thread is gone,
 * isolated in a leaf so normal thread rendering doesn't subscribe to global
 * `threads`/`agents`/`settingUp`/`turns` live maps. */
function useNextThread(currentId: ThreadId): Thread | undefined {
  const threads = useLive(threadsService.threads);
  const agents = useLive(threadsService.agents);
  const settingUp = useLive(threadsService.settingUp);
  const turns = useLive(threadListService.turns);
  const { pinned, active } = sectionsOf(
    threads,
    (thread) =>
      shownOf(
        statusOf(thread, agents[thread.agentKey], turns[thread.agentKey]),
        thread.repositories.some((each) => settingUp[each.id] !== undefined),
      ),
    Date.now(),
  );
  return [...pinned, ...active].find((thread) => thread.id !== currentId);
}

function NavigateAfterDelete({
  currentId,
  navigate,
}: {
  currentId: ThreadId;
  navigate: Navigate<typeof views>;
}) {
  const next = useNextThread(currentId);
  useEffect(() => {
    if (next === undefined) navigate("start", {});
    else navigate("thread", { id: next.id });
  }, [next, navigate]);
  return null;
}

/** In the hand, the way on from a deleted thread is the list. */
function ListAfterDelete() {
  const { showList } = useSidebar();
  const leave = useEffectEvent(showList);
  useEffect(() => leave(), []);
  return null;
}

function NextThreadAction({
  currentId,
  navigate,
}: {
  currentId: ThreadId;
  navigate: Navigate<typeof views>;
}) {
  const next = useNextThread(currentId);
  if (next === undefined) return null;
  return (
    <Button variant="primary" onClick={() => navigate("thread", { id: next.id })}>
      Open the next thread
    </Button>
  );
}

function ThreadPage({ params, client }: PlaceProps<typeof views, "thread">) {
  // Each thread's body and panel are its own, and IDs are each computer's: a
  // window turned to another computer's thread of the same ID draws them
  // anew, so a Delete asked on one never moves the other.
  const on = useComputer()?.on;
  const key = `${on}/${params.id}`;
  const navigate = useNavigate<typeof views>();
  const hand = useInHand();
  useShellArrived();
  const listed = useLive(threadsService.threads, (rows) =>
    rows.find((each) => each.id === params.id),
  );
  const deleted = useForgetDeletedThreads();
  // A Delete asked on another thread gives way to this one's, as a newer
  // page's would; one asked again here waits for the first.
  const remove = useCall(threadListService.delete, { latest: true });
  // The page a Delete was asked on, and the one it deleted, by `key`: the
  // window may have moved on meanwhile, and then it stays where it is. Both
  // are let go as another thread shows.
  const [deleting, setDeleting] = useState<string>();
  const [deletedHere, setDeletedHere] = useState<string>();
  const [shownKey, setShownKey] = useState(key);
  if (shownKey !== key) {
    setShownKey(key);
    setDeleting(undefined);
    setDeletedHere(undefined);
  }
  // A settled thread past the windows' copy (the last 50 settled) is read
  // as it is now: opened from search, it moves back into the copy if unsettled.
  const past = useRead(
    threadListService.thread,
    listed === undefined && !deleted.includes(params.id) ? { threadId: params.id } : undefined,
  );
  const gone =
    deleted.includes(params.id) ||
    (past.kind === "failed" && past.problem.code === "THREAD_NOT_FOUND");
  useEffect(() => {
    if (gone) threadReads.delete(params.id);
  }, [gone, params.id]);
  const lastThread = useKeptValue(
    threadReads,
    params.id,
    threadListService.thread.member,
    gone ? undefined : (listed ?? answerOf(past)),
  );
  const thread = gone ? undefined : (listed ?? (past.kind === "failed" ? undefined : lastThread));
  // The latest thread's open wins: one still running for the thread before
  // gives way.
  const open = useCall(threadsService.open, { latest: true });
  const change = useCallback<LocationChange>(
    (patch) => {
      const next = Object.fromEntries(
        Object.entries({ ...params, ...patch }).filter(([, value]) => value !== undefined),
      ) as typeof params;
      navigate("thread", next);
    },
    [params, navigate],
  );
  // A repeated press on the same answer link reveals its line again even
  // when the saved location is already there.
  const [asked, setAsked] = useState(0);
  const shown = useMemo<ShownFile | null>(
    () => (params.file === undefined ? null : { path: params.file, line: params.line, asked }),
    [params.file, params.line, asked],
  );
  const held = useLive(holdsService.holds, (all) => all[params.id] ?? NOTHING_HELD);
  const prNumbersKey = useLive(gitService.pullRequests, (all) => {
    if (thread === undefined) return "";
    let out = "";
    for (const membership of thread.repositories) {
      const kept = prOnBranchNow(all[membership.id], membership.worktree, undefined);
      if (kept !== undefined)
        out = out === "" ? String(kept.ref.number) : `${out},${kept.ref.number}`;
    }
    return out;
  });
  const prNumbers = useMemo(
    () => (prNumbersKey === "" ? EMPTY_NUMBERS : prNumbersKey.split(",").map(Number)),
    [prNumbersKey],
  );
  // The tab in front is the window's params, none being the thread's first:
  // the person's pick, an agent's open and an item newly shown each write it,
  // so the latest of them is in front and the window's place says which.
  const tab: PanelTab | null =
    params.panel === "held"
      ? params.held === undefined
        ? null
        : `held:${params.held}`
      : (params.panel ?? null);
  const show = (next: PanelTab) => {
    const across = thread === undefined ? {} : fileAcross(thread, params, next);
    if (next.startsWith("held:"))
      change({ ...across, panel: "held", held: next.slice("held:".length) });
    else change({ ...across, panel: next as Exclude<PanelTab, `held:${string}`>, held: undefined });
  };
  const showFile: ShowFile = ({ path, line }) => {
    setAsked((before) => before + 1);
    change({ panel: "files", file: path, line });
  };
  // The panel's hold, for Beside in the conversation: the panel's changes
  // are its thread's, ending with it.
  const panelHold = useRef<(gluon: GluonRef) => void>(undefined);
  // One for the window: each part says what it says through it while drawn.
  const [acts] = useState(makeActLink);
  const { run } = open;
  // Showing a thread asks Code to open its agent for the conversation, and
  // to make again a worktree that went missing.
  useEffect(() => {
    if (!gone) void run({ threadId: params.id });
  }, [run, params.id, gone]);
  useWindowName(thread?.title ?? "Thread");
  const inThread =
    thread !== undefined &&
    (params.repository === undefined ||
      thread.repositories.some((membership) => membership.repositoryId === params.repository));
  const deleteBusy = remove.busy && deleting === key;
  const runDeleteEvent = useEffectEvent((also: readonly ThreadId[] = []) => {
    if (remove.busy && deleting === key) return;
    setDeleting(key);
    void remove.run({ threadIds: [params.id, ...also] }).then((ran) => {
      if (ran.ok) setDeletedHere(key);
    });
  });
  const runDelete = useCallback((also?: readonly ThreadId[]) => runDeleteEvent(also), []);
  const markGone = useCallback(() => setDeletedHere(key), [key]);
  const deleteHere = useMemo(
    () => (inThread ? { busy: deleteBusy, run: runDelete, gone: markGone } : null),
    [inThread, deleteBusy, runDelete, markGone],
  );
  const files = useSyncExternalStore(acts.subscribe, () => acts.get().files);
  const locationValue = useMemo(() => ({ params, change }), [params, change]);
  // The list deletes the open thread through this page.
  const link = useContext(FrameLink);
  useLayoutEffect(() => link.say({ deleting: deleteHere }), [link, deleteHere]);
  const shownThread = inThread ? thread : undefined;
  /** What the page's body and its panel each draw in: the frame draws the panel. */
  const within = (part: ReactNode) => (
    <ThreadLocation.Provider value={locationValue}>
      <DeletedHere.Provider value={deleteHere}>
        <ClientContext.Provider value={client}>
          <RemoteFiles thread={shownThread} client={client}>
            <ActLink.Provider value={acts}>{part}</ActLink.Provider>
          </RemoteFiles>
        </ClientContext.Provider>
      </DeletedHere.Provider>
    </ThreadLocation.Provider>
  );
  return (
    <>
      {deletedHere === key &&
        (hand ? (
          <ListAfterDelete />
        ) : (
          <NavigateAfterDelete currentId={params.id} navigate={navigate} />
        ))}
      <Frame
        thread={shownThread}
        review={
          shownThread === undefined
            ? null
            : within(
                <ThreadPanel
                  key={key}
                  thread={shownThread}
                  client={client}
                  hold={panelHold}
                  held={held}
                  tab={tab}
                  pick={show}
                  shown={shown}
                />,
              )
        }
        // What the head's glyph opens on a phone: Changes, else the folder.
        reviewIcon={(shownThread?.repositories.length ?? 0) > 0 ? "fileDiff" : "folder"}
        reviewLabel={
          shownThread === undefined
            ? undefined
            : panelLabel(
                shownThread,
                held,
                tab,
                prNumbers,
                hand ? changesName(params.comparison ?? "thread", files) : undefined,
              )
        }
      >
        {within(
          shownThread !== undefined ? (
            <Fragment key={key}>
              <ProblemNotice
                problem={
                  deleting !== key || remove.problem?.code === "DECLINED"
                    ? undefined
                    : remove.problem
                }
              />
              <SetupPanel thread={shownThread} />
              <div className="code-chat">
                <ThreadDetails thread={shownThread} client={client} held={held} pick={show} />
                <Chat
                  thread={shownThread}
                  client={client}
                  opening={open}
                  reopen={() => void run({ threadId: shownThread.id })}
                  showFile={showFile}
                  panel={{
                    held,
                    tab,
                    pick: show,
                    hold: (gluon) => panelHold.current?.(gluon),
                  }}
                />
              </div>
              <Part>
                <TerminalDrawer thread={shownThread} />
              </Part>
            </Fragment>
          ) : (
            <NotShown
              currentId={params.id}
              reading={thread === undefined && !gone && past.kind === "loading"}
              failed={thread === undefined && !gone && past.kind === "failed" ? past : undefined}
              gone={thread === undefined}
              navigate={navigate}
            />
          ),
        )}
      </Frame>
    </>
  );
}

/** The panel beside the thread, with what the person asks to change in what
 * the thread holds: its thread's, so those changes end with it. */
function ThreadPanel({
  thread,
  client,
  hold,
  ...panel
}: {
  thread: Thread;
  client: QuarkClient;
  /** Where the conversation's Beside reaches this panel's hold. */
  hold: RefObject<((gluon: GluonRef) => void) | undefined>;
} & Omit<Parameters<typeof RightPanel>[0], "thread" | "forward">) {
  const changes = useHoldChangesOf(thread.id, client);
  useLayoutEffect(() => {
    hold.current = changes.hold;
    return () => {
      hold.current = undefined;
    };
  });
  return (
    <HoldChangesContext.Provider value={changes}>
      <RightPanel thread={thread} forward={panel.pick} {...panel} />
    </HoldChangesContext.Provider>
  );
}

/** A failure as a problem notice draws it. */
type Problem = NonNullable<Parameters<typeof ProblemNotice>[0]["problem"]>;

/** In the thread's place while it isn't shown: being read, failed to read,
 * gone, or not holding the repository asked. */
function NotShown({
  currentId,
  reading,
  failed,
  gone,
  navigate,
}: {
  currentId: ThreadId;
  reading: boolean;
  failed: { readonly problem: Problem; readonly again: () => void } | undefined;
  gone: boolean;
  navigate: Navigate<typeof views>;
}) {
  if (reading) return <ListState tone="loading">Opening the thread…</ListState>;
  // A read that failed for another reason than the thread being gone says
  // why, with Try again: it is no sign the thread was deleted.
  if (failed !== undefined)
    return (
      <div className="code-chat-problem">
        <ProblemNotice problem={failed.problem} />
        <Button size="sm" onClick={failed.again}>
          Try again
        </Button>
      </div>
    );
  if (gone)
    return (
      <div className="code-gone">
        <ListState className="code-gone-line">This thread isn't in Code any more.</ListState>
        <div className="code-actions">
          <NextThreadAction currentId={currentId} navigate={navigate} />
          <Button onClick={() => navigate("start", {})}>New thread</Button>
        </div>
      </div>
    );
  return <ListState>That repository is not in this thread.</ListState>;
}
