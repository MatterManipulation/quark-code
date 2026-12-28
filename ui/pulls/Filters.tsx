// Adapted from T3 Code (MIT, © T3 Tools Inc.):
// apps/web/src/components/pullRequest/{PullRequestListFilters,PullRequestCompactFilterMenu}.tsx
// and pullRequestListOptions.ts.
//
// The column's menus: Sort, Filters (State, Involvement, Author, Labels,
// Draft, Review, Checks, Host, Repository, with a pill counting those set)
// and Host. Author and Labels search: the rows read lead, then what the
// host finds as letters are typed (250 ms after the last). T3's Server and
// Project filters become Repository: Code has one machine and its clones.
import { useCall, useLive } from "@matter/sdk/window";
import {
  ActionMenu,
  Button,
  type MenuGroups,
  Pill,
  SearchField,
  Tooltip,
  useActionMenu,
  usePopover,
} from "@matter/ui";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Host, hostName } from "../../src/domain/hosts/repo.ts";
import { type ListSort, SORT_LABELS } from "../../src/domain/prs/list.ts";
import { listService } from "../../src/prs/list-service.ts";
import { repositoriesService } from "../../src/repositories/service.ts";
import { Glyph } from "../pr/glyphs.tsx";
import { labelColor } from "../pr/Pickers.tsx";
import {
  type AuthorFacet,
  authorChoices,
  filterCountOf,
  type LabelFacet,
  labelChoices,
} from "./logic.ts";
import type { PullsParams } from "./place.ts";

/** T3's `OPTION_SEARCH_DEBOUNCE_MS`. */
const SEARCH_WAIT_MS = 250;
/** T3's most labels a filter holds. */
const LABELS_AT_MOST = 10;

export const STATES = [
  ["all", "All"],
  ["open", "Open"],
  ["closed", "Closed"],
  ["merged", "Merged"],
] as const;
export const INVOLVEMENTS = [
  ["all", "All"],
  ["reviewing", "Reviewing"],
  ["authored", "Authored"],
] as const;
const DRAFTS = [
  [undefined, "All"],
  ["only", "Drafts only"],
  ["hide", "Hide drafts"],
] as const;
const REVIEWS = [
  [undefined, "All"],
  ["approved", "Approved"],
  ["changes-requested", "Changes requested"],
  ["review-required", "Review required"],
  ["none", "No reviews"],
] as const;
const CHECKS = [
  [undefined, "All"],
  ["passing", "Passing"],
  ["failing", "Failing"],
] as const;

type Change = (patch: Partial<PullsParams>) => void;

const choices = <V,>(
  options: readonly (readonly [V, string])[],
  current: V,
  pick: (value: V) => void,
) =>
  options.map(([value, label]) => ({
    kind: "choice" as const,
    label,
    checked: value === current,
    onSelect: () => pick(value),
  }));

const labelOf = <V,>(options: readonly (readonly [V, string])[], current: V) =>
  options.find(([value]) => value === current)?.[1] ?? "All";

/** T3's Sort menu: its seven orders. */
export function SortMenu({ sort, change }: { sort: ListSort; change: Change }) {
  const menu = useActionMenu();
  return (
    <>
      <Tooltip label={`Sort pull requests: ${SORT_LABELS[sort]}`}>
        <Button
          icon={<Glyph name="sort" />}
          aria-label={`Sort pull requests: ${SORT_LABELS[sort]}`}
          {...menu.button}
        >
          Sort
        </Button>
      </Tooltip>
      <ActionMenu
        menu={menu}
        label="Sort pull requests"
        groups={
          menu.open
            ? [
                (Object.keys(SORT_LABELS) as ListSort[]).map((value) => ({
                  kind: "choice" as const,
                  label: SORT_LABELS[value],
                  checked: value === sort,
                  onSelect: () => change({ sort: value }),
                })),
              ]
            : []
        }
      />
    </>
  );
}

/** Which host the list shows: both, or one; shown where Code has both. */
export function HostMenu({
  host,
  hosts,
  change,
  compact = false,
}: {
  host: Host | undefined;
  hosts: readonly Host[];
  change: Change;
  compact?: boolean;
}) {
  const menu = useActionMenu();
  if (hosts.length < 2) return null;
  const label = host === undefined ? "Filter by host" : `Filter by host: ${hostName(host)}`;
  return (
    <>
      <Tooltip label={label}>
        <Button
          size={compact ? "xs" : undefined}
          variant={compact ? "ghost" : undefined}
          icon={<Glyph name="plug" />}
          aria-label={label}
          {...menu.button}
        >
          {host === undefined ? "All" : compact ? hostName(host) : undefined}
        </Button>
      </Tooltip>
      <ActionMenu
        menu={menu}
        label="Filter by host"
        groups={
          menu.open
            ? [
                [
                  {
                    kind: "choice",
                    label: "All",
                    checked: host === undefined,
                    onSelect: () => change({ host: undefined }),
                  },
                  ...hosts.map((each) => ({
                    kind: "choice" as const,
                    label: hostName(each),
                    checked: host === each,
                    onSelect: () => change({ host: each }),
                  })),
                ],
              ]
            : []
        }
      />
    </>
  );
}

