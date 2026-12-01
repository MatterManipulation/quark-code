// A thread's page, put together from its parts, one file each: the header,
// its worktrees' setup while there is something to watch or do, and Matter's
// conversation for its agent. The page is its thread's: drawn anew for
// another thread, so nothing on it holds the thread before's state or a call
// still running for it.
import type { PlaceProps } from "@matter/sdk/window";
import {
  useCall,
  useComputer,
  useLive,
  useNavigate,
  useRead,
  useWindowName,
} from "@matter/sdk/window";
import { Button, ListState, ProblemNotice } from "@matter/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { holdsService } from "../../src/around/holds-service.ts";
import { gitService } from "../../src/git/service.ts";
import { threadListService } from "../../src/list/service.ts";
import { statusOf } from "../../src/list/status.ts";
import { NOTHING_HELD } from "../../src/stored/holds.ts";
import { threadsService } from "../../src/threads/service.ts";
import { OpenIn } from "../around/OpenIn.tsx";
import { ClientContext } from "../client.ts";
import { Frame, Framed } from "../Frame.tsx";
import type { ShownFile } from "../files/FilesPanel.tsx";
import { ActLink, makeActLink } from "../git/act-link.ts";
import { prOnBranchNow } from "../git/button.ts";
import { GitButton } from "../git/GitButton.tsx";
import { answerOf, threadReads, useForgetDeletedThreads, useKeptValue } from "../kept-reads.ts";
import { sectionsOf, shownOf } from "../list/thread-list-state.ts";
import type { views } from "../views.ts";
import { AddRepository } from "./AddRepository.tsx";
import { Part, useShellArrived } from "./arrived.tsx";
import { Chat, type ShowFile } from "./Chat.tsx";
import { DeletedHere } from "./deleted-here.ts";
import { fileAcross } from "./file-across.ts";
import { Header } from "./Header.tsx";
import { HoldChangesContext, useHoldChangesOf } from "./hold-changes.tsx";
import { type LocationChange, ThreadLocation } from "./location.tsx";
import { type PanelTab, panelLabel } from "./panel-tabs.ts";
import { RightPanel } from "./RightPanel.tsx";
import { Scripts, useScriptRunsArrived } from "./Scripts.tsx";
import { SetupPanel } from "./SetupPanel.tsx";
import { TerminalDrawer, TerminalToggle } from "./TerminalDrawer.tsx";

export function ThreadPlace(props: PlaceProps<typeof views, "thread">) {
  // Each thread's page is its own, and IDs are each computer's: a window
  // turned to another computer's thread of the same ID draws a page anew,
  // so a Delete asked on one never moves the other.
  const on = useComputer()?.on;
  const navigate = useNavigate<typeof views>();
  return (
    <Framed at={{ threadId: props.params.id }} navigate={navigate}>
      <ThreadPage key={`${on}/${props.params.id}`} {...props} />
    </Framed>
  );
}

