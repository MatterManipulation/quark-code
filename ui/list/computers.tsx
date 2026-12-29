// The thread list across the computers that run Code at one source: each
// computer's threads and what its rows join (agents, setting up, turns, its
// repositories and pull requests), read once per computer (`useEverywhere`),
// and the calls the list itself makes on each computer's run. A row is its
// thread on its computer: IDs are minted by each computer's Code and may be
// the same on two, so the list knows each thread by a key made with its
// computer's `on` (`rowKey`), kept beside the thread it stands for and never
// read back from its words.
import {
  type Everywhere,
  type Navigate,
  On,
  type On as OnKey,
  useCall,
  useEverywhere,
  useNavigate,
  useUnreached,
} from "@matter/sdk/window";
import { useLayoutEffect, useMemo } from "react";
import { gitService, type PrLive } from "../../src/git/service.ts";
import { threadListService } from "../../src/list/service.ts";
import type { TurnLive } from "../../src/list/status.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import type { KeptPr } from "../../src/stored/prs.ts";
import type { Repository } from "../../src/stored/repositories.ts";
import type { Moved, Thread } from "../../src/stored/threads.ts";
import { type AgentLive, threadsService } from "../../src/threads/service.ts";
import type { views } from "../views.ts";

/** A thread's key in the list: its computer's `on` and its ID, which stands
 * where the list keys a thread (rows, picks, drags, Undo). */
export const rowKey = (on: OnKey, id: ThreadId) => `${on}/${id}` as ThreadId;

/** One computer's share of the list, as read now. */
export interface Computer {
  readonly on: OnKey;
  readonly name: string;
  /** Its icon, the kind its person picked (`ComputerMark` draws it). */
  readonly icon: Everywhere<unknown>["icon"];
  /** The window's own computer: the thread it shows is among these. */
  readonly own: boolean;
  /** It isn't reached now: its threads are as last read, and take no act. */
  readonly away: boolean;
  /** Its threads, empty until read. */
  readonly threads: readonly Thread[];
  readonly read: Everywhere<readonly Thread[]>["read"];
  readonly agents: Readonly<Record<string, AgentLive>>;
  readonly settingUp: Readonly<Record<string, unknown>>;
  readonly turns: Readonly<Record<string, TurnLive>>;
  readonly repositories: readonly Repository[];
  readonly kept: Readonly<Record<string, KeptPr | undefined>>;
  readonly live: Readonly<Record<string, PrLive | undefined>>;
}

const NOTHING = {};
const NONE: readonly never[] = [];
/** `entries`' values by computer, those read so far. */
const readOf = <A,>(entries: readonly Everywhere<A>[]) =>
  new Map(entries.flatMap(({ on, read }) => (read.state === "ready" ? [[on, read.value]] : [])));

/**
 * Every computer's share of the list, in the page's order of computers: its
 * threads, with `opened` (an older thread the page read past the live list's
 * last settled) among the window's own, and what its rows join.
 */
export function useComputers(opened: Thread | undefined): readonly Computer[] {
  const threads = useEverywhere(threadsService.threads);
  const unreached = useUnreached();
  const everyAgents = useEverywhere(threadsService.agents);
  const everySettingUp = useEverywhere(threadsService.settingUp);
  const everyTurns = useEverywhere(threadListService.turns);
  const everyRepositories = useEverywhere(repositoriesService.repositories);
  const everyKept = useEverywhere(gitService.pullRequests);
  const everyLive = useEverywhere(gitService.prStatuses);
  // The same list until one of its reads moves: the page sorts and groups by it.
  return useMemo(() => {
    const agents = readOf(everyAgents);
    const settingUp = readOf(everySettingUp);
    const turns = readOf(everyTurns);
    const repositories = readOf(everyRepositories);
    const kept = readOf(everyKept);
    const live = readOf(everyLive);
    return threads.map(({ on, name, icon, own, read }) => {
      const listed = read.state === "ready" ? read.value : [];
      return {
        on,
        name,
        icon,
        own,
        away: unreached.some((each) => each.on === on),
        read,
        threads:
          own && opened && !listed.some((thread) => thread.id === opened.id)
            ? [...listed, opened]
            : listed,
        agents: (agents.get(on) ?? NOTHING) as Computer["agents"],
        settingUp: (settingUp.get(on) ?? NOTHING) as Computer["settingUp"],
        turns: (turns.get(on) ?? NOTHING) as Computer["turns"],
        repositories: (repositories.get(on) ?? NONE) as Computer["repositories"],
        kept: (kept.get(on) ?? NOTHING) as Computer["kept"],
        live: (live.get(on) ?? NOTHING) as Computer["live"],
      };
    });
  }, [
    threads,
    unreached,
    everyAgents,
    everySettingUp,
    everyTurns,
    everyRepositories,
    everyKept,
    everyLive,
    opened,
  ]);
}

