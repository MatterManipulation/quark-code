// The thread's conversation: Matter's own, for the thread's agent. Code draws
// only what is its own around it: a first message that hasn't reached the
// agent yet, and an agent Matter couldn't open.
import { type GluonRef, gluonKey } from "@matter/sdk";
import type { QuarkClient } from "@matter/sdk/window";
import { useCall, useComputer, useHere, useLive } from "@matter/sdk/window";
import {
  AgentConversation,
  Button,
  type FilePlace,
  ListState,
  ProblemNotice,
  useCompact,
  useSidebar,
} from "@matter/ui";
import { useLayoutEffect, useMemo, useRef } from "react";
import { openInService } from "../../src/around/service.ts";
import { type Held as Holds, heldKey } from "../../src/stored/holds.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import type { Held, SetupStep, Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { problemOf } from "../failure.ts";
import { readKey, threadReads, useKeptValue } from "../kept-reads.ts";
import { useFocusWaiting } from "./focus-waiting.ts";
import { heldOf, type PanelTab } from "./panel-tabs.ts";

/** Why a held first message waits. One still held while the repository's
 * setup runs waits for that setup: the repository asked for it. */
export const waitWords = (step: SetupStep | null): string =>
  step === null
    ? "Not sent yet: its worktree isn't ready."
    : step === "setup"
      ? "Sent to the agent once the repository's setup has finished."
      : "Sent to the agent as soon as its worktree is ready.";

/** The first message while it hasn't reached the agent: waiting for a
 * worktree being made, held with none being made, or not taken, with why. */
function Sending({ thread, held }: { thread: Thread; held: Held }) {
  const send = useCall(threadsService.sendHeld);
  // The step of the thread's setup under way, if one is.
  const step = useLive(
    threadsService.settingUp,
    (running) => thread.repositories.flatMap((each) => running[each.id]?.step ?? []).at(0) ?? null,
  );
  return (
    <div className="code-sending" role="status">
      <p className="code-sending-text">{held.message.text}</p>
      {held.failure !== null ? (
        <ProblemNotice
          problem={problemOf(held.failure, (reason) => `This didn't reach the agent: ${reason}`)}
        />
      ) : (
        <p className="code-hint">{waitWords(step)}</p>
      )}
      <ProblemNotice problem={send.problem} />
      <div className="code-actions">
        <Button size="sm" busy={send.busy} onClick={() => void send.run({ threadId: thread.id })}>
          {held.failure === null ? "Send now" : "Try again"}
        </Button>
      </div>
    </div>
  );
}

/** A worktree that couldn't be made again, beside Send: why, and Try again. */
export function NotRestored({ thread }: { thread: Thread }) {
  const restore = useCall(threadsService.runSetup);
  const unreached = useComputer()?.reached === false;
  const stopped = thread.repositories.filter(
    (m) =>
      m.worktree._tag === "removed" && m.setup?._tag === "failed" && m.setup.step === "worktree",
  );
  const [first] = stopped;
  if (first === undefined || first.setup?._tag !== "failed") return null;
  return (
    <div className="code-sending" role="alert">
      <ProblemNotice
        problem={problemOf(
          first.setup.failure,
          (reason) => `Couldn’t restore its worktree: ${reason}`,
        )}
      />
      <ProblemNotice problem={restore.problem} />
      <div className="code-actions">
        <Button
          size="sm"
          busy={restore.busy}
          disabled={unreached}
          onClick={() =>
            void (async () => {
              for (const m of stopped) if (!(await restore.run({ membershipId: m.id })).ok) break;
            })()
          }
        >
          Try again
        </Button>
      </div>
    </div>
  );
}

/** A file in the thread's folder, at a line, for its Files to show. */
export type ShowFile = (file: { readonly path: string; readonly line: number | undefined }) => void;

/** Opens a path the agent's answer names as a diff's path opens: Code's
 * `openFile`, from the thread's folder (where the agent works), at the line
 * and column the answer wrote. With no editor chosen, or where the person
 * isn't at the thread's computer (whose screen the editor opens on), it shows
 * in the thread's Files (`show`), showing the side panel first. */
export function useOpenAnswerFile(threadId: ThreadId, show: ShowFile) {
  const opening = useCall(openInService.openFile);
  const here = useHere();
  const { showEndPanel } = useSidebar();
  const open = ({ path, line, column }: FilePlace) => {
    return opening
      .run({
        threadId,
        membershipId: null,
        path,
        ...(line === undefined ? {} : { line }),
        ...(column === undefined ? {} : { column }),
        ...(here ? {} : { inFiles: true as const }),
      })
      .then((ran) => {
        if (!ran.ok || ran.value.opened) return;
        showEndPanel();
        show({ path: ran.value.place, line });
      });
  };
  return Object.assign(open, { problem: opening.problem });
}

