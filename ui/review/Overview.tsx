// Changes in a thread on several repositories: the overview above the diff
// (each changed repository's files, lines and how many are viewed, with its
// state mark), and each repository's header, which stays in view while its
// files scroll, with arrows to the one before and after.
import { Button, Tooltip } from "@matter/ui";
import { useContext, useState } from "react";
import type { Comparison, DiffFile } from "../../src/domain/diffs/shapes.ts";
import type { ThreadId } from "../../src/stored/ids.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { Lines, MarkOf } from "../git/Mark.tsx";
import type { Mark } from "../git/switcher.ts";
import { FileChooser } from "./FileJump.tsx";
import type { View } from "./Sections.tsx";
import { filesWords, foldWords, OVERVIEW_ROWS } from "./stat.ts";
import { useStat } from "./use-stat.ts";

/** A changed repository as the overview and its section's header name it. */
export interface Changed {
  readonly membershipId: string;
  readonly own: string;
  readonly title: string;
  readonly branch: string | null;
  /** None while its changes are still being read. */
  readonly comparison: Comparison | undefined;
}

/** Where a repository's section starts, for the overview and the arrows to
 * take the view there. Looked up within the panel, never the document: two
 * windows on one thread draw the same sections. */
export const sectionAnchor = (membershipId: string) => `code-section-${membershipId}`;

/** Takes the view to a repository's section, its header at the top, and
 * the focus there too unless it stays where the person picked it. Gives its
 * first file, for the file chooser to name. */
export const jumpTo = (
  from: Element | null,
  membershipId: string,
  focus = true,
): HTMLElement | null => {
  const panel = from?.closest(".code-review-sections") ?? from;
  const section = panel?.querySelector<HTMLElement>(
    `[data-section="${CSS.escape(sectionAnchor(membershipId))}"]`,
  );
  section?.scrollIntoView({ block: "start" });
  if (focus)
    section?.querySelector<HTMLElement>(".code-section-head")?.focus({ preventScroll: true });
  return section?.querySelector<HTMLElement>("[data-anchor]") ?? null;
};

export function Overview({
  threadId,
  changed,
  unchanged,
  setup,
  chosen,
  marks,
  view,
  isViewed,
}: {
  threadId: ThreadId;
  changed: readonly Changed[];
  unchanged: number;
  /** Those whose setup waits on the person. */
  setup: number;
  chosen: string | undefined;
  marks: Readonly<Record<string, Mark>>;
  view: View;
  isViewed(repository: string, file: DiffFile): boolean;
}) {
  const [open, setOpen] = useState(false);
  const rows = open ? changed : changed.slice(0, OVERVIEW_ROWS);
  const fold = foldWords(changed.length - rows.length, unchanged, setup);
  return (
    <section className="code-overview" aria-label="Changed repositories">
      {rows.map((each) => (
        <OverviewRow
          key={each.membershipId}
          threadId={threadId}
          changed={each}
          chosen={each.membershipId === chosen}
          mark={marks[each.membershipId] ?? null}
          view={view}
          isViewed={isViewed}
        />
      ))}
      {fold !== null &&
        (changed.length > rows.length ? (
          <button type="button" className="code-overview-fold" onClick={() => setOpen(true)}>
            {fold}
          </button>
        ) : (
          <p className="code-overview-fold">{fold}</p>
        ))}
    </section>
  );
}

function OverviewRow({
  threadId,
  changed,
  chosen,
  mark,
  view,
  isViewed,
}: {
  threadId: ThreadId;
  changed: Changed;
  chosen: boolean;
  mark: Mark;
  view: View;
  isViewed(repository: string, file: DiffFile): boolean;
}) {
  const { stat } = useStat(threadId, changed.comparison, view, (file) =>
    isViewed(changed.comparison?.repository ?? "", file),
  );
  const share = stat === undefined || stat.files === 0 ? 0 : stat.viewed / stat.files;
  const { moved } = useContext(FileChooser);
  return (
    <button
      type="button"
      className="code-overview-row"
      data-chosen={chosen || undefined}
      title={changed.title}
      aria-label={`${changed.title}: go to its changes`}
      onClick={(event) => moved(jumpTo(event.currentTarget, changed.membershipId))}
    >
      <span className="code-overview-name">
        <span className="code-overview-own">{changed.own}</span>
        <span className="code-overview-files">
          {stat === undefined ? "" : `· ${filesWords(stat)}`}
        </span>
      </span>
      <span className="code-overview-stat">
        {stat !== undefined && <Lines additions={stat.additions} deletions={stat.deletions} />}
      </span>
      <span className="code-overview-viewed">
        <span className="code-overview-bar" aria-hidden="true">
          <span style={{ width: `${Math.round(share * 100)}%` }} />
        </span>
        <span className="code-overview-count">
          {stat === undefined ? "" : `${stat.viewed} / ${stat.files}`}
        </span>
      </span>
      <span className="code-overview-mark">
        <MarkOf mark={mark} />
      </span>
    </button>
  );
}

/** A repository's header over its files: its name and branch, how many of
 * its files are viewed, and the arrows to the repository before and after. */
export function SectionHead({
  threadId,
  changed,
  view,
  isViewed,
  previous,
  next,
}: {
  threadId: ThreadId;
  changed: Changed;
  view: View;
  isViewed(repository: string, file: DiffFile): boolean;
  previous: Changed | undefined;
  next: Changed | undefined;
}) {
  const { stat } = useStat(threadId, changed.comparison, view, (file) =>
    isViewed(changed.comparison?.repository ?? "", file),
  );
  const { moved } = useContext(FileChooser);
  return (
    <header className="code-section-head" tabIndex={-1}>
      <h3 className="code-section-name" title={changed.title}>
        {changed.own}
      </h3>
      {changed.branch !== null && (
        <span className="code-section-branch" title={changed.branch}>
          {changed.branch}
        </span>
      )}
      <span className="code-section-viewed">
        {stat === undefined || stat.files === 0 ? "" : `${stat.viewed} / ${stat.files} viewed`}
      </span>
      <span className="code-section-arrows">
        <Tooltip
          label={previous === undefined ? "No repository before" : `Previous: ${previous.own}`}
        >
          <Button
            size="xs"
            variant="ghost"
            aria-label="Previous repository"
            icon={<ChromeIcon name="up" />}
            disabled={previous === undefined}
            onClick={(event) => {
              if (previous !== undefined) moved(jumpTo(event.currentTarget, previous.membershipId));
            }}
          />
        </Tooltip>
        <Tooltip label={next === undefined ? "No repository after" : `Next: ${next.own}`}>
          <Button
            size="xs"
            variant="ghost"
            aria-label="Next repository"
            icon={<ChromeIcon name="down" />}
            disabled={next === undefined}
            onClick={(event) => {
              if (next !== undefined) moved(jumpTo(event.currentTarget, next.membershipId));
            }}
          />
        </Tooltip>
      </span>
    </header>
  );
}
