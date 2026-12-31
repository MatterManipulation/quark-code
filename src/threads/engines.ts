// The engines the start box offers. An agent reads Matter's own `matter_engines`.
import { DEFAULT_CHOICE, MODEL_OPTION } from "@matter/sdk";
import type { Agents } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";

const OPTIONS_AT_ONCE = 4;
export const enginesFor = (agents: (typeof Agents)["Service"]) =>
  Effect.gen(function* () {
    const offered = yield* agents.engines;
    return yield* Effect.forEach(
      offered,
      ({ id, name }) =>
        agents.options(id).pipe(
          Effect.map(
            (options) => options.options.find((option) => option.id === MODEL_OPTION)?.values ?? [],
          ),
          // An engine that isn't set up offers no models; it can still be chosen.
          Effect.orElseSucceed(() => []),
          Effect.map((models) => ({
            engine: id,
            name,
            // The engine's own default is the engine chosen with no model.
            models: models
              .filter(({ value }) => value !== DEFAULT_CHOICE)
              .map(({ value, name }) => ({ value, name })),
          })),
        ),
      { concurrency: OPTIONS_AT_ONCE },
    );
  });
