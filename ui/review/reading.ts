// How the panel reads what changes as the agent works: again at each piece
// of news, one read at a time, and without blinking while a read runs.
import { type Read, useLive } from "@matter/sdk/window";
import { useEffect, useRef, useState } from "react";
import { reviewService } from "../../src/review/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { answerOf, readKey, threadReads, useKeptValue } from "../kept-reads.ts";
import { movesKey, readsAgain } from "./turns.ts";

/** The key a view of the thread is read again at (`movesKey`). */
export function useThreadMoves(thread: Thread): string {
  const checked = useLive(reviewService.checked, (all) => all[thread.id] ?? 0);
  return movesKey(checked, thread.repositories);
}

/** Reads `read` again whenever `news` moves, once the read under way ends. */
export function useReadAgainAt(
  news: string,
  read: Read<unknown, unknown> & { again(): void },
  active = true,
) {
  const [readAt, setReadAt] = useState(news);
  const wasActive = useRef(active);
  const reading = read.kind === "loading";
  const { again } = read;
  useEffect(() => {
    const resumed = active && !wasActive.current;
    wasActive.current = active;
    if (!active) return;
    if (resumed) {
      // Turning `useRead` from undefined back to an input already starts a fresh read.
      if (readAt !== news) setReadAt(news);
      return;
    }
    if (!readsAgain(readAt, news, reading)) return;
    setReadAt(news);
    again();
  }, [active, readAt, news, reading, again]);
}

/** `value`, moving at most once every `ms`: the first move of a burst at
 * once, the rest as one when the time is up. */
export function useSpaced<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  const movedAt = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    if (Object.is(value, shown)) return;
    const move = () => {
      movedAt.current = Date.now();
      setShown(value);
    };
    const wait = movedAt.current + ms - Date.now();
    if (wait <= 0) return move();
    const timer = setTimeout(move, wait);
    return () => clearTimeout(timer);
  }, [value, shown, ms]);
  return shown;
}

/** The read's value or, while it or a read of new input runs, the last
 * value it had: undefined before the first and after a failure. */
export function useHeld<O, E>(read: Read<O, E>): O | undefined {
  const [held, setHeld] = useState<O>();
  const value = read.kind === "ready" ? read.value : undefined;
  useEffect(() => {
    if (value !== undefined) setHeld(value);
  }, [value]);
  if (read.kind === "ready") return read.value;
  return read.kind === "loading" ? (read.last ?? held) : undefined;
}

export function useReviewValue<T>(
  ref: { readonly member: string },
  input: { readonly threadId: string },
  read: Read<T, unknown>,
): T | undefined {
  const value = useKeptValue(
    threadReads,
    input.threadId,
    readKey(ref.member, input),
    answerOf(read),
  );
  return read.kind === "failed" ? undefined : value;
}
