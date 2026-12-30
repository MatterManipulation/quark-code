// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/DraftHeroHeadline.tsx
// The start: pick a repository or none, then Matter's own message box (its
// attachments, gluons, dictation and the agent and model picker). Enter
// opens the new thread; the command key with Enter (Send and stay, which
// Matter's Shortcuts rebind) starts it and leaves a fresh draft for the next.
// "Run on another model" sends the same message to more engines or models, a
// thread each.
import type { Navigate, PlaceProps } from "@matter/sdk/window";
import { useCall, useCommand, useLive, useNavigate, useRead } from "@matter/sdk/window";
import {
  AgentIcon,
  Button,
  Icon,
  NewConversation,
  type NewConversationHandle,
  type NewConversationSent,
  ProblemNotice,
  RunOn,
  TextField,
  Tooltip,
  useCompact,
  useInHand,
  useSidebar,
} from "@matter/ui";
import { type FormEvent, useEffect, useEffectEvent, useRef, useState } from "react";
import { threadListService } from "../../src/list/service.ts";
import { statusOf } from "../../src/list/status.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { commands } from "../../src/service.ts";
import type { RepositoryId } from "../../src/stored/ids.ts";
import { type EngineChoice, type Started, threadsService } from "../../src/threads/service.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { Frame } from "../Frame.tsx";
import { problemOf } from "../failure.ts";
import { HandSheet } from "../HandSheet.tsx";
import { StatusMark } from "../list/ThreadStatus.tsx";
import { shownOf } from "../list/thread-list-state.ts";
import { isBusy, isCloned, stateOf } from "../repositories/repository-state.ts";
import type { Asked } from "../thread/arrived.tsx";
import type { views } from "../views.ts";
import { AlsoStartOn } from "./AlsoStartOn.tsx";
import { FromBranch, FromProblem } from "./FromBranch.tsx";
import { Repositories, RepositoryChip, RepositoryRows } from "./Repositories.tsx";
import { goneWords, useStartBranch } from "./start-branch.ts";
import "./phone.css";
import "./hand.css";
import {
  cloneWords,
  fannedOut,
  repositoryFor,
  SCRATCH,
  targetsOf,
  targetWords,
} from "./targets.ts";

/** How often writing asks for a fetch, which the backend makes when one is due. */
const ASK_MS = 5_000;

/** The name the box's draft is kept under: the one place Code starts from. */
const DRAFT = "start";

/** What the start reads, besides the list's. */
const ASKS: Asked = [
  repositoriesService.syncRecords,
  repositoriesService.progress,
  threadsService.waitingForClone,
  threadsService.lastTarget,
];

/** The start, in Code's frame. Its page is drawn inside the frame's main
 * area, which Matter draws anew for another computer's run: the repository
 * and the agents picked on one computer never follow the window to another,
 * whose start reads its own. */
export function StartPlace(props: PlaceProps<typeof views, "start">) {
  return (
    <Frame name="New thread" asks={ASKS}>
      <StartPage {...props} />
    </Frame>
  );
}

/** A thread started from this page: subscribes only to its own entries so
 * unrelated agent or thread updates don't re-render StartPage or sibling rows. */
function StartedRow({
  each,
  offered,
  navigate,
}: {
  each: Extract<Started, { readonly _tag: "started" }>;
  offered: readonly EngineChoice[];
  navigate: Navigate<typeof views>;
}) {
  const thread = useLive(threadsService.threads, (all) =>
    all.find((one) => one.id === each.threadId),
  );
  const agentKey = thread?.agentKey;
  const agent = useLive(threadsService.agents, (all) =>
    agentKey === undefined ? undefined : all[agentKey],
  );
  const turn = useLive(threadListService.turns, (all) =>
    agentKey === undefined ? undefined : all[agentKey],
  );
  const settingUp = useLive(threadsService.settingUp, (all) =>
    thread === undefined ? false : thread.repositories.some((one) => all[one.id] !== undefined),
  );
  if (thread === undefined) return null;
  const status = shownOf(statusOf(thread, agent, turn), settingUp);
  return (
    <li>
      <button
        type="button"
        className="code-project"
        onClick={() => navigate("thread", { id: each.threadId })}
      >
        <span className="code-row-title">{thread.title}</span>
        {each.target !== null && (
          <span className="code-start-target">
            <AgentIcon engine={each.target.engine} />
            {targetWords(offered, each.target)}
          </span>
        )}
        <span className="code-start-status">
          <StatusMark status={status} />
        </span>
      </button>
    </li>
  );
}

/** Mounted only once the page has started at least one thread, so an idle
 * StartPage never subscribes to global thread, agent, turn or setup state. */
