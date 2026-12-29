// The branch on origin a worktree starts from, as a window picks it: origin's
// branches read again after each fetch, the default until the person picks
// another, and a pick gone from origin since kept and said. The start page
// and Add repository both pick it here.
import { useLive, useRead } from "@matter/sdk/window";
import { useEffect, useRef, useState } from "react";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { RepositoryId } from "../../src/stored/ids.ts";

/** What a window says of a picked branch origin no longer has. */
export const goneWords = (branch: string) =>
  `${branch} is no longer on origin. Pick the branch to start from.`;

/** `repository`: one with a remote, cloned; none, and nothing is picked. */
export function useStartBranch(repository: RepositoryId | undefined) {
  const records = useLive(repositoriesService.syncRecords);
  const branches = useRead(
    repositoriesService.branches,
    repository === undefined ? undefined : { id: repository },
  );
  const fetchedAt = repository === undefined ? null : (records[repository]?.fetchedAt ?? null);
  const { again } = branches;
  // The repository read and the fetch its read began after: only a fetch
  // since is read again, as another repository picked is read anew.
  const read = useRef({ repository, fetchedAt });
  useEffect(() => {
    const { current } = read;
    read.current = { repository, fetchedAt };
    if (current.repository === repository && fetchedAt !== null && fetchedAt !== current.fetchedAt)
      again();
  }, [repository, fetchedAt, again]);
  const listed =
    branches.kind === "ready"
      ? branches.value
      : branches.kind === "idle"
        ? []
        : (branches.last ?? []);
  const main =
    repository === undefined ? null : (records[repository]?.files?.defaultBranch ?? null);
  // None: the default branch. Picked for one repository only.
  const [from, setFrom] = useState<{
    readonly repository: RepositoryId;
    readonly branch: string;
  }>();
  /** What a start sends: none for the default branch. */
  const branch =
    from !== undefined && from.repository === repository && from.branch !== main
      ? from.branch
      : undefined;
  // Picked, then gone from origin at a fetch since: kept, and said, so no
  // worktree starts somewhere the person didn't pick.
  const gone =
    branch !== undefined && branches.kind === "ready" && !branches.value.includes(branch)
      ? branch
      : undefined;
  const shown = branch ?? main ?? listed[0];
  return {
    branch,
    gone,
    /** Why origin's branches couldn't be read (the clone's own settings
     * not trusted yet), while none were read before; `again` reads them anew. */
    problem:
      branches.kind === "failed" && branches.last === undefined ? branches.problem : undefined,
    again,
    /** The From menu's props; none while there is nothing to pick from. */
    picker:
      repository === undefined || shown === undefined
        ? undefined
        : {
            branches: listed,
            main,
            value: shown,
            waiting: listed.length === 0,
            onChange: (picked: string) => setFrom({ repository, branch: picked }),
          },
  };
}
