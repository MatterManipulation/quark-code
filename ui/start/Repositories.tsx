// Where a new thread starts: no repository, one, or several at once, each
// with a worktree of its own. A searchable list that stays open while the
// person ticks repositories; the names' shared start is said once above
// them. One still cloning or not cloned is picked alone: its clone holds the
// send. Matter's popover owns placement, keys and focus return.
import { Icon, SearchField, usePopoverMenu } from "@matter/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { sharedPrefix, splitName } from "../git/switcher.ts";
import { Choice } from "./choice.tsx";

/** Past this many repositories, the menu opens on a search. */
const SEARCHED_FROM = 8;

export interface RepositoryChoice<Id extends string> {
  readonly id: Id;
  readonly title: string;
  /** How its clone stands, when it isn't there yet: picked alone. */
  readonly cloning: string | null;
}

/** The choices whose title holds `query`, any case; all while it is empty. */
export const matching = <Id extends string>(
  choices: readonly RepositoryChoice<Id>[],
  query: string,
): readonly RepositoryChoice<Id>[] => {
  const needle = query.trim().toLowerCase();
  return needle === ""
    ? choices
    : choices.filter((each) => each.title.toLowerCase().includes(needle));
};

/** The button's words: none, the one, or how many. */
export const repositoriesWords = (titles: readonly string[]): string =>
  titles.length === 0
    ? "No repository"
    : titles.length === 1
      ? (titles[0] ?? "")
      : `${titles.length} repositories`;

/** `picked` with `id` ticked or unticked: one not cloned goes alone, and
 * ticking another drops it. */
export const toggled = <Id extends string>(
  picked: readonly Id[],
  id: Id,
  choices: readonly RepositoryChoice<Id>[],
): Id[] => {
  if (picked.includes(id)) return picked.filter((each) => each !== id);
  const alone = (one: Id) => choices.find((each) => each.id === one)?.cloning != null;
  if (alone(id)) return [id];
  return [...picked.filter((each) => !alone(each)), id];
};

