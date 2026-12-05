// Add a repository to a thread, from its details card: a second one, or a
// scratch thread's first.
// It gets a branch, a worktree and a PORT of its own, from the branch on
// origin the person picks (the default until then).
import { useCall, useComputer, useLive } from "@matter/sdk/window";
import { Button, MenuField, ModalBackdrop, ModalPanel, ProblemNotice, Tooltip } from "@matter/ui";
import { useId, useState } from "react";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { RepositoryId } from "../../src/stored/ids.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { isCloned } from "../repositories/repository-state.ts";
import { FromBranch, FromProblem } from "../start/FromBranch.tsx";
import { goneWords, useStartBranch } from "../start/start-branch.ts";

/** Add repository in the thread's details card: its glyph at the end of a
 * row, or `wide`, the card's one act where the thread has none yet. */
export function AddRepository({ thread, wide = false }: { thread: Thread; wide?: boolean }) {
  const [open, setOpen] = useState<"no" | "yes" | "closed">("no");
  // Its computer isn't reached now: nothing can be added there.
  const unreached = useComputer()?.reached === false;
  if (open === "yes")
    return <AddRepositoryDialog thread={thread} onClose={() => setOpen("closed")} />;
  return (
    <Tooltip label="Add a repository with its own worktree">
      <Button
        size={wide ? "sm" : "xs"}
        variant={wide ? undefined : "ghost"}
        fill={wide}
        className={wide ? undefined : "code-details-end"}
        icon={<ChromeIcon name="plus" />}
        aria-label="Add repository"
        disabled={unreached}
        // Back where the person was when the form they opened from it closes.
        autoFocus={open === "closed"}
        onClick={() => setOpen("yes")}
      >
        {wide ? "Add repository" : undefined}
      </Button>
    </Tooltip>
  );
}

/** The form that adds one: open while it is drawn, `onClose` once it is
 * cancelled or the repository is added. */
export function AddRepositoryDialog({ thread, onClose }: { thread: Thread; onClose(): void }) {
  const repositories = useLive(repositoriesService.repositories);
  const records = useLive(repositoriesService.syncRecords);
  const add = useCall(threadsService.addRepository);
  const heading = useId();
  const [picked, setPicked] = useState<RepositoryId>();
  const inThread = thread.repositories.map((each) => each.repositoryId);
  const offered = repositories.filter(
    (row) => isCloned(row, records[row.id]) && !inThread.includes(row.id),
  );
  // A pick that went (removed in another window) is said, never swapped for another.
  const gone = picked !== undefined && !offered.some((row) => row.id === picked);
  const pickedRow = gone ? undefined : (offered.find((row) => row.id === picked) ?? offered[0]);
  const repositoryId = pickedRow?.id;
  // While the form is drawn: the branches are read for what it shows.
  const from = useStartBranch(pickedRow?.source._tag === "remote" ? pickedRow.id : undefined);
  return (
    <ModalBackdrop onClose={onClose} label="Cancel" dismissible={!add.busy}>
      <ModalPanel
        as="form"
        width="narrow"
        aria-labelledby={heading}
        className="code-thread-add"
        onSubmit={(event) => {
          event.preventDefault();
          if (repositoryId === undefined || from.gone !== undefined) return;
          void add
            .run({
              threadId: thread.id,
              repositoryId,
              ...(from.branch === undefined ? {} : { branch: from.branch }),
            })
            .then((ran) => {
              if (ran.ok) onClose();
            });
        }}
      >
        <h2 id={heading}>Add repository</h2>
        {offered.length === 0 ? (
          <p className="code-hint">Clone another repository on the Repositories page first.</p>
        ) : (
          <p className="code-hint">The agent gets a worktree on a branch of its own.</p>
        )}
        {offered.length > 0 && (
          <div className="code-thread-add-fields">
            <MenuField
              label="Repository to add"
              value={repositoryId ?? ("" as RepositoryId)}
              options={offered.map((row) => ({ value: row.id, label: row.title }))}
              onChange={(value) => setPicked(offered.find((row) => row.id === value)?.id)}
            />
            {from.picker !== undefined && <FromBranch {...from.picker} />}
          </div>
        )}
        {from.gone !== undefined && <ProblemNotice problem={{ message: goneWords(from.gone) }} />}
        <FromProblem problem={from.problem} again={from.again} />
        {gone && (
          <p className="code-hint" role="status">
            The repository you picked isn't there any more: pick another.
          </p>
        )}
        <ProblemNotice problem={add.problem} />
        <div className="code-actions code-thread-add-actions">
          <Button size="sm" disabled={add.busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            size="sm"
            variant="primary"
            disabled={repositoryId === undefined || from.gone !== undefined}
            busy={add.busy}
          >
            Add
          </Button>
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
