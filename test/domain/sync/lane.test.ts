// The sync lane's order: one turn at a time and never cut, what someone
// waits on ahead of what nobody does, each class in the order asked.
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { type Lane, makeLane, type Turn } from "../../../src/domain/sync/lane.ts";

/** A lane held by a turn until `release`, and every turn's name as it runs and ends. */
const held = Effect.gen(function* () {
  const lane = yield* makeLane;
  const log: string[] = [];
  const release = yield* Deferred.make<void>();
  const holding = yield* Effect.forkChild(
    Deferred.await(release).pipe(
      Effect.andThen(Effect.sync(() => log.push("held ends"))),
      lane.turn("queued", "held"),
    ),
  );
  yield* until(lane, (keys) => keys.length === 0);
  /** Asks for a turn named `key` and waits until it is in the line. */
  const ask = (turn: Turn, key: string) =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Effect.sync(() => log.push(key)).pipe(lane.turn(turn, key)),
      );
      yield* until(lane, (keys) => keys.includes(key));
      return fiber;
    });
  return { lane, log, release, holding, ask };
});

const until = (lane: Lane, done: (keys: readonly (string | null)[]) => boolean) =>
  lane.waiting.pipe(Stream.filter(done), Stream.runHead, Effect.asVoid);

const tenClones = Array.from({ length: 10 }, (_, at) => `clone-${at}`);

describe("The sync lane", () => {
  it.effect("a waited turn asked while ten queued ones wait runs next, after the one running", () =>
    Effect.gen(function* () {
      const { lane, log, release, holding, ask } = yield* held;
      const clones = yield* Effect.forEach(tenClones, (key) => ask("queued", key));
      const fetch = yield* ask("waited", "fetch");
      assert.deepStrictEqual(yield* lane.waitingNow, ["fetch", ...tenClones]);
      assert.deepStrictEqual(log, []);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holding);
      yield* Fiber.join(fetch);
      yield* Effect.forEach(clones, Fiber.join);
      assert.deepStrictEqual(log, ["held ends", "fetch", ...tenClones]);
    }),
  );

  it.effect("waited turns keep their order among themselves, and queued ones theirs", () =>
    Effect.gen(function* () {
      const { log, release, holding, ask } = yield* held;
      const asked = yield* Effect.forEach(
        [
          ["queued", "first clone"],
          ["waited", "Try again"],
          ["queued", "background"],
          ["waited", "a thread's fetch"],
        ] as const,
        ([turn, key]) => ask(turn, key),
      );
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holding);
      yield* Effect.forEach(asked, Fiber.join);
      assert.deepStrictEqual(log, [
        "held ends",
        "Try again",
        "a thread's fetch",
        "first clone",
        "background",
      ]);
    }),
  );

  it.effect(
    "a turn no one waits for any more leaves the line; one stopped while it holds the lane hands it on",
    () =>
      Effect.gen(function* () {
        const { lane, log, release, holding, ask } = yield* held;
        const gone = yield* ask("waited", "gone");
        const next = yield* ask("queued", "next");
        yield* Fiber.interrupt(gone);
        assert.deepStrictEqual(yield* lane.waitingNow, ["next"]);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(holding);
        yield* Fiber.join(next);
        assert.deepStrictEqual(log, ["held ends", "next"]);
        // Stopped while it holds the lane, a turn hands it on.
        const free = yield* Deferred.make<void>();
        const stopping = yield* Effect.forkChild(
          Deferred.await(free).pipe(lane.turn("waited", "a")),
        );
        const after = yield* Effect.forkChild(
          Effect.sync(() => log.push("after")).pipe(lane.turn("waited", "b")),
        );
        yield* until(lane, (keys) => keys.includes("b"));
        yield* Fiber.interrupt(stopping);
        yield* Fiber.join(after);
        assert.deepStrictEqual(log, ["held ends", "next", "after"]);
      }),
  );

  it.effect(
    "a queued turn someone waits on now goes after the waited ones, before the queued",
    () =>
      Effect.gen(function* () {
        const { lane, log, release, holding, ask } = yield* held;
        const asked = [
          yield* ask("queued", "clone-1"),
          yield* ask("queued", "clone-2"),
          yield* ask("waited", "Try again"),
          yield* ask("queued", "clone-3"),
        ];
        yield* lane.awaited("clone-3");
        yield* lane.awaited("not in the line");
        assert.deepStrictEqual(yield* lane.waitingNow, [
          "Try again",
          "clone-3",
          "clone-1",
          "clone-2",
        ]);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(holding);
        yield* Effect.forEach(asked, Fiber.join);
        assert.deepStrictEqual(log, ["held ends", "Try again", "clone-3", "clone-1", "clone-2"]);
      }),
  );

  // `then` acts the moment the line shows `first` handed the lane (taken
  // out of the line while `second` still waits), before `first` is told.
  const handing = (then: (lane: Lane, first: Fiber.Fiber<unknown>) => Effect.Effect<void>) =>
    Effect.gen(function* () {
      const lane = yield* makeLane;
      const log: string[] = [];
      const release = yield* Deferred.make<void>();
      const holding = yield* Effect.forkChild(
        Deferred.await(release).pipe(lane.turn("queued", "held")),
      );
      yield* until(lane, (keys) => keys.length === 0);
      const turn = (turn: Turn, key: string) =>
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(
            Effect.sync(() => log.push(key)).pipe(lane.turn(turn, key)),
          );
          yield* until(lane, (keys) => keys.includes(key));
          return fiber;
        });
      const first = yield* turn("queued", "first");
      const second = yield* turn("queued", "second");
      const watching = yield* Effect.forkChild(
        until(lane, (keys) => keys.length === 1 && keys[0] === "second").pipe(
          Effect.andThen(then(lane, first)),
        ),
      );
      yield* Effect.yieldNow;
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holding);
      // Bounded, not a hang: each waiter has left the line once the lane was
      // handed to it, before anything waits on a fiber a broken lane holds.
      assert.notInclude(yield* lane.waitingNow, "first");
      yield* Fiber.join(watching);
      yield* Fiber.await(first);
      assert.notInclude(yield* lane.waitingNow, "second");
      yield* Fiber.join(second);
      return { lane, log };
    });

  it.effect("a turn stopped as it is handed the lane hands it on, its work never run", () =>
    Effect.gen(function* () {
      const { lane, log } = yield* handing((_, first) =>
        Effect.sync(() => first.interruptUnsafe()),
      );
      assert.deepStrictEqual(log, ["second"]);
      assert.deepStrictEqual(yield* lane.waitingNow, []);
      // Free again: a new turn takes it at once.
      yield* Effect.sync(() => log.push("again")).pipe(lane.turn("waited", "again"));
      assert.deepStrictEqual(log, ["second", "again"]);
    }),
  );

  it.effect("a turn awaited as it is handed the lane runs once, in its place", () =>
    Effect.gen(function* () {
      const { lane, log } = yield* handing((lane) =>
        Effect.andThen(lane.awaited("first"), lane.awaited("second")),
      );
      assert.deepStrictEqual(log, ["first", "second"]);
      assert.deepStrictEqual(yield* lane.waitingNow, []);
    }),
  );
});
