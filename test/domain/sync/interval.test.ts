import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { TestClock } from "effect/testing";
import {
  afterBackground,
  intervalOf,
  MAX_SYNC_MS,
  SYNC_MS,
  SYNC_TICK_MS,
  spacingFor,
} from "../../../src/domain/sync/interval.ts";
import type { SyncRecord } from "../../../src/domain/sync/records.ts";
import { dueRepo, type Synced } from "../../../src/domain/sync/sync.ts";

const repository = (id: string): Synced => ({
  id,
  name: id,
  source: "local source",
  clone: "local clone",
  cloned: true,
});
const kept = (at: number, unchanged = 0): SyncRecord => ({
  fetchedAt: at,
  failure: null,
  unchanged,
});

it.effect("quiet intervals double from 30 minutes to four hours, and remain capped", () =>
  Effect.gen(function* () {
    let record = kept(yield* Clock.currentTimeMillis);
    const repo = repository("quiet");
    for (const expected of [SYNC_MS, 2 * SYNC_MS, 4 * SYNC_MS, MAX_SYNC_MS, MAX_SYNC_MS]) {
      assert.strictEqual(intervalOf(record), expected);
      yield* TestClock.adjust(expected - 1);
      assert.isTrue(
        Option.isNone(dueRepo([repo], { quiet: record }, null, yield* Clock.currentTimeMillis)),
      );
      yield* TestClock.adjust(1);
      assert.strictEqual(
        Option.getOrThrow(dueRepo([repo], { quiet: record }, null, yield* Clock.currentTimeMillis))
          .id,
        "quiet",
      );
      record = kept(yield* Clock.currentTimeMillis, afterBackground(record, false));
    }
  }),
);

it("changed refs reset to 30 minutes; unchanged ones stay at the four-hour cap", () => {
  assert.strictEqual(intervalOf(undefined), SYNC_MS);
  assert.strictEqual(afterBackground(kept(0, 3), true), 0);
  assert.strictEqual(afterBackground(undefined, true), 0);
  assert.strictEqual(afterBackground(kept(0, 3), false), 3);
});

it.effect("mixed intervals skip older repositories not due yet, then take the stalest due", () =>
  Effect.gen(function* () {
    yield* TestClock.adjust(3 * 60 * 60_000);
    const now = yield* Clock.currentTimeMillis;
    const quiet = repository("quiet");
    const active = repository("active");
    const oldestDue = repository("oldest-due");
    const records = {
      quiet: kept(0, 3),
      active: kept(now - SYNC_MS),
      "oldest-due": kept(now - 2 * SYNC_MS),
    };
    assert.strictEqual(
      Option.getOrThrow(dueRepo([quiet, active], records, null, now)).id,
      "active",
    );
    assert.strictEqual(
      Option.getOrThrow(dueRepo([quiet, active, oldestDue], records, null, now)).id,
      "oldest-due",
    );
  }),
);

// Its record's write can fail after the clone.
it("a cloned repository with no record is due", () => {
  assert.isTrue(Option.isSome(dueRepo([repository("lost")], {}, null, SYNC_MS)));
});

it("253 quiet repositories share about one fetch a minute, with the original minimum gap", () => {
  const repos = Array.from({ length: 253 }, (_, at) => repository(String(at)));
  assert.strictEqual(spacingFor(repos, {}), SYNC_TICK_MS);
  const records = Object.fromEntries(repos.map((repo) => [repo.id, kept(0, 3)]));
  assert.approximately(spacingFor(repos, records), MAX_SYNC_MS / 253, 1);
  assert.isTrue(Option.isNone(dueRepo(repos, records, MAX_SYNC_MS - SYNC_TICK_MS, MAX_SYNC_MS)));
  assert.isTrue(
    Option.isSome(dueRepo(repos, records, MAX_SYNC_MS - spacingFor(repos, records), MAX_SYNC_MS)),
  );
});

it("a quiet repository's failure retains the original eligibility and retry backoff", () => {
  const failed: SyncRecord = {
    ...kept(0, 3),
    failure: {
      code: "GIT_NETWORK",
      output: "failed",
      at: 0,
      attempts: 1,
      retryAt: SYNC_MS + 10_000,
    },
  };
  const repo = repository("failed");
  assert.strictEqual(intervalOf(failed), SYNC_MS);
  assert.isTrue(Option.isNone(dueRepo([repo], { failed }, null, SYNC_MS)));
  assert.strictEqual(
    Option.getOrThrow(dueRepo([repo], { failed }, null, SYNC_MS + 10_000)).id,
    "failed",
  );
});
