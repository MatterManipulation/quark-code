// What the person asked to change in what a thread holds: opening a page or
// a dev server's, holding a pick, letting go, arranging. These belong to the
// thread's page, for as long as it shows that thread (`ThreadPlace` owns
// them, under the thread's key): never to a part of the panel, which a hold
// that arrives may take away. Each runs in turn, in the order asked, so a
// second press runs after the first, never refused; what is asked, running
// or failed is the line's data, drawn under the panel's strip whatever tab is
// in front (`ChangesLine`). The line ends with its page: nothing starts once
// the page is gone, and what waited is dropped, never run later.
import type { GluonRef } from "@matter/sdk";
import { type QuarkClient, type Ran, useCall, useHere } from "@matter/sdk/window";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { holdsService, type Opened } from "../../src/around/holds-service.ts";
import { serversService } from "../../src/around/servers-service.ts";
import type { MembershipId, ThreadId } from "../../src/stored/ids.ts";

/** Why a change didn't happen, in its own words: a coded failure, the
 * provider's own among them, as a problem notice draws it. */
export interface Unchanged {
  readonly message: string;
  readonly guidance?: string;
}

/** Which control a change is for: the control waiting says so. */
export type ChangeFor = "page" | "gluons" | `server:${string}` | `remove:${string}`;

/** A change asked: what it is in the person's words, what it is about, and
 * where it stands. */
export interface Asked {
  readonly id: number;
  readonly control: ChangeFor;
  /** The act, while it waits or runs: "Opening localhost:4173", "Removing Pixel 9". */
  readonly what: string;
  /** The thing, which heads its failure: "localhost:4173", "Pixel 9". */
  readonly about: string;
  readonly state: "waiting" | "running" | "failed";
  readonly problem?: Unchanged;
}

export interface HoldChanges {
  readonly openPage: (address: string) => void;
  readonly openServer: (membershipId: MembershipId, address: string) => void;
  readonly hold: (gluon: GluonRef) => void;
  readonly letGo: (key: string, title: string) => void;
  readonly arrange: (seen: readonly string[], next: readonly string[]) => void;
  /** Whether a change for this control is asked and not yet done. */
  readonly waiting: (control: ChangeFor) => boolean;
  /** Every change asked and not yet done, and each that failed, in order. */
  readonly asked: readonly Asked[];
  /** Puts a failure away. */
  readonly dismiss: (id: number) => void;
  /** A page that went to the system's browser, Browser not being there. */
  readonly outside: string | undefined;
}

export const HoldChangesContext = createContext<HoldChanges | null>(null);

/** The thread's changes, from the page showing the thread. */
export const useHoldChanges = () => {
  const changes = useContext(HoldChangesContext);
  if (changes === null) throw new Error("useHoldChanges is for parts of a thread's page");
  return changes;
};

/** The changes of the thread `threadId`, for the page showing it: one line of
 * them, in the order asked, ending with the page. `client` opens a page in the
 * system's browser when Browser isn't there. */
