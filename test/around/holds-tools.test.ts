// The agent's one tool through Matter, with Browser beside Code: a thread's
// own agent leaves its thread out and puts a page there by its address (its
// own Browser tab); a tab named by its id is held exactly as Matter stamps
// it; the answer names the tab and attaches the thread. A full thread still
// brings forward what it holds and opens nothing new; an agent arranges what
// the thread holds as the person's list does. Browser is a stand-in of
// Code's own (test/fixtures/browser, whose copied.json records the
// contract's version and each copied file's hash); the first test fails when
// its copy no longer matches that record or the contract the kit links into
// Code, saying what to copy again.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { holdsService } from "../../src/around/holds-service.ts";
import { threadListService } from "../../src/list/service.ts";
import { gluonsOf, HELD_MOST } from "../../src/stored/holds.ts";
import { startedIn } from "../threads-testing.ts";

const folder = resolve(import.meta.dirname, "../..");
// Browser as a stand-in of Code's own, serving its contract: never a checkout beside Code.
const browserFolder = resolve(import.meta.dirname, "../fixtures/browser");

type Result = { content: readonly { type: string; text?: string }[] };

/** The answer an agent reads first, before any part attached after it. */
const text = (result: Result) => result.content.find((part) => part.type === "text")?.text ?? "";

