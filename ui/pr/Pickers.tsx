// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/pullRequest/{PullRequestCandidatePicker,PullRequestReviewerPicker,PullRequestLabelPicker}.tsx
//
// The reviewer and label pickers: a search over who or what can be picked,
// read when the picker opens, and picks held until it closes. Then what
// differs from the host's latest is sent: reviewers taken back first (a host
// that keeps one reviewer takes the new one), labels put on first (the row
// is never empty between the writes), 25 at a time.
import { useCall } from "@matter/sdk/window";
import { Button, SearchField, Tooltip, usePopover } from "@matter/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { PrLabelCandidates, PrReviewerCandidates } from "../../src/domain/prs/detail.ts";
import { prService } from "../../src/prs/service.ts";
import { useFloat } from "../floating.ts";
import { Glyph, type GlyphName } from "./glyphs.tsx";
import { batches, isSelected, type Selection, selectionChanges, toggleSelection } from "./logic.ts";
import { usePrScope } from "./scope.ts";

type Candidate = PrReviewerCandidates["candidates"][number];
type Label = PrLabelCandidates["candidates"][number];

/** The picker's frame: its button, and the popover with its search and rows. */
function CandidatePicker<T>({
  icon,
  label,
  allowed,
  disabledReason,
  open,
  setOpen,
  query,
  setQuery,
  searchLabel,
  pending,
  error,
  candidates,
  emptyLabel,
  noMatchLabel,
  errorLabel,
  truncatedLabel,
  keyOf,
  onPick,
  children,
}: {
  icon: GlyphName;
  label: string;
  allowed: boolean;
  disabledReason: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  query: string;
  setQuery: (query: string) => void;
  searchLabel: string;
  pending: boolean;
  error: string | null;
  candidates: readonly T[];
  emptyLabel: string;
  noMatchLabel: string;
  errorLabel: string;
  truncatedLabel: string | null;
  keyOf: (candidate: T) => string;
  onPick: (candidate: T) => void;
  children: (candidate: T) => ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  usePopover(
    [button, popover],
    open,
    () => setOpen(false),
    () => {
      setOpen(false);
      button.current?.focus();
    },
  );
  useEffect(() => setActive(0), [query]);
  useFloat(popover, button, open);
  if (!allowed)
    return (
      <Tooltip label={disabledReason}>
        <Button
          size="xs"
          variant="ghost"
          aria-disabled="true"
          aria-label={label}
          icon={<Glyph name={icon} />}
        />
      </Tooltip>
    );
  return (
    <span className="code-pr-picker">
      <Tooltip label={label}>
        <Button
          ref={button}
          size="xs"
          variant="ghost"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          icon={<Glyph name={icon} />}
          onClick={() => setOpen(!open)}
        />
      </Tooltip>
      {open && (
        <div
          ref={popover}
          popover="manual"
          className="code-pr-picker-pop code-float"
          role="dialog"
          aria-label={label}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setActive((at) =>
                candidates.length === 0 ? 0 : (at + step + candidates.length) % candidates.length,
              );
            } else if (event.key === "Enter") {
              const candidate = candidates[active];
              if (candidate !== undefined) {
                event.preventDefault();
                onPick(candidate);
              }
            }
          }}
        >
          <SearchField autoFocus label={searchLabel} value={query} onValue={setQuery} />
          <div
            className="code-pr-picker-list"
            role="listbox"
            aria-label={label}
            aria-multiselectable="true"
          >
            {pending ? (
              <div
                className="code-pr-ghost-people"
                role="status"
                aria-busy="true"
                aria-label="Searching…"
              >
                {[0, 1, 2, 3].map((row) => (
                  <span key={row} className="code-pr-ghost-row">
                    <span className="code-pr-ghost-dot" />
                    <span className="code-pr-ghost-bar" />
                  </span>
                ))}
              </div>
            ) : error !== null ? (
              <p className="code-pr-picker-note">
                {errorLabel} {error}
              </p>
            ) : candidates.length === 0 ? (
              <p className="code-pr-picker-note">{query.length > 0 ? noMatchLabel : emptyLabel}</p>
            ) : (
              candidates.map((candidate, index) => (
                <button
                  key={keyOf(candidate)}
                  type="button"
                  role="option"
                  aria-selected={index === active}
                  className="code-pr-picker-row"
                  data-active={index === active || undefined}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => onPick(candidate)}
                >
                  {children(candidate)}
                </button>
              ))
            )}
            {truncatedLabel !== null && !pending && (
              <p className="code-pr-picker-note">{truncatedLabel}</p>
            )}
          </div>
        </div>
      )}
    </span>
  );
}

