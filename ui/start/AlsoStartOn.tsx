// More engines or models for the same first message, a thread each. Matter's
// popover owns placement, keyboard navigation and focus return.
import { AgentIcon, Icon, Tooltip } from "@matter/ui";
import { useId } from "react";
import type { EngineChoice, Target } from "../../src/threads/service.ts";
import { Choice, useChoice } from "./choice.tsx";
import { choicesOf, targetWords } from "./targets.ts";

export function AlsoStartOn({
  engines,
  picked,
  targets,
  toggle,
  empty,
}: {
  engines: readonly EngineChoice[];
  /** What the menu says while it has no engine to list: reading them, or why not. */
  empty: string;
  picked: ReadonlySet<string>;
  targets: readonly Target[];
  toggle(key: string): void;
}) {
  const ready = engines.filter((engine) => engine.models.length > 0);
  const { hand, open, setOpen, wrap, trigger, close, onKeyDown } = useChoice();
  const description = useId();
  const names = targets.map(
    (target) =>
      engines
        .find((engine) => engine.engine === target.engine)
        ?.models.find((model) => model.value === target.model)?.name ??
      targetWords(engines, target),
  );
  // Not "also start on": the same task on another model, never more repositories.
  const summary = names.length === 0 ? "Run on another model" : `Also run on ${names.join(", ")}`;
  const hint = "Send the same message to each selected model in its own thread";
  return (
    <span ref={wrap} className="matter-menu-field code-also">
      <Tooltip label={names.length === 0 ? hint : `${summary}. ${hint}`}>
        <button
          ref={trigger}
          type="button"
          className="matter-menu-button code-also-button"
          aria-label={summary}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span className="matter-menu-value">{summary}</span>
          <Icon name="chevronDown" className="code-icon-small matter-menu-chevron" />
        </button>
      </Tooltip>
      {open && (
        <Choice hand={hand} title="Run on another model" className="code-also-menu" close={close}>
          <div
            role="menu"
            aria-label="Run on another model"
            aria-describedby={description}
            className="code-also-list"
            onKeyDown={onKeyDown}
          >
            <p id={description} className="code-also-description">
              Each model you pick gets the same message in its own thread.
            </p>
            {ready.length === 0 && <p className="code-also-empty">{empty}</p>}
            {ready.map((engine) => (
              // biome-ignore lint/a11y/useSemanticElements: a menu's group of items is ARIA's role="group", as in Matter's own picker; a fieldset is a form's
              <div
                key={engine.engine}
                role="group"
                aria-label={engine.name}
                className="code-also-group"
              >
                <span className="code-also-heading" aria-hidden="true">
                  <AgentIcon engine={engine.engine} />
                  {engine.name}
                </span>
                {choicesOf([engine]).map((choice) => {
                  const checked = picked.has(choice.key);
                  const name = choice.label.slice(engine.name.length + 3);
                  return (
                    <button
                      key={choice.key}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={checked}
                      className="matter-menu-item"
                      title={choice.label}
                      onClick={() => toggle(choice.key)}
                    >
                      <span className="matter-menu-check" aria-hidden="true">
                        {checked && <Icon name="check" className="code-icon-small" />}
                      </span>
                      <span className="matter-menu-name">{name}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </Choice>
      )}
    </span>
  );
}
