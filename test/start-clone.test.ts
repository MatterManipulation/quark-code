// A first message sent from the box while its repository is still cloning:
// it waits for the clone and then starts its thread; a clone that fails
// refuses it with Git's words, and a clone the person cancels refuses it too,
// leaving nothing of the clone behind. Refused, the words stay in the box.
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { repositoriesService } from "../src/repositories/service.ts";
import type { RepositoryId } from "../src/stored/ids.ts";
import { threadsService } from "../src/threads/service.ts";
import { type Code, originRepo, startedIn, withCode } from "./threads-testing.ts";

/** Code with every clone held until `go` is done. */
const holdingClones = Effect.gen(function* () {
  const go = yield* Deferred.make<void>();
  const reached = yield* Deferred.make<void>();
  const code = yield* withCode(
    {},
    {
      gitWaits: (args) =>
        args[0] === "clone"
          ? Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(go))
          : undefined,
    },
  );
  return { ...code, go, reached };
});

/** A send from the box to `repositoryId`, as the start page makes one. */
const sent = (quark: Code, repositoryId: RepositoryId) =>
  quark.call(threadsService.begin, {
    repositoryId,
    message: { id: "box-1", text: "Fix the login" },
    targets: [{ engine: "claude" }],
  });

/** Waits until a send waits on `repositoryId`'s clone, failing at once if
 * the send ended without waiting. */
const waiting = <A, E>(quark: Code, repositoryId: RepositoryId, sending: Fiber.Fiber<A, E>) =>
  Effect.raceFirst(
    quark.until(threadsService.waitingForClone, (all) => (all[repositoryId] ?? 0) > 0),
    Effect.flatMap(Fiber.await(sending), (ended) =>
      Effect.die(new Error(`The send ended without waiting: ${String(ended)}`)),
    ),
  );

describe("A first message sent while its repository clones", () => {
  it.effect("waits for the clone, then starts its thread there", () =>
    Effect.gen(function* () {
      const { quark, go, reached } = yield* holdingClones;
      const origin = yield* originRepo();
      const repository = yield* quark.call(repositoriesService.clone, { source: origin });
      yield* Deferred.await(reached);
      const sending = yield* Effect.forkChild(sent(quark, repository.id));
      yield* waiting(quark, repository.id, sending);
      assert.deepStrictEqual(yield* quark.read(threadsService.threads), []);
      yield* Deferred.succeed(go, undefined);
      const [id] = startedIn(yield* Fiber.join(sending));
      const thread = (yield* quark.read(threadsService.threads)).find((each) => each.id === id);
      assert.strictEqual(thread?.repositories[0]?.repositoryId, repository.id);
      assert.deepStrictEqual(yield* quark.read(threadsService.waitingForClone), {});
    }),
  );

  it.effect("is refused with Git's words when the clone fails, and nothing starts", () =>
    Effect.gen(function* () {
      const { quark, go, reached } = yield* holdingClones;
      const origin = yield* originRepo();
      const repository = yield* quark.call(repositoriesService.clone, { source: origin });
      yield* Deferred.await(reached);
      // Gone between the add and the clone: the clone fails with Git's words.
      rmSync(origin, { recursive: true, force: true });
      const sending = yield* Effect.forkChild(Effect.flip(sent(quark, repository.id)));
      yield* waiting(quark, repository.id, sending);
      yield* Deferred.succeed(go, undefined);
      const refused = yield* Fiber.join(sending);
      assert.strictEqual(refused._tag, "CLONE_FAILED");
      assert.include(refused.message, repository.title);
      assert.deepStrictEqual(yield* quark.read(threadsService.threads), []);
    }),
  );

  it.effect("is refused when the person cancels the clone, which leaves nothing of itself", () =>
    Effect.gen(function* () {
      const { quark, reached } = yield* holdingClones;
      const origin = yield* originRepo();
      const repository = yield* quark.call(repositoriesService.clone, { source: origin });
      yield* Deferred.await(reached);
      const sending = yield* Effect.forkChild(Effect.flip(sent(quark, repository.id)));
      yield* waiting(quark, repository.id, sending);
      yield* quark.call(repositoriesService.cancelClone, { id: repository.id });
      const refused = yield* Fiber.join(sending);
      assert.strictEqual(refused._tag, "CLONE_CANCELLED");
      assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), []);
      assert.isUndefined((yield* quark.read(repositoriesService.syncRecords))[repository.id]);
      const clones = join(quark.dataDir, "c");
      assert.deepStrictEqual(existsSync(clones) ? readdirSync(clones) : [], []);
      assert.deepStrictEqual(yield* quark.read(threadsService.threads), []);
    }),
  );
});