/** One of the condensed header's menus (T3's `PullRequestCompactFilterMenu`). */
export function CompactMenu<V extends string>({
  label,
  options,
  value,
  pick,
}: {
  label: string;
  options: readonly (readonly [V, string])[];
  value: V;
  pick: (value: V) => void;
}) {
  const menu = useActionMenu();
  return (
    <>
      <Button size="xs" variant="ghost" aria-label={label} {...menu.button}>
        {labelOf(options, value)}
        <Glyph name="chevronDown" />
      </Button>
      <ActionMenu
        menu={menu}
        label={label}
        groups={menu.open ? [choices(options, value, pick)] : []}
      />
    </>
  );
}

/** A picker's popover by the Filters button: a search and its choices. */
function Picker({
  anchor,
  label,
  close,
  query,
  setQuery,
  searchLabel,
  pending,
  failed,
  failedLabel,
  emptyLabel,
  empty,
  children,
}: {
  anchor: RefObject<HTMLElement | null>;
  label: string;
  close: () => void;
  query: string;
  setQuery: (query: string) => void;
  searchLabel: string;
  pending: boolean;
  failed: boolean;
  failedLabel: string;
  emptyLabel: string;
  /** No choice matches what was typed. */
  empty: boolean;
  children: React.ReactNode[];
}) {
  const popover = useRef<HTMLDivElement>(null);
  usePopover([anchor, popover], true, close, () => {
    close();
    (anchor.current as HTMLElement | null)?.focus();
  });
  // It opens after Filters, or ends at it where the column has no room after.
  const [end, setEnd] = useState(false);
  useLayoutEffect(() => {
    const node = popover.current;
    const column = node?.closest(".code-pulls-scroll");
    if (node && column)
      setEnd(node.getBoundingClientRect().right > column.getBoundingClientRect().right);
  }, []);
  return (
    <div
      ref={popover}
      data-end={end || undefined}
      className="code-pr-picker-pop code-pulls-picker"
      role="dialog"
      aria-label={label}
    >
      <SearchField
        autoFocus
        label={searchLabel}
        placeholder={searchLabel}
        value={query}
        onValue={setQuery}
      />
      <div className="code-pr-picker-list" role="listbox" aria-label={label}>
        {children}
        {(empty || (failed && !pending)) && (
          <p className="code-pr-picker-note">
            {pending ? "Searching…" : failed ? failedLabel : emptyLabel}
          </p>
        )}
      </div>
    </div>
  );
}

/** The choice the list is narrowed to, as stage 4's pickers mark it. */
const Chosen = () => (
  <span className="code-pr-picker-check" role="img" aria-label="Chosen">
    <Glyph name="check" />
  </span>
);

