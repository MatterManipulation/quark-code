// A Code thread where another quark or a conversation holds it. Beside a
// conversation (a pane) it is the thread itself: its conversation, with its
// message box. Framed, Matter's head already names it, says its state and
// where it works and opens it, so the preview adds only what matters now:
// the step it is on while it works, or what it asks while that waits. Done
// or at rest it adds nothing and the card is one line. Unframed, in a
// quark's own box, it draws its own head.
import type { AgentEntry } from "@matter/sdk";
import type { GluonProps } from "@matter/sdk/window";
import { useCall, useLive, useRead } from "@matter/sdk/window";
import { Button, useAgentConversation } from "@matter/ui";
import { useEffect } from "react";
import { threadListService } from "../../src/list/service.ts";
import { runsOn, type Status, statusOf } from "../../src/list/status.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { ClientContext } from "../client.ts";
import { Chat } from "../thread/Chat.tsx";
import type { views } from "../views.ts";
import { StatusMark } from "./ThreadStatus.tsx";
import "./list.css";

export function ThreadGluon({ id, place, framed, open, client }: GluonProps<typeof views>) {
  const threadId = id as ThreadId;
  const listed = useLive(threadsService.threads, (threads) =>
    threads.find((each) => each.id === threadId),
  );
  // A settled thread past the windows' copy is read as it is now.
  const past = useRead(threadListService.thread, listed === undefined ? { threadId } : undefined);
  const thread = listed ?? (past.kind === "ready" ? past.value : undefined);
  const agent = useLive(threadsService.agents, (agents) =>
    thread === undefined ? undefined : agents[thread.agentKey],
  );
  const turn = useLive(threadListService.turns, (turns) =>
    thread === undefined ? undefined : turns[thread.agentKey],
  );
  const repositories = useLive(repositoriesService.repositories);
  if (thread === undefined) {
    if (past.kind === "loading") return null;
    // Framed, Matter's head says it is no longer in Code.
    return framed && place === "preview" ? null : (
      <p className="code-thread-gluon">This thread was deleted.</p>
    );
  }
  const status = statusOf(thread, agent, turn);
  if (place === "pane")
    return (
      <ClientContext.Provider value={client}>
        <ThreadPane thread={thread} client={client} open={open} />
      </ClientContext.Provider>
    );
  if (framed) return <ThreadNow thread={thread} status={status} />;
  const where =
    thread.repositories.length === 0
      ? "No repository"
      : thread.repositories
          .map((each) => repositories.find((row) => row.id === each.repositoryId)?.title ?? "")
          .filter(Boolean)
          .join(", ");
  return (
    <div className="code-thread-gluon">
      <div className="code-thread-gluon-head">
        <strong className="code-truncate" title={thread.title}>
          {thread.title}
        </strong>
        <StatusMark status={status} settled={thread.place._tag === "settled"} />
      </div>
      <p className="code-thread-row-where code-truncate">
        {[where, runsOn(agent)].filter(Boolean).join(" · ")}
      </p>
      <Button size="sm" onClick={() => open("thread", { id: thread.id })}>
        Open
      </Button>
    </div>
  );
}

/** Under Matter's head: one quiet line while it matters now, else nothing. */
function ThreadNow({ thread, status }: { thread: Thread; status: Status | null }) {
  if (status?.kind === "failed")
    return (
      <p className="code-thread-now code-truncate" data-tone="danger">
        {status.why}
      </p>
    );
  const asking = status?.kind === "approval" || status?.kind === "input";
  if (status?.kind !== "working" && !asking) return null;
  return <LiveLine agentKey={thread.agentKey} asking={asking} />;
}

/** What its agent does or asks now, read from its conversation only while
 * it works or asks: the step under way, or the first thing it waits on. */
function LiveLine({ agentKey, asking }: { agentKey: string; asking: boolean }) {
  const { journal } = useAgentConversation(agentKey);
  const line = journal && (asking ? journal.state.waiting[0]?.title : stepOf(journal.entries));
  return line ? <p className="code-thread-now code-truncate">{line}</p> : null;
}

/** The step its agent is on, in the turn under way (after the last turn
 * that ended): its newest call, as the quark whose tool it is described it,
 * else as its engine named it; or, newer than any call, its thinking or the
 * reply it writes; before any of them, it thinks. A subagent's steps are
 * its own. A call is pending only for a moment, under a generic name, and
 * settles with its own words. */
export const stepOf = (entries: readonly AgentEntry[]): string => {
  const ended = entries.findLastIndex((entry) => entry.kind === "turn");
  const latest = entries
    .slice(ended + 1)
    .findLast(
      (entry): entry is Extract<AgentEntry, { kind: "tool" | "thought" | "reply" }> =>
        (entry.kind === "tool" || entry.kind === "thought" || entry.kind === "reply") &&
        entry.parent === undefined,
    );
  if (latest?.kind === "tool") return latest.described ?? latest.title;
  return latest?.kind === "reply" ? "Writing a reply" : "Thinking";
};

/** The thread in use beside a conversation: its own conversation, as its
 * page draws it without the sidebar, with Matter's head over it. A file its
 * agent names opens in Code's window, at the thread's Files. */
function ThreadPane({
  thread,
  client,
  open,
}: {
  thread: Thread;
  client: GluonProps<typeof views>["client"];
  open: GluonProps<typeof views>["open"];
}) {
  const opening = useCall(threadsService.open);
  const { run } = opening;
  // As its page does: showing the thread opens its agent.
  useEffect(() => {
    void run({ threadId: thread.id });
  }, [run, thread.id]);
  return (
    <div className="code-thread-pane">
      <Chat
        thread={thread}
        client={client}
        opening={opening}
        reopen={() => void run({ threadId: thread.id })}
        showFile={({ path, line }) =>
          open("thread", {
            id: thread.id,
            panel: "files",
            file: path,
            ...(line === undefined ? {} : { line }),
          })
        }
      />
    </div>
  );
}
