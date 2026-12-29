// Opening a thread's file from Files and Changes: in the editor chosen in
// Code's settings, else in the system's app; away from the thread's computer,
// in an editor on the person's own, over SSH, at the file's start (`remote.tsx`).
import { problemOf } from "@matter/sdk";
import { useCall, useHere } from "@matter/sdk/window";
import { useContext, useState } from "react";
import { openInService } from "../../src/around/service.ts";
import type { MembershipId, ThreadId } from "../../src/stored/ids.ts";
import { ClientContext } from "../client.ts";
import { useRemoteFile } from "./remote.tsx";

/** `membershipId`: the worktree `path` is in, none for the thread's folder.
 * `open` is none where the file can't open. */
export function useOpenFile(threadId: ThreadId, membershipId: MembershipId | null, path: string) {
  const client = useContext(ClientContext);
  const opening = useCall(openInService.openFile);
  // The editor opens on the thread's computer's screen: only for the person at it.
  const here = useHere();
  const remote = useRemoteFile();
  const [problem, setProblem] = useState<{
    readonly message: string;
    readonly guidance?: string;
  }>();
  const open = (line?: number) => {
    const refused = (error: unknown) => setProblem(problemOf(error));
    setProblem(undefined);
    if (remote !== undefined) return void remote(path, membershipId).catch(refused);
    void opening
      .run({ threadId, membershipId, path, ...(line === undefined ? {} : { line }) })
      .then((ran) => {
        if (ran.ok && !ran.value.opened) client?.openPath(ran.value.path).catch(refused);
      });
  };
  return {
    open: here || remote !== undefined ? open : undefined,
    busy: opening.busy,
    problem: opening.problem ?? problem,
  };
}
