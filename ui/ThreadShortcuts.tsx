// Code's thread shortcuts, handled while its window is in front (Matter's
// registry holds their keys, which the person can change in Settings →
// Shortcuts): go to the thread above or below, or the nth in the list,
// following the visible activity groups; settle or pin the
// thread shown. It draws only what refused one of them.
import type { Navigate } from "@matter/sdk/window";
import { useCommand } from "@matter/sdk/window";
import { ProblemNotice } from "@matter/ui";
import { commands } from "../src/service.ts";
import type { ThreadId } from "../src/stored/ids.ts";
import type { Thread } from "../src/stored/threads.ts";
import { offersOf } from "./acts/place.ts";
import { usePlaceCalls } from "./acts/use-place-calls.ts";
import { nthThread, threadBeside } from "./shortcuts.ts";
import type { views } from "./views.ts";

export function ThreadShortcuts({
  current,
  navigate,
  order,
  forward,
  threads,
}: {
  current: ThreadId | undefined;
  order: readonly ThreadId[];
  navigate: Navigate<typeof views>;
  /** Where the window goes once the open thread is settled: the list's rule. */
  forward: (ids: readonly ThreadId[]) => () => void;
  /** The window's own computer's threads, as the list read them: none while
   * they can't be read, which the list says. */
  threads: readonly Thread[];
}) {
  const calls = usePlaceCalls({ forward: ({ id }) => forward([id]) });
  const go = (id: ThreadId | undefined) => {
    if (id !== undefined) navigate("thread", { id });
  };
  const shown = threads.find((thread) => thread.id === current);
  useCommand(commands.previousThread, () => go(threadBeside(order, current, -1)));
  useCommand(commands.nextThread, () => go(threadBeside(order, current, 1)));
  useCommand(commands.thread1, () => go(nthThread(order, 1)));
  useCommand(commands.thread2, () => go(nthThread(order, 2)));
  useCommand(commands.thread3, () => go(nthThread(order, 3)));
  useCommand(commands.thread4, () => go(nthThread(order, 4)));
  useCommand(commands.thread5, () => go(nthThread(order, 5)));
  useCommand(commands.thread6, () => go(nthThread(order, 6)));
  useCommand(commands.thread7, () => go(nthThread(order, 7)));
  useCommand(commands.thread8, () => go(nthThread(order, 8)));
  useCommand(commands.thread9, () => go(nthThread(order, 9)));
  // Settled shows in the list with Undo, as the row's menu leaves it, and
  // the window goes on to the next thread.
  useCommand(commands.settleThread, () => {
    if (shown !== undefined && offersOf(shown).settle === "settle") calls.callsOf(shown).settle();
  });
  useCommand(commands.pinThread, () => {
    const pin = shown === undefined ? null : offersOf(shown).pin;
    if (shown !== undefined && pin !== null) calls.callsOf(shown)[pin]();
  });
  return <ProblemNotice problem={calls.problem} className="code-threads-problem" />;
}