function JustStarted({
  last,
  offered,
  navigate,
}: {
  last: readonly Started[];
  offered: readonly EngineChoice[];
  navigate: Navigate<typeof views>;
}) {
  // Hide the whole section once every started thread has been deleted.
  const anyVisible = useLive(threadsService.threads, (all) =>
    last.some((each) => each._tag !== "started" || all.some((one) => one.id === each.threadId)),
  );
  if (!anyVisible) return null;
  return (
    <section aria-labelledby="code-started">
      <h2 id="code-started">Just started</h2>
      <ul className="code-list">
        {last.map((each) =>
          each._tag !== "started" ? (
            <li key={`${each.target?.engine}-${each.target?.model}`} className="code-row">
              <span className="code-row-title">
                {targetWords(offered, each.target)} didn't start
              </span>
              <ProblemNotice problem={problemOf(each.failure)} />
            </li>
          ) : (
            <StartedRow key={each.threadId} each={each} offered={offered} navigate={navigate} />
          ),
        )}
      </ul>
    </section>
  );
}

function StartPage({ params }: PlaceProps<typeof views, "start">) {
  const navigate = useNavigate<typeof views>();
  const compact = useCompact();
  const hand = useInHand();
  const repositories = useLive(repositoriesService.repositories);
  const records = useLive(repositoriesService.syncRecords);
  const progress = useLive(repositoriesService.progress);
  const waitingFor = useLive(threadsService.waitingForClone);
  const clone = useCall(repositoriesService.clone);
  const cancel = useCall(repositoriesService.cancelClone);
  const retry = useCall(repositoriesService.retry);
  const [address, setAddress] = useState("");
  const [showClone, setShowClone] = useState(false);
  const cloneButton = useRef<HTMLButtonElement>(null);
  /** Closed by the person: the focus goes back to Clone repository…. */
  const refocus = useRef(false);
  const closeClone = () => {
    refocus.current = true;
    setShowClone(false);
  };
  useEffect(() => {
    if (showClone || !refocus.current) return;
    refocus.current = false;
    cloneButton.current?.focus();
  }, [showClone]);
  const engines = useRead(threadsService.engines);
  const lastTarget = useLive(threadsService.lastTarget);
  const begin = useCall(threadsService.begin);
  // Every repository is a place to start: one still cloning holds the send
  // until its clone ends, so the message can be written meanwhile.
  const [picked, setPicked] = useState<RepositoryId | typeof SCRATCH | undefined>(
    params.scratch === true ? SCRATCH : params.repository,
  );
  // Opened again for no repository (New thread with no repository) or for one.
  useEffect(() => {
    setAlso([]);
    if (params.scratch === true) setPicked(SCRATCH);
    else if (params.repository !== undefined) setPicked(params.repository);
  }, [params.scratch, params.repository]);
  const [more, setMore] = useState<ReadonlySet<string>>(new Set());
  /** The other repositories ticked beside the first, cloned, each still in Code. */
  const [alsoPicked, setAlso] = useState<readonly RepositoryId[]>([]);
  const also = alsoPicked.filter((id) => repositories.some((row) => row.id === id));
  // What this page started, by thread: each is read only once `last` is non-empty.
  const [last, setLast] = useState<readonly Started[]>([]);
  const repositoryId = repositoryFor(picked, repositories);
  const pickedRow = repositories.find((row) => row.id === repositoryId);
  const pickedState =
    pickedRow === undefined || isCloned(pickedRow, records[pickedRow.id])
      ? undefined
      : stateOf(pickedRow, records[pickedRow.id], progress);
  // A repository made here, or one not cloned yet, starts from its default branch.
  const from = useStartBranch(
    pickedRow !== undefined && pickedRow.source._tag === "remote" && pickedState === undefined
      ? pickedRow.id
      : undefined,
  );
  const offered = engines.kind === "ready" ? engines.value : [];
  const extra = targetsOf(offered, more);
  /** Whether the send the box makes next came from Send and stay's command. */
  const stays = useRef(false);
  const box = useRef<NewConversationHandle>(null);

  const send = async (sent: NewConversationSent) => {
    // The command key held as the person sent, or Send and stay's command.
    const stay = sent.command || stays.current;
    stays.current = false;
    if (repositoryId === undefined)
      throw new Error(
        "The repository you picked is no longer in Code. Choose where this thread starts.",
      );
    if (from.gone !== undefined) throw new Error(goneWords(from.gone));
    const ran = await begin.run({
      repositoryId,
      message: sent.message,
      targets: fannedOut(sent, extra),
      ...(from.branch === undefined || also.length > 0 ? {} : { branch: from.branch }),
      ...(also.length === 0 ? {} : { more: also }),
    });
    if (!ran.ok) throw new Error(ran.problem?.message ?? "The thread didn't start.");
    const started = ran.value.flatMap((each) => (each._tag === "started" ? [each.threadId] : []));
    const [first] = started;
    if (!stay && first !== undefined && started.length === ran.value.length)
      navigate("thread", { id: first });
    else setLast((before) => [...ran.value, ...before]);
    // The words stay in the box while no thread took them.
    if (started.length === 0)
      throw new Error("No thread started: each row under Just started says why.");
  };
  // Send and stay, wherever Matter's Shortcuts bind it: the box's own send.
  useCommand(commands.sendAndStay, () => {
    if (!box.current) return;
    stays.current = true;
    box.current.send();
  });

  const choices = repositories.map((row) => ({
    id: row.id,
    title: row.title,
    cloning: isCloned(row, records[row.id])
      ? null
      : cloneWords(stateOf(row, records[row.id], progress)),
  }));
  const pickedIds = repositoryId == null ? [] : [repositoryId, ...also];
  // Asked as they write, and as they choose another after: Send waits for no fetch.
  const fetchAhead = useCall(repositoriesService.fetchAhead, { latest: true });
  const askAhead = useEffectEvent(() => void fetchAhead.run({ ids: pickedIds }));
  const [wrote, setWrote] = useState(0);
  const onWrite = ({ target }: FormEvent) => {
    // The box has a search for models too.
    if (target instanceof HTMLTextAreaElement) setWrote(Math.floor(Date.now() / ASK_MS));
  };
  const chosen = pickedIds.join();
  useEffect(() => {
    if (wrote > 0 && chosen !== "") askAhead();
  }, [wrote, chosen]);
  const pick = (next: RepositoryId[]) => {
    const [first, ...rest] = next;
    setPicked(first ?? SCRATCH);
    setAlso(rest);
  };
  // The address takes the repository row's place while it is open, so the
  // question and the box stay where they are; on a phone, the list's top.
  const addressForm = (
    <form
      id="code-start-address"
      className="code-start-address"
      onSubmit={(event) => {
        event.preventDefault();
        const source = address.trim();
        if (source === "" || clone.busy) return;
        void clone.run({ source }).then((ran) => {
          if (!ran.ok) return;
          setAddress("");
          setShowClone(false);
          // A clone goes alone, as `toggled` has it: the others are put away.
          pick([ran.value.id]);
        });
      }}
    >
      <TextField
        aria-label="Clone a repository by its address"
        placeholder="Repository address or folder"
        autoFocus
        value={address}
        onChange={(event) => setAddress(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          closeClone();
        }}
      />
      <Button type="submit" busy={clone.busy} disabled={address.trim() === ""}>
        Clone
      </Button>
      <Tooltip label="Back to the repositories">
        <Button
          variant="ghost"
          aria-label="Back to the repositories"
          icon={<ChromeIcon name="close" />}
          onClick={closeClone}
        />
      </Tooltip>
    </form>
  );
  // What stops the thread starting where it is asked, or what its clone is doing.
  const notices = (
    <>
      {from.gone !== undefined && <ProblemNotice problem={{ message: goneWords(from.gone) }} />}
      <FromProblem problem={from.problem} again={from.again} />
      {repositoryId === undefined && (
        <ProblemNotice
          problem={{
            message: "This repository was removed. Choose another repository or No repository.",
          }}
        />
      )}
      {pickedRow !== undefined && pickedState !== undefined && (
        <div className="code-start-clone" role="status">
          {isBusy(pickedState) ? (
            <>
              <span>
                {(waitingFor[pickedRow.id] ?? 0) > 0
                  ? `Cloning ${pickedRow.title} · Your message will send when ready.`
                  : `Cloning ${pickedRow.title} · You can write your message now.`}
              </span>
              <Button
                size="sm"
                busy={cancel.busy}
                onClick={() => void cancel.run({ id: pickedRow.id })}
              >
                Cancel clone
              </Button>
            </>
          ) : pickedState.kind === "failed" ? (
            <>
              <ProblemNotice problem={{ message: pickedState.reason }} />
              <Button
                size="sm"
                busy={retry.busy}
                onClick={() => void retry.run({ id: pickedRow.id })}
              >
                Try again
              </Button>
            </>
          ) : (
            <>
              <span>{pickedRow.title} isn't cloned yet.</span>
              <Button
                size="sm"
                busy={retry.busy}
                onClick={() => void retry.run({ id: pickedRow.id })}
              >
                Clone it
              </Button>
            </>
          )}
          <ProblemNotice problem={cancel.problem ?? retry.problem} />
        </div>
      )}
      <ProblemNotice problem={clone.problem} />
    </>
  );
  // Matter's box, and under it where the thread starts from and other models.
  const messageBox = (
    <div className="code-start-box" onInput={onWrite}>
      <NewConversation
        ref={box}
        draft={DRAFT}
        {...(lastTarget === null ? {} : { engine: lastTarget.engine, choices: lastTarget.choices })}
        label="The first message"
        placeholder="What should the agent do?"
        onSend={send}
      />
    </div>
  );
  const alsoOn = (
    <AlsoStartOn
      engines={offered}
      picked={more}
      targets={extra}
      empty={
        engines.kind === "failed" ? engines.problem.message : "Reading what your agents offer…"
      }
      toggle={(key) => {
        const next = new Set(more);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        setMore(next);
      }}
    />
  );
  const boxAndMore = (
    <>
      {messageBox}
      {/* T3's draft toolbar: where the thread starts from, under the box.
          Several start from their default branches: From is the one repository's. */}
      <div className="code-start-more">
        {from.picker !== undefined && also.length === 0 && (
          <FromBranch size="sm" {...from.picker} />
        )}
        {alsoOn}
      </div>
    </>
  );
  // In the hand the message comes first: the box has the keyboard as the page
  // comes over the list.
  const page = useRef<HTMLDivElement>(null);
  const { collapsed: overList } = useSidebar();
  useEffect(() => {
    if (hand && overList)
      page.current?.querySelector<HTMLElement>(".code-start-box textarea")?.focus();
  }, [hand, overList]);
  // A send that adds rows brings them into view: they are the list's top.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (compact && last.length > 0) scroller.current?.scrollTo?.({ top: 0 });
  }, [compact, last]);
  const justStarted = last.length > 0 && (
    <JustStarted last={last} offered={offered} navigate={navigate} />
  );
  const cloneRow = (first: () => void) => (
    <li className="code-start-row">
      <button
        ref={cloneButton}
        type="button"
        className="code-start-row-pick code-start-row-clone"
        aria-expanded={false}
        aria-controls="code-start-address"
        onClick={() => {
          first();
          setShowClone(true);
        }}
      >
        <Icon name="add" />
        <span className="code-start-row-name">Clone repository…</span>
      </button>
    </li>
  );
  if (hand)
    return (
      <div ref={page} className="code-start code-hand-start">
        <div ref={scroller} className="code-start-scroll">
          {justStarted}
        </div>
        <div className="code-start-notices">{notices}</div>
        {/* Where it works and what else runs it, over the box: each opens a sheet. */}
        <div className="code-start-chips">
          <RunOn draft={DRAFT} />
          <RepositoryChip choices={choices} picked={pickedIds} onChange={pick} clone={cloneRow} />
          {from.picker !== undefined && also.length === 0 && <FromBranch {...from.picker} />}
          {alsoOn}
        </div>
        {messageBox}
        {showClone && (
          <HandSheet title="Clone a repository" close={closeClone} held={clone.busy}>
            {addressForm}
            <ProblemNotice problem={clone.problem} />
          </HandSheet>
        )}
      </div>
    );
  if (compact)
    return (
      <div className="code-start" data-phone="">
        <div className="code-start-work">
          <span>Work in</span>
          {/* Which computer the thread starts on, while Code runs on more than one. */}
          <RunOn draft={DRAFT} />
        </div>
        <div ref={scroller} className="code-start-scroll">
          {/* What was just started first, where the eye is after a send. */}
          {justStarted}
          {showClone && addressForm}
          <RepositoryRows
            choices={choices}
            picked={pickedIds}
            onChange={pick}
            clone={showClone ? null : cloneRow(() => {})}
          />
        </div>
        {/* They give way, scrolling inside themselves: the box stays on screen. */}
        <div className="code-start-notices">{notices}</div>
        {boxAndMore}
      </div>
    );

  return (
    <>
      <div className="code-start">
        <header className="code-start-heading">
          <h1>What should we work on?</h1>
          {/* The address takes the repository row's place while it is open,
              so the question and the box stay where they are. */}
          {showClone ? (
            addressForm
          ) : (
            <div className="code-start-repository">
              {/* Which computer the thread starts on, while Code runs on
                  more than one: choosing one shows this page there, its
                  repositories and last choice, and moves the box's words. */}
              <RunOn draft={DRAFT} />
              <Repositories choices={choices} picked={pickedIds} onChange={pick} />
              <Button
                ref={cloneButton}
                variant="ghost"
                size="sm"
                aria-expanded={false}
                aria-controls="code-start-address"
                onClick={() => setShowClone(true)}
              >
                Clone repository…
              </Button>
            </div>
          )}
        </header>
        {notices}
        {boxAndMore}
      </div>
      {justStarted}
    </>
  );
}