describe("Show beside a Code thread, through Matter", () => {
  it("runs beside a stand-in whose contract is Browser's as the kit gives it to Code", () => {
    const copied = JSON.parse(readFileSync(resolve(browserFolder, "copied.json"), "utf8")) as {
      readonly version: string;
      readonly sha256: Readonly<Record<string, string>>;
    };
    const again = `copy Browser's public/browser.ts and public/errors.ts there again, and record their version and hashes in ${resolve(browserFolder, "copied.json")}.`;
    const kitPackage = JSON.parse(
      readFileSync(resolve(folder, "node_modules/@matter/browser/package.json"), "utf8"),
    ) as { readonly version: string };
    assert.strictEqual(
      kitPackage.version,
      copied.version,
      `The contract's version moved: ${again}`,
    );
    for (const file of ["browser.ts", "errors.ts"]) {
      const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
      const copy = resolve(browserFolder, "public", file);
      const kit = resolve(folder, "node_modules/@matter/browser", file);
      assert.strictEqual(
        hash(copy),
        copied.sha256[file],
        `${copy} isn't what was copied: ${again}`,
      );
      assert.strictEqual(hash(kit), copied.sha256[file], `${copy} is out of date: ${again}`);
    }
  });

  it.live(
    "a thread's own agent holds a page by its address; another agent holds that tab elsewhere by its id, as Matter stamps it",
    () =>
      Effect.gen(function* () {
        const quark = yield* runQuark({
          folder,
          providers: [browserFolder],
          providerPermissions: { browser: { use: true, see: true } },
          permissions: { "start-threads": true, "change-threads": true },
          answer: () => "confirmed",
        });
        const started = (message: string) =>
          Effect.gen(function* () {
            const [id] = startedIn(
              yield* quark.call(threadListService.startThread, { repositoryId: null, message }),
            );
            if (id === undefined) throw new Error("No thread");
            return id;
          });
        const first = yield* started("Notes");
        const second = yield* started("Other");
        const { agentKey } = yield* quark.call(threadListService.thread, { threadId: first });
        const own = quark.ownAgent(agentKey);
        // No thread named: the caller's own. The tab is the agent's, opened as its mode asks.
        const page = yield* own.call(holdsService.showBesideThread, { address: "https://a.test/" });
        assert.strictEqual(page.held.quark, "browser");
        assert.strictEqual(page.held.kind, "tab");
        // An agent elsewhere names the thread, and the tab by the id it was told.
        const shown = yield* quark.agent.mcp("matter_code_show_beside_thread", {
          threadId: second,
          gluon: { quark: "browser", kind: "tab", id: page.held.id },
        });
        assert.deepStrictEqual(JSON.parse(text(shown)).held, page.held);
        // The thread, for the person to open.
        assert.include(JSON.stringify(shown), "thread-gluon");
        const held = yield* quark.until(
          holdsService.holds,
          (all) => all[first]?.items.length === 1 && all[second]?.items.length === 1,
        );
        // One item, one reference: exactly as Matter stamped it, in both threads.
        assert.deepStrictEqual(held[second]?.items, held[first]?.items);
        assert.strictEqual(gluonsOf(held[first]?.items ?? [])[0]?.id, page.held.id);
        // An id given and wrong fails; it never falls back to the caller's own thread.
        const wrong = yield* own.mcp("matter_code_show_beside_thread", {
          threadId: "t00000000000",
          address: "https://c.test/",
        });
        assert.include(text(wrong), "THREAD_NOT_FOUND");
        assert.lengthOf((yield* quark.read(holdsService.holds))[first]?.items ?? [], 1);
      }).pipe(Effect.scoped),
  );

  it.live(
    "full, a tab held already comes forward and nothing new opens; an agent lets go and orders as the person's list does",
    () =>
      Effect.gen(function* () {
        const quark = yield* runQuark({
          folder,
          providers: [browserFolder],
          providerPermissions: { browser: { use: true, see: true } },
          permissions: { "start-threads": true, "change-threads": true },
          answer: () => "confirmed",
        });
        const [id] = startedIn(
          yield* quark.call(threadListService.startThread, {
            repositoryId: null,
            message: "Notes",
          }),
        );
        if (id === undefined) throw new Error("No thread");
        const page = yield* quark.agent.call(holdsService.showBesideThread, {
          threadId: id,
          address: "https://a.test/",
        });
        const tabs = () =>
          Effect.map(quark.searchGluons("browser", { limit: 50 }), (found) => found.items.length);
        const tabsBefore = yield* tabs();
        // The person fills the thread with terminals they picked.
        const fill = Array.from({ length: HELD_MOST - 1 }, (_, n) => ({
          quark: {
            id: "terminal",
            installation: "9b0c1d2e-0000-4000-8000-000000000002",
            title: "Terminal",
          },
          kind: "terminal",
          id: `t${n}`,
          title: `Shell ${n}`,
        }));
        for (const gluon of fill) yield* quark.call(holdsService.hold, { threadId: id, gluon });
        // Showing the tab it holds already brings it forward; it needs no room.
        const again = yield* quark.agent.mcp("matter_code_show_beside_thread", {
          threadId: id,
          gluon: { quark: "browser", kind: "tab", id: page.held.id },
        });
        assert.strictEqual(JSON.parse(text(again)).held.id, page.held.id);
        const front = yield* quark.until(
          holdsService.holds,
          (all) => all[id]?.shown?.key.includes(page.held.id) === true,
        );
        assert.strictEqual(front[id]?.items.length, HELD_MOST);
        // A new page is refused before Browser opens anything.
        const full = yield* quark.agent.mcp("matter_code_show_beside_thread", {
          threadId: id,
          address: "https://b.test/",
        });
        assert.include(text(full), "HOLDS_FULL");
        assert.strictEqual(yield* tabs(), tabsBefore);
        // The agent keeps two, in its order, and lets the rest go: they stay open in their quarks.
        const arranged = yield* quark.agent.mcp("matter_code_arrange_beside_thread", {
          threadId: id,
          keep: [
            { quark: "terminal", kind: "terminal", id: "t1" },
            { quark: "browser", kind: "tab", id: page.held.id },
          ],
          letGo: fill
            .filter((each) => each.id !== "t1")
            .map((each) => ({ quark: "terminal", kind: "terminal", id: each.id })),
        });
        assert.deepStrictEqual(
          JSON.parse(text(arranged)).holds.map((each: { id: string }) => each.id),
          ["t1", page.held.id],
        );
        assert.include(JSON.stringify(arranged), "thread-gluon");
        assert.strictEqual(yield* tabs(), tabsBefore);
        // An item it doesn't hold is named back, and nothing changes.
        const unknown = yield* quark.agent.mcp("matter_code_arrange_beside_thread", {
          threadId: id,
          keep: [{ quark: "terminal", kind: "terminal", id: "t5" }],
        });
        assert.include(text(unknown), "NOT_BESIDE");
        assert.lengthOf((yield* quark.read(holdsService.holds))[id]?.items ?? [], 2);
      }).pipe(Effect.scoped),
  );

  it.live(
    "an agent's arrange lets go only of what it named: an item the person held since it read stays",
    () =>
      Effect.gen(function* () {
        const quark = yield* runQuark({
          folder,
          providers: [browserFolder],
          providerPermissions: { browser: { use: true, see: true } },
          permissions: { "start-threads": true, "change-threads": true },
          answer: () => "confirmed",
        });
        const [id] = startedIn(
          yield* quark.call(threadListService.startThread, {
            repositoryId: null,
            message: "Notes",
          }),
        );
        if (id === undefined) throw new Error("No thread");
        // The agent shows A and reads what the thread holds: [A].
        const shown = yield* quark.agent.call(holdsService.showBesideThread, {
          threadId: id,
          address: "https://a.test/",
        });
        assert.deepStrictEqual(
          shown.holds.map((each) => each.id),
          [shown.held.id],
        );
        // The person adds C meanwhile.
        const c = {
          quark: {
            id: "terminal",
            installation: "9b0c1d2e-0000-4000-8000-000000000002",
            title: "Terminal",
          },
          kind: "terminal",
          id: "c",
          title: "Shell",
        };
        yield* quark.call(holdsService.hold, { threadId: id, gluon: c });
        // The agent keeps what it read: C, which it never saw, stays.
        const kept = yield* quark.agent.mcp("matter_code_arrange_beside_thread", {
          threadId: id,
          keep: [{ quark: "browser", kind: "tab", id: shown.held.id }],
        });
        assert.deepStrictEqual(
          JSON.parse(text(kept)).holds.map((each: { id: string }) => each.id),
          [shown.held.id, "c"],
        );
        // It lets go of A, by name: C still stays.
        const left = yield* quark.agent.mcp("matter_code_arrange_beside_thread", {
          threadId: id,
          letGo: [{ quark: "browser", kind: "tab", id: shown.held.id }],
        });
        assert.deepStrictEqual(
          JSON.parse(text(left)).holds.map((each: { id: string }) => each.id),
          ["c"],
        );
      }).pipe(Effect.scoped),
  );
});
