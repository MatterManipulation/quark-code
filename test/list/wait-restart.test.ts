// A wait on a thread outlives nothing: Code restarting ends it. Its tool
// declares it only reads, so Matter tells the waiting agent to call it again
// once Code is ready, and the thread is still there.
import { resolve } from "node:path";
import { assert, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { threadListService as list } from "../../src/list/service.ts";
import { start } from "../threads-testing.ts";

it.effect("an agent waiting on a thread across Code's restart is told to wait again", () =>
  Effect.gen(function* () {
    // Armed just before the wait: its read of the agent's journal says the
    // call is in Code's handler, so the restart lands under it.
    let reading: Deferred.Deferred<void> | undefined;
    const quark = yield* runQuark({
      folder: resolve(import.meta.dirname, "../.."),
      permissions: { "start-threads": true },
      agentWaits: (request) =>
        request.op === "get" && reading
          ? Effect.asVoid(Deferred.succeed(reading, undefined))
          : undefined,
    });
    const id = yield* start(quark, null, "Work");
    const { agentKey } = yield* quark.call(list.thread, { threadId: id });
    if (!quark.agents.journal(agentKey).state.running) yield* quark.agents.working(agentKey);
    const before = yield* quark.call(list.readThread, { threadId: id });
    const read = yield* Deferred.make<void>();
    reading = read;
    const wait = yield* quark.agent
      .call(list.waitForThread, { threadId: id })
      .pipe(Effect.flip, Effect.forkScoped);
    yield* Deferred.await(read);
    reading = undefined;
    yield* quark.restart;
    const ended = (yield* Fiber.join(wait)) as {
      readonly code?: string;
      readonly message?: string;
      readonly detail?: unknown;
    };
    assert.strictEqual(ended.code, "QUARK_NOT_RUNNING");
    assert.strictEqual(
      ended.message,
      "Code was restarting before answering. That tool only reads, so call it again once it is ready.",
    );
    assert.deepInclude(ended.detail, { mayHaveRun: false });
    // The thread is still there, to read or wait on again.
    assert.strictEqual(
      (yield* quark.call(list.readThread, { threadId: id })).folder,
      before.folder,
    );
  }),
);
