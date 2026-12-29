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
} from "../../../src/domain/hosts/failures.ts";
import { Hosts } from "../../../src/domain/hosts/hosts.ts";
import type { HostRepo } from "../../../src/domain/hosts/repo.ts";
import {
  capabilitiesOf,
  gitHubViewerPermissions,
  type PrDetail,
} from "../../../src/domain/prs/detail.ts";

import {
  afterBriefs,
  afterChecks,
  afterRead,
  backoff,
  CHECKS_GAP,
  nextRead,
  PrLane,
  type PrRead,
} from "../../../src/domain/prs/lane.ts";
import {
  type Check,
  type PrBrief,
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

const briefOf = (state: PrState = "open", head = "abc1234"): PrBrief => ({
  title: "",
  state,
  head: ReadHead.make(head),
  base: "main",
  checks: "passing",
  verdict: null,
  canMerge: true,
});

/** The acts on a pull request's words and people, which no lane test makes. */
const noActs = {
  breakdown: () => Effect.die("unused"),
  edit: () => Effect.die("unused"),
  comment: () => Effect.die("unused"),
  editComment: () => Effect.die("unused"),
  react: () => Effect.die("unused"),
  resolve: () => Effect.die("unused"),
  lacking: Stream.empty,
  reviewerCandidates: () => Effect.die("unused"),
  requestReviewers: () => Effect.die("unused"),
  members: () => Effect.die("unused"),
  labelCandidates: () => Effect.die("unused"),
  setLabels: () => Effect.die("unused"),
  searchPrs: () => Effect.die("unused"),
  listRepoPrs: () => Effect.die("unused"),
  prStats: () => Effect.die("unused"),
  prBriefs: (): ReturnType<typeof Hosts.Service.prBriefs> =>
    Effect.fail(new HostRefused({ host: "github.com", status: 502, said: "" })),
  diff: () => Effect.die("unused"),
  diffFile: () => Effect.die("unused"),
  fileText: () => Effect.die("unused"),
  filesViewed: () => Effect.die("unused"),
  setFilesViewed: () => Effect.die("unused"),
  submitReview: () => Effect.die("unused"),
  reviewComments: () => Effect.die("unused"),
  replyToThread: () => Effect.die("unused"),
  threadComments: () => Effect.die("unused"),
  mentions: () => Effect.die("unused"),
  references: () => Effect.die("unused"),
} as const;

const hostsOf = (
  answer: (pr: PrRef) => Effect.Effect<PrStatus, HostFailure>,
  tell: (read: PrRead) => Effect.Effect<void> = () => Effect.void,
  checks: (pr: PrRef, head: string) => Effect.Effect<readonly Check[], HostFailure> = () =>
    Effect.succeed([]),
  others?: Partial<typeof Hosts.Service>,
) => {
  const asked: string[] = [];
  const checked: string[] = [];
  const host = Layer.succeed(Hosts, {
    ...noActs,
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
    checkReports: () => Effect.die("unused"),
    detail: () => Effect.die("unused"),
    activity: () => Effect.die("unused"),
    standing: () => Effect.die("unused"),
    pendingRuns: () => Effect.die("unused"),
    approveWorkflows: () => Effect.die("unused"),
    viewer: () => Effect.die("unused"),
    identify: () => Effect.die("unused"),
    account: () => Effect.die("unused"),
    create: () => Effect.die("unused"),
    findOpen: () => Effect.die("unused"),
    act: () => Effect.die("unused"),
    revert: () => Effect.die("unused"),
    merge: () => Effect.die("unused"),
    ...others,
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

  it.effect("reuses a recent unheld refresh without publishing it as held", () => {
    const host = hostsOf((pr) => Effect.succeed(statusOf(pr)));
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      yield* lane.refresh(ref(9), "paced");
      yield* lane.refresh(ref(9), "paced");
      assert.strictEqual(host.asked.length, 1);
      assert.strictEqual(Option.getOrThrow(yield* Stream.runHead(lane.reads)).size, 0);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });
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

  it.effect("asks of every held pull request at once, and reads whole only Watch's", () => {
    const together: number[][] = [];
    const told: number[] = [];
    const host = hostsOf(
      (pr) => Effect.succeed(statusOf(pr)),
      (read) => Effect.sync(() => told.push(read.ref.number)),
      undefined,
      {
        prBriefs: (refs) => {
          together.push(refs.map((each) => each.number));
          return Effect.succeed(refs.map(() => briefOf()));
        },
      },
    );
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      const kept = Array.from({ length: 49 }, (_, at) => at + 2);
      for (const number of kept) yield* lane.hold(ref(number), "kept");
      yield* lane.hold(ref(1), "watch");
      yield* lane.hold(ref(60, bb), "kept");
      for (let tick = 0; tick < 4; tick += 1) yield* minutes(1);
      const reads = Option.getOrThrow(yield* Stream.runHead(lane.reads));
      for (const number of kept)
        assert.strictEqual(reads.get(prKey(ref(number)))?.brief?.state, "open", `#${number}`);
      // One request a minute for the rest, and the watched one read every minute.
      assert.isAtMost(together.length, 5);
      assert.deepStrictEqual(together.at(-1), kept);
      const whole = host.asked.filter((key) => key.startsWith("github.com/"));
      assert.deepStrictEqual(new Set(whole), new Set([prKey(ref(1))]));
      assert.isAtLeast(whole.length, 4);
      // Bitbucket keeps its own turn, a whole read a minute.
      assert.isAtLeast(host.asked.length - whole.length, 4);
      // Watch hears whole reads alone.
      assert.notInclude(told, 2);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect("reads one whole that the request got no answer for, which says why", () => {
    const together: number[][] = [];
    const host = hostsOf(
      () => Effect.fail(new NotOnHost({ host: "github.com" })),
      undefined,
      undefined,
      {
        prBriefs: (refs) => {
          together.push(refs.map((each) => each.number));
          return Effect.succeed(refs.map((each) => (each.number === 7 ? undefined : briefOf())));
        },
      },
    );
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      for (const number of [6, 7, 8]) yield* lane.hold(ref(number), "kept");
      for (let tick = 0; tick < 2; tick += 1) yield* minutes(1);
      const reads = Option.getOrThrow(yield* Stream.runHead(lane.reads));
      const gone = reads.get(prKey(ref(7)));
      assert.strictEqual(Option.getOrThrow(gone?.failure ?? Option.none())._tag, "NOT_ON_HOST");
      assert.strictEqual(reads.get(prKey(ref(8)))?.brief?.state, "open");
      assert.deepStrictEqual(together.at(-1), [6, 8]);
      assert.deepStrictEqual(new Set(host.asked), new Set([prKey(ref(7))]));
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

  it.effect(
    "goes on by whole reads for one only REST answers for, asking no light read again",
    () => {
      const together: number[][] = [];
      const host = hostsOf((pr) => Effect.succeed(statusOf(pr)), undefined, undefined, {
        prBriefs: (refs) => {
          together.push(refs.map((each) => each.number));
          return Effect.succeed(refs.map(() => undefined));
        },
      });
      return Effect.gen(function* () {
        const lane = yield* PrLane;
        yield* lane.hold(ref(7), "kept");
        yield* lane.hold(ref(8), "kept");
        for (let tick = 0; tick < 8; tick += 1) yield* minutes(1);
        assert.lengthOf(together.flat(), 2);
        for (const number of [7, 8])
          assert.isAtLeast(host.asked.filter((key) => key === prKey(ref(number))).length, 3);
      }).pipe(Effect.scoped, Effect.provide(host.layer));
    },
  );

  it.effect(
    "while the light request fails, reads Watch's every minute and the rest in turn",
    () => {
      const host = hostsOf((pr) => Effect.succeed(statusOf(pr)));
      return Effect.gen(function* () {
        const lane = yield* PrLane;
        for (let number = 2; number <= 20; number += 1) yield* lane.hold(ref(number), "kept");
        yield* lane.hold(ref(1), "watch");
        const before = host.asked.length;
        for (let tick = 0; tick < 6; tick += 1) yield* minutes(1);
        const asked = host.asked.slice(before);
        assert.isAtLeast(asked.filter((key) => key === prKey(ref(1))).length, 6);
        const rest = asked.filter((key) => key !== prKey(ref(1)));
        assert.isAtLeast(rest.length, 6);
        assert.strictEqual(new Set(rest).size, rest.length);
      }).pipe(Effect.scoped, Effect.provide(host.layer));
    },
  );

  it.effect("asks a host that just failed for no second summary in the same turn", () => {
    const host = hostsOf(() =>
      Effect.fail(new HostUnreachable({ host: "github.com", cause: "offline" })),
    );
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      yield* lane.hold(ref(1), "watch");
      yield* lane.hold(ref(2), "kept");
      for (let tick = 0; tick < 4; tick += 1) yield* minutes(1);
      // Each try once the wait is over is the watched one's alone.
      assert.deepStrictEqual(new Set(host.asked), new Set([prKey(ref(1))]));
      assert.isAtLeast(host.asked.length, 2);
    }).pipe(Effect.scoped, Effect.provide(host.layer));
  });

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
      const detail = (ref: PrRef): PrDetail => ({
        ...statusOf(ref),
        body: "",
        author: null,
        headBranch: "login",
        createdAt: at,
        updatedAt: at,
        mergedAt: null,
        closedAt: null,
        additions: 1,
        deletions: 0,
        changedFiles: 1,
        reviewers: [],
        labels: [],
        mergeability: "mergeable",
        behindBy: 0,
        autoMerge: { _tag: "off" },
        mergeQueue: false,
        fork: null,
        workflowApprovals: 0,
        capabilities: capabilitiesOf("github.com"),
        viewer: {
          permissions: gitHubViewerPermissions({
            canWrite: false,
            canTriage: false,
            canUpdate: false,
            didAuthor: false,
            autoMergeAllowed: false,
          }),
          mergeMethods: { merge: true, squash: true, rebase: true },
        },
        me: { id: "1", name: "octocat" },
      });
      const { layer } = hostsOf((pr) => Effect.succeed(statusOf(pr)), undefined, undefined, {
        detail: (pr) => Effect.succeed(detail(pr)),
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
    const hosts = Layer.succeed(Hosts, {
      ...noActs,
      read: () => Effect.die("unused"),
      checks: () => Effect.die("unused"),
      checkReports: () => Effect.die("unused"),
      detail: () => Effect.die("unused"),
      activity: () => Effect.die("unused"),
      standing: () => Effect.die("unused"),
      pendingRuns: () => Effect.die("unused"),
      approveWorkflows: () => Effect.die("unused"),
      viewer: () => Effect.die("unused"),
      identify: () => Effect.die("unused"),
      account: () => Effect.die("unused"),
      create: () => Effect.die("unused"),
      findOpen: () => Effect.die("unused"),
      act: () => Effect.die("unused"),
      revert: () => Effect.die("unused"),
      merge: () => Effect.die("unused"),
    });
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
    reads: new Map(
      prs.map((pr) => [
        prKey(pr),
        {
          ref: pr,
          status: Option.none(),
          readAt: null,
          failure: Option.none(),
          askedAt: null,
          failures: 0,
          retryAt: 0,
        },
      ]),
    ),
  });

  it("waits 30 s after a failure, doubling with each in a row up to 15 min", () => {
    assert.deepStrictEqual(
      [1, 2, 3].map((n) => backoff(n)),
      [30_000, 60_000, 120_000],
    );
    assert.strictEqual(backoff(20), 15 * 60_000);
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
      Option.map(nextRead(later, now + backoff(1)), (read) => read.ref.number),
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

it("rejects the superseded head after a push, but accepts another writer’s newer head", () => {
  const pr = ref(1);
  const key = prKey(pr);
  const state = {
    reads: new Map([
      [
        key,
        {
          ref: pr,
          status: Option.none<PrStatus>(),
          readAt: null,
          failure: Option.none<HostFailure>(),
          askedAt: 0,
          failures: 0,
          retryAt: 0,
          expectedHead: "pushed",
          supersededHead: "old",
        },
      ],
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

it("a light read never says what is older than a push, nor that a watched one ended", () => {
  const key = prKey(ref(1));
  const read: PrRead = {
    ref: ref(1),
    status: Option.none(),
    readAt: null,
    failure: Option.none(),
    askedAt: null,
    failures: 0,
    retryAt: 0,
    expectedHead: "pushed",
    supersededHead: "old",
  };
  const state = {
    reads: new Map([[key, read]]),
    holders: new Map([[key, 1]]),
    watches: 0,
    readers: 0,
    hosts: new Map(),
  };
  const said = (brief: PrBrief, now = state, asked = read) =>
    afterBriefs(now, [asked], [brief], 1).reads.get(key)?.brief;
  // Nor anything of REST, whose backoff goes on.
  const failure = new HostRefused({ host: "github.com", status: 502, said: "" });
  const hosts = new Map([["github.com" as const, { failures: 3, until: 0, failure }]]);
  assert.strictEqual(afterBriefs({ ...state, hosts }, [read], [briefOf()], 1).hosts, hosts);
  assert.isUndefined(said(briefOf("open", "old")));
  assert.strictEqual(said(briefOf("open", "pushed"))?.head, "pushed");
  assert.strictEqual(said(briefOf("merged", "pushed"))?.state, "merged");
  // Read again or pushed to while the request was out: its answer is older.
  assert.isUndefined(said(briefOf("open", "pushed"), state, { ...read }));
  // Watch ends on its own whole read, with the last news in it.
  const watched = { ...state, watched: new Map([[key, 1]]) };
  assert.isUndefined(said(briefOf("merged", "pushed"), watched));
  assert.strictEqual(said(briefOf("open", "pushed"), watched)?.state, "open");
});

it("does not let active Watches starve a newly kept pull request's first read", () => {
  const watchedRefs = [ref(1), ref(2), ref(3), ref(4)];
  const keptRef = ref(5);
  const reads = new Map<string, PrRead>();
  const holders = new Map<string, number>();
  const watched = new Map<string, number>();
  // Staggered Watch ages (170s..125s) exceeded fixed unasked priority under 4x linear scaling.
  watchedRefs.forEach((each, index) => {
    const key = prKey(each);
    const askedAt = 10_000 + index * 15_000;
    reads.set(key, {
      ref: each,
      status: Option.some(statusOf(each)),
      readAt: askedAt,
      failure: Option.none(),
      askedAt,
      heldAt: 0,
      failures: 0,
      retryAt: 0,
    });
    holders.set(key, 1);
    watched.set(key, 1);
  });
  const keptKey = prKey(keptRef);
  reads.set(keptKey, {
    ref: keptRef,
    status: Option.none(),
    readAt: null,
    failure: Option.none(),
    askedAt: null,
    heldAt: 100_000,
    failures: 0,
    retryAt: 0,
  });
  holders.set(keptKey, 1);
  const picked = nextRead(
    { reads, holders, watched, watches: 4, readers: 0, hosts: new Map() },
    180_000,
  );
  assert.strictEqual(Option.getOrThrow(picked).ref.number, 5);
});
