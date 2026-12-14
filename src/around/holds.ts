// The one owner of `thread_holds`: what each thread holds beside it. An item
// comes four ways, each held here: the person's pick (Add from a quark), a page
// Code opens as Browser's tab (the person's typed address, a worktree's dev
// server, an agent's address), an item of any quark an agent names, which
// Matter stamps for Code (`Gluons.named`), knowing no kind of it, and a video
// file an agent names by its path. Another quark's item is kept by Matter's
// reference exactly as it came; what it is stays its owner's, who draws it
// and says when it is gone. A video is kept by its path, and Code draws it.
// Code lets an item go only when asked, and ends nothing of it. Every change is its door's (`Guard`):
// an agent's is written only while its allowed action is on, read at the
// write, after every wait (Browser opening a tab, Matter describing an item).
import { browser } from "@matter/browser/browser";
import {
  type DependencyUnavailable,
  type GluonGone,
  type GluonRef,
  isMatterFailure,
  type MatterFailure,
  PermissionOff,
} from "@matter/sdk";
import { type Call, type GluonRefFailure, Gluons, type QuarkState } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { asIs, type Guard } from "../allowed.ts";
import type { StoreFailed } from "../stored/failures.ts";
import {
  HELD_MOST,
  type HeldByThread,
  HeldItem,
  type HeldVideo,
  type HoldRow,
  heldKey,
  isVideo,
  type Shown,
} from "../stored/holds.ts";
import type { ThreadId } from "../stored/ids.ts";
import { published, type Reading, rowJson, Store } from "../stored/store.ts";
import type { ThreadNotFound } from "../threads/service.ts";
import { Threads } from "../threads/threads.ts";
import { HoldsFull, holdsService, PageNotOpened, TabLeftOpen } from "./holds-service.ts";

/** What the person typed as a web address: one with a scheme as it is, a
 * local host's with http, any other with https. */
