// The first message from Matter's box on the start page: the person's whole
// message (its context and attachments too) reaches each target's agent, the
// first target with the choices the box's picker made, and the box opens on
// that engine and its choices (model, effort) next time.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { threadsService } from "../src/threads/service.ts";
import { startedIn, withCode } from "./threads-testing.ts";

describe("A first message from Matter's box", () => {
  it.effect(
    "reaches each target's agent whole, with the box's choices, and keeps the box's own target",
    () =>
      Effect.gen(function* () {
        const { quark, told, sentTimes } = yield* withCode();
        assert.isNull(yield* quark.read(threadsService.lastTarget));
        const before = told.length;
        const rows = yield* quark.call(threadsService.begin, {
          repositoryId: null,
          message: {
            id: "box-1",
            text: "Write the notes",
            context: [{ kind: "text", title: "Brief", text: "Use bullets" }],
          },
          targets: [
            { engine: "claude", choices: { model: "haiku", effort: "low" } },
            { engine: "codex", model: "luna" },
          ],
        });
        assert.lengthOf(startedIn(rows), 2);
        assert.deepStrictEqual(
          quark.agents.opened.map((agent) => [agent.engine, agent.choices]),
          [
            ["claude", { model: "haiku", effort: "low" }],
            ["codex", { model: "luna" }],
          ],
        );
        yield* sentTimes(before + 2);
        const sent = told.slice(before);
        assert.deepStrictEqual(
          sent.map((each) => [each.text, each.context]),
          [
            ["Write the notes", [{ kind: "text", title: "Brief", text: "Use bullets" }]],
            ["Write the notes", [{ kind: "text", title: "Brief", text: "Use bullets" }]],
          ],
        );
        // Each thread's first message is its own, sent once.
        assert.notStrictEqual(sent[0]?.id, sent[1]?.id);
        // The box's own pick is what it opens with next time, not "Run on another model"'s.
        const kept = { engine: "claude", choices: { model: "haiku", effort: "low" } } as const;
        assert.deepStrictEqual(yield* quark.read(threadsService.lastTarget), kept);
        yield* quark.restart;
        assert.deepStrictEqual(yield* quark.read(threadsService.lastTarget), kept);
      }),
  );

  it.effect(
    "opens each thread's agent again on its own engine where the person has no default",
    () =>
      Effect.gen(function* () {
        const { quark } = yield* withCode({}, { noDefaultAgent: true });
        const rows = yield* quark.call(threadsService.begin, {
          repositoryId: null,
          message: { id: "box-2", text: "Write the notes" },
          targets: [{ engine: "codex", model: "luna" }],
        });
        const [threadId] = startedIn(rows);
        if (threadId === undefined) throw new Error("No thread");
        yield* quark.restart;
        // Matter knows the agent's engine; Code names it on every open.
        yield* quark.call(threadsService.open, { threadId });
        const agents = yield* quark.read(threadsService.agents);
        assert.isTrue(Object.values(agents).every((each) => each._tag === "open"));
        assert.deepStrictEqual(
          quark.agents.opened.map((agent) => agent.engine),
          ["codex"],
        );
      }),
  );
});
