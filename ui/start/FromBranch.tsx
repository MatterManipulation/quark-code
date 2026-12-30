// The branch on origin a worktree starts from, beside its repository: the
// default until the person picks another. Matter's popover owns placement,
// keys and focus return; past a few branches it opens on a search.
import { Button, Icon, ProblemNotice, SearchField } from "@matter/ui";
import { useEffect, useRef, useState } from "react";
import { Choice, useChoice } from "./choice.tsx";

/** Past this many branches, the menu opens on a search. */
const SEARCHED_FROM = 8;

/** The most branches drawn at once: thousands of them freeze the window. */
const DRAWN = 100;

/** The branches with `query` in their name: the one it names, then those it
 * starts, then the rest, each in the list's order. */
function matching(branches: readonly string[], query: string): readonly string[] {
  const words = query.trim().toLowerCase();
  if (words === "") return branches;
  const named: string[] = [];
  const started: string[] = [];
  const rest: string[] = [];
  for (const branch of branches) {
    const name = branch.toLowerCase();
    const at = name.indexOf(words);
    if (at < 0) continue;
    (name === words ? named : at === 0 ? started : rest).push(branch);
  }
  return [...named, ...started, ...rest];
}

export function FromBranch({
  branches,
  main,
  value,
  waiting,
  size,
  onChange,
}: {
  /** Origin's branches as last fetched, the default first. */
  branches: readonly string[];
  /** The default branch, when the clone has said which. */
  main: string | null;
  /** The branch the thread starts from now. */
  value: string;
  /** No branches read yet: shown, but not open to pick. */
  waiting: boolean;
  /** Beside small controls; left out, a form field's own height. */
  size?: "sm";
  onChange(branch: string): void;
}) {
  const { hand, open, setOpen, wrap, trigger, close, onKeyDown } = useChoice(waiting);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const searched = branches.length > SEARCHED_FROM;
  // Opened on its search, after Matter's popover lit the current branch.
  useEffect(() => {
    if (!open) return setQuery("");
    // In the hand a focus would raise the keyboard over the list.
    if (searched && !hand) search.current?.focus({ preventScroll: true });
  }, [open, searched, hand]);
  const found = matching(branches, query);
  // The chosen branch is always drawn: after the others, when it is past them.
  const chosen = found.indexOf(value);
  const shown = chosen < DRAWN ? found.slice(0, DRAWN) : [...found.slice(0, DRAWN - 1), value];
  const more = found.length - shown.length;
  const label = value === main ? `From ${value}, the default branch` : `From ${value}`;
  return (
    <span ref={wrap} className="matter-menu-field code-from">
      <button
        ref={trigger}
        type="button"
        className="matter-field matter-menu-button code-from-button"
        data-size={size}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={label}
        disabled={waiting}
        onClick={() => setOpen(!open)}
      >
        <span className="code-from-word">From</span>
        <span className="matter-menu-value">{value}</span>
        <Icon name="chevronDown" className="matter-menu-chevron" />
      </button>
      {open && (
        <Choice hand={hand} title="Start from" className="code-from-menu" close={close}>
          {searched && (
            <SearchField
              ref={search}
              label="Search branches"
              className="code-from-search"
              value={query}
              onValue={(words) => {
                setQuery(words);
                // The best match is the first: seen, though the chosen one was far down.
                if (list.current) list.current.scrollTop = 0;
              }}
              onKeyDown={(event) => {
                if (event.key !== "ArrowDown" && event.key !== "Enter") return;
                event.preventDefault();
                const first = list.current?.querySelector<HTMLElement>(":scope > button");
                if (event.key === "Enter") first?.click();
                else first?.focus();
              }}
            />
          )}
          <div
            ref={list}
            role="listbox"
            aria-label="Branches on origin"
            className="code-from-list"
            onKeyDown={(event) => {
              // Where not all are drawn, the search is how the others are reached.
              const first = event.currentTarget.firstElementChild;
              if (more === 0 || event.key !== "ArrowUp" || document.activeElement !== first)
                return onKeyDown(event);
              event.preventDefault();
              search.current?.focus();
            }}
          >
            {shown.map((name, at) => (
              <button
                key={name}
                type="button"
                role="option"
                aria-selected={name === value}
                aria-posinset={(name === value ? chosen : at) + 1}
                aria-setsize={found.length}
                className="matter-menu-item code-from-item"
                title={name}
                onClick={() => {
                  close();
                  if (name !== value) onChange(name);
                }}
              >
                <span className="matter-menu-check" aria-hidden="true">
                  {name === value && <Icon name="check" />}
                </span>
                <span className="matter-menu-name code-from-name">
                  <span className="code-from-branch code-truncate">{name}</span>
                  {name === main && <span className="code-from-default">default</span>}
                </span>
              </button>
            ))}
          </div>
          {shown.length === 0 && <p className="code-from-none">No branch matches.</p>}
          {more > 0 && (
            <p role="status" className="code-from-none">
              {more.toLocaleString()} more. Type to narrow them.
            </p>
          )}
        </Choice>
      )}
    </span>
  );
}

/** Why origin's branches couldn't be read, and reading them again: the
 * person fixes the cause (trusts the clone's settings) and tries again. */
export function FromProblem({
  problem,
  again,
}: {
  problem: { readonly message: string; readonly guidance?: string | undefined } | undefined;
  again: () => void;
}) {
  if (problem === undefined) return null;
  return (
    <div className="code-from-problem">
      <ProblemNotice problem={problem} />
      <Button size="sm" onClick={again}>
        Try again
      </Button>
    </div>
  );
}
