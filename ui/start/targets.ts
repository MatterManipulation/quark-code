// Which engines and models a first message goes to. One key per choice, so
// a set of keys is the selection; none chosen means the person's own engine.
import { type AgentEngine, MODEL_OPTION } from "@matter/sdk";
import type { EngineChoice, Target } from "../../src/threads/service.ts";

const SEPARATOR = "\n";

/** The picker's value for a thread with no repository. */
export const SCRATCH = "";

/** Where a new thread starts. Before the person picks, the first repository
 * (none at all when there is none); once they pick, their pick: `null` for
 * no repository, and `undefined` when the one they picked has gone, which is
 * theirs to choose again and never Code's to swap for another. */
export const repositoryFor = <Id extends string>(
  picked: Id | typeof SCRATCH | undefined,
  cloned: readonly { readonly id: Id }[],
): Id | null | undefined =>
  picked === SCRATCH
    ? null
    : picked === undefined
      ? (cloned[0]?.id ?? null)
      : cloned.find((row) => row.id === picked)?.id;

export const keyOf = (engine: string, model?: string): string =>
  model === undefined ? engine : `${engine}${SEPARATOR}${model}`;

/** Each named model, once, on engines whose catalogue is ready. */
export const choicesOf = (
  engines: readonly EngineChoice[],
): readonly { key: string; engine: AgentEngine; label: string; model?: string }[] =>
  engines.flatMap((each) =>
    each.models.map((model) => ({
      key: keyOf(each.engine, model.value),
      engine: each.engine,
      label: `${each.name} · ${model.name}`,
      model: model.value,
    })),
  );

/** The targets a selection stands for, in the picker's order. */
export const targetsOf = (
  engines: readonly EngineChoice[],
  chosen: ReadonlySet<string>,
): Target[] =>
  choicesOf(engines)
    .filter((choice) => chosen.has(choice.key))
    .map(({ engine, model }) => (model === undefined ? { engine } : { engine, model }));

/** A target as a row names it. */
export const targetWords = (engines: readonly EngineChoice[], target: Target | null): string => {
  if (target === null) return "Your agent";
  const model = target.model ?? target.choices?.[MODEL_OPTION];
  if (model === undefined)
    return engines.find((engine) => engine.engine === target.engine)?.name ?? target.engine;
  return (
    choicesOf(engines).find((choice) => choice.key === keyOf(target.engine, model))?.label ??
    keyOf(target.engine, model).replace(SEPARATOR, " · ")
  );
};

/** Where one message from Matter's box goes: the engine and choices its
 * picker made, then each more target picked under "Run on another model". */
export const fannedOut = (
  sent: { readonly engine: AgentEngine; readonly choices: Readonly<Record<string, string>> },
  more: readonly Target[],
): Target[] => [
  Object.keys(sent.choices).length === 0
    ? { engine: sent.engine }
    : { engine: sent.engine, choices: { ...sent.choices } },
  ...more,
];

/** What the picker says after a repository's name while it isn't cloned:
 * none once it is. */
export const cloneWords = (state: {
  readonly kind: string;
  readonly fraction?: number | undefined;
}): string | null =>
  state.kind === "cloning"
    ? state.fraction === undefined
      ? "cloning…"
      : `cloning ${Math.round(state.fraction * 100)}%`
    : state.kind === "waiting"
      ? "waiting to clone"
      : state.kind === "failed"
        ? "clone failed"
        : state.kind === "uncloned"
          ? "not cloned"
          : null;
