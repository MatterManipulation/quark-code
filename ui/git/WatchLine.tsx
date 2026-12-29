// The thread's Watch PR: one switch over all its open pull requests, which
// wakes its agent on checks, comments, reviews and conflicts; paused after three
// wakes with nothing from the person, with Resume.
import { useCall, useLive } from "@matter/sdk/window";
import { Button, Icon, ProblemNotice, Tooltip } from "@matter/ui";
import { prKey } from "../../src/domain/prs/model.ts";
import { gitService, lastSaidOf } from "../../src/git/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { watchLineOf } from "./button.ts";

export function WatchLine({ thread }: { thread: Thread }) {
  const face = useLive(gitService.watches, (all) => all[thread.id]);
  const statuses = useLive(gitService.prStatuses);
  const openPrs = useLive(
    gitService.pullRequests,
    (kept) =>
      thread.repositories.filter((each) => {
        const pr = kept[each.id];
        return (
          pr !== undefined &&
          pr.mergedAt === null &&
          lastSaidOf(statuses[prKey(pr.ref)])?.state !== "closed"
        );
      }).length,
  );
  const watch = useCall(gitService.watch);
  const resume = useCall(gitService.resume);
  const line = watchLineOf(face, openPrs);
  if (line === null || openPrs === 0) return null;
  return (
    <div className="code-git-watch">
      <Tooltip label={line.words ?? "Wakes the agent on checks, comments, reviews and conflicts."}>
        <Button
          size="sm"
          variant="ghost"
          aria-label="Watch PR"
          aria-pressed={line.on}
          busy={watch.busy}
          onClick={() => void watch.run({ threadId: thread.id, on: !line.on })}
          icon={<Icon name={line.on ? "show" : "hide"} className="code-icon" />}
        />
      </Tooltip>
      {line.paused && (
        <Button
          size="sm"
          busy={resume.busy}
          onClick={() => void resume.run({ threadId: thread.id })}
        >
          Resume
        </Button>
      )}
      <ProblemNotice problem={watch.problem ?? resume.problem} />
    </div>
  );
}
