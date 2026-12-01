// What a thread holds, served. The person's methods and the agent's tools
// call the same owner (`Holds`): showing calls `open` or `hold`, arranging
// calls `arrange` with what the caller saw (the person's list; the items the
// agent named to keep or let go), so nothing held since is let go. The tools alone wait for their allowed action, name their
// thread as an agent may (its own when left out), attach the thread for the
// person to open, and answer what it holds now.
import { DependencyUnavailable } from "@matter/sdk";
import { callLine, implement, Quark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { asIs, whenAllowed } from "../allowed.ts";
import { describedList } from "../described-list.ts";
import { type HeldItem, heldKey, heldTitle, isVideo } from "../stored/holds.ts";
import type { ThreadId } from "../stored/ids.ts";
import { Threads } from "../threads/threads.ts";
import { attachThreads, threadForDescription, toolThread } from "../threads/tool-thread.ts";
import { Holds, isNamed, isVideoPath, type Named, pageAddress, VIDEO } from "./holds.ts";
import { AddressOrGluon, holdsService, NotAVideo, NotBeside } from "./holds-service.ts";

/** An item as an agent reads it: its quark's id, kind, id and title; a
 * video as Code's own kind, its path the id. */
const beside = (item: HeldItem) =>
  isVideo(item)
    ? { ...VIDEO, id: item.video, title: heldTitle(item) }
    : { quark: item.quark.id, kind: item.kind, id: item.id, title: item.title };

/** Whether a call names exactly one thing to show. */
const one = (...given: readonly unknown[]) =>
  given.filter((each) => each !== undefined).length === 1;

export const holdsHandlers = Effect.gen(function* () {
  const holds = yield* Holds;
  const threads = yield* Threads;
  /** The agent's door: each write waits for nothing after its look. */
  const asAgent = whenAllowed(yield* Quark, "change-threads", true);
  const own = (threadId: ThreadId | undefined) =>
    toolThread(threadId).pipe(Effect.provideService(Threads, threads));
  /** What the thread holds now, as an agent reads it. */
  const holdsOf = (thread: ThreadId) => Effect.map(holds.items(thread), (all) => all.map(beside));
  return implement(
    holdsService,
    {
      holds: holds.state,
      hold: ({ threadId, gluon }) => holds.hold(threadId, gluon),
      letGo: ({ threadId, key }) => holds.letGo(threadId, key),
      arrange: ({ threadId, seen, next }) => holds.arrange(threadId, seen, next, asIs),
      openPage: ({ threadId, address }) =>
        holds.open(threadId, address).pipe(
          Effect.map((gluon) => ({ address: pageAddress(address), gluon })),
          // Without Browser the window opens it in the system's browser.
          Effect.catch((failure) =>
            failure instanceof DependencyUnavailable
              ? Effect.succeed({ address: pageAddress(address), gluon: null })
              : Effect.fail(failure),
          ),
        ),
      showBesideThread: Effect.fn(function* ({ threadId, address, gluon, video }) {
        if (!one(address, gluon, video)) return yield* new AddressOrGluon();
        if (video !== undefined && !isVideoPath(video)) return yield* new NotAVideo();
        const thread = yield* own(threadId);
        const held =
          video !== undefined
            ? yield* holds.holdVideo(thread.id, video, asAgent)
            : address === undefined
              ? yield* holds.holdNamed(thread.id, gluon as NonNullable<typeof gluon>, asAgent)
              : yield* holds.open(thread.id, address, asAgent);
        yield* attachThreads(threads, [thread.id]);
        return { held: beside(held), holds: yield* holdsOf(thread.id) };
      }),
      arrangeBesideThread: Effect.fn(function* ({ threadId, keep = [], letGo = [] }) {
        const thread = yield* own(threadId);
        const now = yield* holds.items(thread.id);
        const keyOf = (item: Named) => now.find((gluon) => isNamed(gluon, item));
        const kept: string[] = [];
        for (const item of keep) {
          const found = keyOf(item);
          if (found === undefined)
            return yield* new NotBeside({ item: `${item.quark} ${item.kind} ${item.id}` });
          kept.push(heldKey(found));
        }
        // One already let go needs nothing more.
        const going = letGo.flatMap((item) => {
          const found = keyOf(item);
          return found === undefined ? [] : [heldKey(found)];
        });
        // What the agent named is what it saw: the same arrange as the person's
        // list, so an item held since it looked, which it can't have named, stays.
        yield* holds.arrange(thread.id, [...kept, ...going], kept, asAgent);
        yield* attachThreads(threads, [thread.id]);
        return { holds: yield* holdsOf(thread.id) };
      }),
    },
    {
      describe: {
        showBesideThread: ({ threadId, address, gluon, video }, { ownAgent }) =>
          Effect.gen(function* () {
            const thread = yield* threadForDescription(threads, threadId, ownAgent);
            if (thread === undefined || !one(address, gluon, video)) return undefined;
            if (video !== undefined)
              return isVideoPath(video)
                ? callLine`Show ${heldTitle({ video })} beside ${thread.title}`
                : undefined;
            if (address !== undefined) {
              // A URL's credentials, query and fragment may hold secrets.
              const page = URL.parse(pageAddress(address));
              return page === null || !["http:", "https:"].includes(page.protocol)
                ? undefined
                : callLine`Open ${page.host} beside ${thread.title}`;
            }
            const held = (yield* holds.items(thread.id)).find((item) =>
              isNamed(item, gluon as Named),
            );
            return held === undefined
              ? undefined
              : callLine`Show ${heldTitle(held)} beside ${thread.title}`;
          }),
        arrangeBesideThread: ({ threadId, keep = [], letGo = [] }, { ownAgent }) =>
          Effect.gen(function* () {
            const thread = yield* threadForDescription(threads, threadId, ownAgent);
            if (thread === undefined) return undefined;
            const now = yield* holds.items(thread.id);
            const kept = new Map<string, string>();
            for (const item of keep) {
              const held = now.find((held) => isNamed(held, item));
              if (held === undefined) return undefined;
              kept.set(heldKey(held), heldTitle(held));
            }
            const going = now.filter(
              (held) =>
                letGo.some((item) => isNamed(held, item)) &&
                !keep.some((item) => isNamed(held, item)),
            );
            const gone = describedList(going.map(heldTitle));
            const first = describedList([...kept.values()]);
            if (!gone)
              return first ? callLine`Put ${first} first beside ${thread.title}` : undefined;
            return first
              ? callLine`Let go of ${gone} and put ${first} first beside ${thread.title}`
              : callLine`Let go of ${gone} beside ${thread.title}`;
          }),
      },
    },
  );
});
