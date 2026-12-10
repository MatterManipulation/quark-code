// Watch PR, wired: each thread's switch and its state kept in `watches`,
// stepped by `domain/prs/watch.ts` one event at a time. Its reads are the one
// pull request lane's (`domain/prs/lane.ts`): every watched pull request is
// held there for its thread, the lane reads one a minute from Code, the
// stalest first, and tells Watch each read, which keeps Matter's pace going
// with no window on screen because a wake tells the person. No timer of its
// own. A wake is a message from Code in the thread's chat, sent only while
// its agent is out of a turn, and a notification; three in a row with
// nothing from the person pause Watch until Resume.
import { randomUUID } from "node:crypto";
import { type Notification, Palette, Person, type QuarkState } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { views } from "../../ui/views.ts";
import { Hosts } from "../domain/hosts/hosts.ts";
import { PrLane, type PrRead } from "../domain/prs/lane.ts";
import { type PrRef, prKey } from "../domain/prs/model.ts";
import {
  step,
  type WatchEvent,
  WatchState,
  type WatchStep,
  wakeTitle,
} from "../domain/prs/watch.ts";
import { gitService, NothingToWatch } from "../git/service.ts";
import { logged } from "../jobs.ts";
import type { StoreFailed } from "../stored/failures.ts";
import type { ThreadId } from "../stored/ids.ts";
import type { KeptPrs } from "../stored/prs.ts";
import { published, type Reading, rowJson, Store } from "../stored/store.ts";
import type { Thread } from "../stored/threads.ts";
import type { WatchFaces, WatchRow } from "../stored/watches.ts";
import { ThreadAgents } from "../threads/agents.ts";
import type { ThreadNotFound } from "../threads/service.ts";
import { Threads } from "../threads/threads.ts";
import { PullRequests } from "./prs.ts";
import { isBusy, pauseNotice, personSpoke, wakeNotice } from "./watch-signals.ts";

/** Every read the lane makes while some thread watches, for Watch. */
export class WatchReads extends Context.Service<WatchReads, Queue.Queue<PrRead>>()(
  "@matter/code/WatchReads",
) {
  static readonly layer = Layer.effect(WatchReads, Queue.unbounded<PrRead>());
  /** The one lane, telling Watch each read it makes while a thread watches. */
  static readonly lane = Layer.unwrap(
    Effect.gen(function* () {
      const reads = yield* WatchReads;
      return PrLane.layerWithTell((read) => Queue.offer(reads, read).pipe(Effect.asVoid));
    }),
  );
}

const OFF: WatchState = { _tag: "Off" };

/** The thread's kept pull requests: with `open`, only those not yet merged. */
const keptOf = (thread: Thread, kept: KeptPrs, open: boolean): PrRef[] =>
  thread.repositories.flatMap((membership) => {
    const pr = kept[membership.id];
    return pr !== undefined && (!open || pr.mergedAt === null) ? [pr.ref] : [];
  });

export class Watches extends Context.Service<
  Watches,
  {
    /** Each watching thread's Watch, as the windows read it. */
    readonly state: QuarkState<typeof gitService.watches>;
    /** Turns the thread's Watch on, over its open pull requests, or off. */
    readonly turn: (
      id: ThreadId,
      on: boolean,
    ) => Effect.Effect<void, ThreadNotFound | NothingToWatch | StoreFailed>;
    /** Watches again after a pause, waking the agent for what waits if it is idle. */
    readonly resume: (id: ThreadId) => Effect.Effect<void, ThreadNotFound | StoreFailed>;
  }