/** A call's outcome, as the list reads it. */
export type Outcome = {
  readonly ok: boolean;
  readonly problem?: { readonly code: string; readonly message: string } | undefined;
  readonly reason?: "busy" | "interrupted" | undefined;
};
type Run<I> = (input: I) => Promise<Outcome>;

/** The calls the list makes itself on one computer's run: placing, moves
 * and their Undo, the acts on several picked threads, seeing a thread, and
 * opening one there (the kit's navigate for that computer). */
export interface Calls {
  readonly place: Run<{
    threadId: ThreadId;
    to: "pinned" | "active" | "settled";
    position: number | null;
  }>;
  readonly move: Run<{ threadId: ThreadId; to: Moved }>;
  readonly settle: Run<{ threadId: ThreadId }>;
  readonly unsettle: Run<{ threadId: ThreadId }>;
  readonly remove: Run<{ threadIds: readonly ThreadId[] }>;
  readonly markUnread: Run<{ threadIds: readonly ThreadId[] }>;
  readonly seen: Run<{ threadId: ThreadId }>;
  readonly open: Navigate<typeof views>;
}

/** Each computer's calls, by its `on`, as `CallsOn` keeps them. */
export type CallsBy = Map<OnKey, Calls>;

function CallsOfRun({ on, calls }: { on: OnKey; calls: CallsBy }) {
  const place = useCall(threadListService.place);
  const move = useCall(threadListService.move);
  const settle = useCall(threadListService.settle);
  const unsettle = useCall(threadListService.unsettle);
  const remove = useCall(threadListService.delete);
  const markUnread = useCall(threadListService.markUnread);
  const seen = useCall(threadListService.seen);
  const open = useNavigate<typeof views>();
  useLayoutEffect(() => {
    calls.set(on, {
      place: place.run,
      move: move.run,
      settle: settle.run,
      unsettle: unsettle.run,
      remove: remove.run,
      markUnread: markUnread.run,
      seen: seen.run,
      open,
    } as Calls);
    return () => {
      calls.delete(on);
    };
  });
  return null;
}

/** Keeps in `calls` each computer's calls, made on its own run: a call binds
 * to the run it is drawn for, and the list itself is drawn for the window's
 * own. */
export function CallsOn({ computers, calls }: { computers: readonly Computer[]; calls: CallsBy }) {
  return computers.map(({ on }) => (
    <On key={on} on={on}>
      <CallsOfRun on={on} calls={calls} />
    </On>
  ));
}

/** What an act on several said on each computer, where one didn't do it. */
export const outcomesSaid = (
  verb: string,
  ran: readonly { readonly computer: Computer; readonly outcome: Outcome }[],
): { readonly message: string } | undefined => {
  if (ran.every(({ outcome }) => outcome.ok || outcome.problem?.code === "DECLINED"))
    return undefined;
  return {
    message: ran
      .map(({ computer, outcome }) =>
        outcome.ok
          ? `Done on ${computer.name}.`
          : outcome.problem?.code === "DECLINED"
            ? `Kept on ${computer.name}.`
            : `Couldn't ${verb} on ${computer.name}: ${outcome.problem?.message ?? "it didn't answer"}`,
      )
      .join(" "),
  };
};

/** A computer's calls once it is no longer reached: each says so. */
export const notReachedCalls = (name: string): Calls => {
  const refused = async (): Promise<Outcome> => ({
    ok: false,
    problem: { code: "NOT_REACHED", message: `${name} isn't reached now.` },
  });
  return {
    place: refused,
    move: refused,
    settle: refused,
    unsettle: refused,
    remove: refused,
    markUnread: refused,
    seen: refused,
    // Nothing opens on a computer not reached.
    open: () => {},
  };
};
