// Each part of the thread page begins its reads only once its own live
// values have come. A part that begins a read and then waits on a value lets
// the read go and begins it again when it draws next; Matter, restoring a
// window as it starts, hands the values one at a time, so the same reads were
// begun again at each and reached Code together, past its limit on calls at
// once. The shell waits for what it draws with, which Code always serves;
// Changes, the details card's counts and Open in each wait behind a boundary
// of their own, so a value that stays away holds back only the part that draws it.
import type { SettingRef, StateRef } from "@matter/sdk";
import { useLive, useSetting } from "@matter/sdk/window";
import { Component, type ReactNode, Suspense } from "react";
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

/** What the thread's shell draws with: its details card, Git button, setup
 * and conversation. */
const SHELL: readonly StateRef<unknown>[] = [
  threadsService.threads,
  threadsService.agents,
  threadsService.settingUp,
  threadListService.turns,
  repositoriesService.repositories,
  repositoriesService.syncRecords,
  connectionsService.connections,
  gitService.chosen,
  gitService.pullRequests,
  gitService.prStatuses,
  gitService.stillWaiting,
  gitService.watches,
  reviewService.checked,
  holdsService.holds,
  drawerService.drawers,
];

/** What Changes, and a pull request's Code tab, draw with (`useChangesArrived`). */
export const DIFF_ASKS: Asked = [
  settings.diffWhitespace,
  settings.diffHideTests,
  settings.diffLayout,
  settings.diffWrap,
  settings.diffColors,
];

/** What the thread's page asks for (`Asks`): the shell's, then its parts'. */
export const THREAD_ASKS: Asked = [
  ...SHELL,
  threadsService.scriptRuns,
  settings.editor,
  ...DIFF_ASKS,
];

/** Waits for the shell's. */
export function useShellArrived() {
  // biome-ignore lint/correctness/useHookAtTopLevel: the same list each time
  for (const state of SHELL) useLive(state, arrived);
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

// biome-ignore lint/suspicious/noExplicitAny: refs of any value, only asked for here
export type Asked = readonly (StateRef<any> | SettingRef<any>)[];

function Ask({ of }: { of: Asked[number] }) {
  // biome-ignore-start lint/correctness/useHookAtTopLevel: a ref's kind never changes
  if (of.kind === "setting") useSetting(of);
  else useLive(of, arrived);
  // biome-ignore-end lint/correctness/useHookAtTopLevel: a ref's kind never changes
  return null;
}

/** Draws nothing once what it asks for has failed: what reads that state
 * itself is what fails for it, and says so. */
class Quiet extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Asks for all of `of` in one trip, and draws nothing: `useLive` after
 * `useLive` asks for each only once the one before has come. */
export const Asks = ({ of }: { of: Asked }) =>
  of.map((each) => (
    <Quiet key={`${each.kind} ${each.kind === "setting" ? each.key : each.member}`}>
      <Part>
        <Ask of={each} />
      </Part>
    </Quiet>
  ));
