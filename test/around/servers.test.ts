// A thread's dev servers: what answers on the port Code gave a worktree
// (`PORT`), and nothing else; looked for while a window shows the thread,
// once per look; Open makes a tab of Browser's for the page, the
// repository's preview address where it names one.
import { createServer } from "node:net";
import { assert, describe, it } from "@effect/vitest";
import type { browser } from "@matter/browser/browser";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { Ports } from "../../src/around/ports.ts";
import { LOOK_GAP } from "../../src/around/servers.ts";
import { serversService } from "../../src/around/servers-service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { portOf, startedThread, withRepository } from "../threads-testing.ts";

describe("A thread's dev servers", () => {
  it.effect(
    "are what answers on a worktree's port, looked for while a window shows the thread",
    () =>
      Effect.gen(function* () {
        let up: ReadonlySet<number> = new Set();
        let looks = 0;
        const { quark, repository } = yield* withRepository(
          {},
          {},
          {
            ports: () => {
              looks += 1;
              return up;
            },
          },
        );
        const { id, membership } = yield* startedThread(quark, repository.id);
        const port = portOf(membership);
        // No window shows the thread: nothing is looked for.
        yield* TestClock.adjust(LOOK_GAP);
        assert.strictEqual(looks, 0);
        // Shown, with nothing on its port (a server on another port isn't the thread's).
        up = new Set([5173]);
        const shown = yield* quark.follow(serversService.servers, { threadId: id });
        const first = yield* shown.until((it) => it.looked);
        assert.deepStrictEqual(first.servers, []);
        // A server started on the worktree's port shows at the next look.
        up = new Set([5173, port]);
        yield* TestClock.adjust(LOOK_GAP);
        const later = yield* shown.until((it) => it.servers.length === 1);
        assert.deepStrictEqual(later.servers, [
          { membershipId: membership.id, port, address: `http://localhost:${port}` },
        ]);
        // And is gone from the look after it stops.
        up = new Set();
        yield* TestClock.adjust(LOOK_GAP);
        yield* shown.until((it) => it.servers.length === 0);
      }),
  );

  it.effect(
    "one look at a time: a show while a look runs never puts an older answer over a newer",
    () =>
      Effect.gen(function* () {
        const asked: number[] = [];
        let up: ReadonlySet<number> = new Set();
        const reached = yield* Deferred.make<void>();
        const go = yield* Deferred.make<void>();
        let holds = true;
        const { quark, repository } = yield* withRepository(
          {},
          {},
          {
            ports: (port) => {
              asked.push(port);
              return up;
            },
            // The first port asked answers "nothing there", held until the test goes on.
            portsWait: () => {
              if (!holds) return undefined;
              holds = false;
              return Effect.andThen(Deferred.succeed(reached, undefined), Deferred.await(go));
            },
          },
        );
        const first = yield* startedThread(quark, repository.id, "First");
        const second = yield* startedThread(quark, repository.id, "Second");
        const port = portOf(first.membership);
        const one = yield* quark.follow(serversService.servers, { threadId: first.id });
        yield* Deferred.await(reached);
        // While that look is held: a server starts, another thread is shown, the gap passes.
        up = new Set([port]);
        yield* quark.follow(serversService.servers, { threadId: second.id });
        yield* TestClock.adjust(LOOK_GAP);
        for (let turn = 0; turn < 20; turn++) yield* Effect.yieldNow;
        assert.deepStrictEqual(asked, [port], "no second look runs beside the held one");
        yield* Deferred.succeed(go, undefined);
        yield* one.until((it) => it.looked);
        // The look after it, a gap later, finds the server.
        yield* TestClock.adjust(LOOK_GAP);
        const found = yield* one.until((it) => it.servers.length === 1);
        assert.strictEqual(found.servers[0]?.port, port);
      }),
  );

  it.effect(
    "opens a page as Browser's tab, its window left, the repository's preview address",
    () =>
      Effect.gen(function* () {
        const opened: { url: string; show?: boolean }[] = [];
        const pages: (typeof browser.v1)["Service"] = {
          availability: Stream.make("connected"),
          open: (input) =>
            Effect.sync(() => {
              opened.push(input);
              return { tab: `tab${opened.length}` };
            }),
        };
        const { quark, repository } = yield* withRepository(
          { ".matter/code.json": '{"preview":"http://localhost:$PORT/app/"}' },
          { answer: () => "confirmed" },
          {
            browser: pages,
            gluons: { browser: { title: "Browser", kinds: { tab: (tab) => ({ title: tab }) } } },
          },
        );
        yield* quark.call(repositoriesService.trust, { id: repository.id });
        const { id, membership } = yield* startedThread(quark, repository.id);
        const port = portOf(membership);
        const page = yield* quark.call(serversService.openServer, {
          threadId: id,
          membershipId: membership.id,
        });
        assert.strictEqual(page.address, `http://localhost:${port}/app/`);
        assert.strictEqual(page.gluon?.kind, "tab");
        assert.strictEqual(page.gluon?.id, "tab1");
        assert.deepStrictEqual(opened, [{ url: `http://localhost:${port}/app/`, show: false }]);
      }),
  );

  it.effect("without Browser, answers the address for the system's browser and no tab", () =>
    Effect.gen(function* () {
      const { quark, repository } = yield* withRepository();
      const { id, membership } = yield* startedThread(quark, repository.id);
      yield* quark.until(serversService.browser, (now) => now === "unavailable");
      assert.deepStrictEqual(
        yield* quark.call(serversService.openServer, { threadId: id, membershipId: membership.id }),
        { address: `http://localhost:${portOf(membership)}`, gluon: null },
      );
    }),
  );
});

describe("Ports on this computer", () => {
  it.effect("a port answers while something listens on it, and not after", () =>
    Effect.gen(function* () {
      const server = createServer();
      const port = yield* Effect.promise(
        () =>
          new Promise<number>((listening) =>
            server.listen(0, "127.0.0.1", () => {
              const at = server.address();
              listening(typeof at === "object" && at !== null ? at.port : 0);
            }),
          ),
      );
      const up = (each: number) =>
        Effect.gen(function* () {
          return yield* (yield* Ports).up(each);
        }).pipe(Effect.provide(Ports.layer));
      assert.isTrue(yield* up(port));
      yield* Effect.promise(() => new Promise<void>((closed) => server.close(() => closed())));
      assert.isFalse(yield* up(port));
    }),
  );
});
