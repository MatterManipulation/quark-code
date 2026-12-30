// The calls behind a thread's acts on where it is, on the computer it is
// drawn for: the row's and the shortcuts' alike. One that puts the open
// thread away takes the window on to the next.
import { useCall } from "@matter/sdk/window";
import { threadListService } from "../../src/list/service.ts";
import type { Moved, Thread } from "../../src/stored/threads.ts";

/** How a call ended, as whoever made it reports it. */
type Ended = {
  readonly ok: boolean;
  readonly problem?: { readonly code: string; readonly message: string } | undefined;
};

export function usePlaceCalls({
  report = () => {},
  forward,
}: {
  readonly report?: (ran: Ended) => void;
  /** Read before a settle or snooze: where the window goes once it parks the
   * open thread (nothing for another), called once it answered. */
  readonly forward: (thread: Pick<Thread, "id">) => () => void;
}) {
  const move = useCall(threadListService.move);
  const settle = useCall(threadListService.settle);
  const unsettle = useCall(threadListService.unsettle);
  const callsOf = (thread: Pick<Thread, "id">) => {
    const threadId = thread.id;
    const moved = (to: Moved) => void move.run({ threadId, to }).then(report);
    /** Settles or snoozes the thread, and, where it is the open one, the
     * window goes on to the next thread once it is put away (T3's). */
    const park = (run: () => Promise<Ended>) => {
      const go = forward(thread);
      void run().then((ran) => {
        report(ran);
        if (ran.ok) go();
      });
    };
    return {
      pin: () => moved({ _tag: "pinned" }),
      unpin: () => moved({ _tag: "active" }),
      snooze: (until: number) => park(() => move.run({ threadId, to: { _tag: "snoozed", until } })),
      wake: () => moved({ _tag: "active" }),
      settle: () => park(() => settle.run({ threadId })),
      unsettle: () => void unsettle.run({ threadId }).then(report),
    };
  };
  return { callsOf, problem: settle.problem ?? move.problem ?? unsettle.problem };
}
