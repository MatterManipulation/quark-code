// Code's one sync lane serves what someone waits on first: the person's
// Fetch and a message waiting for its repository's clone go ahead of an
// agent's queued list of first clones, never cutting the clone that runs.
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { repositoriesService } from "../../src/repositories/service.ts";
import { threadsService } from "../../src/threads/service.ts";
import { startCode } from "../harness.ts";
import { cloned, originRepo, startedIn, unnamed } from "../threads-testing.ts";

it.effect(
  "the person's Fetch and a waiting message go ahead of an agent's queued clones, after the one running",
  () =>
    Effect.gen(function* () {
      const names = ["first", "second", "third", "fourth"];
      const sources = yield* Effect.forEach(names, (name) =>
        originRepo({ "README.md": `${name}\n` }),
      );
      const ran: string[] = [];
      const release = yield* Deferred.make<void>();
      let holding = false;
      const { quark } = yield* startCode(
        {
          gitWaits: (args) => {
            if (!holding || (args[0] !== "clone" && args[0] !== "fetch")) return undefined;
            const at = args[0] === "clone" ? sources.indexOf(args.at(-2) ?? "") : -1;
            ran.push(at < 0 ? args[0] : (names[at] ?? ""));
            return at === 0 ? Deferred.await(release) : undefined;
          },
        },
        { permissions: { repositories: true }, answer: () => "confirmed", generate: unnamed },
      );
      const mine = yield* cloned(quark, yield* originRepo());
      holding = true;
      const added = yield* quark.agent.call(repositoriesService.add, { sources });
      const ids = added.map((row) => (row._tag === "added" ? row.id : null));
      const [, , third, fourth] = ids;
      if (third == null || fourth == null) return assert.fail("not added");
      yield* quark.until(
        repositoriesService.progress,
        (all) => all.length === 4 && all[0]?.stage._tag !== "waiting",
      );
      // A message sent to the fourth waits for its clone, which goes ahead.
      const sending = yield* Effect.forkChild(
        quark.call(threadsService.begin, {
          repositoryId: fourth,
          message: { id: "box-1", text: "Fix the login" },
          targets: [{ engine: "claude" }],
        }),
      );
      yield* quark.until(threadsService.waitingForClone, (all) => (all[fourth] ?? 0) > 0);
      yield* quark.call(repositoriesService.retry, { id: mine.id });
      // Each in the order someone came to wait on it, then the agent's list.
      const order = [ids[0], fourth, mine.id, ids[1], third];
      yield* quark.until(
        repositoriesService.progress,
        (all) => all.map((row) => row.repositoryId).join() === order.join(),
      );
      const listed = (yield* quark.agent.call(repositoriesService.listRepositories, {}))
        .repositories;
      assert.deepStrictEqual(
        order.map((id) => {
          const state = listed.find((row) => row.id === id)?.state;
          return state?._tag === "queued" ? state.position : state?._tag;
        }),
        ["cloning", 2, 3, 4, 5],
      );
      assert.deepStrictEqual(ran, ["first"]);
      yield* Deferred.succeed(release, undefined);
      assert.lengthOf(startedIn(yield* Fiber.join(sending)), 1);
      yield* quark.until(repositoriesService.progress, (all) => all.length === 0);
      assert.deepStrictEqual(ran, ["first", "fourth", "fetch", "second", "third"]);
    }),
);
