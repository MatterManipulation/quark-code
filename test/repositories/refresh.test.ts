import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";
import { repositoriesService } from "../../src/repositories/service.ts";
import { cloned, commit, originRepo, withRepository } from "../threads-testing.ts";

it.effect(
  "Refresh asks nothing with all actions off, queues beside the window's Fetch, and advances the clone",
  () =>
    Effect.gen(function* () {
      const release = yield* Deferred.make<void>();
      const begun = yield* Deferred.make<void>();
      let held = false;
      let entered = 0;
      const { quark, repository, origin } = yield* withRepository(
        {},
        {
          permissions: {
            repositories: false,
            "start-threads": false,
            "message-threads": false,
          },
          answer: () => "cancelled",
        },
        {
          gitWaits: (args) =>
            args[0] === "fetch" && held
              ? Effect.andThen(
                  Effect.sync(() => {
                    entered++;
                  }),
                  Effect.andThen(Deferred.succeed(begun, undefined), Deferred.await(release)),
                )
              : undefined,
        },
      );
      const second = yield* cloned(quark, yield* originRepo());
      yield* commit(origin, { "README.md": "new remote files\n" });
      held = true;
      yield* TestClock.adjust(Duration.minutes(1));
      assert.deepStrictEqual(
        yield* quark.agent.call(repositoriesService.refresh, { id: repository.id }),
        { _tag: "queued" },
      );
      yield* quark.call(repositoriesService.retry, { id: second.id });
      yield* quark.until(
        repositoriesService.progress,
        (rows) => rows.length === 2 && rows[0]?.stage._tag !== "waiting",
      );
      yield* Deferred.await(begun);
      assert.strictEqual(entered, 1);
      assert.lengthOf(quark.asked, 0);
      yield* Deferred.succeed(release, undefined);
      yield* quark.until(repositoriesService.progress, (rows) => rows.length === 0);
      assert.strictEqual(entered, 2);
      const clone = join(quark.dataDir, "c", repository.id);
      assert.strictEqual(readFileSync(join(clone, "README.md"), "utf8"), "new remote files\n");
      const read = (yield* quark.agent.call(
        repositoriesService.listRepositories,
        {},
      )).repositories.find((row) => row.id === repository.id);
      assert.deepStrictEqual(read?.files, { _tag: "current" });
      assert.isNotNull(read?.fetchedAt);
    }),
);

it.effect(
  "an agent's Refresh under a minute after a fetch or a failed one fetches nothing; the person's Fetch does",
  () =>
    Effect.gen(function* () {
      let fetches = 0;
      const { quark, repository, origin } = yield* withRepository(
        {},
        {},
        {
          gitWaits: (args) =>
            args[0] === "fetch"
              ? Effect.sync(() => {
                  fetches++;
                })
              : undefined,
        },
      );
      const record = Effect.map(
        quark.read(repositoriesService.syncRecords),
        (records) => records[repository.id],
      );
      const fetchedAt = (yield* record)?.fetchedAt ?? null;
      assert.isNotNull(fetchedAt);
      const refresh = quark.agent.call(repositoriesService.refresh, { id: repository.id });
      assert.deepStrictEqual(yield* refresh, { _tag: "recent", at: fetchedAt ?? 0 });
      yield* TestClock.adjust(Duration.seconds(59));
      assert.deepStrictEqual(yield* refresh, { _tag: "recent", at: fetchedAt ?? 0 });
      assert.strictEqual(fetches, 0);
      // The person's Fetch is theirs: it fetches whenever asked, here into a failure.
      yield* Effect.promise(() => rm(origin, { recursive: true, force: true }));
      yield* quark.call(repositoriesService.retry, { id: repository.id });
      yield* quark.until(
        repositoriesService.syncRecords,
        (all) => all[repository.id]?.failure != null,
      );
      assert.strictEqual(fetches, 1);
      const failedAt = (yield* record)?.failure?.at ?? 0;
      yield* TestClock.adjust(Duration.seconds(30));
      assert.deepStrictEqual(yield* refresh, { _tag: "recent", at: failedAt });
      assert.strictEqual(fetches, 1);
      yield* TestClock.adjust(Duration.seconds(30));
      assert.deepStrictEqual(yield* refresh, { _tag: "queued" });
      yield* quark.until(
        repositoriesService.syncRecords,
        (all) => (all[repository.id]?.failure?.at ?? failedAt) > failedAt,
      );
      assert.strictEqual(fetches, 2);
    }),
);
