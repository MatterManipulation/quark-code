import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { serversService } from "../../src/around/servers-service.ts";
import { threadListService as list } from "../../src/list/service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { portOf, startedThread, withRepository } from "../threads-testing.ts";

describe("The details an agent reads", () => {
  it.effect("a failed setup gives its failed step and the bounded end of its real output", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository(
        { ".matter/code.json": JSON.stringify({ setup: "fail-for-read" }) },
        { answer: () => "confirmed" },
        {
          programs: (_file, args) =>
            args.some((arg) => arg === "fail-for-read")
              ? { stdout: `${"earlier output\n".repeat(8_000)}the last line`, code: 3 }
              : undefined,
        },
      );
      yield* quark.call(repositoriesService.trust, { id: repository.id });
      const { id, membership } = yield* startedThread(quark, repository.id, "Read a failure");
      assert.strictEqual(membership.setup?._tag, "failed");
      const detail = yield* quark.call(list.readThread, { threadId: id });
      const setup = detail.worktrees[0];
      assert.strictEqual(setup?.setup, "failed");
      assert.strictEqual(setup?.setupStep, "setup");
      assert.isTrue(setup?.setupOutput.endsWith("the last line"));
      assert.isTrue(setup?.setupOutputTruncated);
      assert.isAtMost(Buffer.byteLength(JSON.stringify(detail)), 64 * 1024);
    }),
  );

  it.effect(
    "dev servers come from the window's one snapshot; reading never probes another port",
    () =>
      Effect.gen(function* () {
        let probes = 0;
        const { quark, repository } = yield* withRepository(
          {},
          {},
          {
            ports: (port) => {
              probes++;
              return new Set([port]);
            },
          },
        );
        const { id, membership } = yield* startedThread(quark, repository.id, "A server");
        const hidden = yield* quark.call(list.readThread, { threadId: id });
        assert.strictEqual(hidden.worktrees[0]?.port, portOf(membership));
        assert.isFalse(hidden.devServers.looked);
        assert.strictEqual(probes, 0);
        const shown = yield* quark.follow(serversService.servers, { threadId: id });
        const snapshot = yield* shown.until((value) => value.looked);
        const before = probes;
        const detail = yield* quark.call(list.readThread, { threadId: id });
        assert.deepStrictEqual(detail.devServers, snapshot);
        assert.lengthOf(detail.devServers.servers, 1);
        assert.strictEqual(probes, before);
      }),
  );
});
