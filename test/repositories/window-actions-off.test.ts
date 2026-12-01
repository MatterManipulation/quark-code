import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { tokenKey } from "../../src/repositories/connections.ts";
import { connectionsService, repositoriesService } from "../../src/repositories/service.ts";
import { threadsService } from "../../src/threads/service.ts";
import { connected, startCode } from "../harness.ts";
import {
  cloned,
  git,
  holding,
  originRepo,
  setupEnded,
  start,
  withCode,
  withRepository,
} from "../threads-testing.ts";

const off = { permissions: { repositories: false } };

describe("The person's repository actions with the agents' action off", () => {
  it.effect("Create still makes the person's empty repository", () =>
    Effect.gen(function* () {
      const { quark } = yield* startCode({}, off);
      const made = yield* quark.call(repositoriesService.create, { title: "Window notes" });
      assert.strictEqual(
        git(join(quark.dataDir, "c", made.id), "symbolic-ref", "HEAD"),
        "refs/heads/main",
      );
      assert.lengthOf(yield* quark.read(repositoriesService.repositories), 1);
      assert.lengthOf(quark.asked, 0);
    }),
  );

  it.effect("Add sources still clones for the person while the Add tool is off", () =>
    Effect.gen(function* () {
      const { quark } = yield* startCode({}, off);
      const row = yield* cloned(quark, yield* originRepo());
      assert.isTrue(existsSync(join(quark.dataDir, "c", row.id, ".git")));
      assert.lengthOf(quark.asked, 0);
    }),
  );

  it.effect("Remove still shows the person's card and removes the reviewed clone", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        {},
        { ...off, answer: () => "confirmed" },
      );
      yield* quark.call(repositoriesService.remove, { id: repository.id });
      assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), []);
      assert.isFalse(existsSync(join(quark.dataDir, "c", repository.id)));
      assert.strictEqual(quark.asked[0]?.input.confirmLabel, "Remove");
    }),
  );

  it.effect("Clone again still replaces the person's unused clone without an agent card", () =>
    Effect.gen(function* () {
      const { outside, through } = holding("clone");
      const { quark, repository } = yield* withRepository({}, off, outside);
      const marker = join(quark.dataDir, "c", repository.id, ".git", "old-clone");
      writeFileSync(marker, "");
      yield* through(
        quark,
        repository.id,
        quark.call(repositoriesService.cloneAgain, { id: repository.id }),
      );
      assert.isFalse(existsSync(marker));
      assert.lengthOf(quark.asked, 0);
    }),
  );

  it.effect("Cancel still stops the person's first clone and drops its row", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const { quark } = yield* startCode(
        {
          gitWaits: (args) =>
            args[0] === "clone"
              ? Effect.andThen(Deferred.succeed(entered, undefined), Effect.never)
              : undefined,
        },
        off,
      );
      const row = yield* quark.call(repositoriesService.clone, { source: yield* originRepo() });
      yield* Deferred.await(entered);
      yield* quark.call(repositoriesService.cancelClone, { id: row.id });
      assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), []);
      assert.deepStrictEqual(yield* quark.read(repositoriesService.syncRecords), {});
      assert.lengthOf(quark.asked, 0);
    }),
  );

  it.effect("Add to a thread still makes its worktree with message-threads off", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode({
        permissions: { repositories: false, "message-threads": false },
      });
      const repository = yield* cloned(quark, yield* originRepo());
      const threadId = yield* start(quark, null);
      const membership = yield* quark.call(threadsService.addRepository, {
        threadId,
        repositoryId: repository.id,
      });
      assert.strictEqual(
        (yield* setupEnded(quark, threadId, membership.id)).worktree._tag,
        "present",
      );
      assert.lengthOf(quark.asked, 0);
    }),
  );

  for (const way of ["github-gh", "github-token", "bitbucket-token"] as const) {
    it.effect(`${way}: Connect, Check and Disconnect still work for the person`, () =>
      Effect.gen(function* () {
        const { quark, secret, sent } = yield* startCode(
          {
            gh: "made-up-cli-token",
            answers: {
              "https://api.github.com/user": "github/user-octocat.json",
              "https://api.bitbucket.org/2.0/user": {
                body: '{"uuid":"{test}","display_name":"Test"}',
              },
            },
          },
          {
            ...off,
            answer: (card) => ({
              decision: "confirmed",
              inputValue:
                card.input?.label === "Atlassian account email"
                  ? "test@example.invalid"
                  : "made-up-token",
            }),
          },
        );
        const { id } = connected(yield* quark.call(connectionsService.connect, { way }));
        yield* quark.until(connectionsService.connections, (all) =>
          all.some((row) => row.id === id && row.account._tag === "verified"),
        );
        yield* quark.until(connectionsService.checking, (all) => all.length === 0);
        const asked = quark.asked.length;
        yield* quark.call(connectionsService.checkAgain, { id });
        yield* quark.until(connectionsService.checking, (all) => all.length === 0);
        yield* quark.call(connectionsService.remove, { id });
        assert.deepStrictEqual(yield* quark.read(connectionsService.connections), []);
        assert.isTrue(Option.isNone(yield* secret(tokenKey(id))));
        assert.strictEqual(quark.asked.length, asked);
        assert.lengthOf(sent, 2);
      }),
    );
  }
});

it.live("Matter itself allows the window's Create and Remove with repositories off", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({
      folder: resolve(import.meta.dirname, "../.."),
      permissions: { repositories: false },
      answer: () => "confirmed",
    });
    const repository = yield* quark.call(repositoriesService.create, {
      title: "Person's repository",
    });
    assert.isTrue(existsSync(join(quark.dataDir, "c", repository.id, ".git")));
    yield* quark.call(repositoriesService.remove, { id: repository.id });
    assert.deepStrictEqual(yield* quark.read(repositoriesService.repositories), []);
    assert.lengthOf(quark.asked, 1);
  }).pipe(Effect.scoped),
);
