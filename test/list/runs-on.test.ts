// What a thread runs on, changed by an agent as the person's picker does:
// its engine, model and effort, never Fast mode or access.

import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { AgentEngineChoice, AgentEngineOptions } from "@matter/sdk";
import { type AgentRequest, runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { threadListService as list } from "../../src/list/service.ts";
import { type Target, threadsService } from "../../src/threads/service.ts";

const folder = resolve(import.meta.dirname, "../..");

const engine = (
  id: "claude" | "codex" | "opencode",
  name: string,
  effort: string,
): AgentEngineChoice => ({
  id,
  name,
  fork: "anywhere",
  side: true,
  asksEveryTime: false,
  signIn: "command",
  account: "",
  effort,
});
const option = (id: string, name: string, values: readonly string[]) => ({
  id,
  name,
  value: values[0] ?? "default",
  // Named apart from their IDs, as engines name them.
  values: values.map((value) => ({ value, name: `${value[0]?.toUpperCase()}${value.slice(1)}` })),
});
const engines = [
  engine("claude", "Claude", "effort"),
  engine("codex", "Codex", "reasoning_effort"),
  engine("opencode", "OpenCode", "effort"),
];
const engineOptions: Record<string, AgentEngineOptions> = {
  claude: {
    options: [
      option("model", "Model", ["opus", "sonnet"]),
      option("effort", "Effort", ["low", "high"]),
      option("fast", "Fast mode", ["off", "on"]),
    ],
  },
  codex: {
    options: [
      option("model", "Model", ["gpt-a", "gpt-b"]),
      option("reasoning_effort", "Reasoning effort", ["low", "high"]),
      option("fast-mode", "Fast", ["off", "on"]),
    ],
  },
  // Many models, and no effort for the one it has.
  opencode: {
    options: [
      option(
        "model",
        "Model",
        Array.from({ length: 25 }, (_, at) => `m${at}`),
      ),
    ],
  },
};

/** A thread on Claude, as its agent opened it, and the requests made of its agent. */
const onClaude = (permissions = { "start-threads": true, "change-threads": true }) =>
  Effect.gen(function* () {
    const asked: AgentRequest[] = [];
    const quark = yield* runQuark({
      folder,
      permissions,
      engines,
      engineOptions,
      refuseAgent: (request) => {
        asked.push(request);
        return undefined;
      },
    });
    const [started] = yield* quark.agent.call(list.startThread, {
      repositoryId: null,
      message: "Notes",
      targets: [{ engine: "claude" }],
    });
    if (started?._tag !== "started") throw new Error("No thread");
    const { agentKey } = yield* quark.call(list.thread, { threadId: started.threadId });
    yield* quark.agents.finish(agentKey);
    yield* quark.until(threadsService.agents, (all) => {
      const agent = all[agentKey];
      return agent?._tag === "open" && !agent.running;
    });
    const state = () => quark.agents.journal(agentKey).state;
    const chosen = (id: string) => state().options.find((each) => each.id === id)?.value;
    const changes = () => asked.filter((each) => ["set-option", "switch-engine"].includes(each.op));
    return { quark, threadId: started.threadId, agentKey, state, chosen, changes };
  });

const text = (answer: unknown) => JSON.stringify(answer);

describe("An agent changes what a thread runs on", () => {
  it.live("refuses every unavailable start target before making any thread or folder", () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({
        folder,
        engines,
        engineOptions,
        permissions: { "start-threads": true },
      });
      const files = () =>
        existsSync(resolve(quark.dataDir, "t")) ? readdirSync(resolve(quark.dataDir, "t")) : [];
      const before = files();
      const targets: readonly Target[] = [
        { engine: "codex" as const, model: "opus" },
        { engine: "codex" as const, choices: { model: "opus" } },
        { engine: "codex" as const, choices: { reasoning_effort: "medium" } },
        { engine: "codex" as const, choices: { "fast-mode": "on" } },
      ];
      for (const target of targets) {
        const refused = yield* Effect.flip(
          quark.agent.call(list.startThread, {
            repositoryId: null,
            message: "Notes",
            targets: [{ engine: "claude", model: "sonnet" }, target],
          }),
        );
        assert.include(
          text(refused),
          "fast-mode" in (target.choices ?? {})
            ? "OPTION_IS_THE_PERSONS"
            : "AGENT_OPTION_UNAVAILABLE",
        );
        assert.isEmpty(yield* quark.read(threadsService.threads));
        assert.deepStrictEqual(files(), before);
      }
    }).pipe(Effect.scoped),
  );

  it.live(
    "starts offered choices and defaults, with model overriding the model choice as the descriptor does",
    () =>
      Effect.gen(function* () {
        const quark = yield* runQuark({
          folder,
          engines,
          engineOptions,
          permissions: { "start-threads": true },
        });
        const targets: readonly Target[] = [
          { engine: "claude" as const, model: "default" },
          { engine: "codex" as const, choices: { model: "gpt-b", reasoning_effort: "high" } },
          { engine: "opencode" as const, model: "m1", choices: { model: "not-offered" } },
        ];
        const started = yield* quark.agent.call(list.startThread, {
          repositoryId: null,
          message: "Notes",
          targets,
        });
        assert.lengthOf(started, targets.length);
        assert.isTrue(started.every((row) => row._tag === "started"));
        assert.lengthOf(yield* quark.read(threadsService.threads), targets.length);
      }).pipe(Effect.scoped),
  );

  it.live("moves it to another engine with a model there, leaving the move's line", () =>
    Effect.gen(function* () {
      const { quark, threadId, agentKey, state, chosen } = yield* onClaude();
      const answer = yield* quark.agent.call(list.runThreadOn, {
        threadId,
        engine: "codex",
        choices: { model: "gpt-b" },
      });
      assert.deepStrictEqual(answer, { when: "now" });
      assert.strictEqual(state().engine, "codex");
      assert.strictEqual(chosen("model"), "gpt-b");
      assert.isTrue(quark.agents.journal(agentKey).entries.some((each) => each.kind === "switch"));
    }).pipe(Effect.scoped),
  );

  it.live("changes the model or effort on the engine it has, each by its own ID", () =>
    Effect.gen(function* () {
      const { quark, threadId, state, chosen } = yield* onClaude();
      yield* quark.agent.call(list.runThreadOn, {
        threadId,
        choices: { model: "sonnet", effort: "high" },
      });
      assert.strictEqual(state().engine, "claude");
      assert.deepStrictEqual([chosen("model"), chosen("effort")], ["sonnet", "high"]);
      // On Codex, effort is reasoning_effort.
      yield* quark.agent.call(list.runThreadOn, { threadId, engine: "codex" });
      yield* quark.agent.call(list.runThreadOn, {
        threadId,
        choices: { reasoning_effort: "high" },
      });
      assert.strictEqual(chosen("reasoning_effort"), "high");
    }).pipe(Effect.scoped),
  );

  it.live("leaves Fast mode and every other option to the person, and changes nothing", () =>
    Effect.gen(function* () {
      const { quark, threadId, state, changes } = yield* onClaude();
      const before = state();
      const fast = yield* quark.agent.mcp("matter_code_run_thread_on", {
        threadId,
        choices: { model: "sonnet", fast: "on" },
      });
      assert.include(text(fast), "OPTION_IS_THE_PERSONS");
      assert.include(text(fast), "Fast mode");
      assert.include(text(fast), "model and effort");
      assert.deepStrictEqual(state(), before);
      assert.isEmpty(changes());
    }).pipe(Effect.scoped),
  );

  it.live("refuses what the engine doesn't offer, naming what it does", () =>
    Effect.gen(function* () {
      const { quark, threadId, state, changes } = yield* onClaude();
      const before = state();
      const model = yield* quark.agent.mcp("matter_code_run_thread_on", {
        threadId,
        engine: "codex",
        choices: { model: "opus" },
      });
      assert.include(text(model), "AGENT_OPTION_UNAVAILABLE");
      assert.include(text(model), "gpt-a, gpt-b");
      // An option it doesn't show now.
      const effort = yield* quark.agent.mcp("matter_code_run_thread_on", {
        threadId,
        engine: "codex",
        choices: { effort: "high" },
      });
      assert.include(text(effort), "OPTION_IS_THE_PERSONS");
      const absent = yield* quark.agent.mcp("matter_code_run_thread_on", {
        threadId,
        engine: "opencode",
        choices: { effort: "high" },
      });
      assert.include(text(absent), "OpenCode has no effort to choose now.");
      const many = yield* quark.agent.mcp("matter_code_run_thread_on", {
        threadId,
        engine: "opencode",
        choices: { model: "gpt-a" },
      });
      assert.include(text(many), "m19 and 5 more, which matter_engines lists");
      const none = yield* quark.agent.mcp("matter_code_run_thread_on", { threadId });
      assert.include(text(none), "NOTHING_TO_CHANGE");
      assert.deepStrictEqual(state(), before);
      assert.isEmpty(changes());
    }).pipe(Effect.scoped),
  );

  it.live("passes on Matter's refusal of a move in Matter's words", () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({
        folder,
        permissions: { "start-threads": true, "change-threads": true },
        engines,
        engineOptions,
        refuseAgent: (request) =>
          request.op === "switch-engine"
            ? { code: "AGENT_ENGINE_NOT_SET_UP", message: "Codex isn't set up on this computer." }
            : undefined,
      });
      const [started] = yield* quark.agent.call(list.startThread, {
        repositoryId: null,
        message: "Notes",
        targets: [{ engine: "claude" }],
      });
      if (started?._tag !== "started") throw new Error("No thread");
      const refused = yield* quark.agent.mcp("matter_code_run_thread_on", {
        threadId: started.threadId,
        engine: "codex",
      });
      assert.include(text(refused), "AGENT_ENGINE_NOT_SET_UP");
      assert.include(text(refused), "Codex isn't set up on this computer.");
    }).pipe(Effect.scoped),
  );

  it.live("while its turn runs, the move waits for the turn's end and the answer says so", () =>
    Effect.gen(function* () {
      const { quark, threadId, agentKey, state, chosen } = yield* onClaude();
      yield* quark.agents.working(agentKey);
      yield* quark.until(threadsService.agents, (all) => {
        const agent = all[agentKey];
        return agent?._tag === "open" && agent.running;
      });
      // Effort is the next engine's, set once it has moved.
      const effort = yield* quark.agent.mcp("matter_code_run_thread_on", {
        threadId,
        engine: "codex",
        choices: { model: "gpt-a", reasoning_effort: "high" },
      });
      assert.include(text(effort), "EFFORT_AFTER_MOVE");
      const answer = yield* quark.agent.call(list.runThreadOn, {
        threadId,
        engine: "codex",
        choices: { model: "gpt-a" },
      });
      assert.deepStrictEqual(answer, { when: "turnEnd" });
      assert.strictEqual(state().engine, "claude");
      yield* quark.agents.finish(agentKey);
      assert.strictEqual(state().engine, "codex");
      assert.strictEqual(chosen("model"), "gpt-a");
    }).pipe(Effect.scoped),
  );

  // The card names an engine only when the call does: with none given the
  // thread stays on whatever it is on when the call runs, which may have
  // changed while the card waited, so the line promises no engine.
  it.live("says on the person's card what it moves to, in the picker's names", () =>
    Effect.gen(function* () {
      const { quark, threadId } = yield* onClaude();
      const { title } = yield* quark.call(list.thread, { threadId });
      assert.strictEqual(
        yield* quark.agent.describe(list.runThreadOn, {
          threadId,
          engine: "codex",
          choices: { model: "gpt-b", reasoning_effort: "high" },
        }),
        `Run ${title} on Codex · Gpt-b · High`,
      );
      assert.strictEqual(
        yield* quark.agent.describe(list.runThreadOn, { threadId, choices: { model: "sonnet" } }),
        `Run ${title} on Sonnet`,
      );
      // The picker's "default" is a choice the engine takes, said as that.
      assert.strictEqual(
        yield* quark.agent.describe(list.runThreadOn, { threadId, choices: { model: "default" } }),
        `Run ${title} on the default model`,
      );
      assert.strictEqual(
        yield* quark.agent.describe(list.runThreadOn, { threadId, engine: "codex" }),
        `Run ${title} on Codex`,
      );
      // What it can't name, it says as asked.
      assert.strictEqual(
        yield* quark.agent.describe(list.runThreadOn, { threadId, choices: { model: "nope" } }),
        `Run ${title} on a model it doesn't offer (nope)`,
      );
      assert.strictEqual(
        yield* quark.agent.describe(list.runThreadOn, { threadId, engine: "pi" }),
        `Run ${title} on an engine you don't have (pi)`,
      );
    }).pipe(Effect.scoped),
  );

  it.live("needs change-threads from every agent, its thread's own too", () =>
    Effect.gen(function* () {
      const { quark, threadId, agentKey, state } = yield* onClaude({
        "start-threads": true,
        "change-threads": false,
      });
      const off = yield* quark.agent.mcp("matter_code_run_thread_on", {
        threadId,
        engine: "codex",
      });
      assert.include(text(off), "PERMISSION_OFF");
      assert.strictEqual(state().engine, "claude");
      const own = yield* quark.ownAgent(agentKey).mcp("matter_code_run_thread_on", {
        engine: "codex",
      });
      assert.include(text(own), "PERMISSION_OFF");
      assert.strictEqual(state().engine, "claude");
    }).pipe(Effect.scoped),
  );
});
