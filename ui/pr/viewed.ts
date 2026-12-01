// Adapted from T3 Code (MIT, © T3 Tools Inc.):
// apps/web/src/components/pullRequest/{filesViewedStore,pullRequestFilesViewed.logic}.ts
//
// The Code tab's Viewed boxes: a press shows at once and goes to the host
// with the presses of the next 400 ms as one write; it stays shown until a
// read after the write says what is, even "Changed", and a refused write
// takes back only its own presses. Leaving the pull request sends what is
// waiting.
import { useCall } from "@matter/sdk/window";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { PrFilesViewed, PrFileViewedState } from "../../src/domain/prs/diff.ts";
import { type PrAt, prService } from "../../src/prs/service.ts";

/** Presses wait this long for the next before they go: T3's `flushDelayMs`. */
export const VIEWED_BATCH_MS = 400;

export type Overlay = ReadonlyMap<string, boolean>;

/** Whether a file reads viewed: its press while one stands, else the host's mark. */
export const isViewedNow = (
  path: string,
  states: ReadonlyMap<string, PrFileViewedState> | null,
  overlay: Overlay,
): boolean => overlay.get(path) ?? states?.get(path) === "viewed";

/** The presses still standing once a read came back at `readAt`: one a
 * write answered before that read is the read's to say; one waiting or on
 * its way stays; any other stays only while the read disagrees. */
export const settled = (
  overlay: Overlay,
  states: ReadonlyMap<string, PrFileViewedState> | null,
  readAt: number | null,
  waiting: ReadonlySet<string>,
  answeredAt: ReadonlyMap<string, number>,
): Overlay => {
  if (states === null || readAt === null || overlay.size === 0) return overlay;
  const next = new Map(overlay);
  for (const [path, pressed] of overlay) {
    if (waiting.has(path)) continue;
    const answered = answeredAt.get(path);
    if (answered !== undefined ? answered <= readAt : (states.get(path) === "viewed") === pressed)
      next.delete(path);
  }
  return next.size === overlay.size ? overlay : next;
};

/** The files from the last ticked to `path`, in the order shown: Shift-click's range. */
export const viewedRange = (
  paths: readonly string[],
  path: string,
  last: string | null,
): readonly string[] => {
  const to = paths.indexOf(path);
  const from = last === null ? -1 : paths.indexOf(last);
  if (to === -1) return [path];
  if (from === -1) return [path];
  return paths.slice(Math.min(from, to), Math.max(from, to) + 1);
};

export function useViewedTicks(
  at: PrAt,
  read: { readonly value: PrFilesViewed | null; readonly readAt: number | null } | undefined,
) {
  const mark = useCall(prService.markViewed);
  const [overlay, setOverlay] = useState<Overlay>(new Map());
  const [failed, setFailed] = useState(false);
  const queued = useRef(new Map<string, { viewed: boolean; revision: string | null }>());
  const flying = useRef(new Map<string, number>());
  const answeredAt = useRef(new Map<string, number>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const writes = useRef(0);
  /** A write is going: presses meanwhile wait for it, one write at a time. */
  const going = useRef(false);
  const states = read?.value
    ? new Map(read.value.files.map((file) => [file.path, file.state] as const))
    : null;
  const readAt = read?.readAt ?? null;

  const flush = useEffectEvent(() => {
    timer.current = null;
    if (going.current) return;
    const batch = [...queued.current];
    if (batch.length === 0) return;
    queued.current = new Map();
    going.current = true;
    const write = ++writes.current;
    for (const [path] of batch) flying.current.set(path, write);
    void mark
      .run({
        ...at,
        // A tick keeps the revision shown, null for a deleted file: never one
        // read again after it.
        files: batch.map(([path, { viewed, revision }]) =>
          viewed ? { path, viewed, revision } : { path, viewed },
        ),
      })
      .then((ran) => {
        going.current = false;
        // What was pressed while it went goes next.
        if (queued.current.size > 0 && timer.current === null)
          timer.current = setTimeout(flush, VIEWED_BATCH_MS);
        const mine = batch
          .map(([path]) => path)
          .filter((path) => flying.current.get(path) === write);
        for (const path of mine) flying.current.delete(path);
        if (!ran.ok) {
          const owned = new Set(mine.filter((path) => !queued.current.has(path)));
          setOverlay((before) => {
            const next = new Map(before);
            for (const [path, { viewed }] of batch)
              if (owned.has(path) && next.get(path) === viewed) next.delete(path);
            return next;
          });
          setFailed(owned.size > 0);
          return;
        }
        // From the next read on, whatever it says: a push between the write
        // and that read comes back Changed, and the press must not stand over it.
        const now = Date.now();
        for (const path of mine) answeredAt.current.set(path, now);
      });
  });

  // A read settles the presses it answers.
  const settle = useEffectEvent(() => {
    if (readAt === null) return;
    const waiting = new Set([...queued.current.keys(), ...flying.current.keys()]);
    const answered = new Map(answeredAt.current);
    setOverlay((before) => settled(before, states, readAt, waiting, answered));
    for (const [path, answered] of answeredAt.current)
      if (answered <= readAt) answeredAt.current.delete(path);
  });
  useEffect(() => {
    if (readAt !== null) settle();
  }, [readAt]);

  // Leaving the pull request sends what is waiting.
  useEffect(
    () => () => {
      if (timer.current !== null) {
        clearTimeout(timer.current);
        flush();
      }
    },
    [],
  );

  return {
    hasPress: (path: string) => overlay.has(path),
    isViewed: (path: string) => isViewedNow(path, states, overlay),
    /** Pushed to since it was marked: T3's `dismissed`, shown as Changed. */
    isStale: (path: string) => !overlay.has(path) && states?.get(path) === "dismissed",
    viewedCount: (paths: readonly string[]) =>
      paths.filter((path) => isViewedNow(path, states, overlay)).length,
    press: (presses: readonly { path: string; viewed: boolean; revision: string | null }[]) => {
      setFailed(false);
      setOverlay((before) => {
        const next = new Map(before);
        for (const press of presses) next.set(press.path, press.viewed);
        return next;
      });
      for (const press of presses)
        queued.current.set(press.path, { viewed: press.viewed, revision: press.revision });
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(flush, VIEWED_BATCH_MS);
    },
    /** A refused write took its presses back. */
    failed,
  };
}
