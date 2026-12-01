// What a thread holds beside it: any page of Browser's, on any port, in a
// thread with or without a repository; an item kept by Matter's reference as
// it came, also once its owner says it is gone, until the person lets it go;
// the person's way and the agent's tool one owner, the tool alone waiting
// for its allowed action.
import { assert, describe, it } from "@effect/vitest";
import { browser } from "@matter/browser/browser";
import { type GluonRef, gluonKey } from "@matter/sdk";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { pageAddress } from "../../src/around/holds.ts";
import { holdsService } from "../../src/around/holds-service.ts";
import { serversService } from "../../src/around/servers-service.ts";
import { threadListService } from "../../src/list/service.ts";
import { gluonsOf, HELD_MOST, heldKey, NOTHING_HELD } from "../../src/stored/holds.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import {
  type Code,
  portOf,
  start,
  startedThread,
  withCode,
  withRepository,
} from "../threads-testing.ts";

/** Browser as its contract answers Code: each open a new tab, recorded. */
const pages = () => {
  const opened: { url: string; show?: boolean }[] = [];
  const service: (typeof browser.v1)["Service"] = {
    availability: Stream.make("connected"),
    open: (input) =>
      Effect.sync(() => {
        opened.push(input);
        return { tab: `b${String(opened.length).padStart(6, "0")}` };
      }),
  };
  return { opened, service };
};

/** Matter's word on Browser's tabs: each is there, titled by its id, until `gone` has it. */
const tabs = (gone: ReadonlySet<string> = new Set()) => ({
  browser: {
    title: "Browser",
    kinds: { tab: (id: string) => (gone.has(id) ? { gone: true as const } : { title: id }) },
  },
});

/** An agent's call of the tool. */
type Show = {
  readonly threadId?: ThreadId;
  readonly address?: string;
  readonly gluon?: { readonly quark: string; readonly kind: string; readonly id: string };
};

/** Devices as Matter has it describe its items, running `meanwhile` first:
 * what the person does while Matter waits on Devices. */
const describingDevices = (meanwhile: () => Effect.Effect<void>) => ({
  devices: {
    title: "Devices",
    kinds: {
      device: (id: string) => {
        Effect.runSync(meanwhile());
        return { title: `Pixel ${id}` };
      },
    },
  },
});

/** A failure as an agent reads it: its code, its words, its step. */
const saidTo = (failure: { readonly message: string }) => {
  const { code, agentGuidance } = failure as { code?: string; agentGuidance?: string };
  return { code, message: failure.message, agentGuidance };
};

/** What the thread holds, as the windows read it. */
const heldIn = (quark: Code, id: ThreadId) =>
  Effect.map(quark.read(holdsService.holds), (all) => all[id] ?? NOTHING_HELD);

