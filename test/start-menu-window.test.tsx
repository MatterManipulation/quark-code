// @vitest-environment jsdom
import { act, useState } from "react";
import { afterEach, expect, test } from "vitest";
import type { EngineChoice } from "../src/threads/service.ts";
import { AlsoStartOn } from "../ui/start/AlsoStartOn.tsx";
import { targetsOf } from "../ui/start/targets.ts";
import { backend, button, drawn } from "./thread/window-testing.tsx";

const engines: readonly EngineChoice[] = [
  {
    engine: "claude",
    name: "Claude",
    models: [
      { value: "opus", name: "Opus 5.5" },
      { value: "fable", name: "Fable 5.2" },
      { value: "haiku", name: "Haiku 4.5" },
    ],
  },
  {
    engine: "codex",
    name: "Codex",
    models: [
      { value: "sol", name: "GPT 6.1 Sol" },
      { value: "terra", name: "GPT 6.1 Terra" },
      { value: "luna", name: "GPT 6 Luna" },
    ],
  },
];

function Picker() {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  return (
    <AlsoStartOn
      engines={engines}
      empty="No models"
      picked={picked}
      targets={targetsOf(engines, picked)}
      toggle={(key) =>
        setPicked((before) => {
          const next = new Set(before);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          return next;
        })
      }
    />
  );
}

let gone: (() => Promise<void>) | undefined;
afterEach(async () => {
  await gone?.();
  gone = undefined;
});

const press = async (key: string) =>
  act(async () =>
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })),
  );

test("the menu explains the separate threads without adding a keyboard stop", async () => {
  const window = await drawn(backend(() => ({ ok: true })).port, () => <Picker />);
  gone = window.gone;
  const trigger = button(window.element, "Run on another model");
  await act(async () => trigger?.click());
  const menu = window.element.querySelector('[role="menu"]');
  const description = document.getElementById(menu?.getAttribute("aria-describedby") ?? "");
  expect(description?.textContent).toMatch(/each model.*same message.*own thread/i);
  expect(description?.closest('[role^="menuitem"]')).toBeNull();
  expect(document.activeElement?.textContent).toBe("Opus 5.5");
  await press("ArrowDown");
  expect(document.activeElement?.textContent).toBe("Fable 5.2");
  await press("Home");
  expect(document.activeElement?.textContent).toBe("Opus 5.5");
  await press("Escape");
  expect(window.element.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test("the button names picked models in menu order and keeps the whole list in its tooltip", async () => {
  const window = await drawn(backend(() => ({ ok: true })).port, () => <Picker />);
  gone = window.gone;
  await act(async () => button(window.element, "Run on another model")?.click());
  for (const name of ["Fable 5.2", "Opus 5.5"])
    await act(async () => button(window.element, name)?.click());
  expect(button(window.element, "Also run on Opus 5.5, Fable 5.2")).toBeDefined();
  for (const name of ["Haiku 4.5", "GPT 6.1 Sol", "GPT 6.1 Terra", "GPT 6 Luna"])
    await act(async () => button(window.element, name)?.click());
  await press("Escape");
  const summary =
    "Also run on Opus 5.5, Fable 5.2, Haiku 4.5, GPT 6.1 Sol, GPT 6.1 Terra, GPT 6 Luna";
  expect(button(window.element, summary)).toBeDefined();
  await act(async () => {
    button(window.element, summary)?.blur();
    button(window.element, summary)?.focus();
  });
  expect(document.body.querySelector('[role="tooltip"]')?.textContent).toContain(summary);
  await act(async () => button(window.element, summary)?.click());
  const checked = [...window.element.querySelectorAll('[role="menuitemcheckbox"]')];
  expect(checked).toHaveLength(6);
  expect(checked.every((item) => item.getAttribute("aria-checked") === "true")).toBe(true);
  for (const item of checked) await act(async () => (item as HTMLButtonElement).click());
  expect(button(window.element, "Run on another model")).toBeDefined();
});