>()("@matter/code/Watches") {
  static readonly layer = Layer.effect(
    Watches,
    Effect.gen(function* () {
      const store = yield* Store;
      const threads = yield* Threads;
      const pulls = yield* PullRequests;
      const lane = yield* PrLane;
      const agents = yield* ThreadAgents;
      const hosts = yield* Hosts;
      const reads = yield* WatchReads;
      const person = yield* Person;
      const stored = rowJson(WatchState);
      const all = store.prepare<[], WatchRow>("SELECT thread_id, state FROM watches");
      const one = store.prepare<[ThreadId], WatchRow>(
        "SELECT thread_id, state FROM watches WHERE thread_id = ?",
      );
      const put = store.prepare<[ThreadId, string]>(
        `INSERT INTO watches (thread_id, state) VALUES (?, ?)
         ON CONFLICT (thread_id) DO UPDATE SET state = excluded.state`,
      );
      const drop = store.prepare<[ThreadId]>("DELETE FROM watches WHERE thread_id = ?");
      const faces = (db: Reading): WatchFaces =>
        Object.fromEntries(
          db
            .all(all)
            .map((row) => [
              row.thread_id,
              stored.decode(row.state)._tag === "Paused" ? "paused" : "on",
            ]),
        );
      const { state, change } = yield* published(gitService.watches, faces);
      /** One step at a time, for every thread: read, step, write. */
      const lock = yield* Semaphore.make(1);

      const notify = (thread: Thread, said: { readonly title: string; readonly body: string }) => {
        const notification: Notification = {
          ...said,
          key: `watch:${thread.id}`,
          place: Palette.open(views.thread, { id: thread.id }),
        };
        return person
          .notify(notification)
          .pipe(Effect.catchCause((cause) => Effect.logWarning("Watch PR couldn't notify", cause)));
      };

      /** Whether the wake `wakeId` is still to go to `thread`'s agent, as
       * things are now: Watch still on (or paused by this very wake), this
       * wake still the one pending, the agent out of a turn. */
      const stillDue = (thread: Thread, wakeId: string) =>
        Effect.gen(function* () {
          const kept = yield* store.read((db) => {
            const row = db.get(one, thread.id);
            return row === undefined ? OFF : stored.decode(row.state);
          });
          if (kept._tag === "Off" || kept.wakeId !== wakeId) return "stale" as const;
          return isBusy((yield* agents.state.get)[thread.agentKey])
            ? ("busy" as const)
            : ("due" as const);
        });

      /**
       * Tells the thread's agent the wake through Code's one way to message
       * it (`ThreadAgents.send`, in the thread's lane): after any act that
       * holds the lane (Restore, Continue after this turn, Delete), to the thread as it
       * is then (one deleted meanwhile gets no agent made for it), its agent
       * already open, and `stillDue` checked just before the tell, so a wake
       * that Turn off or a newer one stopped while the agent opened is never
       * sent.
       */
      const deliver = (thread: Thread, wakeId: string, text: string, title: string) =>
        agents
          .send(thread.id, (now, to) =>
            to.open((agent) =>
              Effect.gen(function* () {
                const due = yield* stillDue(now, wakeId);
                if (due !== "due") return due;
                yield* agent.tell({
                  id: `watch:${wakeId}`,
                  text: title,
                  context: [
                    {
                      kind: "text",
                      title: "Pull request changes",
                      // Code's task and the line calling the rest untrusted, then the host's words.
                      text,
                    },
                  ],
                });
                return "told" as const;
              }),
            ),
          )
          // A thread deleted while its wake waited gets nothing; its Watch went with it.
          .pipe(Effect.catchTag("THREAD_NOT_FOUND", () => Effect.succeed("stale" as const)));

      /** The step's effects, once its state is kept: the wake, then the person told. */
      const acted = (thread: Thread, next: WatchStep, wakeId: string | undefined) =>
        Effect.gen(function* () {
          if (Option.isNone(next.wake) || wakeId === undefined || next.woke === null) return;
          const woke = next.woke;
          const told = yield* Effect.exit(
            deliver(thread, wakeId, next.wake.value, wakeTitle(woke)),
          );
          if (told._tag === "Failure") {
            yield* Effect.logWarning("Watch PR's wake didn't reach the agent", told.cause);
            // No turn starts for it: the wake is spent, and Watch goes on.
            return yield* stepped(thread.id, { _tag: "Idle" });
          }
          // A turn began before it could go: what it carried waits again.
          if (told.value === "busy")
            return yield* stepped(thread.id, { _tag: "Unsent", wakeId, pending: woke });
          if (told.value !== "told") return;
          yield* notify(thread, wakeNotice(thread.title, woke));
          if (next.paused) yield* notify(thread, pauseNotice(thread.title));
        });

      /** Steps the thread's Watch by `event`, keeping what it leaves before
       * acting on it. A wake is named as it is kept: only that one goes. */
      const stepped = (
        id: ThreadId,
        event: WatchEvent,
      ): Effect.Effect<void, ThreadNotFound | StoreFailed> =>
        Effect.gen(function* () {
          const thread = yield* threads.find(id);
          const { next, wakeId } = yield* lock.withPermit(
            Effect.gen(function* () {
              const before = yield* store.read((db) => {
                const row = db.get(one, id);
                return row === undefined ? OFF : stored.decode(row.state);
              });
              const stepped = step(before, event);
              const wakeId = Option.isSome(stepped.wake) ? randomUUID() : undefined;
              const next =
                wakeId === undefined || stepped.state._tag === "Off"
                  ? stepped
                  : { ...stepped, state: { ...stepped.state, wakeId } };
              if (next.state !== before)
                yield* change((db) =>
                  next.state._tag === "Off"
                    ? db.run(drop, id)
                    : db.run(put, id, stored.encode(next.state)),
                );
              return { next, wakeId };
            }),
          );
          yield* acted(thread, next, wakeId);
        });

      /** The threads Watch is on or paused for, as they are now. */
      const watching = Effect.gen(function* () {
        const now = yield* state.get;
        return (yield* threads.state.get).filter((thread) => now[thread.id] !== undefined);
      });

      // Each read the lane tells goes to every thread watching that pull request.
      const heard = (read: PrRead) =>
        Effect.gen(function* () {
          if (Option.isNone(read.status) || read.readAt === null) return;
          const status = read.status.value;
          const key = prKey(read.ref);
          const kept = yield* pulls.state.get;
          const now = yield* state.get;
          const matching = (yield* watching).filter(
            (thread) =>
              now[thread.id] === "on" &&
              // A merged one too: its last read is what ends Watch.
              keptOf(thread, kept, false).some((ref) => prKey(ref) === key),
          );
          if (matching.length === 0) return;
          const viewer = yield* hosts.viewer(read.ref.repo.host);
          for (const thread of matching)
            yield* stepped(thread.id, { _tag: "Read", status, at: read.readAt, viewer });
        }).pipe(logged("Watch PR couldn't take a read"));
      yield* Effect.forever(Effect.flatMap(Queue.take(reads), heard)).pipe(Effect.forkScoped);

      // Each watched pull request held on the lane for its thread, while Watch is on.
      const holds = yield* FiberMap.make<string>();
      // Each watching thread's conversation followed for the person's own messages.
      const listens = yield* FiberMap.make<string>();
      const follow = Effect.gen(function* () {
        const kept = yield* pulls.state.get;
        const now = yield* state.get;
        const threadsNow = yield* watching;
        const wanted = new Map<string, PrRef>();
        for (const thread of threadsNow) {
          if (now[thread.id] !== "on") continue;
          const open = keptOf(thread, kept, true);
          // Every pull request it followed merged, as Code kept it: Watch ends.
          if (open.length === 0) yield* stepped(thread.id, { _tag: "TurnOff" });
          for (const ref of open) wanted.set(`${thread.id} ${prKey(ref)}`, ref);
        }
        for (const [key] of holds) if (!wanted.has(key)) yield* FiberMap.remove(holds, key);
        for (const [key, ref] of wanted)
          yield* FiberMap.run(
            holds,
            key,
            Effect.scoped(Effect.andThen(lane.hold(ref, "watch"), Effect.never)),
            { onlyIfMissing: true },
          );
        const agentsNow = new Map(
          threadsNow.map((thread) => [`${thread.id} ${thread.agentKey}`, thread]),
        );
        for (const [key] of listens) if (!agentsNow.has(key)) yield* FiberMap.remove(listens, key);
        for (const [key, thread] of agentsNow)
          yield* FiberMap.run(
            listens,
            key,
            agents
              .use(thread, (agent) =>
                agent.changes.pipe(
                  // Its first is the conversation as it stands: not news.
                  Stream.drop(1),
                  Stream.filter(({ news }) => personSpoke(news)),
                  Stream.runForEach(() => stepped(thread.id, { _tag: "PersonSpoke" })),
                ),
              )
              .pipe(logged("Watch PR stopped following a conversation")),
            { onlyIfMissing: true },
          );
      }).pipe(logged("Watch PR couldn't follow its pull requests"));
      yield* Stream.mergeAll(
        [
          Stream.map(state.changes, () => undefined),
          Stream.map(pulls.state.changes, () => undefined),
          Stream.map(threads.state.changes, () => undefined),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Stream.runForEach(() => follow),
        Effect.forkScoped,
      );

      // The agent going into and out of a turn: what waits goes once it is out.
      const busy = new Map<ThreadId, boolean>();
      yield* agents.state.changes.pipe(
        Stream.runForEach((live) =>
          Effect.gen(function* () {
            for (const thread of yield* watching) {
              const now = isBusy(live[thread.agentKey]);
              const was = busy.get(thread.id);
              busy.set(thread.id, now);
              if (was === undefined ? !now : was !== now)
                yield* stepped(thread.id, { _tag: now ? "Busy" : "Idle" });
            }
          }).pipe(logged("Watch PR couldn't follow an agent")),
        ),
        Effect.forkScoped,
      );

      // A thread deleted takes its row with it (the cascade): refresh only when a watched thread disappeared.
      let seenThreads: Set<ThreadId> | null = null;
      yield* threads.state.changes.pipe(
        Stream.runForEach((allThreads) =>
          Effect.gen(function* () {
            const current = new Set(allThreads.map((thread) => thread.id));
            const previous = seenThreads;
            seenThreads = current;
            if (previous === null) return;
            const watched = yield* state.get;
            for (const id of previous) {
              if (!current.has(id) && watched[id] !== undefined) {
                yield* change(() => undefined).pipe(Effect.ignore);
                return;
              }
            }
          }),
        ),
        Effect.forkScoped,
      );

      return Watches.of({
        state,
        turn: (id, on) =>
          Effect.gen(function* () {
            const thread = yield* threads.find(id);
            if (!on) return yield* stepped(id, { _tag: "TurnOff" });
            const prs = keptOf(thread, yield* pulls.state.get, true);
            if (prs.length === 0) return yield* new NothingToWatch();
            const live = yield* agents.state.get;
            yield* stepped(id, { _tag: "TurnOn", prs, busy: isBusy(live[thread.agentKey]) });
          }),
        resume: (id) =>
          Effect.gen(function* () {
            const thread = yield* threads.find(id);
            yield* stepped(id, { _tag: "Resume" });
            if (!isBusy((yield* agents.state.get)[thread.agentKey]))
              yield* stepped(id, { _tag: "Idle" });
          }),
      });
    }),
  );
}
