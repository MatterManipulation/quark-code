// Each part of the thread page begins its reads only once its own live
// values have come. A part that begins a read and then waits on a value lets
// the read go and begins it again when it draws next; Matter, restoring a
// window as it starts, hands the values one at a time, so the same reads were
// begun again at each and reached Code together, past its limit on calls at
// once. The shell waits for what it draws with, which Code always serves;
// Changes, the details card's counts and Open in each wait behind a boundary
// of their own, so a value that stays away holds back only the part that draws it.
import { useLive, useSetting } from "@matter/sdk/window";
import { type ReactNode, Suspense } from "react";
import { drawerService } from "../../src/around/drawer-service.ts";
import { holdsService } from "../../src/around/holds-service.ts";
import { gitService } from "../../src/git/service.ts";
import { threadListService } from "../../src/list/service.ts";
import { connectionsService, repositoriesService } from "../../src/repositories/service.ts";
import { reviewService } from "../../src/review/service.ts";
import { settings } from "../../src/service.ts";
import { threadsService } from "../../src/threads/service.ts";

/** Each pick is the same, so a value changing redraws nothing here. */
const arrived = () => true;

/** Waits for what the thread's shell draws with: its details card, Git
 * button, setup and conversation. */
export function useShellArrived() {
  useLive(threadsService.threads, arrived);
  useLive(threadsService.agents, arrived);
  useLive(threadsService.settingUp, arrived);
  useLive(threadListService.turns, arrived);
  useLive(repositoriesService.repositories, arrived);
  useLive(repositoriesService.syncRecords, arrived);
  useLive(connectionsService.connections, arrived);
  useLive(gitService.chosen, arrived);
  useLive(gitService.pullRequests, arrived);
  useLive(gitService.prStatuses, arrived);
  useLive(gitService.stillWaiting, arrived);
  useLive(gitService.watches, arrived);
  useLive(reviewService.checked, arrived);
  useLive(holdsService.holds, arrived);
  useLive(drawerService.drawers, arrived);
}

/** Waits for what the details card's line counts follow: what Changes leaves out. */
export function useCountsArrived() {
  useSetting(settings.diffWhitespace);
  useSetting(settings.diffHideTests);
}

/** Waits for the person's Editor, which Open in offers first. */
export function useEditorArrived() {
  useSetting(settings.editor);
}

/** Waits for what Changes draws with, beyond the shell's. */
export function useChangesArrived() {
  useCountsArrived();
  useSetting(settings.diffLayout);
  useSetting(settings.diffWrap);
  useSetting(settings.diffColors);
}

function Waited({ waits, children }: { waits: () => void; children: ReactNode }) {
  waits();
  return children;
}

/** A part drawn behind a boundary of its own, once `waits` (a hook) has
 * what it waits for: until then `fallback` shows, and the rest of the page
 * draws and reads without it. */
export function Part({
  waits = () => {},
  fallback = null,
  children,
}: {
  waits?: () => void;
  fallback?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Suspense fallback={fallback}>
      <Waited waits={waits}>{children}</Waited>
    </Suspense>
  );
}
