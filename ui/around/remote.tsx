// Opening a thread's folder or file from another computer, as T3 Code does
// (apps/web/src/remoteOpen.ts, components/chat/OpenInPicker.tsx and
// fileContextMenu.ts, MIT, © T3 Tools Inc.): an editor on the person's own
// computer, reached over SSH at the name the thread's computer says
// (`OpenTargets.reached`), by a link Matter opens where the window is
// (`openExternal`). The editor the person chose in Code's settings, where it
// has such a link, else VS Code, T3's fallback where it can't look for the
// person's editors. A phone or tablet has no editor to take one.
import type { QuarkClient } from "@matter/sdk/window";
import { useHere, useRead, useSetting } from "@matter/sdk/window";
import { createContext, type ReactNode, Suspense, useContext, useEffect, useState } from "react";
import { LINKED_EDITORS, remoteOpenUrl } from "../../src/around/remote-links.ts";
import { openInService } from "../../src/around/service.ts";
import { settings } from "../../src/service.ts";
import type { MembershipId } from "../../src/stored/ids.ts";
import type { Thread } from "../../src/stored/threads.ts";

/** The page is on a phone or tablet: no editor there takes a link. */
export const onPhone = (): boolean =>
  /Android|iPhone|iPad/.test(globalThis.navigator?.userAgent ?? "");

/** The editor a link opens by default: the person's, where it has a link, else VS Code. */
export const linkedEditorOf = (chosen: string) =>
  LINKED_EDITORS.find((each) => each.id === chosen) ?? LINKED_EDITORS[0];

/** `path` under `folder`, as the thread's computer writes it. */
const under = (folder: string, path: string) =>
  `${folder.replace(/[\\/]+$/u, "")}/${path.replace(/^[\\/]+/u, "")}`;

/** Opens a file of the thread's folder, or of the worktree `membershipId`
 * names, by its path there, in the person's editor here. */
type OpenRemote = (path: string, membershipId: MembershipId | null) => Promise<void>;

const RemoteFile = createContext<OpenRemote | undefined>(undefined);

/** How a file opens away from the thread's computer: none at it, on a phone,
 * or until the thread's computer has said where it is reached. */
export const useRemoteFile = () => useContext(RemoteFile);

/** Where a link reaches the thread's folder, and the editor it opens. */
interface Way {
  readonly editor: string;
  readonly host: string;
  readonly user?: string | undefined;
  readonly folder: string;
}

/** Reads the way once, beside the page: the setting it waits for never holds the page back. */
function Ways({ thread, found }: { thread: Thread; found: (way: Way | undefined) => void }) {
  const [chosen] = useSetting(settings.editor);
  const read = useRead(openInService.targets, { threadId: thread.id, membershipId: null });
  const editor = linkedEditorOf(chosen)?.id;
  const ready = read.kind === "ready" ? read.value : undefined;
  const host = ready?.reached?.host;
  const user = ready?.reached?.user;
  const folder = ready?.folder;
  useEffect(() => {
    found(
      editor === undefined || host === undefined || folder === undefined
        ? undefined
        : { editor, host, user, folder },
    );
  }, [found, editor, host, user, folder]);
  return null;
}

/** Gives the thread's page its way to open files from another computer:
 * none while it shows no thread. */
export function RemoteFiles({
  thread,
  client,
  children,
}: {
  thread: Thread | undefined;
  client: QuarkClient;
  children: ReactNode;
}) {
  const here = useHere();
  const [way, setWay] = useState<Way>();
  const away = !here && !onPhone() && thread !== undefined;
  const open: OpenRemote | undefined =
    !away || way === undefined
      ? undefined
      : (path, membershipId) => {
          const membership = thread.repositories.find((each) => each.id === membershipId);
          const folder =
            membership === undefined ? way.folder : under(way.folder, membership.folder);
          const url = remoteOpenUrl({ ...way, path: under(folder, path), isFile: true });
          return url === undefined ? Promise.resolve() : client.openExternal(url);
        };
  return (
    <RemoteFile.Provider value={open}>
      {away && (
        <Suspense fallback={null}>
          <Ways thread={thread} found={setWay} />
        </Suspense>
      )}
      {children}
    </RemoteFile.Provider>
  );
}
