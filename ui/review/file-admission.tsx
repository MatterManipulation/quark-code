// Admission for one Changes panel. Answers and keyed sharing stay in useRead.
import type { Read } from "@matter/sdk/window";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";

const AT_ONCE = 6;
interface Ticket {
  element?: HTMLElement;
  readonly distance: () => number;
  readonly admit: () => void;
  refresh?: () => void;
}
interface Admission {
  readonly waiting: Set<Ticket>;
  readonly reading: Set<Ticket>;
  scheduled: boolean;
}
const Panel = createContext<Admission | null>(null);

/** Observer callbacks from one frame enter together, before choosing six. */
const advance = (queue: Admission) => {
  if (queue.scheduled) return;
  queue.scheduled = true;
  queueMicrotask(() => {
    queue.scheduled = false;
    // Each waiter measured once, nearest first: a measure is a layout read.
    const nearest = [...queue.waiting]
      .map((ticket) => ({ ticket, distance: ticket.distance() }))
      .sort((a, b) => a.distance - b.distance);
    for (const { ticket: next } of nearest) {
      if (queue.reading.size >= AT_ONCE) break;
      if (!queue.waiting.has(next)) continue;
      queue.waiting.delete(next);
      queue.reading.add(next);
      next.admit();
      const refresh = next.refresh;
      next.refresh = undefined;
      refresh?.();
    }
  });
};

const finish = (queue: Admission, ticket: Ticket) => {
  if (queue.reading.delete(ticket)) advance(queue);
};

export function FileReadPanel({ children }: { children: ReactNode }) {
  const [queue] = useState<Admission>(() => ({
    waiting: new Set(),
    reading: new Set(),
    scheduled: false,
  }));
  return (
    <Panel.Provider value={queue}>
      <div className="code-review">{children}</div>
    </Panel.Provider>
  );
}

/** Distance is measured when a place opens, so scrolling reprioritises waiters. */
const distanceOf = (element: HTMLElement | undefined) => {
  if (!element) return Number.POSITIVE_INFINITY;
  const row = element.getBoundingClientRect();
  const viewport = element.closest(".code-review-body")?.getBoundingClientRect();
  return Math.max(
    0,
    (viewport?.top ?? 0) - row.bottom,
    row.top - (viewport?.bottom ?? window.innerHeight),
  );
};

/** A new input needs admission; an admitted input stays enabled after settling. */
export function useFileAdmission(
  input: unknown,
  read: () => Read<unknown, unknown> & { again(): void },
) {
  const queue = useContext(Panel);
  if (!queue) throw new Error("A file diff needs its panel's admission queue");
  const key = JSON.stringify(input);
  const visibility = useRef<{ near: boolean; element: HTMLElement } | null>(null);
  const [admitted, setAdmitted] = useState<Ticket>();
  const ticket = useMemo(() => {
    // Keyed with the read's input, even when its path and blob pair stay the same.
    const next: Ticket & { readonly key: string } = {
      key,
      distance: () => distanceOf(next.element),
      admit: () => setAdmitted(next),
    };
    return next;
  }, [key]);
  const allowed = admitted === ticket;
  const resume = useEffectEvent(() => {
    // A stationary row gets no new observer event when its comparison changes.
    const last = visibility.current;
    if (!last?.near || allowed || queue.reading.has(ticket)) return;
    ticket.element = last.element;
    queue.waiting.add(ticket);
    advance(queue);
  });
  useEffect(() => {
    resume();
    return () => {
      queue.waiting.delete(ticket);
      finish(queue, ticket);
    };
  }, [queue, ticket]);
  useEffect(() => {
    const result = read();
    if (allowed && (result.kind === "ready" || result.kind === "failed")) finish(queue, ticket);
  });
  return {
    allowed,
    near: (near: boolean, element: HTMLElement) => {
      visibility.current = { near, element };
      ticket.element = element;
      if (near && !allowed && !queue.reading.has(ticket)) queue.waiting.add(ticket);
      else if (!near) queue.waiting.delete(ticket);
      advance(queue);
    },
    again: () => {
      if (queue.reading.has(ticket) || queue.waiting.has(ticket)) return;
      ticket.refresh = read().again;
      queue.waiting.add(ticket);
      advance(queue);
    },
  };
}
