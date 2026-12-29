// Adapted from T3 Code (MIT, © T3 Tools Inc.): components/sidebar/SidebarChrome.tsx
// The window's frame: New thread, the threads and Code's other places in the
// sidebar, and the place itself beside them. What a place reads waits beside
// the sidebar, never over it: a computer that is away answers nothing it
// hadn't, and the list is the way out of its page.

import { type Navigate, useComputer } from "@matter/sdk/window";
import {
  ActionMenu,
  Button,
  ListState,
  SidebarLayout,
  Tooltip,
  useActionMenu,
  useCompact,
  useSidebar,
} from "@matter/ui";
import { type ReactElement, type ReactNode, Suspense } from "react";
import type { ThreadId } from "../src/stored/ids.ts";
import type { Thread } from "../src/stored/threads.ts";
import { threadsService } from "../src/threads/service.ts";
import { ChromeIcon } from "./ChromeIcon.tsx";
import { useForgetDeletedThreads, usePrReadCache } from "./kept-reads.ts";
import { ThreadList } from "./list/ThreadList.tsx";
import { type Asked, Asks } from "./thread/arrived.tsx";
import type { views } from "./views.ts";

type Place = "start" | "repositories" | "worktrees" | "pulls";
const PLACES: readonly {
  place: Exclude<Place, "start">;
  title: string;
  icon: "repository" | "worktrees" | "pullRequest";
}[] = [
  { place: "repositories", title: "Repositories", icon: "repository" },
  { place: "worktrees", title: "Worktrees", icon: "worktrees" },
  { place: "pulls", title: "Pull requests", icon: "pullRequest" },
];

/** How wide the sidebar starts: T3's 16rem, room for its three-line rows. */
const SIDEBAR_WIDTH = 256;

/** How wide the review panel starts: a diff's lines need room. */
const REVIEW_WIDTH = 520;

/** The sidebar, drawn inside the layout so each pick in it says so: on a
 * narrow window its drawer is put away and the focus goes on to the page. */
function Side({
  place,
  current,
  thread,
  navigate,
}: {
  place: Place | undefined;
  current: ThreadId | undefined;
  thread: Thread | undefined;
  navigate: Navigate<typeof views>;
}) {
  const { picked } = useSidebar();
  const compact = useCompact();
  const more = useActionMenu();
  const pick: Navigate<typeof views> = (to, params) => {
    picked();
    navigate(to, params);
  };
  const elsewhere = PLACES.filter((each) => each.place !== "pulls");
  return (
    <div className="code-side">
      <ThreadList
        current={current}
        opened={thread}
        starting={place === "start"}
        navigate={pick}
        picked={picked}
        places={
          compact
            ? // One row over the list: the list itself, Needs you, Pull requests,
              // and the places seldom wanted behind More.
              (needsYou: ReactNode) => (
                <nav className="code-places" aria-label="Code's places">
                  <span aria-current="true">Threads</span>
                  {needsYou}
                  <button
                    type="button"
                    aria-current={place === "pulls" ? "page" : undefined}
                    onClick={() => pick("pulls", {})}
                  >
                    Pull requests
                  </button>
                  <Button
                    {...more.button}
                    variant="ghost"
                    className="code-places-more"
                    icon={<ChromeIcon name="more" />}
                    aria-label="More places"
                    active={more.open}
                  />
                  <ActionMenu
                    menu={more}
                    label="More places"
                    groups={
                      more.open
                        ? [
                            elsewhere.toReversed().map((each) => ({
                              label: each.title,
                              onSelect: () => pick(each.place, {}),
                            })),
                          ]
                        : []
                    }
                  />
                </nav>
              )
            : PLACES.map((each) => (
                <Tooltip key={each.place} label={each.title}>
                  <Button
                    variant="ghost"
                    className="code-sidebar-icon"
                    icon={<ChromeIcon name={each.icon} />}
                    aria-label={each.title}
                    aria-current={each.place === place ? "page" : undefined}
                    onClick={() => pick(each.place, {})}
                  />
                </Tooltip>
              ))
        }
      />
    </div>
  );
}