describe("What a thread holds", () => {
  it("reads what the person typed as a web address", () => {
    assert.strictEqual(pageAddress("localhost:4173"), "http://localhost:4173");
    assert.strictEqual(pageAddress(" 127.0.0.1:8080/app "), "http://127.0.0.1:8080/app");
    assert.strictEqual(pageAddress("[::1]:3000"), "http://[::1]:3000");
    assert.strictEqual(pageAddress("app.localhost:5173"), "http://app.localhost:5173");
    assert.strictEqual(pageAddress("example.com/docs"), "https://example.com/docs");
    assert.strictEqual(pageAddress("http://example.com"), "http://example.com");
    // Browser refuses what isn't the web, in its own words.
    assert.strictEqual(pageAddress("file:///etc/hosts"), "file:///etc/hosts");
  });

  it.effect("a thread with no repository holds a page on any port, given by its address", () =>
    Effect.gen(function* () {
      const browser = pages();
      const { quark } = yield* withCode({}, { browser: browser.service, gluons: tabs() });
      const id = yield* start(quark, null, "Notes");
      const page = yield* quark.call(holdsService.openPage, {
        threadId: id,
        address: "localhost:4173",
      });
      // The person's own tab, its window left as it is.
      assert.deepStrictEqual(browser.opened, [{ url: "http://localhost:4173", show: false }]);
      assert.strictEqual(page.address, "http://localhost:4173");
      const gluon = page.gluon as GluonRef;
      assert.strictEqual(gluon.id, "b000001");
      const held = yield* heldIn(quark, id);
      assert.deepStrictEqual(held.items, [gluon]);
      assert.strictEqual(held.shown?.key, gluonKey(gluon));
    }),
  );

  it.effect("a worktree's dev server, opened, is held beside a page on another port", () =>
    Effect.gen(function* () {
      const browser = pages();
      const { quark, repository } = yield* withRepository(
        {},
        {},
        { browser: browser.service, gluons: tabs() },
      );
      const { id, membership } = yield* startedThread(quark, repository.id);
      const port = portOf(membership);
      yield* quark.call(holdsService.openPage, { threadId: id, address: "localhost:4173" });
      const server = yield* quark.call(serversService.openServer, {
        threadId: id,
        membershipId: membership.id,
      });
      assert.strictEqual(server.address, `http://localhost:${port}`);
      const held = yield* heldIn(quark, id);
      assert.deepStrictEqual(
        gluonsOf(held.items).map((gluon) => gluon.id),
        ["b000001", "b000002"],
      );
      // The latest comes forward.
      assert.strictEqual(held.shown?.key, server.gluon && gluonKey(server.gluon));
    }),
  );

  it.effect("an item the person picks is kept exactly as received, once, in their order", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode({ answer: () => "confirmed" });
      const id = yield* start(quark, null, "Notes");
      const device: GluonRef = {
        quark: {
          id: "devices",
          installation: "9b0c1d2e-0000-4000-8000-000000000001",
          title: "Devices",
        },
        kind: "device",
        id: "emulator-5554",
        title: "Pixel 9 · Off",
      };
      const terminal: GluonRef = {
        quark: {
          id: "terminal",
          installation: "9b0c1d2e-0000-4000-8000-000000000002",
          title: "Terminal",
        },
        kind: "terminal",
        id: "t1",
        title: "zsh",
      };
      yield* quark.call(holdsService.hold, { threadId: id, gluon: device });
      yield* quark.call(holdsService.hold, { threadId: id, gluon: terminal });
      // Held again, it comes forward and isn't held twice.
      yield* quark.call(holdsService.hold, { threadId: id, gluon: device });
      let held = yield* heldIn(quark, id);
      assert.deepStrictEqual(held.items, [device, terminal]);
      assert.strictEqual(held.shown?.key, gluonKey(device));
      yield* quark.call(holdsService.arrange, {
        threadId: id,
        seen: [gluonKey(device), gluonKey(terminal)],
        next: [gluonKey(terminal), gluonKey(device)],
      });
      held = yield* heldIn(quark, id);
      assert.deepStrictEqual(held.items, [terminal, device]);
      // An item held since the person looked stays when they arrange what they saw.
      const since: GluonRef = { ...terminal, id: "t2", title: "bash" };
      yield* quark.call(holdsService.hold, { threadId: id, gluon: since });
      yield* quark.call(holdsService.arrange, {
        threadId: id,
        seen: [gluonKey(terminal), gluonKey(device)],
        next: [gluonKey(device)],
      });
      assert.deepStrictEqual((yield* heldIn(quark, id)).items, [device, since]);
      // Kept across a restart, exactly.
      yield* quark.restart;
      assert.deepStrictEqual((yield* heldIn(quark, id)).items, [device, since]);
      // Deleting the thread lets them go with it.
      yield* quark.call(threadListService.delete, { threadIds: [id] });
      yield* quark.until(holdsService.holds, (all) => all[id] === undefined);
    }),
  );

  it.effect(
    "a held tab its owner says is gone stays held as it came until the person lets it go",
    () =>
      Effect.gen(function* () {
        const browser = pages();
        const gone = new Set<string>();
        const { quark } = yield* withCode(
          { permissions: { "change-threads": true } },
          { browser: browser.service, gluons: tabs(gone) },
        );
        const id = yield* start(quark, null, "Notes");
        const page = yield* quark.call(holdsService.openPage, {
          threadId: id,
          address: "https://example.com",
        });
        const gluon = page.gluon as GluonRef;
        // The person closes the tab in Browser: Code never swaps or drops what it holds.
        gone.add(gluon.id);
        yield* quark.restart;
        assert.deepStrictEqual((yield* heldIn(quark, id)).items, [gluon]);
        // Matter asks its owner of it again when an agent names it: it is gone,
        // and what the thread holds is as it was.
        const named = yield* Effect.flip(
          quark.agent.call(holdsService.showBesideThread, {
            threadId: id,
            gluon: { quark: "browser", kind: "tab", id: gluon.id },
          }),
        );
        assert.strictEqual(named._tag, "GLUON_GONE");
        assert.deepStrictEqual((yield* heldIn(quark, id)).items, [gluon]);
        yield* quark.call(holdsService.letGo, { threadId: id, key: gluonKey(gluon) });
        assert.deepStrictEqual(yield* heldIn(quark, id), NOTHING_HELD);
        assert.strictEqual(browser.opened.length, 1);
      }),
  );

  it.effect(
    "with the agents' action off, the tool is refused before anything; the person's Open still holds",
    () =>
      Effect.gen(function* () {
        const browser = pages();
        const { quark } = yield* withCode({}, { browser: browser.service, gluons: tabs() });
        const id = yield* start(quark, null, "Notes");
        const refused = yield* Effect.flip(
          quark.agent.call(holdsService.showBesideThread, {
            threadId: id,
            address: "localhost:4173",
          }),
        );
        assert.strictEqual(refused._tag, "PERMISSION_OFF");
        assert.deepStrictEqual(browser.opened, []);
        assert.deepStrictEqual(yield* heldIn(quark, id), NOTHING_HELD);
        const page = yield* quark.call(holdsService.openPage, {
          threadId: id,
          address: "localhost:4173",
        });
        assert.deepStrictEqual((yield* heldIn(quark, id)).items, [page.gluon as GluonRef]);
      }),
  );

  it.effect("the tool takes an address or a gluon, and a wrong id never falls back", () =>
    Effect.gen(function* () {
      const browser = pages();
      const { quark } = yield* withCode(
        { permissions: { "change-threads": true } },
        { browser: browser.service, gluons: tabs() },
      );
      const id = yield* start(quark, null, "Notes");
      const failure = (input: Show) =>
        Effect.map(
          Effect.flip(quark.agent.call(holdsService.showBesideThread, input)),
          (failed) => failed._tag,
        );
      assert.strictEqual(yield* failure({ threadId: id }), "ADDRESS_OR_GLUON");
      assert.strictEqual(
        yield* failure({
          threadId: id,
          address: "localhost:4173",
          gluon: { quark: "browser", kind: "tab", id: "b000001" },
        }),
        "ADDRESS_OR_GLUON",
      );
      // A wrong id fails; it never means the caller's own or another thread.
      assert.strictEqual(
        yield* failure({ threadId: "t00000000000", address: "localhost:4173" }),
        "THREAD_NOT_FOUND",
      );
      // An agent of no thread of Code's names one.
      assert.strictEqual(yield* failure({ address: "localhost:4173" }), "THREAD_REQUIRED");
      assert.deepStrictEqual(browser.opened, []);
      assert.deepStrictEqual(yield* heldIn(quark, id), NOTHING_HELD);
    }),
  );

  it.effect(
    "the tool holds a video file by its absolute path, once, and refuses a path that isn't one",
    () =>
      Effect.gen(function* () {
        const browser = pages();
        const { quark } = yield* withCode(
          { permissions: { "change-threads": true } },
          { browser: browser.service, gluons: tabs() },
        );
        const id = yield* start(quark, null, "Notes");
        const show = (video: string) =>
          quark.agent.call(holdsService.showBesideThread, { threadId: id, video });
        const flow = "/home/a/.matter/recordings/Sign in.webm";
        const shown = yield* show(flow);
        // An agent reads it as any item, named by Code's own kind.
        assert.deepStrictEqual(shown.held, {
          quark: "code",
          kind: "video",
          id: flow,
          title: "Sign in.webm",
        });
        const other = yield* show("C:\\Users\\a\\Videos\\Checkout.MP4");
        assert.strictEqual(other.held.title, "Checkout.MP4");
        // Shown again, it comes forward and is held once.
        const again = yield* show(flow);
        assert.deepStrictEqual(again.holds, [shown.held, other.held]);
        const held = yield* heldIn(quark, id);
        // Kept by its path alone: its name is read from it.
        assert.deepStrictEqual(held.items, [
          { video: flow },
          { video: "C:\\Users\\a\\Videos\\Checkout.MP4" },
        ]);
        assert.strictEqual(held.shown?.key, `video:${flow}`);
        assert.strictEqual(held.shown?.count, 3);
        // A path that isn't absolute, or isn't a video's, is refused with what is taken.
        const refused = (video: string) =>
          Effect.map(Effect.flip(show(video)), (failure) => {
            const { code, guidance } = failure as { code?: string; guidance?: string };
            return { code, message: failure.message, guidance };
          });
        const notAVideo = {
          code: "NOT_A_VIDEO",
          message: "That isn't the absolute path of a video file.",
          guidance: "Give an absolute path ending in .webm, .mp4 or .mov.",
        };
        assert.deepStrictEqual(yield* refused("recordings/Sign in.webm"), notAVideo);
        assert.deepStrictEqual(yield* refused("/home/a/notes.txt"), notAVideo);
        assert.deepStrictEqual(yield* refused("/home/a/webm"), notAVideo);
        assert.deepStrictEqual(yield* refused("\\\\server\\share\\flow.webm"), notAVideo);
        assert.deepStrictEqual(yield* refused("//server/share/flow.webm"), notAVideo);
        // One thing to show at a time.
        const both = yield* Effect.flip(
          quark.agent.call(holdsService.showBesideThread, {
            threadId: id,
            video: flow,
            address: "localhost:4173",
          }),
        );
        assert.strictEqual(both._tag, "ADDRESS_OR_GLUON");
        assert.deepStrictEqual(browser.opened, []);
        // It is let go and ordered as any other item, by how `holds` names it.
        const arranged = yield* quark.agent.call(holdsService.arrangeBesideThread, {
          threadId: id,
          keep: [{ quark: "code", kind: "video", id: other.held.id }],
          letGo: [{ quark: "code", kind: "video", id: flow }],
        });
        assert.deepStrictEqual(arranged.holds, [other.held]);
        assert.deepStrictEqual((yield* heldIn(quark, id)).items, [
          { video: "C:\\Users\\a\\Videos\\Checkout.MP4" },
        ]);
      }),
  );

  it.effect(
    "an agent's item of any quark is held as Matter stamps it, with no contract; one not offered, gone or named by no agent is refused in Matter's words",
    () =>
      Effect.gen(function* () {
        // Quarks Code has no contract with, and what Matter says of their items.
        const offered = {
          ...tabs(),
          devices: {
            title: "Devices",
            kinds: { device: (id: string) => ({ title: `Pixel ${id}`, status: "On" }) },
          },
          projects: {
            title: "Projects",
            kinds: {
              project: (id: string) =>
                id === "gone" ? { gone: true as const } : { title: "Apartment" },
            },
          },
          // PDF offers no kind of item.
          pdf: { title: "PDF", kinds: {} },
        };
        const { quark } = yield* withCode(
          { permissions: { "change-threads": true } },
          { browser: pages().service, gluons: offered },
        );
        const id = yield* start(quark, null, "Notes");
        const show = (gluon: NonNullable<Show["gluon"]>) =>
          quark.agent.call(holdsService.showBesideThread, { threadId: id, gluon });
        const device = yield* show({ quark: "devices", kind: "device", id: "emulator-5554" });
        const project = yield* show({ quark: "projects", kind: "project", id: "p1" });
        assert.deepStrictEqual(device.held, {
          quark: "devices",
          kind: "device",
          id: "emulator-5554",
          title: "Pixel emulator-5554",
        });
        assert.deepStrictEqual(project.holds, [device.held, project.held]);
        const held = yield* heldIn(quark, id);
        assert.deepStrictEqual(
          gluonsOf(held.items).map((gluon) => [gluon.quark.title, gluon.title]),
          [
            ["Devices", "Pixel emulator-5554"],
            ["Projects", "Apartment"],
          ],
        );
        assert.strictEqual(held.shown?.key, held.items[1] && heldKey(held.items[1]));
        // Each refusal is Matter's, and holds nothing.
        // Each refusal is Matter's, in the words an agent reads, and holds nothing.
        const refused = (gluon: NonNullable<Show["gluon"]>) =>
          Effect.map(Effect.flip(show(gluon)), saidTo);
        assert.deepStrictEqual(yield* refused({ quark: "pdf", kind: "document", id: "d1" }), {
          code: "GLUON_KIND_UNKNOWN",
          message: "This quark doesn't offer that kind of gluon.",
          agentGuidance: "Ask for one of the kinds it offers.\nPDF offers no items to hold.",
        });
        assert.deepStrictEqual(yield* refused({ quark: "projects", kind: "project", id: "gone" }), {
          code: "GLUON_GONE",
          message: "That item is no longer there.",
          agentGuidance:
            "Hold another, or make it again through its provider's contract.\nThat project isn't there any more.",
        });
        assert.deepStrictEqual(yield* refused({ quark: "deep-time", kind: "era", id: "e1" }), {
          code: "DEPENDENCY_UNAVAILABLE",
          message: "deep-time isn't running.",
          agentGuidance: undefined,
        });
        // A call no agent made names nothing: the person adds with + instead.
        const window = yield* Effect.flip(
          quark.call(holdsService.showBesideThread, {
            threadId: id,
            gluon: { quark: "devices", kind: "device", id: "other" },
          }),
        );
        assert.deepStrictEqual(saidTo(window), {
          code: "NO_CALLING_AGENT",
          message: "Only an agent's call can do this.",
          agentGuidance: undefined,
        });
        assert.lengthOf((yield* heldIn(quark, id)).items, 2);
      }),
  );

  it.effect(
    "an agent's hold reads its allowed action last: turned off while Matter describes the item or Browser opens the page, nothing is held, and the tab left open is named",
    () =>
      Effect.gen(function* () {
        /** What the person does while Matter waits on Devices or Browser. */
        let meanwhile: Effect.Effect<void> = Effect.void;
        const offered = describingDevices(() => meanwhile);
        const opened: string[] = [];
        const opening: (typeof browser.v1)["Service"] = {
          availability: Stream.make("connected"),
          open: ({ url }) =>
            Effect.suspend(() => meanwhile).pipe(
              Effect.andThen(Effect.sync(() => opened.push(url))),
              Effect.as({ tab: "b000001" }),
            ),
        };
        const { quark } = yield* withCode(
          { permissions: { "change-threads": true } },
          { browser: opening, gluons: { ...tabs(), ...offered } },
        );
        const id = yield* start(quark, null, "Notes");
        meanwhile = Effect.orDie(quark.permit("change-threads", false));
        const named = yield* Effect.flip(
          quark.agent.call(holdsService.showBesideThread, {
            threadId: id,
            gluon: { quark: "devices", kind: "device", id: "emulator-5554" },
          }),
        );
        assert.strictEqual(named._tag, "PERMISSION_OFF");
        assert.deepStrictEqual(yield* heldIn(quark, id), NOTHING_HELD);
        // On again; off while Browser opens the agent's page.
        yield* quark.permit("change-threads", true);
        const page = yield* Effect.flip(
          quark.agent.call(holdsService.showBesideThread, {
            threadId: id,
            address: "localhost:4173",
          }),
        );
        assert.deepStrictEqual(saidTo(page), {
          code: "TAB_LEFT_OPEN",
          message: "This action was turned off while the page opened: it stays open in Browser.",
          agentGuidance:
            '"change-threads" is off for Code; ask the person to turn it on. The page stays open as your Browser tab b000001: once it\'s on, show it with gluon { quark: browser, kind: tab, id: b000001 }.',
        });
        assert.deepStrictEqual(opened, ["http://localhost:4173"]);
        assert.deepStrictEqual(yield* heldIn(quark, id), NOTHING_HELD);
      }),
  );

  it.effect(
    "Browser's refusal reaches the person and the agent as Browser said it, with its next step",
    () =>
      Effect.gen(function* () {
        const SiteDenied = (browser.v1.open.spec.errors ?? []).find(
          (each) => (each.prototype as { code?: string }).code === "WEB_SITE_DENIED",
        );
        if (SiteDenied === undefined) throw new Error("Browser declares WEB_SITE_DENIED");
        const denying: (typeof browser.v1)["Service"] = {
          availability: Stream.make("connected"),
          open: () =>
            Effect.fail(
              new (SiteDenied as unknown as new (fields: { site: string }) => never)({
                site: "example.com",
              }),
            ),
        };
        const { quark } = yield* withCode(
          { permissions: { "change-threads": true } },
          { browser: denying, gluons: tabs() },
        );
        const id = yield* start(quark, null, "Notes");
        const agent = yield* Effect.flip(
          quark.agent.call(holdsService.showBesideThread, { threadId: id, address: "example.com" }),
        );
        // Browser's code, its words and its next step for the agent, whole.
        const said = agent as unknown as Record<string, string | undefined>;
        assert.strictEqual(said.refused, "WEB_SITE_DENIED");
        assert.strictEqual(said.message, "The person doesn't let agents work on example.com.");
        assert.strictEqual(
          said.agentGuidance,
          "Ask the person; they can change it in Browser's Sites.",
        );
        const person = yield* Effect.flip(
          quark.call(holdsService.openPage, { threadId: id, address: "example.com" }),
        );
        assert.strictEqual((person as unknown as { refused: string }).refused, "WEB_SITE_DENIED");
        assert.deepStrictEqual(yield* heldIn(quark, id), NOTHING_HELD);
      }),
  );

  it.effect(
    "a full thread opens nothing it can't hold: the last place goes to the first of two opens",
    () =>
      Effect.gen(function* () {
        const opened: string[] = [];
        const hold = yield* Deferred.make<void>();
        const waiting: (typeof browser.v1)["Service"] = {
          availability: Stream.make("connected"),
          open: (input) =>
            Effect.gen(function* () {
              opened.push(input.url);
              yield* Deferred.await(hold);
              return { tab: `b${String(opened.length).padStart(6, "0")}` };
            }),
        };
        const { quark } = yield* withCode({}, { browser: waiting, gluons: tabs() });
        const id = yield* start(quark, null, "Notes");
        const terminals = Array.from({ length: HELD_MOST - 1 }, (_, n) => terminalGluon(`t${n}`));
        for (const gluon of terminals)
          yield* quark.call(holdsService.hold, { threadId: id, gluon });
        // One place is left: the first open keeps it while Browser opens its page.
        const first = yield* Effect.forkChild(
          quark.call(holdsService.openPage, { threadId: id, address: "localhost:4173" }),
        );
        for (let turn = 0; turn < 20 && opened.length === 0; turn++) yield* Effect.yieldNow;
        assert.deepStrictEqual(opened, ["http://localhost:4173"]);
        const second = yield* Effect.flip(
          quark.call(holdsService.openPage, { threadId: id, address: "localhost:4174" }),
        );
        assert.strictEqual(second._tag, "HOLDS_FULL");
        // Nothing was opened for it.
        assert.deepStrictEqual(opened, ["http://localhost:4173"]);
        yield* Deferred.succeed(hold, undefined);
        const page = yield* Fiber.join(first);
        const held = yield* heldIn(quark, id);
        assert.strictEqual(held.items.length, HELD_MOST);
        // Full, an item held already still comes forward.
        yield* quark.call(holdsService.hold, { threadId: id, gluon: terminals[0] as GluonRef });
        assert.strictEqual(
          (yield* heldIn(quark, id)).shown?.key,
          gluonKey(terminals[0] as GluonRef),
        );
        assert.strictEqual(page.gluon?.id, "b000001");
      }),
  );

  it.effect(
    "a show is counted, a removal is not: letting go of the item last shown shows nothing",
    () =>
      Effect.gen(function* () {
        const { quark } = yield* withCode();
        const id = yield* start(quark, null, "Notes");
        const [a, b] = [terminalGluon("a"), terminalGluon("b")];
        yield* quark.call(holdsService.hold, { threadId: id, gluon: a });
        yield* quark.call(holdsService.hold, { threadId: id, gluon: b });
        const before = (yield* heldIn(quark, id)).shown;
        assert.strictEqual(before?.key, gluonKey(b));
        assert.strictEqual(before?.count, 2);
        // The person lets go of B, the last shown: no show happened.
        yield* quark.call(holdsService.letGo, { threadId: id, key: gluonKey(b) });
        const after = yield* heldIn(quark, id);
        assert.deepStrictEqual(after.items, [a]);
        assert.deepStrictEqual(after.shown, before);
        // Showing A again is a show: the count goes on.
        yield* quark.call(holdsService.hold, { threadId: id, gluon: a });
        assert.deepStrictEqual((yield* heldIn(quark, id)).shown, {
          key: gluonKey(a),
          count: 3,
          run: before?.run,
        });
      }),
  );

  it.effect("with the agents' action off, an agent's arrange is refused and changes nothing", () =>
    Effect.gen(function* () {
      const { quark } = yield* withCode();
      const id = yield* start(quark, null, "Notes");
      const [a, b] = [terminalGluon("a"), terminalGluon("b")];
      yield* quark.call(holdsService.hold, { threadId: id, gluon: a });
      yield* quark.call(holdsService.hold, { threadId: id, gluon: b });
      const before = yield* heldIn(quark, id);
      const refused = yield* Effect.flip(
        quark.agent.call(holdsService.arrangeBesideThread, {
          threadId: id,
          keep: [{ quark: "terminal", kind: "terminal", id: "b" }],
          letGo: [{ quark: "terminal", kind: "terminal", id: "a" }],
        }),
      );
      assert.strictEqual(refused._tag, "PERMISSION_OFF");
      assert.deepStrictEqual(yield* heldIn(quark, id), before);
      // The person's own list still arranges.
      yield* quark.call(holdsService.arrange, {
        threadId: id,
        seen: [gluonKey(a), gluonKey(b)],
        next: [gluonKey(b)],
      });
      assert.deepStrictEqual((yield* heldIn(quark, id)).items, [b]);
    }),
  );
});

/** A terminal of Terminal's, as Matter stamps one. */
const terminalGluon = (id: string): GluonRef => ({
  quark: {
    id: "terminal",
    installation: "9b0c1d2e-0000-4000-8000-000000000002",
    title: "Terminal",
  },
  kind: "terminal",
  id,
  title: id,
});