const refused = (problem: { message: string } | undefined) =>
  problem?.message ?? "The host refused it.";

/** Request a review: the people with access, and teams already asked. */
export function ReviewerPicker({ onSaid }: { onSaid: (words: string | null) => void }) {
  const { at, detail } = usePrScope();
  const allowed =
    detail.capabilities.reviewers.request && detail.viewer.permissions.requestReviewers;
  const searchable = detail.capabilities.reviewers.searchCandidates === true;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Selection<Candidate>>(new Map());
  const listed = useCall(prService.reviewerCandidates);
  const searched = useCall(prService.reviewerCandidates, { latest: true });
  const request = useCall(prService.requestReviewers);
  const [loaded, setLoaded] = useState<PrReviewerCandidates | null>(null);
  const [found, setFound] = useState<{ query: string; list: PrReviewerCandidates } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { run: list } = listed;
  // Read when it opens: who has access changes rarely, but who is asked doesn't.
  useEffect(() => {
    if (!open) return;
    setError(null);
    void list(at).then((ran) => {
      if (ran.ok) setLoaded(ran.value);
      else if ("problem" in ran) setError(refused(ran.problem));
    });
  }, [open, list, at]);
  // Past the first hundred, the host is asked, 250 ms after typing stops.
  const { run: search } = searched;
  const wanted = query.trim();
  const asksHost = open && searchable && loaded?.truncated === true && wanted.length > 0;
  useEffect(() => {
    if (!asksHost) return;
    const timer = setTimeout(
      () =>
        void search({ ...at, search: wanted }).then((ran) => {
          if (ran.ok) setFound({ query: wanted, list: ran.value });
        }),
      250,
    );
    return () => clearTimeout(timer);
  }, [asksHost, wanted, search, at]);
  const needle = wanted.toLowerCase();
  const host = found?.query === wanted ? found.list.candidates : [];
  const known = new Set((loaded?.candidates ?? []).map((each) => `${each.kind}:${each.id}`));
  const candidates = [
    ...(loaded?.candidates ?? []).filter(
      (each) =>
        needle === "" ||
        each.name.toLowerCase().includes(needle) ||
        each.id.toLowerCase().includes(needle),
    ),
    ...host.filter((each) => !known.has(`${each.kind}:${each.id}`)),
  ];
  const truncated =
    loaded?.truncated !== true
      ? null
      : !searchable
        ? "This repository has more people with access than are listed here. Ask for the rest on the host."
        : found?.query === wanted && found.list.truncated
          ? "More people match than the host returned. Keep typing to narrow it down."
          : "This repository has more people with access than are listed here. Search to find them.";
  const close = (next: boolean) => {
    setOpen(next);
    if (next) return;
    const latest = [...(loaded?.candidates ?? []), ...(found?.list.candidates ?? [])];
    const { add, remove } = selectionChanges(
      draft,
      (key, person) =>
        latest.find((each) => `${each.kind}:${each.id}` === key)?.requested ?? person.requested,
    );
    setDraft(new Map());
    setQuery("");
    void (async () => {
      onSaid(null);
      for (const [people, requested] of [
        [remove, false],
        [add, true],
      ] as const)
        for (const batch of batches(people)) {
          const ran = await request.run({
            ...at,
            reviewers: batch.map(({ id, kind }) => ({ id, kind })),
            requested,
          });
          if (!ran.ok && "problem" in ran) {
            const names = batch.map((each) => each.name).join(", ");
            onSaid(
              `${requested ? `Could not ask ${names} for a review` : `Could not take back the review request to ${names}`}. ${refused(ran.problem)}`,
            );
          }
        }
    })();
  };
  return (
    <CandidatePicker
      icon="userPlus"
      label="Request a review"
      allowed={allowed}
      disabledReason="Asking someone to review needs write access on this repository"
      open={open}
      setOpen={close}
      query={query}
      setQuery={setQuery}
      searchLabel="Search people with access"
      pending={
        (loaded === null && error === null) ||
        (asksHost && candidates.length === 0 && found?.query !== wanted)
      }
      error={loaded === null ? error : null}
      candidates={candidates}
      emptyLabel="Nobody else has access to this repository."
      noMatchLabel="Nobody with access matches that."
      errorLabel="The people with access could not be read."
      truncatedLabel={truncated}
      keyOf={(each) => `${each.kind}:${each.id}`}
      onPick={(each) =>
        setDraft((current) =>
          toggleSelection(current, `${each.kind}:${each.id}`, each, each.requested),
        )
      }
    >
      {(each) => (
        <>
          <span className="code-pr-picker-name code-truncate">{each.name}</span>
          {each.kind === "team" && <span className="code-pr-muted">team</span>}
          {isSelected(draft, `${each.kind}:${each.id}`, each.requested) && (
            <span className="code-pr-picker-check" role="img" aria-label="Already asked">
              <Glyph name="check" />
            </span>
          )}
        </>
      )}
    </CandidatePicker>
  );
}

