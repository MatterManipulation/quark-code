// An agent's write the host refused for its limits waits by itself, within
// its call's budget, and runs once more; a window's fails as it did.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { HostRefused, RateLimited } from "../../src/domain/hosts/failures.ts";
import { limitWaits } from "../../src/git/limits.ts";
import { prService } from "../../src/prs/service.ts";
import { prToolsService } from "../../src/prs/tools-service.ts";
import type { Recorded } from "../domain/testing.ts";
import { eventually, readUntil, withPr } from "../prs/prs-testing.ts";
import { API, prAnswers } from "./git-testing.ts";

const limited = (retryAt: number, maybeDone?: true) =>
  new RateLimited({
    host: "github.com",
    retryAt,
    ...(maybeDone === undefined ? {} : { maybeDone }),
  });

/** An act answering `answers` in turn, and how often it ran. */
const acting = (...answers: readonly (RateLimited | HostRefused | "done")[]) => {
  const runs = { count: 0 };
  const act = Effect.suspend(() => {
    const answer = answers[runs.count] ?? "done";
    runs.count += 1;
    return answer === "done" ? Effect.succeed(answer) : Effect.fail(answer);
  });
  return { act, runs };
};

describe("An act's wait for its host's limit", () => {
  it.effect("ends at the host's time, and it runs once more", () =>
    Effect.gen(function* () {
      const { act, runs } = acting(limited(240_000));
      const waits = yield* limitWaits;
      const call = yield* Effect.forkChild(waits(act));
      yield* TestClock.adjust("239 seconds");
      assert.strictEqual(runs.count, 1);
      yield* TestClock.adjust("1 second");
      assert.strictEqual(yield* Fiber.join(call), "done");
      assert.strictEqual(runs.count, 2);
    }),
  );

  it.effect("isn't begun past the call's budget, nor for what may be done", () =>
    Effect.gen(function* () {
      const waits = yield* limitWaits;
      const far = acting(limited(300_001));
      assert.deepInclude(yield* Effect.flip(waits(far.act)), { retryAt: 300_001 });
      const unsure = acting(limited(5_000, true));
      assert.deepInclude(yield* Effect.flip(waits(unsure.act)), { retryAt: 5_000 });
      const no = acting(new HostRefused({ host: "github.com", status: 422, said: "No" }));
      assert.strictEqual((yield* Effect.flip(waits(no.act)))._tag, "HOST_REFUSED");
      assert.deepStrictEqual(
        [far, unsure, no].map(({ runs }) => runs.count),
        [1, 1, 1],
      );
      // All its waits together: what is left of it is less later.
      yield* TestClock.adjust("200 seconds");
      const later = acting(limited(310_000));
      yield* Effect.flip(waits(later.act));
      assert.strictEqual(later.runs.count, 1);
    }),
  );

  it.effect("is one: refused again, it fails", () =>
    Effect.gen(function* () {
      const { act, runs } = acting(limited(5_000), limited(10_000));
      const waits = yield* limitWaits;
      const call = yield* Effect.forkChild(Effect.flip(waits(act)));
      yield* TestClock.adjust("5 seconds");
      assert.deepInclude(yield* Fiber.join(call), { retryAt: 10_000 });
      assert.strictEqual(runs.count, 2);
    }),
  );
});

describe("A comment refused for GitHub's limits", () => {
  const COMMENTS = `${API}/issues/15001/comments`;
  const commenting = Effect.gen(function* () {
    const held: Recorded = {
      status: 429,
      headers: { "retry-after": "50" },
      body: "{}",
      after: { body: JSON.stringify({ node_id: "IC_new" }) },
    };
    const code = yield* withPr({ ...prAnswers(), [`POST ${COMMENTS}`]: held });
    yield* readUntil(code.quark, (state) => state === "open");
    yield* code.quark.permit("pull-requests", true);
    const posted = () =>
      code.sent.filter((each) => each.method === "POST" && each.url === COMMENTS).length;
    const comment = code.quark.agent.call(prToolsService.commentOnPullRequest, {
      act: "comment",
      ...code.at,
      body: "Hi",
    });
    return { ...code, posted, comment };
  });

  it.effect("waits where an agent asked, and is sent once", () =>
    Effect.gen(function* () {
      const { posted, comment } = yield* commenting;
      const call = yield* Effect.forkChild(comment);
      yield* eventually(() => posted() === 1, "It was never sent");
      yield* Effect.promise(() => new Promise((done) => setTimeout(done, 100)));
      yield* TestClock.adjust("50 seconds");
      assert.strictEqual((yield* Fiber.join(call)).id, "IC_new");
      assert.strictEqual(posted(), 2);
    }),
  );

  it.effect("isn't sent once the person turned its action off while it waited", () =>
    Effect.gen(function* () {
      const { quark, posted, comment } = yield* commenting;
      const call = yield* Effect.forkChild(Effect.flip(comment));
      yield* eventually(() => posted() === 1, "It was never sent");
      yield* Effect.promise(() => new Promise((done) => setTimeout(done, 100)));
      yield* quark.permit("pull-requests", false);
      yield* TestClock.adjust("50 seconds");
      assert.strictEqual((yield* Fiber.join(call))._tag, "PERMISSION_OFF");
      assert.strictEqual(posted(), 1);
    }),
  );

  it.effect("fails at once where a window asked", () =>
    Effect.gen(function* () {
      const { quark, at, posted } = yield* commenting;
      const failed = yield* Effect.flip(quark.call(prService.comment, { ...at, body: "Hi" }));
      assert.strictEqual(failed._tag, "RATE_LIMITED");
      assert.strictEqual(posted(), 1);
    }),
  );
});
