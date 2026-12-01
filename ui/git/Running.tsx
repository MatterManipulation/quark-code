// A call that runs while this is drawn: taking it away cancels the call, as
// leaving a component does. Cancel ends a commit or a push Git is on so.
import type { MethodRef } from "@matter/sdk";
import { type Ran, useCall } from "@matter/sdk/window";
import { useEffect, useRef } from "react";

export function Running<I, O, E>({
  method,
  input,
  onEnd,
}: {
  method: MethodRef<I, O, E>;
  /** Read once, as it starts. */
  input: I;
  /** Its outcome, unless it was cancelled. */
  onEnd: (ran: Ran<O, E>) => void;
}) {
  const { run } = useCall(method);
  const started = useRef({ input, onEnd });
  started.current.onEnd = onEnd;
  useEffect(() => {
    const go = run as (input: I) => Promise<Ran<O, E>>;
    void go(started.current.input).then((ran) => {
      if (ran.ok || ran.problem !== undefined) started.current.onEnd(ran);
    });
  }, [run]);
  return null;
}