/** The host's choices for `query`, asked 250 ms after the last letter typed. */
const useHosted = (
  kind: "authors" | "labels",
  query: string,
  scope: Pick<PullsParams, "host" | "repositoryId">,
) => {
  const options = useCall(listService.options);
  const [found, setFound] = useState<{
    readonly query: string;
    readonly authors: readonly { login: string; name: string | null }[];
    readonly labels: readonly { name: string; color: string | null }[];
    readonly failed: boolean;
  } | null>(null);
  const { host, repositoryId } = scope;
  useEffect(() => {
    let current = true;
    const asked = query.trim().slice(0, 100);
    const timer = setTimeout(() => {
      void options
        .run({
          kind,
          query: asked,
          ...(host === undefined ? {} : { host }),
          ...(repositoryId === undefined ? {} : { repositoryId }),
        })
        .then((ran) => {
          if (!current) return;
          setFound(
            ran.ok
              ? {
                  query: asked,
                  authors: ran.value.authors,
                  labels: ran.value.labels,
                  failed: ran.value.failure !== null,
                }
              : { query: asked, authors: [], labels: [], failed: true },
          );
        });
    }, SEARCH_WAIT_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [kind, query, host, repositoryId, options.run]);
  // An answer for older words isn't shown: the list waits for the search to catch up.
  const settled = found !== null && found.query === query.trim().slice(0, 100);
  return { found: settled ? found : null, pending: !settled };
};

function AuthorPicker({
  anchor,
  params,
  facets,
  change,
  close,
}: {
  anchor: RefObject<HTMLElement | null>;
  params: PullsParams;
  facets: readonly AuthorFacet[];
  change: Change;
  close: () => void;
}) {
  const [query, setQuery] = useState("");
  const { found, pending } = useHosted("authors", query, params);
  const shown = authorChoices(facets, found?.authors ?? [], query);
  return (
    <Picker
      anchor={anchor}
      label="Author"
      close={close}
      query={query}
      setQuery={setQuery}
      searchLabel="Search authors"
      pending={pending}
      failed={found?.failed === true}
      failedLabel="Couldn't search authors on the host"
      emptyLabel="No authors found"
      empty={shown.length === 0}
    >
      {[
        <button
          key="anyone"
          type="button"
          role="option"
          aria-selected={params.author === undefined}
          className="code-pr-picker-row"
          onClick={() => {
            change({ author: undefined });
            close();
          }}
        >
          <span className="code-pr-picker-name code-truncate">Anyone</span>
          {params.author === undefined && <Chosen />}
        </button>,
        ...shown.map((author) => (
          <button
            key={author.login}
            type="button"
            role="option"
            aria-selected={params.author?.toLowerCase() === author.login.toLowerCase()}
            className="code-pr-picker-row"
            onClick={() => {
              change({ author: author.login });
              close();
            }}
          >
            <span className="code-pr-picker-name code-truncate">{author.login}</span>
            {author.name !== null && <span className="code-pr-muted">{author.name}</span>}
            {author.count > 0 && (
              <span className="code-pr-muted code-pulls-count">{author.count}</span>
            )}
            {params.author?.toLowerCase() === author.login.toLowerCase() && <Chosen />}
          </button>
        )),
      ]}
    </Picker>
  );
}

function LabelPicker({
  anchor,
  params,
  facets,
  change,
  close,
}: {
  anchor: RefObject<HTMLElement | null>;
  params: PullsParams;
  facets: readonly LabelFacet[];
  change: Change;
  close: () => void;
}) {
  const [query, setQuery] = useState("");
  const { found, pending } = useHosted("labels", query, params);
  const chosen = params.labels ?? [];
  const has = (name: string) => chosen.some((each) => each.toLowerCase() === name.toLowerCase());
  // The labels chosen always show, then the rows' that match, then the host's.
  const shown = labelChoices(
    [
      ...chosen
        .filter((name) => !facets.some((each) => each.name.toLowerCase() === name.toLowerCase()))
        .map((name) => ({ name, color: null, count: 0 })),
      ...facets,
    ],
    found?.labels ?? [],
    query,
  );
  return (
    <Picker
      anchor={anchor}
      label="Labels"
      close={close}
      query={query}
      setQuery={setQuery}
      searchLabel="Search labels"
      pending={pending}
      failed={found?.failed === true}
      failedLabel="Couldn't search labels on the host"
      emptyLabel="No labels found"
      empty={shown.length === 0}
    >
      {shown.map((label) => {
        const color = labelColor(label.color);
        const on = has(label.name);
        return (
          <button
            key={label.name}
            type="button"
            role="option"
            aria-selected={on}
            className="code-pr-picker-row"
            disabled={!on && chosen.length >= LABELS_AT_MOST}
            onClick={() =>
              change({
                labels: on
                  ? chosen.filter((each) => each.toLowerCase() !== label.name.toLowerCase())
                  : [...chosen, label.name],
              })
            }
          >
            <span className="code-pulls-check-box" data-on={on || undefined} aria-hidden="true">
              {on && <Glyph name="check" />}
            </span>
            <span
              className="code-pr-label-dot"
              style={color === null ? undefined : { background: color }}
              aria-hidden="true"
            />
            <span className="code-pr-picker-name code-truncate">{label.name}</span>
            {label.count > 0 && (
              <span className="code-pr-muted code-pulls-count">{label.count}</span>
            )}
          </button>
        );
      })}
    </Picker>
  );
}

/** T3's Filters menu, with the pill counting those set. */
export function FiltersMenu({
  params,
  change,
  hosts,
  authors,
  labels,
  phone,
}: {
  params: PullsParams;
  change: Change;
  hosts: readonly Host[];
  authors: readonly AuthorFacet[];
  labels: readonly LabelFacet[];
  /** On a phone the menu is the list's one button: the sort and Refresh are
   * in it too, and it is its sign alone. */
  phone?: { readonly sort: ListSort; readonly refresh: () => void } | undefined;
}) {
  const menu = useActionMenu();
  const repositories = useLive(repositoriesService.repositories);
  const [picking, setPicking] = useState<"author" | "labels" | null>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const count = filterCountOf(params);
  // On a phone the sort is in this menu too: away from its default, it counts.
  const phoneSet = count + (phone !== undefined && phone.sort !== "ready" ? 1 : 0);
  const state = params.state ?? "open";
  const involvement = params.involvement ?? "all";
  const repository = repositories.find((each) => each.id === params.repositoryId);
  const groups: MenuGroups = !menu.open
    ? []
    : [
        ...(phone === undefined
          ? []
          : [
              [
                {
                  kind: "submenu" as const,
                  label: `Sort: ${SORT_LABELS[phone.sort]}`,
                  groups: [
                    choices(
                      (Object.keys(SORT_LABELS) as ListSort[]).map(
                        (value) => [value, SORT_LABELS[value]] as const,
                      ),
                      phone.sort,
                      (value) => change({ sort: value }),
                    ),
                  ],
                },
              ],
            ]),
        [
          {
            kind: "submenu",
            label: `State: ${labelOf(STATES, state)}`,
            groups: [choices(STATES, state, (value) => change({ state: value }))],
          },
          {
            kind: "submenu",
            label: `Involvement: ${labelOf(INVOLVEMENTS, involvement)}`,
            groups: [choices(INVOLVEMENTS, involvement, (value) => change({ involvement: value }))],
          },
        ],
        [
          {
            label: `Author: ${params.author ?? "Anyone"}`,
            onSelect: () => setPicking("author"),
          },
          {
            label: `Labels: ${(params.labels?.length ?? 0) === 0 ? "Any" : `${params.labels?.length} selected`}`,
            onSelect: () => setPicking("labels"),
          },
          {
            kind: "submenu",
            label: `Draft: ${labelOf(DRAFTS, params.draft)}`,
            groups: [choices(DRAFTS, params.draft, (value) => change({ draft: value }))],
          },
          {
            kind: "submenu",
            label: `Review: ${labelOf(REVIEWS, params.review)}`,
            groups: [choices(REVIEWS, params.review, (value) => change({ review: value }))],
          },
          {
            kind: "submenu",
            label: `Checks: ${labelOf(CHECKS, params.checks)}`,
            groups: [choices(CHECKS, params.checks, (value) => change({ checks: value }))],
          },
        ],
        [
          ...(hosts.length > 1
            ? [
                {
                  kind: "submenu" as const,
                  label: `Host: ${params.host === undefined ? "All" : hostName(params.host)}`,
                  groups: [
                    choices(
                      [
                        [undefined, "All"] as const,
                        ...hosts.map((each) => [each, hostName(each)] as const),
                      ],
                      params.host,
                      (value) => change({ host: value }),
                    ),
                  ],
                },
              ]
            : []),
          {
            kind: "submenu",
            label: `Repository: ${repository?.title ?? "All repositories"}`,
            groups: [
              choices(
                [
                  [undefined, "All repositories"] as const,
                  ...repositories.map((each) => [each.id, each.title] as const),
                ],
                params.repositoryId,
                (value) => change({ repositoryId: value }),
              ),
            ],
          },
        ],
        ...(phone === undefined ? [] : [[{ label: "Refresh", onSelect: phone.refresh }]]),
      ];
  return (
    <span
      ref={anchor}
      className="code-pulls-filters"
      data-phone={phone === undefined ? undefined : true}
    >
      {phone === undefined ? (
        <Button icon={<Glyph name="filter" />} {...menu.button}>
          Filters
          {count > 0 && (
            <Pill size="xs" variant="accent" aria-label={`${count} set`}>
              {count}
            </Pill>
          )}
        </Button>
      ) : (
        <Button
          variant="ghost"
          className="code-pulls-filters-button"
          icon={<Glyph name="filter" />}
          aria-label={phoneSet > 0 ? `Filters, ${phoneSet} set` : "Filters"}
          // Something set: the list may be missing rows, and the button says so.
          active={menu.open || phoneSet > 0}
          {...menu.button}
        >
          {phoneSet > 0 ? (
            <span className="code-pulls-filters-count" aria-hidden="true">
              {phoneSet}
            </span>
          ) : undefined}
        </Button>
      )}
      <ActionMenu menu={menu} label="Filters" groups={groups} />
      {picking === "author" && (
        <AuthorPicker
          anchor={anchor}
          params={params}
          facets={authors}
          change={change}
          close={() => setPicking(null)}
        />
      )}
      {picking === "labels" && (
        <LabelPicker
          anchor={anchor}
          params={params}
          facets={labels}
          change={change}
          close={() => setPicking(null)}
        />
      )}
    </span>
  );
}
