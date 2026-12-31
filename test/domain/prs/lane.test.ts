import { assert, describe, it } from "@effect/vitest";
import { defineQuark, Poller } from "@matter/sdk/backend";
import { startQuark } from "@matter/testing";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import {
  type HostFailure,
  HostRefused,
  HostUnreachable,
  NotOnHost,
  RateLimited,
  SignedOut,
} from "../../../src/domain/hosts/failures.ts";
import { Hosts } from "../../../src/domain/hosts/hosts.ts";
import { fallbackCooldownMs } from "../../../src/domain/hosts/policy.ts";
import type { HostRepo } from "../../../src/domain/hosts/repo.ts";
import type { PrDetail } from "../../../src/domain/prs/detail.ts";

import {
  afterChecks,
  afterRead,
  CHECKS_GAP,
  CONFIRMS_A_HEAD,
  nextRead,
  PrLane,
  type PrRead,
} from "../../../src/domain/prs/lane.ts";
import {
  type Check,
  type PrRef,
  type PrState,
  type PrStatus,
  prKey,
  ReadHead,
} from "../../../src/domain/prs/model.ts";

const gh: HostRepo = { host: "github.com", owner: "acme", name: "app" };
const bb: HostRepo = { host: "bitbucket.org", owner: "acme", name: "site" };
const ref = (number: number, repo: HostRepo = gh): PrRef => ({ repo, number });
const statusOf = (pr: PrRef, state: PrState = "open"): PrStatus => ({
  ref: pr,
  title: "",
  state,
  head: ReadHead.make("abc1234"),
  base: "main",
  checks: [],
  review: "none",
  comments: [],
  unresolved: null,
  merge: { can: null },
});

const readOf = (pr: PrRef, over: Partial<PrRead> = {}): PrRead => ({
  ref: pr,
  status: Option.none(),
  readAt: null,
  failure: Option.none(),
  askedAt: null,
  failures: 0,
  retryAt: 0,
  ...over,
});

const hostsOf = (
  answer: (pr: PrRef) => Effect.Effect<PrStatus, HostFailure>,
  tell: (read: PrRead) => Effect.Effect<void> = () => Effect.void,
  checks: (pr: PrRef, head: string) => Effect.Effect<readonly Check[], HostFailure> = () =>
    Effect.succeed([]),
  detailReads?: Partial<
    Pick<typeof Hosts.Service, "detail" | "activity" | "breakdown" | "prBadges">
  >,
) => {
  const asked: string[] = [];
  const checked: string[] = [];
  const host = Layer.mock(Hosts, {
    read: (pr) =>
      Effect.suspend(() => {
        asked.push(prKey(pr));
        return answer(pr);
      }),
    checks: (pr, head) =>
      Effect.suspend(() => {
        checked.push(prKey(pr));
        return checks(pr, head);
      }),
    clearAccess: () => Effect.void,
    prBadges: (refs) => Effect.succeed(refs.map(() => null)),
    ...detailReads,
  });
  const layer = Layer.effect(
    PrLane,
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      let lane!: typeof PrLane.Service;
      yield* startQuark(
        defineQuark({
          services: [],
          tools: [],
          uses: [],
          start: Effect.gen(function* () {
            const context = yield* Layer.buildWithScope(
              PrLane.layerWithTell(tell).pipe(Layer.provide(host)),
              scope,
            );
            lane = yield* PrLane.pipe(Effect.provideContext(context));
            return [];
          }),
        }),
      );
      return lane;
    }),
  );
  return { asked, checked, layer };
};

