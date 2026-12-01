// An agent changes what a thread runs on, as the person's picker in the
// thread's box does: its engine, model and effort, and nothing else. Fast
// mode is charged to the person's usage, so it stays theirs, with every
// other option; how much the agent may do unasked is no option at all.
import { type AgentEngine, DEFAULT_CHOICE, MODEL_OPTION } from "@matter/sdk";
import { type Agents, callLine } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import type { Guard } from "../allowed.ts";
import type { HeldAgent } from "../threads/agents.ts";
import {
  EffortAfterMove,
  NothingToChange,
  OptionIsThePersons,
  OptionNotOffered,
} from "./runs-on-failures.ts";

/** What the agent asked for: an engine, and choices by ID. */
export interface RunsOn {
  readonly engine?: AgentEngine | undefined;
  readonly choices?: Readonly<Record<string, string>> | undefined;
}

/** Where the thread is now: its engine, and whether a turn runs. */
export interface Now {
  readonly engine: AgentEngine;
  readonly running: boolean;
}

/** Each choice checked against what the engine offers, before anything
 * changes; then the move with its model, or the model, then the effort. A
 * move while a turn runs waits for its end, and says so. */
export const runOn = Effect.fn("runOn")(function* (
  agents: (typeof Agents)["Service"],
  agent: HeldAgent,
  now: Now,
  asked: RunsOn,
  guard: Guard,
) {
  const choices = asked.choices ?? {};
  const to = asked.engine ?? now.engine;
  const moving = to !== now.engine;
  if (!moving && Object.keys(choices).length === 0) return yield* new NothingToChange();
  const target = yield* checkedChoices(agents, to, choices);
  const model = choices[MODEL_OPTION];
  const effort = target.effort === undefined ? undefined : choices[target.effort];
  // Set now, it would land on the engine the thread is leaving.
  if (moving && now.running && effort !== undefined) return yield* new EffortAfterMove();
  yield* guard(
    Effect.gen(function* () {
      if (moving) yield* agent.switchEngine(to, model);
      else if (model !== undefined) yield* agent.setOption(MODEL_OPTION, model);
      if (effort !== undefined && target.effort !== undefined)
        yield* agent.setOption(target.effort, effort);
    }),
  );
  return { when: moving && now.running ? ("turnEnd" as const) : ("now" as const) };
});

/** Agent-supplied choices, checked before a start or a change. The
 * person's remembered picker choices remain Matter's to handle. */
export const checkedChoices = Effect.fn("checkedChoices")(function* (
  agents: (typeof Agents)["Service"],
  to: AgentEngine,
  choices: Readonly<Record<string, string>>,
) {
  const target = (yield* agents.engines).find((each) => each.id === to);
  // Matter lists every engine it takes as an input: one missing is its bug.
  if (target === undefined) return yield* Effect.die(new Error(`Matter lists no engine ${to}`));
  const changeable = [MODEL_OPTION, ...(target.effort === undefined ? [] : [target.effort])];
  // Matter refuses the options of an engine not downloaded or signed in, in
  // its own words: a thread is never moved where it can't go on.
  const { options } = yield* agents.options(to);
  for (const [id, value] of Object.entries(choices)) {
    const option = options.find((each) => each.id === id);
    if (!changeable.includes(id))
      return yield* new OptionIsThePersons({
        option: option?.name ?? id,
        ids: changeable.join(", "),
      });
    if (option === undefined || !offers(option.values, value))
      return yield* new OptionNotOffered({
        engine: target.name,
        option: (option?.name ?? id).toLowerCase(),
        offered: option === undefined ? "" : listed(option.values.map((each) => each.value)),
      });
  }
  return target;
});

/** What the person's card says the call moves the thread to, in the picker's
 * own names: the engine's when the call names one, the model's, the effort's
 * when given; what it can't name, as the agent gave it. With no engine named
 * the line names none: the thread stays on the one it is on when the call
 * runs, which can change while the card waits. None when the engine's options
 * can't be read or nothing is named, which leaves the tool's title. */
export const runsOnLine = Effect.fn("runsOnLine")(function* (
  agents: (typeof Agents)["Service"],
  title: string,
  now: AgentEngine | undefined,
  asked: RunsOn,
) {
  const to = asked.engine ?? now;
  if (to === undefined) return undefined;
  const target = (yield* agents.engines).find((each) => each.id === to);
  // Not one the person has: said as asked, which the call then refuses.
  if (target === undefined) return callLine`Run ${title} on ${`an engine you don't have (${to})`}`;
  const choices = asked.choices ?? {};
  const { options } =
    Object.keys(choices).length === 0 ? { options: [] } : yield* agents.options(to);
  const names: string[] = asked.engine === undefined ? [] : [target.name];
  for (const id of [MODEL_OPTION, ...(target.effort === undefined ? [] : [target.effort])]) {
    const value = choices[id];
    if (value === undefined) continue;
    const option = options.find((each) => each.id === id);
    const kind = (option?.name ?? id).toLowerCase();
    const name =
      value === DEFAULT_CHOICE
        ? `the default ${kind}`
        : option?.values.find((each) => each.value === value)?.name;
    // One it doesn't offer is said as the agent gave it.
    names.push(name ?? `a ${kind} it doesn't offer (${value})`);
  }
  if (names.length === 0) return undefined;
  return callLine`Run ${title} on ${names.join(" · ")}`;
});

/** The most values a refusal names; `matter_engines` lists the rest. */
const NAMED_AT_MOST = 20;

const listed = (values: readonly string[]) =>
  values.length <= NAMED_AT_MOST
    ? values.join(", ")
    : `${values.slice(0, NAMED_AT_MOST).join(", ")} and ${values.length - NAMED_AT_MOST} more, which matter_engines lists`;

/** One of `values`, or the engine's own, which every option takes. */
const offers = (values: readonly { readonly value: string }[], value: string) =>
  value === DEFAULT_CHOICE || values.some((each) => each.value === value);
