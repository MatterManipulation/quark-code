// What a place of Code's draws itself in, inside the window's frame
// (`Layout.tsx`): its page, and the panel it gives the frame to draw beside
// it. What a place reads waits beside the sidebar, never over it: a computer
// that is away answers nothing it hadn't, and the list is the way out of its page.

import { useComputer, useWindowName } from "@matter/sdk/window";
import { type IconName, ListState, useCompact, useInHand } from "@matter/ui";
import { type ReactElement, type ReactNode, Suspense, useContext, useLayoutEffect } from "react";
import type { Thread } from "../src/stored/threads.ts";
import { threadsService } from "../src/threads/service.ts";
import { FrameLink, NOTHING_SAID } from "./frame-link.ts";
import { useForgetDeletedThreads, usePrReadCache } from "./kept-reads.ts";
import { type Asked, Asks } from "./thread/arrived.tsx";

/** How wide the review panel starts: a diff's lines need room. */
const REVIEW_WIDTH = 520;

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
export function Framed({ asks, children }: Pick<Parameters<typeof Frame>[0], "asks" | "children">) {
  return (
    <Suspense
      fallback={
        <Frame asks={asks}>
          <Waits />
        </Frame>
      }
    >
      {children}
    </Suspense>
  );
}

/** On a phone, the page's name in its head: beside the list, the sidebar says it. */
function Named({ name }: { name: string }) {
  useWindowName(useInHand() ? name : undefined);
  return null;
}

export function Frame({
  name,
  thread,
  review = null,
  reviewLabel = "Changes",
  reviewIcon,
  reviewWidth = REVIEW_WIDTH,
  stage = false,
  head,
  asks = [],
  children,
}: {
  /** What a phone's head calls the place, where it doesn't name itself. */
  name?: string;
  /** The thread shown, once it is read: the whole stage. */
  thread?: Thread | undefined;
  /** The panel beside a thread (its Changes, Files and Browser), or beside
   * the Pull requests page's list (the pull requests opened). */
  review?: ReactElement | null;
  /** What the panel is called. */
  reviewLabel?: string;
  /** The glyph a phone's head has for it. */
  reviewIcon?: IconName | undefined;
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
  const compact = useCompact();
  const link = useContext(FrameLink);
  useLayoutEffect(
    () =>
      link.say({
        panel: review,
        label: reviewLabel,
        icon: reviewIcon,
        width: reviewWidth,
        thread,
      }),
    [link, review, reviewLabel, reviewIcon, reviewWidth, thread],
  );
  useLayoutEffect(() => () => link.say(NOTHING_SAID), [link]);
  const drawn = (
    <>
      {name !== undefined && <Named name={name} />}
      <Asks of={[threadsService.deleted, ...asks]} />
      <Suspense fallback={<Waits />}>
        <Kept>{children}</Kept>
      </Suspense>
    </>
  );
  // A thread is the whole stage; a place is a page of text, which scrolls.
  return thread === undefined && !stage ? (
    <main className="code-paged" data-compact={compact || undefined}>
      {head !== undefined && (
        <header className="code-page-head">
          <div className="code-page-head-row">{head}</div>
        </header>
      )}
      <div className="code-page">
        <div className="code-main">{drawn}</div>
      </div>
    </main>
  ) : (
    <main className="code-stage">{drawn}</main>
  );
}