/** What every place keeps in step, read before the place draws: the pull
 * requests and threads kept for this window. */
function Kept({ children }: { children: ReactNode }) {
  usePrReadCache();
  useForgetDeletedThreads();
  return children;
}

/** In a place's room while what it reads hasn't come. */
export function Waits() {
  const computer = useComputer();
  return computer?.reached === false ? (
    <ListState>{`Opens when ${computer.name} is back.`}</ListState>
  ) : (
    <ListState tone="loading">Loading…</ListState>
  );
}

/** A place that hands the frame a panel made from what it reads: until that
 * comes, the frame without it. */
export function Framed({
  at,
  navigate,
  asks,
  children,
}: Pick<Parameters<typeof Frame>[0], "at" | "navigate" | "asks" | "children">) {
  return (
    <Suspense
      fallback={
        <Frame at={at} navigate={navigate} asks={asks}>
          <Waits />
        </Frame>
      }
    >
      {children}
    </Suspense>
  );
}

export function Frame({
  at,
  navigate,
  review,
  reviewLabel = "Changes",
  reviewWidth = REVIEW_WIDTH,
  stage = false,
  head,
  asks = [],
  children,
}: {
  /** Where the window is: one of Code's places, a thread (by its ID while it
   * is read), or neither. */
  at?:
    | { readonly place: Place }
    | { readonly thread: Thread }
    | { readonly threadId: ThreadId }
    | undefined;
  navigate: Navigate<typeof views>;
  /** The panel beside a thread (its Changes, Files and Browser), or beside
   * the Pull requests page's list (the pull requests opened). */
  review?: ReactElement;
  /** What the panel is called. */
  reviewLabel?: string;
  /** How wide the panel starts. */
  reviewWidth?: number;
  /** A place that is the whole stage, as a thread is, scrolling inside itself. */
  stage?: boolean;
  /** A page's head, as Settings has: its title and its actions over its
   * column, on one line that stays while the page scrolls under it. */
  head?: ReactNode;
  /** What the place reads that the thread list doesn't, asked for with the list's. */
  asks?: Asked | undefined;
  children: ReactNode;
}) {
  const place = at !== undefined && "place" in at ? at.place : undefined;
  const thread = at !== undefined && "thread" in at ? at.thread : undefined;
  const current = at !== undefined && "threadId" in at ? at.threadId : thread?.id;
  const sidebar = <Side place={place} current={current} thread={thread} navigate={navigate} />;
  const compact = useCompact();
  const waiting = (drawn: ReactNode) => (
    <>
      <Asks of={[threadsService.deleted, ...asks]} />
      <Suspense fallback={<Waits />}>
        <Kept>{drawn}</Kept>
      </Suspense>
    </>
  );
  // A thread is the whole stage; a place is a page of text, which scrolls.
  const page = (
    <div className="code-page">
      <div className="code-main">{waiting(children)}</div>
    </div>
  );
  const main =
    thread === undefined && !stage ? (
      <main className="code-paged" data-compact={compact || undefined}>
        {head !== undefined && (
          <header className="code-page-head">
            <div className="code-page-head-row">{head}</div>
          </header>
        )}
        {page}
      </main>
    ) : (
      <main className="code-stage">{waiting(children)}</main>
    );
  return review === undefined ? (
    <SidebarLayout width={SIDEBAR_WIDTH} sidebar={sidebar}>
      {main}
    </SidebarLayout>
  ) : (
    <SidebarLayout
      width={SIDEBAR_WIDTH}
      sidebar={sidebar}
      endPanel={review}
      endPanelLabel={reviewLabel}
      endPanelWidth={reviewWidth}
    >
      {main}
    </SidebarLayout>
  );
}
