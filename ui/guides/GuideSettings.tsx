// Settings → Review guides: the engine and model a guide's writer runs on,
// and the person's instructions for guides, one for every repository (T3's
// review guide model and `reviewGuideInstructions`, which T3 keeps per
// project; Code's settings are the person's). None chosen, the writer runs on
// the person's own engine and its model.
import { useCall, useLive, useRead } from "@matter/sdk/window";
import { MenuField, SettingRow, SettingsCard, TextAreaField } from "@matter/ui";
import { useEffect, useState } from "react";
import { guidesService } from "../../src/guides/service.ts";
import type { GuideSettings as Values } from "../../src/guides/shapes.ts";
import { threadsService } from "../../src/threads/service.ts";

const DEFAULT = "default";

export function GuideSettings() {
  const values = useLive(guidesService.settings);
  const engines = useRead(threadsService.engines);
  const set = useCall(guidesService.setSettings);
  const offered = engines.kind === "ready" ? engines.value : [];
  const save = (next: Values) => void set.run({ settings: next });
  const writer = values.writer;
  const engine = offered.find((each) => each.engine === writer?.engine);
  const [instructions, setInstructions] = useState(values.instructions);
  // What another window or a reset saved shows here, unless it is being typed over.
  useEffect(() => setInstructions(values.instructions), [values.instructions]);
  return (
    <SettingsCard>
      <SettingRow
        name="Engine"
        description="The agent that writes a pull request's review guide."
        {...(set.problem === undefined ? {} : { note: set.problem.message })}
      >
        <MenuField
          size="sm"
          label="Review guide engine"
          value={writer?.engine ?? DEFAULT}
          options={[
            { value: DEFAULT, label: "Matter's default" },
            ...offered.map((each) => ({ value: each.engine, label: each.name })),
          ]}
          onChange={(value) => {
            const chosen = offered.find((each) => each.engine === value);
            save({ ...values, writer: chosen === undefined ? null : { engine: chosen.engine } });
          }}
        />
      </SettingRow>
      <SettingRow name="Model" description="The model it writes with.">
        <MenuField
          size="sm"
          label="Review guide model"
          disabled={writer === null}
          value={writer?.model ?? DEFAULT}
          options={[
            { value: DEFAULT, label: "The engine's default" },
            ...(engine?.models ?? []).map((model) => ({ value: model.value, label: model.name })),
          ]}
          onChange={(value) => {
            if (writer === null) return;
            save({
              ...values,
              writer:
                value === DEFAULT
                  ? { engine: writer.engine }
                  : { engine: writer.engine, model: value },
            });
          }}
        />
      </SettingRow>
      <SettingRow
        name="Guide instructions"
        description="What every guide follows: tone, emphasis, what to dwell on or skip."
        stacked
      >
        <TextAreaField
          aria-label="Guide instructions"
          rows={4}
          maxLength={20_000}
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
          onBlur={() => {
            if (instructions !== values.instructions) save({ ...values, instructions });
          }}
        />
      </SettingRow>
    </SettingsCard>
  );
}