const minutes = (n: number) => TestClock.adjust(`${n} minutes`);
describe("The pull request lane", () => {
  it.effect("reads asked for go out at once, several at a time, one read of each key", () => {
    const { asked, layer } = hostsOf((pr) => Effect.as(Effect.sleep("1 second"), statusOf(pr)));
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      const ten = Array.from({ length: 10 }, (_, at) => ref(at + 1));
      const reading = yield* Effect.forkChild(
        Effect.all(
          [...ten, ref(1), ref(1)].map((each) => lane.refresh(each, "paced")),
          { concurrency: "unbounded" },
        ),
      );
      yield* Effect.yieldNow;
      yield* TestClock.adjust("1 second");
      assert.lengthOf(yield* Fiber.join(reading), 12);
      // Each pull request read once, the three asks of #1 sharing one.
      assert.lengthOf(asked, 10);
      // Inside its pace an agent's read answers the held one; the person's goes out.
      yield* lane.refresh(ref(1), "paced");
      assert.lengthOf(asked, 10);
      const now = yield* Effect.forkChild(lane.refresh(ref(1), "now"));
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(now);
      assert.lengthOf(asked, 11);
    }).pipe(Effect.provide(layer));
  });

  it.effect("tells what lists a host's pull requests of a push and of a write", () => {
    const { layer } = hostsOf((pr) => Effect.succeed(statusOf(pr)));
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      const heard: string[] = [];
      yield* Effect.forkScoped(
        Stream.runForEach(lane.moved, (host) => Effect.sync(() => heard.push(host))),
      );
      yield* Effect.yieldNow;
      yield* lane.invalidate(ref(1), "pushed");
      yield* lane.written(ref(2), ["detail"]);
      yield* Effect.yieldNow;
      assert.deepStrictEqual(heard, [ref(1).repo.host, ref(2).repo.host]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("a refresh after a push never answers the head the push replaced", () => {
    let head = ReadHead.make("old");
    const { layer } = hostsOf((pr) => Effect.succeed({ ...statusOf(pr), head }));
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      yield* Effect.forkScoped(lane.hold(ref(1), "kept").pipe(Effect.andThen(Effect.never)));
      yield* Effect.yieldNow;
      assert.strictEqual((yield* lane.refresh(ref(1), "paced")).head, "old");
      yield* lane.invalidate(ref(1), "pushed");
      // Within the minute, and then with the host still answering the old head.
      assert.strictEqual(
        (yield* Effect.flip(lane.refresh(ref(1), "paced")))._tag,
        "PR_REFRESH_WAIT",
      );
      yield* minutes(1);
      assert.strictEqual(
        (yield* Effect.flip(lane.refresh(ref(1), "paced")))._tag,
        "PR_REFRESH_WAIT",
      );
      head = ReadHead.make("pushed");
      yield* minutes(1);
      assert.strictEqual((yield* lane.refresh(ref(1), "paced")).head, "pushed");
    }).pipe(Effect.provide(layer));
  });

  it.effect("asks again within seconds of a push while the host still says the old head", () => {
    let head = "old";
    const at: number[] = [];
    const host = hostsOf((pr) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        at.push(now);
        return { ...statusOf(pr), head: ReadHead.make(head) };
      }),
    );
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      const shown = Effect.map(Stream.runHead(lane.reads), (all) =>
        Option.map(
          Option.getOrThrow(all).get(prKey(ref(1)))?.status ?? Option.none(),
          (status) => status.head as string,
        ),
      );
      const seconds = (n: number) =>
        Effect.gen(function* () {
          for (let tick = 0; tick < n; tick += 1) yield* TestClock.adjust("1 second");
        });
      const push = (to: string) =>
        Effect.gen(function* () {
          at.length = 0;
          yield* lane.invalidate(ref(1), to);
          return yield* Clock.currentTimeMillis;
        });
      yield* lane.hold(ref(1), "kept");
      yield* minutes(1);
      const first = yield* push("pushed");
      yield* seconds(5);
      assert.deepStrictEqual(
        at.map((each) => each - first),
        [0, 2_000, 4_000],
      );
      assert.isTrue(Option.isNone(yield* shown));
      // Pushed again before the host knew the first: its waits start over.
      head = "pushed";
      yield* push("again");
      yield* seconds(3);
      assert.isTrue(Option.isNone(yield* shown));
      head = "again";
      yield* seconds(1);
      assert.deepStrictEqual(yield* shown, Option.some("again"));
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("asks a host that never says the pushed head less and less, a minute at most", () => {
    const at: number[] = [];
    const host = hostsOf((pr) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        at.push(now);
        return statusOf(pr, "merged");
      }),
    );
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      yield* lane.hold(ref(1), "kept");
      yield* minutes(1);
      at.length = 0;
      const pushed = yield* Clock.currentTimeMillis;
      yield* lane.invalidate(ref(1), "pushed");
      for (let tick = 0; tick < 1_200; tick += 1) yield* TestClock.adjust("1 second");
      const asks = at.map((each) => (each - pushed) / 1_000);
      assert.deepStrictEqual(
        asks.slice(0, 13),
        [0, 2, 4, 8, 16, 32, 64, 124, 184, 244, 304, 364, 424],
      );
      // Then the background's turn alone, one a minute.
      assert.isAtMost(asks.length, 13 + 13);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  /** A host 300 ms away that never says the last pushed head, and when it was asked, in seconds. */
  const neverSays = () => {
    const at: number[] = [];
    const says = { head: statusOf(ref(1)).head };
    const host = hostsOf((pr) =>
      Effect.gen(function* () {
        at.push((yield* Clock.currentTimeMillis) / 1_000);
        yield* Effect.sleep("300 millis");
        return { ...statusOf(pr), head: says.head };
      }),
    );
    const seconds = (n: number) =>
      Effect.gen(function* () {
        for (let tick = 0; tick < n * 10; tick += 1) yield* TestClock.adjust("100 millis");
      });
    return { at, says, host, seconds };
  };

  it.effect(
    "asks for the last of two pushes alone, and a merge asked meanwhile adds no read",
    () => {
      const { at, says, host, seconds } = neverSays();
      return Effect.gen(function* () {
        const lane = yield* PrLane;
        yield* lane.hold(ref(1), "kept");
        yield* seconds(61);
        at.length = 0;
        yield* lane.invalidate(ref(1), "pushed");
        yield* seconds(1);
        says.head = ReadHead.make("pushed");
        yield* lane.invalidate(ref(1), "again");
        yield* seconds(1);
        yield* Effect.forkScoped(Effect.exit(lane.refreshInTurn(ref(1))));
        yield* seconds(58);
        // The first push's one ask, then the second's at 0, 2, 4, 9, 18 and 36 s or so.
        assert.lengthOf(at, 7);
        yield* seconds(20 * 60);
        // Then one a minute: the push's, the merge's and the background's are the same.
        for (const [index, each] of at.slice(7).entries())
          assert.isAtLeast(each - (at[index + 6] ?? 0), 30);
      }).pipe(Effect.scoped, Effect.provide(host.layer));
    },
  );

  it.effect("answers a merge asked long after the push within minutes, not a count of asks", () => {
    const { host, seconds } = neverSays();
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      yield* lane.hold(ref(1), "kept");
      yield* seconds(61);
      yield* lane.invalidate(ref(1), "pushed");
      yield* seconds(90);
      const asked = yield* Effect.forkScoped(Effect.exit(lane.refreshInTurn(ref(1))));
      yield* seconds(8 * 60 + 5);
      const exit = asked.pollUnsafe();
      assert.isDefined(exit);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("stops asking for a pushed head once nothing holds the pull request", () => {
    const { at, host, seconds } = neverSays();
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      const scope = yield* Scope.make();
      yield* lane.hold(ref(1), "kept").pipe(Scope.provide(scope));
      yield* seconds(61);
      yield* lane.invalidate(ref(1), "pushed");
      yield* seconds(5);
      yield* Scope.close(scope, Exit.void);
      at.length = 0;
      yield* seconds(20 * 60);
      // The one already waiting its turn may still go out.
      assert.isAtMost(at.length, 1);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("stops asking for a pushed head once the host limits Code", () => {
    let limited = false;
    const host = hostsOf((pr) =>
      limited
        ? Effect.fail(new RateLimited({ host: "github.com", retryAt: 10 * 60_000 }))
        : Effect.succeed(statusOf(pr)),
    );
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      yield* lane.hold(ref(1), "kept");
      yield* minutes(1);
      yield* lane.invalidate(ref(1), "pushed");
      yield* Effect.yieldNow;
      limited = true;
      host.asked.length = 0;
      for (let tick = 0; tick < 300; tick += 1) yield* TestClock.adjust("1 second");
      assert.lengthOf(host.asked, 1);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("keeps cooldowns and failures when refreshes alternate between unheld PRs", () => {
    const host = hostsOf((pr) =>
      pr.number === 3
        ? Effect.fail(new NotOnHost({ host: "github.com" }))
        : Effect.succeed(statusOf(pr)),
    );
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      yield* lane.refresh(ref(1), "paced");
      yield* lane.refresh(ref(2), "paced");
      yield* lane.refresh(ref(1), "paced");
      assert.deepStrictEqual(host.asked, [prKey(ref(1)), prKey(ref(2))]);
      yield* Effect.flip(lane.refresh(ref(3), "paced"));
      yield* lane.refresh(ref(2), "paced");
      assert.strictEqual((yield* Effect.flip(lane.refresh(ref(3), "paced")))._tag, "NOT_ON_HOST");
      assert.strictEqual(host.asked.filter((key) => key === prKey(ref(3))).length, 1);
      assert.strictEqual(Option.getOrThrow(yield* Stream.runHead(lane.reads)).size, 0);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });
  it.effect(
    "refuses a 65th pull request while 64 backoffs live, and reads it once one ends",
    () => {
      const host = hostsOf((pr) =>
        pr.number <= 64
          ? Effect.fail(new NotOnHost({ host: "github.com" }))
          : Effect.succeed(statusOf(pr)),
      );
      return Effect.gen(function* () {
        const lane = yield* PrLane;
        for (let number = 1; number <= 64; number += 1) {
          const failed = yield* Effect.flip(lane.refresh(ref(number), "paced"));
          assert.strictEqual(failed._tag, "NOT_ON_HOST", `#${number}`);
        }
        assert.strictEqual(host.asked.length, 64);
        const refused = yield* Effect.flip(lane.refresh(ref(65), "paced"));
        if (refused._tag !== "PR_REFRESH_WAIT") return assert.fail(refused._tag);
        // The first entry's pace ends a minute after it was read.
        assert.strictEqual(refused.retryAt, 60_000);
        assert.strictEqual(host.asked.length, 64);
        yield* TestClock.adjust(refused.retryAt - (yield* Clock.currentTimeMillis));
        assert.strictEqual((yield* lane.refresh(ref(65), "paced")).ref.number, 65);
        assert.strictEqual(host.asked.at(-1), prKey(ref(65)));
      }).pipe(Effect.scoped, Effect.provide(host.layer));
    },
  );

  it.effect("keeps a pending refresh alive when Watch changes the pace", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const host = hostsOf((pr) =>
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
          return statusOf(pr);
        }),
      );
      yield* Effect.gen(function* () {
        const lane = yield* PrLane;
        const watchScope = yield* Scope.fork(yield* Effect.scope);
        yield* lane.hold(ref(1), "watch").pipe(Scope.provide(watchScope));
        yield* Deferred.await(started);
        const refresh = yield* Effect.forkScoped(lane.refresh(ref(1), "paced"));
        yield* Effect.yieldNow;
        const stopping = yield* Effect.forkScoped(Scope.close(watchScope, Exit.void));
        yield* Effect.yieldNow;
        yield* Deferred.succeed(release, undefined);
        assert.isTrue(Exit.isSuccess(yield* Fiber.await(refresh)));
        yield* Fiber.join(stopping);
      }).pipe(Effect.scoped, Effect.provide(host.layer));
    }),
  );

  it.effect("returns a host defect once without retrying an unheld refresh", () => {
    let attempts = 0;
    const host = hostsOf((pr) =>
      ++attempts === 1 ? Effect.die("bad host process") : Effect.succeed(statusOf(pr)),
    );
    return Effect.gen(function* () {
      const exit = yield* Effect.exit((yield* PrLane).refresh(ref(9), "paced"));
      assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause));
      assert.strictEqual(attempts, 1);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("tells Watch each read while a thread watches, one asked for included", () => {
    const told: PrRead[] = [];
    const host = hostsOf(
      (pr) => Effect.succeed(statusOf(pr)),
      (read) =>
        Effect.sync(() => {
          told.push(read);
        }),
    );
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      yield* lane.hold(ref(1), "watch");
      yield* lane.refreshInTurn(ref(2));
      yield* lane.refresh(ref(3), "paced");
      assert.includeMembers(host.asked, [prKey(ref(2)), prKey(ref(3))]);
      assert.includeMembers(
        told.map((read) => read.ref.number),
        [2, 3],
      );
      assert.isTrue(told.every((read) => Option.isSome(read.status)));
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("reads one held pull request a minute, the one asked longest ago first", () => {
    const host = hostsOf((pr) => Effect.succeed(statusOf(pr)));
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      yield* lane.hold(ref(1), "watch");
      yield* lane.hold(ref(2), "watch");
      yield* lane.hold(ref(3), "watch");
      // The first check runs at once, then one a minute.
      for (let tick = 0; tick < 4; tick += 1) yield* minutes(1);
      assert.deepStrictEqual(
        host.asked.map((key) => key.slice(-1)),
        ["1", "2", "3", "1", "2"],
      );
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("asks GitHub of the rest in one light read, and reads one that moved at once", () => {
    const asks: number[][] = [];
    const states = new Map<number, PrStatus["state"]>();
    const stateOf = (pr: PrRef) => states.get(pr.number) ?? "open";
    const told: string[] = [];
    const host = hostsOf(
      (pr) => Effect.sync(() => ({ ...statusOf(pr), state: stateOf(pr) })),
      (read) => Effect.sync(() => void told.push(prKey(read.ref).slice(-1))),
      undefined,
      {
        prBadges: (refs) =>
          Effect.sync(() => {
            asks.push(refs.map((pr) => pr.number));
            return refs.map((pr) => ({
              title: `Badge ${pr.number}`,
              state: stateOf(pr),
              mark: stateOf(pr),
            }));
          }),
      },
    );
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      const readNow = Effect.map(Stream.runHead(lane.reads), Option.getOrThrow);
      for (const number of [1, 2, 3, 4]) yield* lane.hold(ref(number), "watch");
      yield* lane.hold(ref(9, bb), "watch");
      yield* minutes(1);
      // Not one a summary was just read of, so Bitbucket's one is never asked of.
      assert.deepStrictEqual(asks.at(-1), [1, 3, 4]);
      const reads = yield* readNow;
      assert.deepStrictEqual(reads.get(prKey(ref(4)))?.badge, { title: "Badge 4", state: "open" });
      assert.isTrue(Option.isNone(reads.get(prKey(ref(4)))?.status ?? Option.none()));
      host.asked.length = 0;
      told.length = 0;
      // The last in turn merges: read beside the turn's own, and told to Watch.
      states.set(1, "merged");
      yield* minutes(1);
      const github = host.asked.filter((key) => key.startsWith("github"));
      assert.deepStrictEqual(github, [prKey(ref(3)), prKey(ref(1))]);
      assert.includeMembers(told, ["3", "1"]);
      const merged = (yield* readNow).get(prKey(ref(1)));
      assert.strictEqual(Option.getOrThrow(merged?.status ?? Option.none()).state, "merged");
      assert.isUndefined(merged?.badge);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect(
    "goes on as without the light read while it fails, and asks it again after a while or a sign-in",
    () =>
      Effect.gen(function* () {
        const refused = new RateLimited({ host: "github.com", retryAt: 60 * 60_000 });
        for (const failing of [Effect.fail(refused), Effect.die("a bug")]) {
          let lights = 0;
          const told: string[] = [];
          const host = hostsOf(
            (pr) => Effect.succeed(statusOf(pr)),
            (read) => Effect.sync(() => void told.push(prKey(read.ref))),
            undefined,
            {
              prBadges: () =>
                Effect.suspend(() => {
                  lights += 1;
                  return failing;
                }),
            },
          );
          yield* Effect.gen(function* () {
            const lane = yield* PrLane;
            for (const number of [1, 2, 3]) yield* lane.hold(ref(number), "watch");
            for (let tick = 0; tick < 14; tick += 1) yield* minutes(1);
            // A summary a minute, each told to Watch, whatever became of the light read.
            assert.isAtLeast(host.asked.length, 14);
            assert.strictEqual(told.length, host.asked.length);
            assert.strictEqual(lights, 1);
            for (let tick = 0; tick < 3; tick += 1) yield* minutes(1);
            assert.strictEqual(lights, 2);
            yield* lane.accessChanged("github.com");
            yield* minutes(1);
            assert.strictEqual(lights, 3);
          }).pipe(Effect.scoped, Effect.provide(host.layer));
        }
      }),
  );

  it.effect("asks nothing more of GitHub in a turn whose read failed, or for one alone", () =>
    Effect.gen(function* () {
      let lights = 0;
      const prBadges = (refs: readonly PrRef[]) =>
        Effect.sync(() => {
          lights += 1;
          return refs.map(() => null);
        });
      const failing = hostsOf(
        (pr) => Effect.fail(new NotOnHost({ host: pr.repo.host })),
        undefined,
        undefined,
        { prBadges },
      );
      const alone = hostsOf((pr) => Effect.succeed(statusOf(pr)), undefined, undefined, {
        prBadges,
      });
      yield* Effect.gen(function* () {
        const lane = yield* PrLane;
        for (const number of [1, 2, 3]) yield* lane.hold(ref(number), "kept");
        for (let tick = 0; tick < 5; tick += 1) yield* minutes(1);
      }).pipe(Effect.scoped, Effect.provide(failing.layer));
      yield* Effect.gen(function* () {
        yield* (yield* PrLane).hold(ref(1), "kept");
        for (let tick = 0; tick < 5; tick += 1) yield* minutes(1);
        assert.isAtLeast(alone.asked.length, 5);
      }).pipe(Effect.scoped, Effect.provide(alone.layer));
      assert.strictEqual(lights, 0);
    }),
  );

  it.effect("keeps a minute after a read ends, whatever pace comes after it", () => {
    // Each read takes two minutes at the host.
    const host = hostsOf((pr) => Effect.as(Effect.sleep("2 minutes"), statusOf(pr)));
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      yield* lane.hold(ref(1), "kept");
      yield* minutes(2);
      assert.deepStrictEqual(host.asked, [prKey(ref(1))]);
      // A thread starts watching just as the read ends: a new pace, no sooner read.
      yield* lane.hold(ref(2), "watch");
      yield* Effect.yieldNow;
      assert.deepStrictEqual(host.asked, [prKey(ref(1))]);
      yield* minutes(1);
      assert.strictEqual(host.asked.length, 2);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("stops reading a pull request once nothing holds it, or once it merged", () => {
    const host = hostsOf((pr) => Effect.succeed(statusOf(pr, pr.number === 2 ? "merged" : "open")));
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      yield* Effect.scoped(Effect.andThen(lane.hold(ref(1), "watch"), minutes(1)));
      const whileHeld = host.asked.length;
      yield* lane.hold(ref(2), "watch");
      for (let tick = 0; tick < 3; tick += 1) yield* minutes(1);
      assert.deepStrictEqual(host.asked.slice(whileHeld), ["github.com/acme/app#2"]);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("leaves a whole host alone until the time its limit names", () => {
    const limitedUntil = 10 * 60_000;
    const host = hostsOf((pr) =>
      pr.repo.host === "github.com" && pr.number === 1
        ? Effect.fail(new RateLimited({ host: "github.com", retryAt: limitedUntil }))
        : Effect.succeed(statusOf(pr)),
    );
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      yield* lane.hold(ref(1), "watch");
      yield* lane.hold(ref(2), "watch");
      yield* lane.hold(ref(3, bb), "watch");
      for (let tick = 0; tick < 9; tick += 1) yield* minutes(1);
      // After the limit only Bitbucket is read, until GitHub's reset passes.
      assert.deepStrictEqual(
        new Set(host.asked.slice(1, 9)),
        new Set(["bitbucket.org/acme/site#3"]),
      );
      const refused = yield* Effect.flip(lane.refresh(ref(2), "paced"));
      assert.strictEqual(refused._tag, "RATE_LIMITED");
      assert.isFalse(host.asked.includes("github.com/acme/app#2"));
      for (let tick = 0; tick < 3; tick += 1) yield* minutes(1);
      assert.isTrue(host.asked.includes("github.com/acme/app#2"));
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("reads the person's refresh beside another read, joining one of the same", () => {
    // Each read takes a second at the host.
    const host = hostsOf((pr) => Effect.as(Effect.sleep("1 second"), statusOf(pr)));
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      const first = yield* Effect.forkChild(lane.refresh(ref(1), "now"));
      const other = yield* Effect.forkChild(lane.refresh(ref(2), "now"));
      const same = yield* Effect.forkChild(lane.refresh(ref(1), "now"));
      // One second: the two pull requests were read side by side, and #1's
      // second ask joined its first read.
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(first);
      yield* Fiber.join(other);
      yield* Fiber.join(same);
      assert.sameMembers(host.asked, ["github.com/acme/app#1", "github.com/acme/app#2"]);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("reads a shown pull request's summary every minute and its checks every 15 s", () =>
    Effect.gen(function* () {
      const failing: Check = { name: "test", state: "failed", url: null };
      const shown = yield* Deferred.make<void>();
      const host = hostsOf(
        (pr) => Effect.as(Deferred.succeed(shown, undefined), statusOf(pr)),
        undefined,
        () => Effect.succeed([failing]),
      );
      yield* Effect.gen(function* () {
        const lane = yield* PrLane;
        yield* lane.show(ref(1));
        yield* Deferred.await(shown);
        assert.deepStrictEqual(host.asked, [prKey(ref(1))]);
        for (let tick = 0; tick < 3; tick += 1) yield* TestClock.adjust(CHECKS_GAP);
        assert.lengthOf(host.checked, 3);
        const read = Option.getOrThrow(yield* Stream.runHead(lane.reads)).get(prKey(ref(1)));
        assert.deepStrictEqual(Option.getOrThrow(read?.status ?? Option.none()).checks, [failing]);
        yield* TestClock.adjust(CHECKS_GAP);
        // A minute since its summary: the summary again, not its checks.
        assert.lengthOf(host.asked, 2);
        assert.lengthOf(host.checked, 3);
      }).pipe(Effect.scoped, Effect.provide(host.layer));
    }),
  );

  it.effect("asks again 30 s after shown reads fail together, not 15 min", () => {
    const host = hostsOf((pr) => Effect.succeed(statusOf(pr)));
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      let sent = 0;
      const down = Effect.suspend(() => {
        sent += 1;
        return Effect.fail(new HostUnreachable({ host: "github.com", cause: "offline" }));
      });
      const keys = ["a", "b", "c", "d", "e", "f", "g"];
      const ask = (key: string) =>
        Effect.exit(lane.kept("list", key, "github.com", down, "paced", () => CHECKS_GAP));
      const all = Effect.forEach(keys, ask, { concurrency: keys.length });
      yield* all;
      const together = sent;
      assert.isAbove(together, 1);
      yield* TestClock.adjust("29 seconds");
      yield* all;
      assert.strictEqual(sent, together);
      yield* TestClock.adjust("1 second");
      yield* all;
      assert.isAbove(sent, together);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("waits the host's wait alone: a slow read's own failure adds none", () => {
    const host = hostsOf((pr) => Effect.succeed(statusOf(pr)));
    let online = false;
    const read = (seconds: number) =>
      Effect.suspend(() =>
        online
          ? Effect.succeed("read")
          : Effect.andThen(
              Effect.sleep(Duration.seconds(seconds)),
              Effect.fail(new HostUnreachable({ host: "github.com", cause: "offline" })),
            ),
      );
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      const ask = (key: string, seconds: number) =>
        lane.kept("list", key, "github.com", read(seconds), "paced", () => Duration.minutes(1));
      const slow = yield* Effect.forkChild(Effect.exit(ask("slow", 29)));
      yield* Effect.exit(ask("quick", 0));
      yield* TestClock.adjust("29 seconds");
      yield* Fiber.join(slow);
      online = true;
      yield* TestClock.adjust("2 seconds");
      assert.strictEqual((yield* ask("slow", 0)).value, "read");
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("keeps another read for its pace, read now when the person asks", () => {
    let reads = 0;
    const host = hostsOf((pr) => Effect.succeed(statusOf(pr)));
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      const detail = Effect.sync(() => ++reads);
      const ask = (asked: "paced" | "now") =>
        lane.kept("detail", "one", "github.com", detail, asked, () => Duration.minutes(1));
      assert.strictEqual((yield* ask("paced")).value, 1);
      assert.strictEqual((yield* ask("paced")).value, 1);
      assert.strictEqual((yield* ask("now")).value, 2);
      yield* minutes(1);
      assert.strictEqual((yield* ask("paced")).value, 3);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("loads a newly opened PR's comments while another PR is still being read", () =>
    Effect.gen(function* () {
      const firstReading = yield* Deferred.make<void>();
      const first = ref(1);
      const second = ref(2);
      const note = "Please cover the empty state.";
      const at = "2026-11-09T20:57:10Z";
      const { layer } = hostsOf((pr) => Effect.succeed(statusOf(pr)), undefined, undefined, {
        detail: (pr) => Effect.succeed({ ...statusOf(pr), updatedAt: at } as unknown as PrDetail),
        activity: (pr) =>
          pr.number === first.number
            ? Deferred.succeed(firstReading, undefined).pipe(Effect.andThen(Effect.never))
            : Effect.succeed({
                comments: [
                  {
                    id: "note",
                    kind: "issue-comment",
                    author: null,
                    body: note,
                    at,
                    url: null,
                    verdict: null,
                    commit: null,
                    reactions: [],
                    canEdit: false,
                  },
                ],
                threads: [],
                commits: [],
                threadsTruncated: false,
              }),
        breakdown: () => Effect.succeed(null),
      });
      yield* Effect.gen(function* () {
        const lane = yield* PrLane;
        yield* lane.showDetail(first);
        yield* Deferred.await(firstReading);
        yield* lane.showDetail(second);
        const shown = Option.getOrThrow(
          yield* Stream.runHead(
            lane.details.pipe(
              Stream.filter((reads) => reads.get(prKey(second))?.activity.held != null),
            ),
          ),
        );
        assert.deepStrictEqual(
          shown.get(prKey(second))?.activity.held?.value.comments.map((comment) => comment.body),
          [note],
        );
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("seeds a shown part from the last answer without waiting on the host", () => {
    const host = hostsOf((pr) => Effect.succeed(statusOf(pr)));
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      const pr = ref(1);
      const shown = {
        ref: pr,
        kind: "diff",
        key: prKey(pr),
        read: Effect.never,
        pace: () => Duration.minutes(1),
      };
      yield* lane.kept(
        shown.kind,
        shown.key,
        pr.repo.host,
        Effect.succeed("patch"),
        "now",
        shown.pace,
      );
      yield* minutes(1);
      yield* lane.showRead(shown);
      const parts = Option.getOrThrow(yield* Stream.runHead(lane.shownReads));
      assert.strictEqual(parts.get(`diff:${shown.key}`)?.held?.value, "patch");
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("drops all cached host answers when the access scope changes", () => {
    const host = hostsOf((pr) => Effect.succeed(statusOf(pr)));
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const kept = (key: string, work: Effect.Effect<string>, asked: "paced" | "now" = "paced") =>
        lane.kept("detail", key, "bitbucket.org", work, asked, () => Duration.minutes(1));
      yield* kept("other host", Effect.succeed("visible before"));
      const old = yield* Effect.forkChild(
        Effect.flip(
          kept(
            "in flight",
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as("previous account"),
            ),
            "now",
          ),
        ),
      );
      yield* Deferred.await(started);
      yield* lane.accessChanged("github.com");
      yield* Deferred.succeed(release, undefined);
      assert.strictEqual((yield* Fiber.join(old))._tag, "PR_READ_EXPIRED");
      assert.isUndefined(yield* lane.lastKept("detail", "in flight"));
      assert.strictEqual((yield* kept("other host", Effect.succeed("fresh"))).value, "fresh");
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("a successful write drops only affected reads and rejects a late answer", () => {
    const host = hostsOf((pr) => Effect.succeed(statusOf(pr)));
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      const key = prKey(ref(1));
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const read = (part: string, work: Effect.Effect<string>, asked: "paced" | "now" = "paced") =>
        lane.kept(part, key, "github.com", work, asked, () => Duration.minutes(1));
      yield* read("detail", Effect.succeed("title"));
      yield* read("activity", Effect.succeed("before comment"));
      const old = yield* Effect.forkChild(
        Effect.flip(
          read(
            "activity",
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as("before refresh"),
            ),
            "now",
          ),
        ),
      );
      yield* Deferred.await(started);
      yield* lane.written(ref(1), ["activity"]);
      yield* Deferred.succeed(release, undefined);
      assert.strictEqual((yield* Fiber.join(old))._tag, "PR_READ_EXPIRED");
      assert.isUndefined(yield* lane.lastKept("activity", key));
      assert.strictEqual(
        (yield* read("activity", Effect.succeed("with comment"))).value,
        "with comment",
      );
      assert.strictEqual(
        (yield* read("detail", Effect.succeed("should not need a read"))).value,
        "title",
      );
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("a title edit leaves the activity answer available while status refreshes", () => {
    const { layer } = hostsOf((pr) => Effect.succeed(statusOf(pr)));
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      const pr = ref(1);
      const key = prKey(pr);
      const read = (part: string, value: string) =>
        lane.kept(part, key, pr.repo.host, Effect.succeed(value), "paced", () =>
          Duration.minutes(1),
        );
      yield* read("detail", "original title");
      yield* read("activity", "existing discussion");
      yield* lane.invalidate(pr, undefined, ["detail"]);
      assert.strictEqual((yield* read("detail", "new title")).value, "new title");
      assert.strictEqual(
        (yield* read("activity", "unexpected refresh")).value,
        "existing discussion",
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "shows each held pull request as last read, a failure beside the last status that worked",
    () => {
      let fail = false;
      const host = hostsOf((pr) =>
        fail ? Effect.fail(new NotOnHost({ host: "github.com" })) : Effect.succeed(statusOf(pr)),
      );
      return Effect.gen(function* () {
        const lane = yield* PrLane;
        yield* lane.hold(ref(1), "watch");
        yield* minutes(1);
        fail = true;
        yield* minutes(2);
        const reads = Option.getOrThrow(yield* Stream.runHead(lane.reads));
        const read = reads.get(prKey(ref(1)));
        assert.isTrue(
          read !== undefined && Option.isSome(read.status) && Option.isSome(read.failure),
        );
      }).pipe(Effect.scoped, Effect.provide(host.layer));
    },
  );
});

describe("The lane's pace", () => {
  // What the lane asks of Matter's pace: with a `tell`, Matter keeps it going
  // with no window showing; without one, it pauses with the windows.
  const recorded = () => {
    const paces: { tells: boolean; ended: boolean }[] = [];
    const poller = Layer.succeed(Poller, {
      every: (_gap, _check, tell) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const pace = { tells: tell !== undefined, ended: false };
            paces.push(pace);
            return pace;
          }),
          (pace) =>
            Effect.sync(() => {
              pace.ended = true;
            }),
        ).pipe(Effect.as(Effect.die("unused"))),
    });
    const hosts = Layer.mock(Hosts, {});
    return { paces, layer: PrLane.layer.pipe(Layer.provide([poller, hosts])) };
  };
  const running = (paces: readonly { tells: boolean; ended: boolean }[]) =>
    paces.filter((pace) => !pace.ended).map((pace) => pace.tells);

  it.effect(
    "tells no one, so pauses off screen, until a thread watches, and again once none does",
    () => {
      const { paces, layer } = recorded();
      return Effect.gen(function* () {
        const lane = yield* PrLane;
        // The background's pace, the shown pull requests' beside it and the
        // pace of those a tab shows whole.
        assert.deepStrictEqual(running(paces), [false, false, false]);
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* lane.hold(ref(1), "kept");
            assert.deepStrictEqual(running(paces), [false, false, false]);
            yield* lane.hold(ref(2), "watch");
            // One background pace at a time: the quiet one ended as the telling one began.
            assert.deepStrictEqual(running(paces), [false, false, true]);
            yield* lane.hold(ref(3), "watch");
            assert.deepStrictEqual(running(paces), [false, false, true]);
          }),
        );
        assert.deepStrictEqual(running(paces), [false, false, false]);
        assert.strictEqual(paces.length, 5);
      }).pipe(Effect.scoped, Effect.provide(layer));
    },
  );
});

describe("The lane's rules", () => {
  const empty = {
    reads: new Map<string, PrRead>(),
    holders: new Map<string, number>(),
    watches: 1,
    readers: 0,
    hosts: new Map(),
  };
  const held = (...prs: PrRef[]) => ({
    ...empty,
    holders: new Map(prs.map((pr) => [prKey(pr), 1])),
    reads: new Map(prs.map((pr) => [prKey(pr), readOf(pr)])),
  });

  it("puts a shown pull request's checks into its status only for the head they are of", () => {
    const failing: Check = { name: "test", state: "failed", url: null };
    const state = afterRead(held(ref(1)), ref(1), { status: statusOf(ref(1)) }, 0);
    const stale = afterChecks(state, ref(1), "moved", [failing], 1);
    assert.deepStrictEqual(
      Option.getOrThrow(stale.reads.get(prKey(ref(1)))?.status ?? Option.none()).checks,
      [],
    );
    const fresh = afterChecks(state, ref(1), "abc1234", [failing], 1);
    assert.deepStrictEqual(
      Option.getOrThrow(fresh.reads.get(prKey(ref(1)))?.status ?? Option.none()).checks,
      [failing],
    );
  });

  const down = new HostUnreachable({ host: "github.com", cause: "offline" });
  const failed = (failure: HostFailure, times: readonly number[]) =>
    times.reduce(
      (state, now) => afterRead(state, ref(1), { failure }, now),
      held(ref(1)) as Parameters<typeof afterRead>[0],
    );
  const hold = (failure: HostFailure, times: readonly number[]) => {
    const { failures, until } = failed(failure, times).hosts.get("github.com") ?? {};
    return [failures, until];
  };

  it("counts reads that fail together once, the next try after the wait doubling it", () => {
    const together = [0, 1, 2, 3, 4, 5, 29_999];
    assert.deepStrictEqual(hold(down, together), [1, 30_000]);
    assert.deepStrictEqual(hold(down, [...together, 30_000, 30_001]), [2, 90_000]);
    // The same for a pull request's own failure.
    const own = new HostRefused({ host: "github.com", status: 500, said: "" });
    const read = failed(own, [...together, 30_000, 30_001]).reads.get(prKey(ref(1)));
    assert.deepStrictEqual([read?.failures, read?.retryAt], [2, 90_000]);
  });

  it("starts again after a success, and backs an hour's outage off to 15 min", () => {
    const recovered = afterRead(failed(down, [0]), ref(1), { status: statusOf(ref(1)) }, 30_000);
    const again = afterRead(recovered, ref(1), { failure: down }, 40_000);
    assert.strictEqual(again.hosts.get("github.com")?.until, 70_000);
    const tries = [0];
    for (let next = 0; next < 60 * 60_000; next = Number(hold(down, tries)[1]))
      if (next > 0) tries.push(next);
    assert.deepStrictEqual(
      tries.map((at) => at / 1000),
      [0, 30, 90, 210, 450, 930, 1830, 2730],
    );
  });

  it("keeps the host's own time, and counts each refused sign-in or scope", () => {
    const limited = new RateLimited({ host: "github.com", retryAt: 600_000 });
    const state = afterRead(failed(limited, [0]), ref(1), { failure: down }, 1);
    assert.strictEqual(state.hosts.get("github.com")?.until, 600_000);
    const named = afterRead(failed(down, [0]), ref(1), { failure: limited }, 1);
    assert.strictEqual(named.hosts.get("github.com")?.until, 600_000);
    const signedOut = new SignedOut({ host: "github.com" });
    assert.deepStrictEqual(hold(signedOut, [0, 1, 2]), [3, 120_002]);
    const scope = new HostRefused({ host: "github.com", status: 403, said: "", required: "repo" });
    const read = failed(scope, [0, 1]).reads.get(prKey(ref(1)));
    assert.deepStrictEqual([read?.failures, read?.retryAt], [2, 15 * 60_000 + 1]);
  });

  it("holds only the pull request its host couldn't find", () => {
    const now = 1_000_000;
    const state = afterRead(
      held(ref(1), ref(2)),
      ref(1),
      { failure: new NotOnHost({ host: "github.com" }) },
      now,
    );
    assert.deepStrictEqual(
      Option.map(nextRead(state, now), (read) => read.ref.number),
      Option.some(2),
    );
    const later = afterRead(state, ref(2), { status: statusOf(ref(2)) }, now);
    assert.deepStrictEqual(
      Option.map(nextRead(later, now + fallbackCooldownMs(1)), (read) => read.ref.number),
      Option.some(1),
    );
  });
});

it.effect("an invalidated PR cannot publish a read that was already in flight", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    let first = true;
    const host = hostsOf((pr) =>
      Effect.gen(function* () {
        if (first) {
          first = false;
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
        }
        return statusOf(pr);
      }),
    );
    yield* Effect.gen(function* () {
      const lane = yield* PrLane;
      yield* lane.hold(ref(1), "kept");
      const read = yield* Effect.forkChild(Effect.exit(lane.refresh(ref(1), "paced")));
      yield* Deferred.await(started);
      yield* lane.invalidate(ref(1));
      yield* Deferred.succeed(release, undefined);
      const result = yield* Fiber.join(read);
      assert.isTrue(Exit.isFailure(result));
      const snapshot = Option.getOrThrow(yield* Stream.runHead(lane.reads));
      assert.isTrue(Option.isNone(snapshot.get(prKey(ref(1)))?.status ?? Option.none()));
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  }),
);

it.effect("a push or a new sign-in drops a badge, and a light answer from before either", () => {
  const entered = Deferred.makeUnsafe<void>();
  const release = Deferred.makeUnsafe<void>();
  let holding = false;
  const host = hostsOf(
    (pr) =>
      pr.number === 3
        ? Effect.fail(new NotOnHost({ host: "github.com" }))
        : Effect.succeed(statusOf(pr)),
    undefined,
    undefined,
    {
      prBadges: (refs) =>
        Effect.gen(function* () {
          if (holding) {
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(release);
          }
          return refs.map(() => ({ title: "Before", state: "open" as const, mark: "" }));
        }),
    },
  );
  return Effect.gen(function* () {
    const lane = yield* PrLane;
    const badge = Effect.map(
      Stream.runHead(lane.reads),
      (all) => Option.getOrThrow(all).get(prKey(ref(3)))?.badge,
    );
    for (const number of [1, 2, 3]) yield* lane.hold(ref(number), "kept");
    yield* minutes(1);
    assert.isDefined(yield* badge);
    yield* lane.invalidate(ref(3));
    assert.isUndefined(yield* badge);
    yield* minutes(2);
    assert.isDefined(yield* badge);
    yield* lane.accessChanged("github.com");
    assert.isUndefined(yield* badge);
    // Asked before the next sign-in, answered after it.
    holding = true;
    const turn = yield* Effect.forkChild(minutes(1));
    yield* Deferred.await(entered);
    yield* lane.accessChanged("github.com");
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(turn);
    assert.isUndefined(yield* badge);
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});

it.effect("reads one pushed to after it merged in its turn, not each minute for its badge", () => {
  const merged = new Set([21]);
  const stateOf = (pr: PrRef): PrState => (merged.has(pr.number) ? "merged" : "open");
  const host = hostsOf(
    // GitHub keeps the head it merged at, whatever its branch gets after.
    (pr) => Effect.sync(() => statusOf(pr, stateOf(pr))),
    undefined,
    undefined,
    {
      prBadges: (refs) =>
        Effect.sync(() =>
          refs.map((pr) => ({ title: "Light", state: stateOf(pr), mark: stateOf(pr) })),
        ),
    },
  );
  return Effect.gen(function* () {
    const lane = yield* PrLane;
    for (let number = 1; number <= 20; number += 1) yield* lane.hold(ref(number), "kept");
    yield* lane.refresh(ref(1), "now");
    merged.add(1);
    yield* lane.invalidate(ref(1), "pushed");
    // The push asks for its head a few times itself, a minute apart at most.
    for (let tick = 0; tick < 10; tick += 1) yield* minutes(1);
    host.asked.length = 0;
    for (let tick = 0; tick < 10; tick += 1) yield* minutes(1);
    const read = Option.getOrThrow(yield* Stream.runHead(lane.reads)).get(prKey(ref(1)));
    assert.strictEqual(read?.badge?.state, "merged");
    assert.lengthOf(host.asked, 10);
    assert.isAtMost(host.asked.filter((key) => key === prKey(ref(1))).length, 1);
    // One never read, merged while Code was closed, still is read at once.
    yield* lane.hold(ref(21), "kept");
    yield* minutes(1);
    assert.include(host.asked, prKey(ref(21)));
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});

const ci = (state: Check["state"], name = "ci"): readonly Check[] => [{ name, state, url: null }];

/** Twenty held on GitHub, each read in its turn already, #6 the last: `checks`
 * and `mark` say what a read and the light read find of one. */
const twentyHeld = (
  holder: "watch" | "kept",
  checks: (pr: PrRef) => readonly Check[],
  mark: (pr: PrRef) => string,
) => {
  const host = hostsOf(
    (pr) =>
      Effect.sync(() => ({
        ...statusOf(pr),
        checks: checks(pr),
      })),
    undefined,
    undefined,
    {
      prBadges: (refs) =>
        Effect.sync(() =>
          refs.map((pr) => ({ title: "Light", state: "open" as const, mark: mark(pr) })),
        ),
    },
  );
  const held = Effect.gen(function* () {
    const lane = yield* PrLane;
    for (let number = 1; number <= 20; number += 1) yield* lane.hold(ref(number), holder);
    for (let tick = 0; tick < 25; tick += 1) yield* minutes(1);
    return lane;
  });
  const readsOf = (number: number) => host.asked.filter((key) => key === prKey(ref(number))).length;
  return { host, held, readsOf };
};

it.effect("reads one whose checks ended at once, and for Watch once more a minute later", () =>
  Effect.gen(function* () {
    for (const [holder, reads] of [
      ["watch", 2],
      ["kept", 1],
    ] as const) {
      let ended = false;
      const isDone = (pr: PrRef) => ended && pr.number === 5;
      const { host, held, readsOf } = twentyHeld(
        holder,
        (pr) => ci(isDone(pr) ? "failed" : "pending"),
        (pr) => String(isDone(pr)),
      );
      yield* Effect.gen(function* () {
        yield* held;
        host.asked.length = 0;
        ended = true;
        yield* minutes(1);
        assert.strictEqual(readsOf(5), 1);
        yield* minutes(1);
        assert.strictEqual(readsOf(5), reads);
        for (let tick = 0; tick < 8; tick += 1) yield* minutes(1);
        assert.strictEqual(readsOf(5), reads);
        assert.lengthOf(host.asked, 10 + reads);
      }).pipe(Effect.scoped, Effect.provide(host.layer));
    }
  }),
);

it.effect("reads one once for a change, even where the read finds its checks still running", () => {
  let changed = false;
  const { host, held, readsOf } = twentyHeld(
    "watch",
    () => ci("pending"),
    (pr) => String(changed && pr.number === 5),
  );
  return Effect.gen(function* () {
    yield* held;
    host.asked.length = 0;
    changed = true;
    for (let tick = 0; tick < 10; tick += 1) yield* minutes(1);
    assert.strictEqual(readsOf(5), 1);
    assert.lengthOf(host.asked, 11);
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});

it.effect("keeps everyone's turn while two change every minute, and reads a third at once", () => {
  let minute = 0;
  let changed = false;
  const { host, held, readsOf } = twentyHeld(
    "watch",
    () => ci("pending"),
    (pr) => (pr.number > 18 ? String(minute) : String(changed && pr.number === 5)),
  );
  return Effect.gen(function* () {
    yield* held;
    host.asked.length = 0;
    // Twenty turns read each of the twenty once without the two: no fewer now.
    for (; minute < 20; minute += 1) yield* minutes(1);
    assert.strictEqual(new Set(host.asked).size, 20);
    assert.isAtMost(host.asked.length, 40);
    host.asked.length = 0;
    changed = true;
    yield* minutes(1);
    assert.strictEqual(readsOf(5), 1);
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});

it.effect("reads again one that changed while a read of it was under way", () => {
  const entered = Deferred.makeUnsafe<void>();
  const release = Deferred.makeUnsafe<void>();
  let changed = false;
  let holding = false;
  const host = hostsOf(
    (pr) =>
      Effect.gen(function* () {
        if (!holding || pr.number !== 3) return statusOf(pr);
        holding = false;
        yield* Deferred.succeed(entered, undefined);
        yield* Deferred.await(release);
        return statusOf(pr);
      }),
    undefined,
    undefined,
    {
      prBadges: (refs) =>
        Effect.sync(() =>
          refs.map((pr) => ({
            title: "Light",
            state: "open" as const,
            mark: String(changed && pr.number === 3),
          })),
        ),
    },
  );
  return Effect.gen(function* () {
    const lane = yield* PrLane;
    for (let number = 1; number <= 9; number += 1) yield* lane.hold(ref(number), "kept");
    for (let tick = 0; tick < 4; tick += 1) yield* minutes(1);
    holding = true;
    const asked = yield* Effect.forkChild(lane.refresh(ref(3), "now"));
    yield* Deferred.await(entered);
    changed = true;
    // The light read hears of the change and has it read; then the older read lands.
    yield* minutes(1);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(asked);
    host.asked.length = 0;
    for (let tick = 0; tick < 2; tick += 1) yield* minutes(1);
    assert.include(host.asked, prKey(ref(3)));
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});

it.effect("a push forgets the second read its last head's ended checks waited for", () => {
  let ended = false;
  const { host, held, readsOf } = twentyHeld(
    "watch",
    (pr) => ci(ended && pr.number === 5 ? "passed" : "pending"),
    (pr) => String(ended && pr.number === 5),
  );
  return Effect.gen(function* () {
    const lane = yield* held;
    ended = true;
    yield* minutes(1);
    // The host goes on answering the head the push replaced.
    yield* lane.invalidate(ref(5), "pushed");
    for (let tick = 0; tick < 10; tick += 1) yield* minutes(1);
    host.asked.length = 0;
    for (let tick = 0; tick < 10; tick += 1) yield* minutes(1);
    assert.isAtMost(readsOf(5), 1);
    assert.lengthOf(host.asked, 10);
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});

it.effect(
  "reads one again when its first mark comes after its first read, a start's rest never",
  () => {
    let changed = false;
    const { host, held, readsOf } = twentyHeld(
      "kept",
      () => ci("pending"),
      (pr) => String(changed && pr.number > 20),
    );
    return Effect.gen(function* () {
      const lane = yield* held;
      for (let number = 21; number <= 40; number += 1) yield* lane.hold(ref(number), "kept");
      // Opened, and read before any light read asked of it; a comment comes right after.
      yield* lane.refresh(ref(40), "now");
      changed = true;
      host.asked.length = 0;
      for (let tick = 0; tick < 10; tick += 1) yield* minutes(1);
      assert.strictEqual(readsOf(40), 1);
      assert.lengthOf(host.asked, 11);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  },
);

it.effect("a start with forty held is a turn's read a minute, and one more", () => {
  const { host } = twentyHeld(
    "watch",
    () => ci("pending"),
    () => "",
  );
  return Effect.gen(function* () {
    const lane = yield* PrLane;
    for (let number = 1; number <= 40; number += 1) yield* lane.hold(ref(number), "watch");
    for (let tick = 0; tick < 45; tick += 1) yield* minutes(1);
    assert.strictEqual(new Set(host.asked).size, 40);
    assert.lengthOf(host.asked, 47);
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});

it.effect("reads for Watch a minute after a second workflow ended, until one read confirms", () => {
  let checks = ci("pending");
  const { host, held, readsOf } = twentyHeld(
    "watch",
    (pr) => (pr.number === 5 ? checks : ci("pending")),
    // The light read can't tell a second workflow that started and ended between two of them.
    (pr) => String(pr.number === 5 && checks[0]?.state !== "pending"),
  );
  return Effect.gen(function* () {
    yield* held;
    host.asked.length = 0;
    checks = ci("failed");
    yield* minutes(1);
    assert.strictEqual(readsOf(5), 1);
    checks = [...ci("failed"), ...ci("failed", "lint")];
    yield* minutes(1);
    assert.strictEqual(readsOf(5), 2);
    yield* minutes(1);
    assert.strictEqual(readsOf(5), 3);
    // Confirmed: Watch weighs a head once, so what ends on it later is read in its turn.
    checks = ci("passed", "rerun");
    for (let tick = 0; tick < 7; tick += 1) yield* minutes(1);
    assert.strictEqual(readsOf(5), 3);
    assert.lengthOf(host.asked, 13);
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});

it.effect("stops confirming a head whose checks never hold still", () =>
  Effect.gen(function* () {
    for (const flips of [false, true]) {
      let minute = 0;
      const { host, held } = twentyHeld(
        "watch",
        (pr) =>
          pr.number !== 5 || minute === 0
            ? ci("pending")
            : ci(flips && minute % 2 === 0 ? "pending" : "passed", `run ${minute}`),
        (pr) => String(pr.number === 5 && minute > 0),
      );
      yield* Effect.gen(function* () {
        yield* held;
        host.asked.length = 0;
        for (minute = 1; minute <= 100; minute += 1) yield* minutes(1);
        // A turn's read each minute, one for the change, and its confirming reads.
        assert.isAtMost(host.asked.length, 100 + 1 + CONFIRMS_A_HEAD);
      }).pipe(Effect.scoped, Effect.provide(host.layer));
    }
  }),
);

it.effect("reads one twice at once for a Watch turned on after its checks ended", () => {
  const { host, held, readsOf } = twentyHeld(
    "kept",
    () => ci("failed"),
    () => "",
  );
  return Effect.gen(function* () {
    const lane = yield* held;
    host.asked.length = 0;
    yield* lane.hold(ref(5), "watch");
    yield* minutes(1);
    assert.strictEqual(readsOf(5), 1);
    yield* minutes(1);
    assert.strictEqual(readsOf(5), 2);
    for (let tick = 0; tick < 8; tick += 1) yield* minutes(1);
    assert.strictEqual(readsOf(5), 2);
    assert.lengthOf(host.asked, 12);
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});

it.effect("confirms ended checks no sooner than a minute on, whoever reads them before", () => {
  let ended = false;
  const { host, held, readsOf } = twentyHeld(
    "watch",
    (pr) => ci(ended && pr.number === 5 ? "failed" : "pending"),
    () => "",
  );
  return Effect.gen(function* () {
    const lane = yield* held;
    host.asked.length = 0;
    ended = true;
    yield* TestClock.adjust("40 seconds");
    yield* lane.refresh(ref(5), "now");
    // The lane's own minute, 20 s after.
    yield* TestClock.adjust("20 seconds");
    assert.strictEqual(readsOf(5), 1);
    yield* lane.refresh(ref(5), "now");
    assert.strictEqual(readsOf(5), 2);
    yield* minutes(1);
    assert.strictEqual(readsOf(5), 3);
    for (let tick = 0; tick < 5; tick += 1) yield* minutes(1);
    assert.strictEqual(readsOf(5), 3);
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});

it.effect("confirms ended checks before it reads others that change every minute", () => {
  let minute = 0;
  let ended = false;
  const { host, held, readsOf } = twentyHeld(
    "watch",
    (pr) => ci(ended && pr.number === 5 ? "failed" : "pending"),
    (pr) => (pr.number > 17 ? String(minute) : String(ended && pr.number === 5)),
  );
  return Effect.gen(function* () {
    yield* held;
    for (; minute < 6; minute += 1) yield* minutes(1);
    host.asked.length = 0;
    ended = true;
    minute += 1;
    yield* minutes(1);
    assert.strictEqual(readsOf(5), 1);
    minute += 1;
    yield* minutes(1);
    assert.strictEqual(readsOf(5), 2);
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});

it("rejects the superseded head after a push, but accepts another writer’s newer head", () => {
  const pr = ref(1);
  const key = prKey(pr);
  const state = {
    reads: new Map([
      [key, readOf(pr, { askedAt: 0, expectedHead: "pushed", supersededHead: "old" })],
    ]),
    holders: new Map([[key, 1]]),
    watches: 0,
    readers: 0,
    hosts: new Map(),
  };
  const stale = afterRead(
    state,
    pr,
    { status: { ...statusOf(pr), head: ReadHead.make("old") } },
    60_000,
  );
  assert.isTrue(Option.isNone(stale.reads.get(key)?.status ?? Option.none()));
  const advanced = afterRead(
    stale,
    pr,
    { status: { ...statusOf(pr), head: ReadHead.make("another-writer") } },
    120_000,
  );
  assert.strictEqual(
    Option.getOrThrow(advanced.reads.get(key)?.status ?? Option.none()).head,
    "another-writer",
  );
});

it("knows a pushed head by Bitbucket's short form: unchanged it is taken, replaced refused", () => {
  const pr = ref(1, bb);
  const key = prKey(pr);
  const long = (short: string) => short.padEnd(40, "0");
  const after = (expectedHead: string, supersededHead: string, said: string) =>
    afterRead(
      {
        reads: new Map([[key, readOf(pr, { expectedHead, supersededHead })]]),
        holders: new Map([[key, 1]]),
        watches: 0,
        readers: 0,
        hosts: new Map(),
      },
      pr,
      { status: { ...statusOf(pr), head: ReadHead.make(said) } },
      60_000,
    ).reads.get(key)?.status ?? Option.none();
  // A push that changed nothing: the head read before it is the one pushed.
  assert.isTrue(Option.isSome(after(long("abc1234"), "abc1234", "abc1234")));
  // Pushed twice before a read: the first push is named by its whole hash.
  assert.isTrue(Option.isNone(after(long("def5678"), long("abc1234"), "abc1234")));
});

it("does not let active Watches starve a newly kept pull request's first read", () => {
  const watchedRefs = [ref(1), ref(2), ref(3), ref(4)];
  const keptRef = ref(5);
  const reads = new Map<string, PrRead>();
  const holders = new Map<string, number>();
  const watched = new Map<string, number>();
  watchedRefs.forEach((each, index) => {
    const key = prKey(each);
    const askedAt = 10_000 + index * 15_000;
    reads.set(
      key,
      readOf(each, { status: Option.some(statusOf(each)), readAt: askedAt, askedAt, heldAt: 0 }),
    );
    holders.set(key, 1);
    watched.set(key, 1);
  });
  const keptKey = prKey(keptRef);
  reads.set(keptKey, readOf(keptRef, { heldAt: 100_000 }));
  holders.set(keptKey, 1);
  const picked = nextRead(
    { reads, holders, watched, watches: 4, readers: 0, hosts: new Map() },
    180_000,
  );
  assert.strictEqual(Option.getOrThrow(picked).ref.number, 5);
});

/** Forty held on `repo`, each read in its turn already; `gone` merge when
 * `merge` runs. `fails` answers a read in its place. */
const fortyHeld = (
  repo: HostRepo,
  gone: readonly number[],
  fails: (pr: PrRef) => HostFailure | undefined = () => undefined,
) => {
  const merged = new Set<number>();
  const stateOf = (pr: PrRef): PrState => (merged.has(pr.number) ? "merged" : "open");
  let running = 0;
  const most = { atOnce: 0 };
  const host = hostsOf(
    (pr) =>
      Effect.gen(function* () {
        running += 1;
        most.atOnce = Math.max(most.atOnce, running);
        yield* Effect.yieldNow;
        running -= 1;
        const failure = fails(pr);
        return failure === undefined ? statusOf(pr, stateOf(pr)) : yield* failure;
      }),
    undefined,
    undefined,
    {
      prBadges: (refs) =>
        Effect.sync(() =>
          refs.map((pr) => ({ title: "Light", state: stateOf(pr), mark: stateOf(pr) })),
        ),
    },
  );
  const held = Effect.gen(function* () {
    const lane = yield* PrLane;
    for (let number = 1; number <= 40; number += 1) yield* lane.hold(ref(number, repo), "kept");
    for (let tick = 0; tick < 45; tick += 1) yield* minutes(1);
    host.asked.length = 0;
    for (const number of gone) merged.add(number);
  });
  const readsOf = (number: number) =>
    host.asked.filter((key) => key === prKey(ref(number, repo))).length;
  return { host, held, readsOf, most };
};
const upTo = (last: number) => Array.from({ length: last }, (_, at) => at + 1);

it.effect("reads all that merged at once, a few side by side, and none of them again", () => {
  const gone = upTo(20).map((number) => number + 15);
  const { host, held, readsOf, most } = fortyHeld(gh, gone);
  return Effect.gen(function* () {
    yield* held;
    yield* minutes(1);
    assert.deepStrictEqual(
      gone.map(readsOf),
      gone.map(() => 1),
    );
    assert.isAtMost(most.atOnce, 4);
    for (let tick = 0; tick < 60; tick += 1) yield* minutes(1);
    assert.deepStrictEqual(
      gone.map(readsOf),
      gone.map(() => 1),
    );
    // A turn's read a minute, and at most one of the merged was its first turn.
    assert.isAtMost(host.asked.length, 61 + gone.length);
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});

it.effect("stops reading the merged ones once the host limits Code, and reads them after", () => {
  const gone = upTo(20).map((number) => number + 15);
  let limited = false;
  const { host, held, readsOf } = fortyHeld(gh, gone, (pr) =>
    limited && gone.includes(pr.number)
      ? new RateLimited({ host: "github.com", retryAt: 60 * 60_000 })
      : undefined,
  );
  return Effect.gen(function* () {
    yield* held;
    limited = true;
    yield* minutes(1);
    // Those already side by side fail together; the rest aren't sent.
    assert.isAtMost(host.asked.length, 5);
    limited = false;
    host.asked.length = 0;
    for (let tick = 0; tick < 16; tick += 1) yield* minutes(1);
    assert.deepStrictEqual(
      gone.map(readsOf),
      gone.map(() => 1),
    );
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});

/** Held on Bitbucket, each read in its turn already: what each light request asked of. */
const onBitbucket = (held: readonly PrRef[], refuses: (pr: PrRef) => boolean = () => false) => {
  const marks = new Map<string, string>();
  const asks: PrRef[][] = [];
  const host = hostsOf((pr) => Effect.succeed(statusOf(pr)), undefined, undefined, {
    prBadges: (refs) =>
      Effect.suspend(() => {
        asks.push([...refs]);
        return refs.some(refuses)
          ? Effect.fail(new NotOnHost({ host: "bitbucket.org" }))
          : Effect.succeed(
              refs.map((pr) => ({
                title: "Light",
                state: "open" as const,
                mark: marks.get(prKey(pr)) ?? "",
              })),
            );
      }),
  });
  const settled = Effect.gen(function* () {
    const lane = yield* PrLane;
    for (const pr of held) yield* lane.hold(pr, "kept");
    for (let tick = 0; tick < held.length + 15; tick += 1) yield* minutes(1);
    host.asked.length = 0;
    asks.length = 0;
  });
  return { host, settled, asks, marks };
};
const site = (n: number): HostRepo => ({ ...bb, name: `site${n}` });

it.effect("sees a change on Bitbucket within a minute, however many a repository has", () => {
  const { host, settled, asks, marks } = onBitbucket(upTo(40).map((number) => ref(number, bb)));
  return Effect.gen(function* () {
    yield* settled;
    // Two are commented on: read one a minute, as on GitHub.
    for (const number of [30, 31]) marks.set(prKey(ref(number, bb)), "commented");
    yield* minutes(2);
    assert.includeMembers(host.asked, [prKey(ref(30, bb)), prKey(ref(31, bb))]);
    for (let tick = 0; tick < 8; tick += 1) yield* minutes(1);
    assert.lengthOf(asks, 10);
    assert.lengthOf(host.asked, 12);
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});

it.effect("reads all that merged together on Bitbucket at once", () => {
  const gone = upTo(20).map((number) => number + 15);
  const { host, held, readsOf } = fortyHeld(bb, gone);
  return Effect.gen(function* () {
    yield* held;
    yield* minutes(1);
    assert.deepStrictEqual(
      gone.map(readsOf),
      gone.map(() => 1),
    );
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});

it.effect(
  "asks one Bitbucket repository a minute, in turns, fifty of its pull requests at most",
  () => {
    const held = [
      ...upTo(70).map((number) => ref(number, site(1))),
      ...upTo(3).map((number) => ref(number, site(2))),
      ...upTo(3).map((number) => ref(number, site(3))),
    ];
    const { host, settled, asks } = onBitbucket(held);
    return Effect.gen(function* () {
      yield* settled;
      for (let tick = 0; tick < 8; tick += 1) yield* minutes(1);
      assert.lengthOf(asks, 8);
      for (const refs of asks) {
        assert.isAtMost(refs.length, 50);
        assert.strictEqual(new Set(refs.map((pr) => pr.repo.name)).size, 1);
      }
      const asked = new Set(asks.flat().map(prKey));
      // Each of the 76, but one read in full just then.
      assert.isAtLeast(asked.size, 75);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  },
);

it.effect("leaves a Bitbucket repository that refuses its light read, and asks the others", () => {
  const held = upTo(3).flatMap((n) => upTo(3).map((number) => ref(number, site(n))));
  const { host, settled, asks } = onBitbucket(held, (pr) => pr.repo.name === "site1");
  return Effect.gen(function* () {
    yield* settled;
    for (let tick = 0; tick < 30; tick += 1) yield* minutes(1);
    const of = (n: number) => asks.filter((refs) => refs[0]?.repo.name === `site${n}`).length;
    assert.strictEqual(of(1), 2);
    assert.deepStrictEqual([of(2), of(3)], [14, 14]);
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});

it.effect("reads for Watch a minute after a turn found a Bitbucket one's checks ended", () => {
  let ended = false;
  const at: number[] = [];
  const host = hostsOf(
    (pr) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        if (ended && pr.number === 5) at.push(now);
        return { ...statusOf(pr), checks: ci(ended ? "failed" : "pending") };
      }),
    undefined,
    undefined,
    {
      // Bitbucket's light read says nothing of checks.
      prBadges: (refs) =>
        Effect.succeed(refs.map(() => ({ title: "Light", state: "open" as const, mark: "" }))),
    },
  );
  return Effect.gen(function* () {
    const lane = yield* PrLane;
    for (const number of upTo(20))
      yield* lane.hold(ref(number, bb), number === 5 ? "watch" : "kept");
    for (let tick = 0; tick < 25; tick += 1) yield* minutes(1);
    ended = true;
    for (let tick = 0; tick < 20; tick += 1) yield* minutes(1);
    assert.strictEqual((at[1] ?? 0) - (at[0] ?? 0), 60_000);
  }).pipe(Effect.scoped, Effect.provide(host.layer));
});