export function Repositories<Id extends string>({
  choices,
  picked,
  onChange,
}: {
  choices: readonly RepositoryChoice<Id>[];
  /** The repositories ticked, the first the one Code starts in first. */
  picked: readonly Id[];
  onChange(next: Id[]): void;
}) {
  const { open, setOpen, wrap, trigger, close, onKeyDown } = usePopoverMenu();
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const searched = choices.length > SEARCHED_FROM;
  useEffect(() => {
    if (!open) return setQuery("");
    if (searched) search.current?.focus({ preventScroll: true });
  }, [open, searched]);
  const titles = picked.flatMap((id) => choices.find((each) => each.id === id)?.title ?? []);
  const words = repositoriesWords(titles);
  const prefix = sharedPrefix(choices.map((each) => each.title));
  const shown = matching(choices, query);
  return (
    <span ref={wrap} className="matter-menu-field code-repos">
      <button
        ref={trigger}
        type="button"
        className="matter-field matter-menu-button"
        data-size="sm"
        aria-label={titles.length > 1 ? `${words}: ${titles.join(", ")}` : `Repository: ${words}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={titles.length > 1 ? titles.join(", ") : undefined}
        onClick={() => setOpen(!open)}
      >
        <span className="matter-menu-value">{words}</span>
        <Icon name="chevronDown" className="matter-menu-chevron" />
      </button>
      {open && (
        <div className="matter-menu code-repos-menu">
          {searched && (
            <SearchField
              ref={search}
              label="Search repositories"
              className="code-from-search"
              value={query}
              onValue={setQuery}
              onKeyDown={(event) => {
                if (event.key !== "ArrowDown") return;
                event.preventDefault();
                wrap.current?.querySelector<HTMLElement>(".code-repos-list > button")?.focus();
              }}
            />
          )}
          <div
            role="menu"
            aria-label="Repositories"
            className="code-repos-list"
            onKeyDown={onKeyDown}
          >
            <button
              type="button"
              role="menuitemradio"
              aria-checked={picked.length === 0}
              className="matter-menu-item"
              onClick={() => {
                close();
                onChange([]);
              }}
            >
              <span className="matter-menu-check" aria-hidden="true">
                {picked.length === 0 && <Icon name="check" />}
              </span>
              <span className="matter-menu-name">No repository</span>
            </button>
            {prefix !== "" && (
              <p className="code-repos-prefix" aria-hidden="true">
                {prefix}…
              </p>
            )}
            {shown.map((each) => {
              const checked = picked.includes(each.id);
              const { own } = splitName(each.title, prefix);
              return (
                <button
                  key={each.id}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={checked}
                  aria-label={
                    each.cloning === null ? each.title : `${each.title} (${each.cloning})`
                  }
                  className="matter-menu-item code-repos-item"
                  title={each.title}
                  onClick={() => onChange(toggled(picked, each.id, choices))}
                >
                  <span className="matter-menu-check" aria-hidden="true">
                    {checked && <Icon name="check" />}
                  </span>
                  <span className="matter-menu-name code-repos-name">
                    {own}
                    {each.cloning !== null && (
                      <span className="code-repos-cloning">{each.cloning}</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
          {shown.length === 0 && <p className="code-from-none">No repository matches.</p>}
        </div>
      )}
    </span>
  );
}

/** On a phone, the same choices as rows in the room above the box: a press
 * picks one alone; the sign at a row's end adds it to those picked, or puts a
 * picked one away while several are; No repository after them; and Clone
 * repository… last. A row not cloned yet says how its clone stands. The
 * picked one is brought into view as the page opens. Past SEARCHED_FROM, a
 * search heads the rows, as in the menu, but takes no focus: that would
 * raise the keyboard. One the search hides stays picked. */
export function RepositoryRows<Id extends string>({
  choices,
  picked,
  onChange,
  clone,
}: {
  choices: readonly RepositoryChoice<Id>[];
  /** The repositories ticked, the first the one Code starts in first. */
  picked: readonly Id[];
  onChange(next: Id[]): void;
  /** Clone repository…'s row, none while its address is open. */
  clone: ReactNode;
}) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>('[aria-pressed="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, []);
  const [query, setQuery] = useState("");
  const searched = choices.length > SEARCHED_FROM;
  const shown = searched ? matching(choices, query) : choices;
  const several = picked.length > 1;
  return (
    <>
      {searched && (
        <SearchField
          label="Search repositories"
          className="code-start-search"
          value={query}
          onValue={setQuery}
        />
      )}
      <ul ref={list} className="code-start-rows" aria-label="Repositories">
        {searched && shown.length === 0 && (
          <li className="code-start-row code-start-row-nomatch">No repository matches.</li>
        )}
        {shown.map((each) => {
          const checked = picked.includes(each.id);
          // Added beside the others, or put away from them; one not cloned goes alone.
          const sign =
            each.cloning !== null
              ? null
              : checked
                ? several
                  ? { label: `Put ${each.title} away`, icon: "close" as const }
                  : null
                : picked.length > 0
                  ? { label: `Add ${each.title}`, icon: "add" as const }
                  : null;
          return (
            <li key={each.id} className="code-start-row" data-picked={checked || undefined}>
              <button
                type="button"
                aria-pressed={checked}
                aria-label={each.cloning === null ? each.title : `${each.title} (${each.cloning})`}
                className="code-start-row-pick"
                title={each.title}
                onClick={() => onChange([each.id])}
              >
                <span className="code-start-row-name">{each.title}</span>
                {each.cloning !== null && (
                  <span className="code-start-row-state">{each.cloning}</span>
                )}
                {checked && <Icon name="check" className="code-start-row-check" />}
              </button>
              {sign !== null && (
                <button
                  type="button"
                  className="code-start-row-add"
                  aria-label={sign.label}
                  title={sign.label}
                  onClick={() => onChange(toggled(picked, each.id, choices))}
                >
                  <Icon name={sign.icon} />
                </button>
              )}
            </li>
          );
        })}
        <li className="code-start-row" data-picked={picked.length === 0 || undefined}>
          <button
            type="button"
            aria-pressed={picked.length === 0}
            className="code-start-row-pick code-start-row-none"
            onClick={() => onChange([])}
          >
            <span className="code-start-row-name">No repository</span>
            {picked.length === 0 && <Icon name="check" className="code-start-row-check" />}
          </button>
        </li>
        {clone}
      </ul>
    </>
  );
}

/** In the hand, the repositories picked as a chip over the box: a press opens
 * the rows in a sheet, where one picked closes it, and one added beside the
 * others keeps it open. */
export function RepositoryChip<Id extends string>({
  choices,
  picked,
  onChange,
  clone,
}: Omit<Parameters<typeof RepositoryRows<Id>>[0], "clone"> & {
  /** Clone repository…'s row, whose press puts the sheet away first. */
  clone: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const titles = picked.flatMap((id) => choices.find((each) => each.id === id)?.title ?? []);
  const words = repositoriesWords(titles);
  return (
    <>
      <button
        type="button"
        className="matter-field matter-menu-button"
        aria-label={`Repository: ${words}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span className="matter-menu-value">{words}</span>
        <Icon name="chevronDown" className="matter-menu-chevron" />
      </button>
      {open && (
        <Choice hand title="Work in" className="" close={() => setOpen(false)}>
          <RepositoryRows
            choices={choices}
            picked={picked}
            onChange={(next) => {
              onChange(next);
              // One alone, or none, is the choice made.
              if (next.length < 2 && picked.length < 2) setOpen(false);
            }}
            clone={clone(() => setOpen(false))}
          />
        </Choice>
      )}
    </>
  );
}