export function useHoldChangesOf(threadId: ThreadId, client: QuarkClient | null): HoldChanges {
  const here = useHere();
  const calls = {
    openPage: useCall(holdsService.openPage),
    openServer: useCall(serversService.openServer),
    hold: useCall(holdsService.hold),
    letGo: useCall(holdsService.letGo),
    arrange: useCall(holdsService.arrange),
  };
  const [asked, setAsked] = useState<readonly Asked[]>([]);
  const [outside, setOutside] = useState<string>();
  // What is asked and not yet started, in order, and whether one runs.
  const queue = useRef<{ entry: Asked; start: () => Promise<Ran<unknown, unknown>> }[]>([]);
  const running = useRef(false);
  const ended = useRef(false);
  const ids = useRef(0);
  useEffect(() => {
    ended.current = false;
    return () => {
      // The page is gone: nothing more starts, and what waited is dropped.
      ended.current = true;
      queue.current = [];
    };
  }, []);
  const set = useCallback(
    (id: number, next: Asked | undefined) =>
      setAsked((now) =>
        next === undefined
          ? now.filter((each) => each.id !== id)
          : now.map((each) => (each.id === id ? next : each)),
      ),
    [],
  );
  const next = () => {
    if (running.current || ended.current) return;
    const first = queue.current.shift();
    if (first === undefined) return;
    running.current = true;
    set(first.entry.id, { ...first.entry, state: "running" });
    void first.start().then((ran) => {
      running.current = false;
      if (ended.current) return;
      if (!ran.ok && "problem" in ran && ran.problem !== undefined)
        set(first.entry.id, { ...first.entry, state: "failed", problem: ran.problem as Unchanged });
      else set(first.entry.id, undefined);
      next();
    });
  };
  const ask = <O,>(
    control: ChangeFor,
    [what, about]: readonly [what: string, about: string],
    start: () => Promise<Ran<O, unknown>>,
    then?: (ran: Ran<O, unknown>) => void,
  ) => {
    if (ended.current) return;
    ids.current += 1;
    const entry: Asked = { id: ids.current, control, what, about, state: "waiting" };
    // A failure stays until put away, whatever else is asked: only the same
    // thing asked again takes its place.
    setAsked((now) => [
      ...now.filter(
        (each) => !(each.state === "failed" && each.control === control && each.what === what),
      ),
      entry,
    ]);
    queue.current.push({
      entry,
      start: () =>
        start().then((ran) => {
          if (!ended.current) then?.(ran);
          return ran;
        }),
    });
    next();
  };
  /** A page opened: without Browser, in the system's browser, said once. */
  const opened = (ran: Ran<Opened, unknown>) => {
    if (!ran.ok) return;
    if (ran.value.gluon !== null) return setOutside(undefined);
    void client?.openExternal(ran.value.address);
    setOutside(ran.value.address);
  };
  const openPageEvent = useEffectEvent((address: string) =>
    ask(
      "page",
      [`Opening ${address}`, address],
      () => calls.openPage.run({ threadId, address }),
      opened,
    ),
  );
  const openServerEvent = useEffectEvent((membershipId: MembershipId, address: string) => {
    const shown = address.replace(/^https?:\/\//, "");
    ask(
      `server:${membershipId}`,
      [`Opening ${shown}`, shown],
      () =>
        calls.openServer.run({ threadId, membershipId }).then((ran) =>
          // Without Browser to hold it, a dev server's page opens in the
          // system's browser: only at its computer, where its address is.
          ran.ok && ran.value.gluon === null && !here
            ? // Said as this change's failure, under the strip like any other's.
              ({
                ok: false,
                problem: {
                  message: `${shown} runs on the thread's computer.`,
                  guidance: "Turn Browser on to show its page here.",
                },
              } as unknown as typeof ran)
            : ran,
        ),
      opened,
    );
  });
  const holdEvent = useEffectEvent((gluon: GluonRef) =>
    ask("gluons", [`Adding ${gluon.title}`, gluon.title], () =>
      calls.hold.run({ threadId, gluon }),
    ),
  );
  const letGoEvent = useEffectEvent((key: string, title: string) =>
    ask(`remove:${key}`, [`Removing ${title}`, title], () => calls.letGo.run({ threadId, key })),
  );
  const arrangeEvent = useEffectEvent((seen: readonly string[], nextOrder: readonly string[]) =>
    ask("gluons", ["Arranging", "Beside this thread"], () =>
      calls.arrange.run({ threadId, seen: [...seen], next: [...nextOrder] }),
    ),
  );
  const openPage = useCallback((address: string) => openPageEvent(address), []);
  const openServer = useCallback(
    (membershipId: MembershipId, address: string) => openServerEvent(membershipId, address),
    [],
  );
  const hold = useCallback((gluon: GluonRef) => holdEvent(gluon), []);
  const letGo = useCallback((key: string, title: string) => letGoEvent(key, title), []);
  const arrange = useCallback(
    (seen: readonly string[], nextOrder: readonly string[]) => arrangeEvent(seen, nextOrder),
    [],
  );
  const dismiss = useCallback((id: number) => set(id, undefined), [set]);
  const waiting = useCallback(
    (control: ChangeFor) =>
      asked.some((each) => each.control === control && each.state !== "failed"),
    [asked],
  );
  return useMemo(
    () => ({
      openPage,
      openServer,
      hold,
      letGo,
      arrange,
      waiting,
      asked,
      dismiss,
      outside,
    }),
    [openPage, openServer, hold, letGo, arrange, waiting, asked, dismiss, outside],
  );
}