/** The thread's side panel, beside its conversation on its page: what the
 * thread holds, the tab in front, how to front one, and the panel's hold. */
export interface SidePanel {
  readonly held: Holds;
  readonly tab: PanelTab | null;
  readonly pick: (tab: PanelTab) => void;
  readonly hold: (gluon: GluonRef) => void;
}

/** Where Beside opens, as a newer Matter's conversation takes it
 * (`AgentConversation`'s `beside`, its `Beside`): said here, so Code builds
 * on a kit without it. An older Matter ignores it and opens its own pane. */
export interface ThreadBeside {
  readonly shown: string | undefined;
  open(gluon: GluonRef): void;
}

/** Beside on an item in the conversation opens it in the thread's side
 * panel, as Add beside the thread does: held as the person's own pick, its
 * tab in front, the panel shown. One held already only comes to the front.
 * Without a panel beside the conversation (a compact page, or the thread
 * drawn beside another conversation) there is none, and Matter's
 * conversation does as it does without. */
export function useBesideThread(panel: SidePanel | undefined): ThreadBeside | undefined {
  const { endPanelCollapsed, showEndPanel } = useSidebar();
  const compact = useCompact();
  // What a press acts on, as of the latest render: `open` stays the same
  // function, so the conversation's chips redraw only as `shown` changes.
  const latest = useRef({ panel, showEndPanel });
  useLayoutEffect(() => {
    latest.current = { panel, showEndPanel };
  });
  const front =
    panel === undefined || panel.tab === null ? undefined : heldOf(panel.held, panel.tab);
  const shown = front === undefined || endPanelCollapsed ? undefined : heldKey(front);
  const beside = useMemo<ThreadBeside>(
    () => ({
      shown,
      open: (gluon: GluonRef) => {
        const { panel: now, showEndPanel: show } = latest.current;
        if (now === undefined) return;
        const key = gluonKey(gluon);
        // A new one comes to the front as Code holds it (`useComingForward`).
        if (now.held.items.some((item) => heldKey(item) === key)) now.pick(`held:${key}`);
        else now.hold(gluon);
        show();
      },
    }),
    [shown],
  );
  return compact || panel === undefined ? undefined : beside;
}

export function Chat({
  thread,
  client,
  opening,
  reopen,
  showFile,
  panel,
}: {
  thread: Thread;
  client: QuarkClient;
  /** Shows a file an answer names in the thread's Files. */
  showFile: ShowFile;
  /** The thread's side panel, where its page has one. */
  panel?: SidePanel;
  /** The page's ask to open the thread's agent, and how it went. */
  opening: {
    readonly busy: boolean;
    readonly problem: { readonly message: string; readonly guidance?: string } | undefined;
  };
  reopen: () => void;
}) {
  const agent = useLive(threadsService.agents, (agents) => agents[thread.agentKey]);
  const opened = useKeptValue(
    threadReads,
    thread.id,
    readKey("conversation", { agentKey: thread.agentKey }),
    agent?._tag === "open" ? true : undefined,
  );
  const openFile = useOpenAnswerFile(thread.id, showFile);
  const beside = useBesideThread(panel);
  // Opened from Needs you: what it waits on takes the focus.
  const root = useRef<HTMLDivElement>(null);
  useFocusWaiting(thread.id, root);
  if (agent?._tag === "failed" || (agent === undefined && opening.problem !== undefined))
    return (
      <div className="code-chat-problem">
        <ProblemNotice
          problem={agent?._tag === "failed" ? problemOf(agent.failure) : opening.problem}
        />
        <Button size="sm" busy={opening.busy} onClick={reopen}>
          Try again
        </Button>
      </div>
    );
  // Matter keeps the journal of recently shown agents while Code opens them again.
  if (!opened) return <ListState tone="loading">Opening the conversation…</ListState>;
  return (
    <div ref={root} className="code-chat-root">
      <AgentConversation
        agent={{ key: thread.agentKey, name: thread.title }}
        onOpenLink={(url) => client.openExternal(url)}
        onOpenFile={openFile}
        placeholder="Message the agent"
        {...(beside === undefined ? {} : { beside })}
        // The first message goes first: one written now would reach the agent
        // before it, and be answered first.
        {...(thread.held?.failure === null
          ? { closed: "You can write once your first message reaches the agent" }
          : {})}
        notices={
          <>
            {thread.held && <Sending thread={thread} held={thread.held} />}
            <NotRestored thread={thread} />
            <ProblemNotice problem={openFile.problem} />
          </>
        }
      />
    </div>
  );
}
