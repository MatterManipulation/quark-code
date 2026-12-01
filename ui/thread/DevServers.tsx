// The dev server on each of a thread's worktree ports (`PORT`), each with
// Open and Copy: Open holds its page beside the thread as Browser's tab, or
// without Browser opens the system's browser, through the panel's changes,
// so it goes on when this place goes. Looked for while this shows.
// Nothing here ends a server: whoever started it owns it.
import { useLive, useRead } from "@matter/sdk/window";
import { Button, ListState, ProblemNotice } from "@matter/ui";
import { useId, useState } from "react";
import { type Server, serversService } from "../../src/around/servers-service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { useHoldChanges } from "./hold-changes.tsx";

export function DevServers({ thread }: { thread: Thread }) {
  const heading = useId();
  const found = useRead(serversService.servers, { threadId: thread.id });
  const titles = useLive(repositoriesService.repositories);
  const titleOf = (server: Server) => {
    const membership = thread.repositories.find((each) => each.id === server.membershipId);
    return titles.find((each) => each.id === membership?.repositoryId)?.title ?? "";
  };
  const shown = found.kind === "ready" ? found.value : undefined;
  return (
    <section className="code-add-section" aria-labelledby={heading}>
      <h3 id={heading} className="code-add-heading">
        Dev servers
      </h3>
      {found.kind === "failed" ? (
        <div className="code-review-state">
          <ProblemNotice problem={found.problem} />
          <Button size="sm" onClick={found.again}>
            Try again
          </Button>
        </div>
      ) : shown === undefined || !shown.looked ? (
        <p className="code-hint" aria-busy="true">
          Looking for dev servers…
        </p>
      ) : shown.servers.length === 0 ? (
        <ListState>
          No dev server is running. Start one on port {ports(thread)}, or ask the agent to.
        </ListState>
      ) : (
        <ul className="code-servers-rows">
          {shown.servers.map((server) => (
            <Row
              key={server.membershipId}
              server={server}
              where={thread.repositories.length > 1 ? titleOf(server) : null}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Each worktree's port, as `$PORT` gives it. */
const ports = (thread: Thread) =>
  thread.repositories
    .flatMap((each) => (each.worktree._tag === "present" ? [String(each.worktree.port)] : []))
    .join(", ") || "none yet";

function Row({
  server,
  where,
}: {
  server: Server;
  /** The worktree's repository, where the thread has several. */
  where: string | null;
}) {
  const changes = useHoldChanges();
  const control = `server:${server.membershipId}` as const;
  const [copied, setCopied] = useState(false);
  return (
    <li className="code-servers-row">
      <span className="code-servers-address" title={server.address}>
        {server.address.replace("http://", "")}
      </span>
      {where !== null && (
        <span className="code-servers-where" title={where}>
          {where}
        </span>
      )}
      <span className="code-servers-actions">
        <Button
          size="xs"
          busy={changes.waiting(control)}
          aria-label={`Open ${server.address}`}
          onClick={() => changes.openServer(server.membershipId, server.address)}
        >
          Open
        </Button>
        <Button
          size="xs"
          variant="ghost"
          aria-label={`Copy ${server.address}`}
          onClick={() =>
            void navigator.clipboard.writeText(server.address).then(() => setCopied(true))
          }
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </span>
    </li>
  );
}
