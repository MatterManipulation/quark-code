// A settled merge is a finished piece of work; its links outlive its folders.
// It takes one line, however many pull requests merged: "Merged #25 → main",
// or for several their count, each opening its Pull requests tab beside the
// thread. What stays of their branches is said on hover. Worktrees come back
// as the next turn starts (`threads/returns.ts`); Restore worktrees is in the
// thread's menu, and a restore that failed is said beside Send (`Chat.tsx`).
import { useLive } from "@matter/sdk/window";
import { Button, StatusDot, Tooltip, useSidebar, Working } from "@matter/ui";
import { useContext } from "react";
import { prKey } from "../../src/domain/prs/model.ts";
import { gitService } from "../../src/git/service.ts";
import type { MembershipId } from "../../src/stored/ids.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { DetailsOver } from "../details/reveal.ts";
import { useThreadLocation } from "../thread/location.tsx";

export function Merged({ thread }: { thread: Thread }) {
  const kept = useLive(gitService.pullRequests);
  const live = useLive(gitService.prStatuses);
  const settingUp = useLive(threadsService.settingUp);
  const location = useThreadLocation();
  const { showEndPanel } = useSidebar();
  const putSheetAway = useContext(DetailsOver);
  const merged = thread.repositories.flatMap((m) => {
    const pr = kept[m.id];
    return pr === undefined ? [] : [{ membership: m.id, pr }];
  });
  // A worktree made again, by Restore or as a turn starts, shows until its setup ends.
  const restoring = thread.repositories.some((m) => settingUp[m.id] !== undefined);
  const branches = merged.some(({ pr }) => pr.ref.repo.host === "github.com")
    ? "Branches remain in Code’s clone. Delete branch, in the pull request’s menu, removes it on GitHub."
    : "Branches remain in Code’s clone, and on Bitbucket unless its pull request closed it.";
  const [one] = merged;
  const summary =
    one === undefined ? undefined : (one.pr.summary ?? live[prKey(one.pr.ref)]?.status);
  // The pull request's tab beside the thread, shown in the same press: in a
  // narrow window the panel opens over the conversation, and Escape, a press
  // beside it or its title-row button goes back.
  const openTab = (membership: MembershipId | undefined) => {
    location.change?.({ panel: "pr", pr: membership, held: undefined });
    showEndPanel();
    putSheetAway?.();
  };
  const words =
    merged.length === 1 && one !== undefined
      ? `Merged #${one.pr.ref.number}`
      : `${merged.length} pull requests merged`;
  return (
    <div className="code-merged code-git-line" role="status">
      <StatusDot size="sm" tone="ok" />
      {/* Named by its words; what stays of the branches is its description. */}
      <Tooltip label={branches}>
        <Button
          size="sm"
          variant="link"
          aria-label={words}
          aria-description={branches}
          onClick={() => openTab(merged.length === 1 ? one?.membership : undefined)}
        >
          {words}
        </Button>
      </Tooltip>
      {merged.length === 1 && summary && (
        <span className="code-merged-words">→ {summary.base}</span>
      )}
      {restoring && (
        <>
          <span>·</span>
          <Working label="Restoring worktrees…" />
          <span aria-hidden>Restoring worktrees…</span>
        </>
      )}
    </div>
  );
}