/** A label's colour, as the host gives it: six hex digits, or none. */
export const labelColor = (color: string | null) =>
  color !== null && /^[0-9a-f]{6}$/i.test(color) ? `#${color}` : null;

/** Change labels: the repository's labels, those on it ticked. */
export function LabelPicker({ onSaid }: { onSaid: (words: string | null) => void }) {
  const { at, detail } = usePrScope();
  const allowed = detail.viewer.permissions.labels !== false;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Selection<Label>>(new Map());
  const listed = useCall(prService.labelCandidates);
  const set = useCall(prService.setLabels);
  const [loaded, setLoaded] = useState<PrLabelCandidates | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { run: list } = listed;
  useEffect(() => {
    if (!open) return;
    setError(null);
    void list(at).then((ran) => {
      if (ran.ok) setLoaded(ran.value);
      else if ("problem" in ran) setError(refused(ran.problem));
    });
  }, [open, list, at]);
  const needle = query.trim().toLowerCase();
  const candidates = (loaded?.candidates ?? []).filter(
    (each) =>
      needle === "" ||
      each.name.toLowerCase().includes(needle) ||
      (each.description ?? "").toLowerCase().includes(needle),
  );
  const close = (next: boolean) => {
    setOpen(next);
    if (next) return;
    const latest = loaded?.candidates ?? [];
    const { add, remove } = selectionChanges(
      draft,
      (name, label) => latest.find((each) => each.name === name)?.applied ?? label.applied,
    );
    setDraft(new Map());
    setQuery("");
    void (async () => {
      onSaid(null);
      for (const [labels, applied] of [
        [add, true],
        [remove, false],
      ] as const)
        for (const batch of batches(labels)) {
          const names = batch.map((each) => each.name);
          const ran = await set.run({ ...at, names, applied });
          if (!ran.ok && "problem" in ran)
            onSaid(
              `${applied ? `Could not put ${names.join(", ")} on` : `Could not take ${names.join(", ")} off`}. ${refused(ran.problem)}`,
            );
        }
    })();
  };
  return (
    <CandidatePicker
      icon="tag"
      label="Change labels"
      allowed={allowed}
      disabledReason="Changing labels needs triage access on this repository"
      open={open}
      setOpen={close}
      query={query}
      setQuery={setQuery}
      searchLabel="Search labels"
      pending={loaded === null && error === null}
      error={loaded === null ? error : null}
      candidates={candidates}
      emptyLabel="This repository has no labels."
      noMatchLabel="No label matches that."
      errorLabel="The labels could not be read."
      truncatedLabel={
        loaded?.truncated === true
          ? "This repository has more labels than are listed here. Apply the rest on the host."
          : null
      }
      keyOf={(each) => each.name}
      onPick={(each) =>
        setDraft((current) => toggleSelection(current, each.name, each, each.applied))
      }
    >
      {(each) => {
        const color = labelColor(each.color);
        return (
          <>
            <span
              className="code-pr-label-dot"
              aria-hidden="true"
              style={color === null ? undefined : { background: color }}
            />
            <span className="code-pr-picker-name code-truncate">
              {each.name}
              {each.description && <span className="code-pr-muted"> · {each.description}</span>}
            </span>
            {isSelected(draft, each.name, each.applied) && (
              <span className="code-pr-picker-check" role="img" aria-label="Applied">
                <Glyph name="check" />
              </span>
            )}
          </>
        );
      }}
    </CandidatePicker>
  );
}