function ThreadPage({ params, client }: PlaceProps<typeof views, "thread">) {
  const navigate = useNavigate<typeof views>();
  useShellArrived();
  const threads = useLive(threadsService.threads);
  const deleted = useForgetDeletedThreads();
  const listed = threads.find((each) => each.id === params.id);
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
  const next = [...pinned, ...active].find((thread) => thread.id !== params.id);
  const remove = useCall(threadListService.delete);
  const [deletedHere, setDeletedHere] = useState(false);
  useEffect(() => {
    if (!deletedHere) return;
    if (next === undefined) navigate("start", {});
    else navigate("thread", { id: next.id });
  }, [deletedHere, next, navigate]);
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
    undefined,
    !gone,
  );
  const thread = gone ? undefined : (listed ?? (past.kind === "failed" ? undefined : lastThread));
  const open = useCall(threadsService.open);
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
  const prNumbers = useLive(
    gitService.pullRequests,
    (all) =>
      thread?.repositories.flatMap((membership) => {
        const kept = prOnBranchNow(all[membership.id], membership.worktree, undefined);
        return kept === undefined ? [] : [kept.ref.number];
      }) ?? [],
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
  // What the person asks to change in what the thread holds: this page's, so
  // it ends with the page and shows whatever the panel shows.
  const changes = useHoldChangesOf(params.id, client);
  const showFile: ShowFile = ({ path, line }) => {
    setAsked((before) => before + 1);
    change({ panel: "files", file: path, line });
  };
  const [acts] = useState(makeActLink);
  const { run } = open;
  // Showing a thread asks Code to open its agent for the conversation, and
  // to make again a worktree that went missing.
  useEffect(() => {
    if (!gone) void run({ threadId: params.id });
  }, [run, params.id, gone]);
  useWindowName(thread?.title ?? "Thread");
  if (thread === undefined && !gone && past.kind === "loading")
    return (
      <Frame navigate={navigate}>
        <ListState tone="loading">Opening the thread…</ListState>
      </Frame>
    );
  // A read that failed for another reason than the thread being gone says
  // why, with Try again: it is no sign the thread was deleted.
  if (
    thread === undefined &&
    !gone &&
    past.kind === "failed" &&
    past.problem.code !== "THREAD_NOT_FOUND"
  )
    return (
      <Frame navigate={navigate}>
        <ProblemNotice problem={past.problem} />
        <div className="code-actions">
          <Button onClick={past.again}>Try again</Button>
        </div>
      </Frame>
    );
  if (thread === undefined)
    return (
      <Frame navigate={navigate}>
        <div className="code-gone">
          <ListState className="code-gone-line">This thread isn't in Code any more.</ListState>
          <div className="code-actions">
            {next !== undefined && (
              <Button variant="primary" onClick={() => navigate("thread", { id: next.id })}>
                Open the next thread
              </Button>
            )}
            <Button onClick={() => navigate("start", {})}>New thread</Button>
          </div>
        </div>
      </Frame>
    );
  if (
    params.repository !== undefined &&
    !thread.repositories.some((membership) => membership.repositoryId === params.repository)
  )
    return (
      <Frame navigate={navigate}>
        <ListState>That repository is not in this thread.</ListState>
      </Frame>
    );
  return (
    <ThreadLocation.Provider value={{ params, change }}>
      <DeletedHere.Provider
        value={{
          busy: remove.busy,
          run: (also = []) =>
            void remove.run({ threadIds: [params.id, ...also] }).then((ran) => {
              if (ran.ok) setDeletedHere(true);
            }),
          gone: () => setDeletedHere(true),
        }}
      >
        <ClientContext.Provider value={client}>
          <ActLink.Provider value={acts}>
            <HoldChangesContext.Provider value={changes}>
              <Frame
                at={{ thread }}
                navigate={navigate}
                review={
                  <RightPanel
                    thread={thread}
                    held={held}
                    tab={tab}
                    pick={show}
                    forward={show}
                    shown={shown}
                  />
                }
                reviewLabel={panelLabel(thread, held, tab, prNumbers)}
              >
                <ProblemNotice
                  problem={remove.problem?.code === "DECLINED" ? undefined : remove.problem}
                />
                <Header
                  thread={thread}
                  addRepository={<AddRepository thread={thread} />}
                  actions={
                    <>
                      {/* Its own part: a run's state still to come holds back nothing else. */}
                      <Part waits={useScriptRunsArrived}>
                        <Scripts thread={thread} />
                      </Part>
                      <GitButton thread={thread} client={client} />
                      <OpenIn thread={thread} client={client} />
                      <TerminalToggle thread={thread} />
                    </>
                  }
                />
                <SetupPanel thread={thread} />
                <div className="code-chat">
                  <Chat
                    thread={thread}
                    client={client}
                    opening={open}
                    reopen={() => void run({ threadId: thread.id })}
                    showFile={showFile}
                  />
                </div>
                <Part>
                  <TerminalDrawer thread={thread} />
                </Part>
              </Frame>
            </HoldChangesContext.Provider>
          </ActLink.Provider>
        </ClientContext.Provider>
      </DeletedHere.Provider>
    </ThreadLocation.Provider>
  );
}