export const pageAddress = (typed: string) => {
  const text = typed.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text;
  const host = (
    text.startsWith("[") ? text.slice(0, text.indexOf("]") + 1) : text.split(/[/:?#]/, 1)[0]
  )?.toLowerCase();
  const local =
    host === "localhost" ||
    host?.endsWith(".localhost") ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    /^127(\.\d{1,3}){3}$/.test(host ?? "");
  return `${local ? "http" : "https"}://${text}`;
};

/** An item an agent names: its quark's id, kind and id. */
export interface Named {
  readonly quark: string;
  readonly kind: string;
  readonly id: string;
}

/** How an agent names a video Code holds: Code's own quark and kind, its path as the id. */
export const VIDEO = { quark: "code", kind: "video" } as const;

/** Whether `path` is one Code holds as a video: absolute on either system (a
 * drive's on Windows; never a network share's), with a video's extension. */
export const isVideoPath = (path: string) =>
  !path.includes("\0") && /^(?:[A-Za-z]:[\\/]|\/(?!\/)).*\.(?:webm|mp4|mov)$/i.test(path);

/** Whether `item` is the one `named` names: an agent names another quark's
 * item by its quark's id, never by the installation Matter stamps, and a
 * video as `VIDEO`, by its path. */
export const isNamed = (item: HeldItem, named: Named) =>
  isVideo(item)
    ? named.quark === VIDEO.quark && named.kind === VIDEO.kind && named.id === item.video
    : item.quark.id === named.quark && item.kind === named.kind && item.id === named.id;

const stored = rowJson(HeldItem);

/** Matter's reference to a tab of Browser's Code opened. */
const browserRef = (kind: string, id: string) => Gluons.ref(browser.v1, kind, id);

/** What opening a page for a thread fails with. */
type OpenFailure =
  | ThreadNotFound
  | StoreFailed
  | HoldsFull
  | GluonGone
  | DependencyUnavailable
  | PageNotOpened
  | MatterFailure;

export class Holds extends Context.Service<
  Holds,
  {
    readonly state: QuarkState<typeof holdsService.holds>;
    /** What the thread holds now, in its order. */
    readonly items: (
      thread: ThreadId,
    ) => Effect.Effect<readonly HeldItem[], ThreadNotFound | StoreFailed>;
    /** Holds `gluon` as it came and puts it in front; one held already only
     * comes forward. Only a new item needs room. */
    readonly hold: (
      thread: ThreadId,
      gluon: GluonRef,
    ) => Effect.Effect<void, ThreadNotFound | StoreFailed | HoldsFull>;
    readonly letGo: (
      thread: ThreadId,
      key: string,
    ) => Effect.Effect<void, ThreadNotFound | StoreFailed>;
    /** Of the items `seen`, lets go of those `next` leaves out, and puts the
     * thread's items in `next`'s order; one held since, not seen, stays after them. */
    readonly arrange: (
      thread: ThreadId,
      seen: readonly string[],
      next: readonly string[],
      guard: Guard,
    ) => Effect.Effect<void, ThreadNotFound | StoreFailed | PermissionOff>;
    /** Opens `address` as a tab of Browser's, its window left as it is, and
     * holds it in front: the person's own tab, or the agent's behind the call.
     * Room is kept for it first, so nothing opens that can't be held. With
     * the agent's door (`guard`), a tab opened while its action went off
     * stays open, unheld, and is named (`TabLeftOpen`). */
    readonly open: {
      (thread: ThreadId, address: string): Effect.Effect<GluonRef, OpenFailure>;
      (
        thread: ThreadId,
        address: string,
        guard: Guard,
      ): Effect.Effect<GluonRef, OpenFailure | PermissionOff | TabLeftOpen>;
    };
    /** Holds the item of any quark the agent behind the call named, as
     * Matter stamps it now, in front. Matter refuses one that isn't offered,
     * isn't there, or that no agent's call named. */
    readonly holdNamed: (
      thread: ThreadId,
      named: Named,
      guard: Guard,
    ) => Effect.Effect<
      GluonRef,
      ThreadNotFound | StoreFailed | HoldsFull | GluonRefFailure | PermissionOff,
      Call
    >;
    /** Holds the video file at `path` in front; one held already only comes
     * forward. The path is checked by its caller (`isVideoPath`). */
    readonly holdVideo: (
      thread: ThreadId,
      path: string,
      guard: Guard,
    ) => Effect.Effect<HeldVideo, ThreadNotFound | StoreFailed | HoldsFull | PermissionOff>;
  }
>()("@matter/code/Holds") {
  static readonly layer = Layer.effect(
    Holds,
    Effect.gen(function* () {
      const store = yield* Store;
      const threads = yield* Threads;
      const pages = yield* browser.v1;
      const refs = yield* Effect.context<Effect.Services<ReturnType<typeof browserRef>>>();
      const all = store.prepare<[], HoldRow>(
        "SELECT * FROM thread_holds ORDER BY thread_id, position",
      );
      const ofThread = store.prepare<[ThreadId], HoldRow>(
        "SELECT * FROM thread_holds WHERE thread_id = ? ORDER BY position",
      );
      const put = store.prepare<[ThreadId, string, string, number, ThreadId]>(
        `INSERT INTO thread_holds (thread_id, gluon_key, gluon, position)
         SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM threads WHERE id = ?)`,
      );
      /** This run, as the windows tell one run's shows from the next's. */
      const run = crypto.randomUUID();
      /** Each thread's latest show this run: written with the hold that shows,
       * in its transaction; nothing else changes it, a removal least of all. */
      const shows = new Map<ThreadId, Shown>();
      const place = store.prepare<[number, ThreadId, string]>(
        "UPDATE thread_holds SET position = ? WHERE thread_id = ? AND gluon_key = ?",
      );
      const drop = store.prepare<[ThreadId, string]>(
        "DELETE FROM thread_holds WHERE thread_id = ? AND gluon_key = ?",
      );
      const rows = (db: Reading): HeldByThread => {
        const by = new Map<ThreadId, HoldRow[]>();
        for (const row of db.all(all)) {
          let list = by.get(row.thread_id);
          if (list === undefined) {
            list = [];
            by.set(row.thread_id, list);
          }
          list.push(row);
        }
        return Object.fromEntries(
          [...by.entries()].map(([thread, held]) => [
            thread,
            {
              items: held.map((row) => stored.decode(row.gluon)),
              shown: shows.get(thread) ?? null,
            },
          ]),
        );
      };
      const { state, change, sync } = yield* published(holdsService.holds, rows);
      // A thread deleted takes its rows (the cascade): the copy follows.
      yield* threads.deleted.changes.pipe(
        Stream.drop(1),
        Stream.runForEach((ids) => {
          for (const id of ids) shows.delete(id);
          return sync.pipe(Effect.ignore);
        }),
        Effect.forkScoped,
      );

      /** The room each thread keeps for pages opening in Browser now, which
       * are held once open: counted with what it holds, so none opens that
       * can't be held. */
      const opening = yield* Ref.make(new Map<ThreadId, number>());
      const openingIn = (thread: ThreadId) =>
        Effect.map(Ref.get(opening), (all) => all.get(thread) ?? 0);
      const bump = (thread: ThreadId, by: 1 | -1) =>
        Ref.update(opening, (all) => new Map(all).set(thread, (all.get(thread) ?? 0) + by));
      // Room is counted and taken, and an item held, one at a time.
      const counting = yield* Semaphore.make(1);

      /** Holds `item`; `kept` is room this call kept for it beforehand. The
       * door's look comes last, with nothing awaited between it and the write. */
      const holdIn = <Off = PermissionOff>(
        thread: ThreadId,
        item: HeldItem,
        kept: boolean,
        guard: <A, E, R>(act: Effect.Effect<A, E, R>) => Effect.Effect<A, E | Off, R>,
      ) =>
        Effect.gen(function* () {
          yield* threads.find(thread);
          const others = (yield* openingIn(thread)) - (kept ? 1 : 0);
          const key = heldKey(item);
          const full = yield* guard(
            change((db) => {
              const held = db.all(ofThread, thread);
              const already = held.some((row) => row.gluon_key === key);
              if (!already && held.length + others >= HELD_MOST) return true;
              if (!already) {
                const position = Math.max(0, ...held.map((row) => row.position + 1));
                db.run(put, thread, key, stored.encode(item), position, thread);
              }
              // A show, new or again: the one thing that counts one.
              const count = (shows.get(thread)?.count ?? 0) + 1;
              shows.set(thread, { key, count, run });
              return false;
            }),
          );
          if (full) return yield* new HoldsFull();
        }).pipe(counting.withPermit);

      /** Keeps room for one more item while `work` runs: it fails at once
       * when the thread holds, or is opening, as many as it can. */
      const withRoom = <A, E, R>(thread: ThreadId, work: Effect.Effect<A, E, R>) =>
        Effect.acquireUseRelease(
          Effect.gen(function* () {
            yield* threads.find(thread);
            const held = yield* store.read((db) => db.all(ofThread, thread));
            if (held.length + (yield* openingIn(thread)) >= HELD_MOST)
              return yield* new HoldsFull();
            yield* bump(thread, 1);
          }).pipe(counting.withPermit),
          () => work,
          () => bump(thread, -1),
        );

      const items = (thread: ThreadId) =>
        Effect.gen(function* () {
          yield* threads.find(thread);
          return yield* store.read((db) =>
            db.all(ofThread, thread).map((row) => stored.decode(row.gluon)),
          );
        });

      const open = (thread: ThreadId, typed: string, guard: Guard = asIs) =>
        withRoom(
          thread,
          Effect.gen(function* () {
            const { tab } = yield* Effect.catchIf(
              pages.open({ url: pageAddress(typed), show: false }),
              isMatterFailure,
              // Matter's own failures as they are.
              Effect.fail,
              // Browser's own, kept whole: its code, its words, its next steps.
              (refused) =>
                Effect.fail(
                  new PageNotOpened({
                    refused: refused.code,
                    said: refused.message,
                    ...(refused.guidance === undefined ? {} : { step: refused.guidance }),
                    ...(refused.agentGuidance === undefined
                      ? {}
                      : { agentStep: refused.agentGuidance }),
                  }),
                ),
            );
            const gluon = yield* browserRef("tab", tab).pipe(Effect.provide(refs));
            // Turned off while Browser opened it: the tab is open, unheld, and
            // Browser's contract closes none, so the agent is told which.
            yield* holdIn(thread, gluon, true, guard).pipe(
              Effect.catchIf(
                (failure): failure is PermissionOff => failure instanceof PermissionOff,
                ({ permission }) => Effect.fail(new TabLeftOpen({ permission, tab })),
              ),
            );
            return gluon;
          }),
        );

      return Holds.of({
        state,
        items,
        // The person's own pick: their door refuses nothing.
        hold: (thread, gluon) => holdIn<never>(thread, gluon, false, (act) => act),
        letGo: (thread, key) =>
          Effect.gen(function* () {
            yield* threads.find(thread);
            yield* change((db) => db.run(drop, thread, key));
          }),
        arrange: (thread, seen, next, guard) =>
          Effect.gen(function* () {
            yield* threads.find(thread);
            yield* guard(
              change((db) => {
                const held = db.all(ofThread, thread).map((row) => row.gluon_key);
                const gone = held.filter((key) => seen.includes(key) && !next.includes(key));
                for (const key of gone) db.run(drop, thread, key);
                const kept = held.filter((key) => !gone.includes(key));
                const named = [...new Set(next.filter((key) => kept.includes(key)))];
                const ordered = [...named, ...kept.filter((key) => !named.includes(key))];
                for (const [position, key] of ordered.entries())
                  db.run(place, position, thread, key);
              }),
            );
          }),
        // The person's door (no guard) can't be refused, so it leaves no tab open.
        open: open as (typeof Holds.Service)["open"],
        holdNamed: (thread, named, guard) =>
          Effect.gen(function* () {
            // One held already only comes forward: it needs no room.
            const held = (yield* items(thread)).some((gluon) => isNamed(gluon, named));
            // Exactly the item named: Matter has its owner describe it now.
            const stamp = Effect.gen(function* () {
              const gluon = yield* Gluons.named(named).pipe(Effect.provide(refs));
              yield* holdIn(thread, gluon, !held, guard);
              return gluon;
            });
            return yield* held ? stamp : withRoom(thread, stamp);
          }),
        holdVideo: (thread, path, guard) => {
          const video = { video: path };
          return Effect.as(holdIn(thread, video, false, guard), video);
        },
      });
    }),
  );
}
