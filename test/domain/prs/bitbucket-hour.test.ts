// What a Bitbucket pull request left open costs of the 1,000 requests an hour
// Bitbucket allows, and how soon each kind of change is still seen.
import { assert, describe, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { Hosts } from "../../../src/domain/hosts/hosts.ts";
import { PrLane } from "../../../src/domain/prs/lane.ts";
import { prKey } from "../../../src/domain/prs/model.ts";
import { bitbucket, pr, type World } from "./bitbucket-world.ts";

const one = pr(1);
/** The pull request as its window has it: its live status and its detail. */
const seen = Effect.gen(function* () {
  const lane = yield* PrLane;
  const status = Option.getOrThrow(yield* Stream.runHead(lane.reads)).get(prKey(one))?.status;
  const whole = Option.getOrThrow(yield* Stream.runHead(lane.details)).get(prKey(one));
  return {
    status: status === undefined ? undefined : Option.getOrUndefined(status),
    detail: whole?.detail.held?.value,
    said: whole?.activity.held?.value.comments.map((each) => each.body) ?? [],
    commits: whole?.activity.held?.value.commits.map((each) => each.oid) ?? [],
  };
});
type Seen = Effect.Success<typeof seen>;

const seconds = (n: number) =>
  Effect.gen(function* () {
    for (let tick = 0; tick < n; tick += 1) yield* TestClock.adjust("1 second");
  });
/** Open in a window since ten minutes, a request taking 300 ms. */
const opened = (watch = false) =>
  Effect.gen(function* () {
    const lane = yield* PrLane;
    if (watch) yield* lane.hold(one, "watch");
    yield* lane.show(one);
    yield* lane.showDetail(one);
    yield* seconds(600);
  });
/** The longest `change` took to be seen, in seconds, made at several moments of a turn. */
const slowest = (
  change: (world: World, round: number) => Effect.Effect<void>,
  is: (now: Seen, round: number) => boolean,
  watch = false,
) => {
  const { world, layer } = bitbucket({ delay: "300 millis" });
  return Effect.gen(function* () {
    yield* opened(watch);
    let most = 0;
    for (let round = 1; round <= 12; round += 1) {
      yield* seconds(400 + round * 29);
      yield* change(world, round);
      let took = 0;
      while (!is(yield* seen, round) && took < 900) {
        yield* seconds(1);
        took += 1;
      }
      most = Math.max(most, took);
    }
    return most;
  }).pipe(Effect.scoped, Effect.provide(layer));
};
const saying = (world: World, round: number) => [...world.pull(1).comments, `say ${round}`];

describe("A Bitbucket pull request left open", () => {
  it.effect("takes less than a third of the hour's requests while nothing changes", () => {
    const { world, layer } = bitbucket({ delay: "300 millis" });
    return Effect.gen(function* () {
      yield* opened();
      const from = yield* Clock.currentTimeMillis;
      yield* seconds(3_600);
      assert.isAtMost(world.count(from), 300);
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

  it.effect("shows someone's comment in its conversation within two minutes", () =>
    Effect.map(
      slowest(
        (world, round) => world.change(1, { comments: saying(world, round) }),
        ({ said }, round) => said.includes(`say ${round}`),
      ),
      (most) => {
        assert.isAtMost(most, 110);
      },
    ),
  );

  it.effect("tells Watch a comment, and one Bitbucket's time of change leaves out, in a turn", () =>
    Effect.gen(function* () {
      for (const moved of [true, false]) {
        const most = yield* slowest(
          (world, round) => world.change(1, { comments: saying(world, round) }, moved),
          ({ status }, round) => status?.comments.some((c) => c.body === `say ${round}`) === true,
          true,
        );
        assert.isAtMost(most, 80);
      }
    }),
  );

  it.effect("shows a comment edited, which moves no time, within minutes", () =>
    Effect.map(
      slowest(
        (world, round) => world.change(1, { comments: [`edited ${round}`] }, false),
        ({ said }, round) => said.includes(`edited ${round}`),
      ),
      (most) => {
        assert.isAtMost(most, 7 * 60);
      },
    ),
  );

  it.effect("sees a check start within two turns, and end within seconds", () =>
    Effect.gen(function* () {
      const starts = yield* slowest(
        (world, round) =>
          world
            .change(1, { checks: { build: "SUCCESSFUL" } }, false)
            .pipe(
              Effect.andThen(seconds(100 + round * 11)),
              Effect.andThen(
                world.change(1, { checks: { [`run ${round}`]: "INPROGRESS" } }, false),
              ),
            ),
        ({ status }, round) => status?.checks[0]?.name === `run ${round}`,
      );
      // Pending, so its checks are read every 15 s.
      const ends = yield* slowest(
        (world, round) =>
          world
            .change(1, { checks: { build: "INPROGRESS" } }, false)
            .pipe(
              Effect.andThen(seconds(90)),
              Effect.andThen(
                world.change(1, { checks: { build: round % 2 ? "FAILED" : "SUCCESSFUL" } }, false),
              ),
            ),
        ({ status }, round) => status?.checks[0]?.state === (round % 2 ? "failed" : "passed"),
      );
      assert.isAtMost(starts, 80);
      assert.isAtMost(ends, 35);
    }),
  );

  it.effect("sees a push within a turn, and its first check seconds after it starts", () =>
    Effect.gen(function* () {
      const head = (round: number) => `${round}`.padEnd(12, "c");
      const shown = yield* slowest(
        (world, round) => world.change(1, { head: head(round), checks: {} }),
        ({ status, detail, commits }, round) =>
          status?.head === head(round) &&
          detail?.head === head(round) &&
          commits.includes(head(round)),
      );
      const starts = yield* slowest(
        (world, round) =>
          world
            .change(1, { head: head(round), checks: {} })
            .pipe(
              Effect.andThen(seconds(120)),
              Effect.andThen(world.change(1, { checks: { build: "INPROGRESS" } }, false)),
            ),
        ({ status }, round) => status?.head === head(round) && status.checks.length === 1,
      );
      assert.isAtMost(shown, 110);
      assert.isAtMost(starts, 20);
    }),
  );

  it.effect("sees a conflict, and a merge by someone else, within a turn", () =>
    Effect.gen(function* () {
      const conflict = yield* slowest(
        (world, round) => world.change(1, { git: round % 2 ? "conflicts" : "clean" }, false),
        ({ status }, round) => (status?.conflicting === true) === (round % 2 === 1),
      );
      const { world, layer } = bitbucket({ delay: "300 millis" });
      const merged = yield* Effect.gen(function* () {
        yield* opened();
        yield* world.change(1, { state: "MERGED" });
        let took = 0;
        for (
          let now = yield* seen;
          now.status?.state !== "merged" || now.detail?.state !== "merged";
          now = yield* seen
        ) {
          yield* seconds(1);
          took += 1;
          if (took > 900) break;
        }
        return took;
      }).pipe(Effect.scoped, Effect.provide(layer));
      assert.isAtMost(conflict, 80);
      assert.isAtMost(merged, 110);
    }),
  );

  it.effect("reads all of it again on Refresh, and what one's own act changed", () => {
    const { world, layer } = bitbucket({ delay: "300 millis" });
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      const hosts = yield* Hosts;
      yield* opened();
      yield* world.change(1, { comments: ["Edited"] }, false);
      world.canWrite = false;
      yield* Effect.forkScoped(lane.refreshDetail(one));
      yield* seconds(2);
      const refreshed = yield* seen;
      assert.deepStrictEqual(refreshed.said, ["Edited"]);
      assert.isFalse(refreshed.detail?.viewer.permissions.actions.includes("merge"));
      // One's own comment, sent as the act sends it, then read by the lane's turn.
      yield* Effect.forkScoped(
        hosts
          .comment(one, "Mine")
          .pipe(
            Effect.andThen(lane.written(one, ["activity"])),
            Effect.andThen(lane.refreshDetail(one, ["activity"])),
          ),
      );
      yield* seconds(2);
      assert.deepStrictEqual((yield* seen).said, ["Edited", "Mine"]);
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

  it.effect("sees one's own act in the next turn, even where nothing read after it", () => {
    const { layer } = bitbucket({ delay: "300 millis" });
    return Effect.gen(function* () {
      const hosts = yield* Hosts;
      yield* opened();
      // Its comments were shared a minute ago or two, for three more.
      yield* seconds(100);
      yield* Effect.forkScoped(hosts.editComment(one, { id: "1", kind: "issue-comment" }, "Mine"));
      yield* seconds(100);
      assert.deepStrictEqual((yield* seen).said, ["Mine"]);
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

  it.effect(
    "reads what an agent asks for from Bitbucket, not what the window's reads share",
    () => {
      const { world, layer } = bitbucket();
      return Effect.gen(function* () {
        const lane = yield* PrLane;
        const hosts = yield* Hosts;
        yield* opened();
        world.canWrite = false;
        yield* world.change(1, { comments: ["Edited"] }, false);
        yield* seconds(1);
        const from = yield* Clock.currentTimeMillis;
        const asked = yield* lane.kept(
          "agent",
          "1",
          "bitbucket.org",
          Effect.all([hosts.detail(one), hosts.activity(one)]),
          "paced",
          () => Duration.minutes(1),
        );
        const [detail, activity] = asked.value;
        assert.isFalse(detail.viewer.permissions.actions.includes("merge"));
        assert.deepStrictEqual(
          activity.comments.map((each) => each.body),
          ["Edited"],
        );
        assert.isAtLeast(world.count(from), 7);
      }).pipe(Effect.scoped, Effect.provide(layer));
    },
  );

  it.effect("shows a right taken away once access changes, though the token is the same", () =>
    Effect.gen(function* () {
      for (const host of ["bitbucket.org", undefined] as const) {
        const { world, layer } = bitbucket({ delay: "300 millis" });
        yield* Effect.gen(function* () {
          const lane = yield* PrLane;
          // Two minutes, well within the ten the right is kept.
          yield* lane.show(one);
          yield* lane.showDetail(one);
          yield* seconds(120);
          assert.isTrue((yield* seen).detail?.viewer.permissions.actions.includes("merge"));
          world.canWrite = false;
          yield* lane.accessChanged(host);
          yield* seconds(5);
          assert.isFalse((yield* seen).detail?.viewer.permissions.actions.includes("merge"));
        }).pipe(Effect.scoped, Effect.provide(layer));
      }
    }),
  );

  it.effect("shows a right taken away on Bitbucket within about ten minutes", () => {
    const { world, layer } = bitbucket({ delay: "300 millis" });
    return Effect.gen(function* () {
      yield* opened();
      const from = yield* Clock.currentTimeMillis;
      yield* seconds(3_600);
      assert.isAtMost(world.count(from, undefined, /permissions/), 6);
      world.canWrite = false;
      yield* seconds(12 * 60);
      assert.isFalse((yield* seen).detail?.viewer.permissions.actions.includes("merge"));
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

  it.effect("gives an agent the detail, activity and status no older than their pace", () => {
    const { world, layer } = bitbucket({ delay: "300 millis" });
    return Effect.gen(function* () {
      const lane = yield* PrLane;
      const hosts = yield* Hosts;
      /** As an agent's tools ask: from what the open window's reads keep. */
      const asked = Effect.gen(function* () {
        const reading = yield* Effect.forkScoped(
          Effect.all(
            [
              lane.detail(one, "paced"),
              lane.kept("activity", prKey(one), "bitbucket.org", hosts.activity(one), "paced", () =>
                Duration.minutes(1),
              ),
              lane.refresh(one, "paced"),
            ],
            { concurrency: 3 },
          ),
        );
        yield* seconds(3);
        const [detail, activity, status] = yield* Fiber.join(reading);
        return {
          mayMerge: detail.value.viewer.permissions.actions.includes("merge"),
          said: activity.value.comments.map((each) => each.body),
          heard: status.comments.map((each) => each.body),
        };
      });
      yield* opened();
      for (let round = 1; round <= 8; round += 1) {
        const text = `Edited ${round}`;
        world.canWrite = round % 2 === 0;
        yield* world.change(1, { comments: [text] }, false);
        // Longer than a window's read is kept, at another moment of its turn each time.
        yield* seconds(76 + round * 7);
        assert.deepStrictEqual(yield* asked, {
          mayMerge: world.canWrite,
          said: [text],
          heard: [text],
        });
        // Asked again within the minute, it is answered from that read.
        const from = yield* Clock.currentTimeMillis;
        yield* asked;
        assert.isAtMost(world.count(from), 12);
      }
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

  it.effect("asks Bitbucket before an act whether the person may, whatever was read before", () => {
    const { world, layer } = bitbucket();
    return Effect.gen(function* () {
      const hosts = yield* Hosts;
      yield* opened();
      world.canWrite = false;
      const { standing } = yield* hosts.standing(one);
      assert.isFalse(standing.permissions.actions.includes("merge"));
    }).pipe(Effect.scoped, Effect.provide(layer));
  });
});
