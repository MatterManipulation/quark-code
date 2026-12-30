// Adapted from T3 Code (MIT, © T3 Tools Inc.): components/sidebar/SidebarChrome.tsx
// The frame of Code's window, which stays as its places change (`defineUi`'s
// layout): the threads and Code's other places in the sidebar, the place
// beside them, and the panel the place gives (`frame-link.ts`). On a phone
// the threads are the list's page, the place is the page over it, and the
// panel a page over that.
import { type LayoutProps, type Navigate, type QuarkClient, useNavigate } from "@matter/sdk/window";
import {
  ActionMenu,
  Button,
  SidebarLayout,
  Tooltip,
  useActionMenu,
  useCompact,
  useInHand,
  useSidebar,
  useWindowInSight,
  WindowActions,
} from "@matter/ui";
import { type ReactNode, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { ThreadId } from "../src/stored/ids.ts";
import { ChromeIcon } from "./ChromeIcon.tsx";
import { FrameLink, makeFrameLink, useFrameLink } from "./frame-link.ts";
import { ThreadList } from "./list/ThreadList.tsx";
import { DeletedHere } from "./thread/deleted-here.ts";
import type { views } from "./views.ts";

const PLACES = [
  { place: "repositories", title: "Repositories", icon: "repository", sign: "folder" },
  { place: "worktrees", title: "Worktrees", icon: "worktrees", sign: "splitVertical" },
  { place: "pulls", title: "Pull requests", icon: "pullRequest", sign: "share" },
] as const;

/** How wide the sidebar starts: T3's 16rem, room for its three-line rows. */
const SIDEBAR_WIDTH = 256;

type At = LayoutProps<typeof views>["place"];

/** The sidebar, drawn inside the layout so each pick in it says so: on a
 * narrow window its drawer is put away and the focus goes on to the page, and
 * on a phone the place comes over the list. */
function Side({ at, client, inSight }: { at: At; client: QuarkClient; inSight: boolean }) {
  const navigate = useNavigate<typeof views>();
  const { picked, collapsed, endPanelCollapsed } = useSidebar();
  const compact = useCompact();
  const hand = useInHand();
  const more = useActionMenu();
  const [needsOnly, setNeedsOnly] = useState(false);
  const thread = useFrameLink((said) => said.thread);
  const deleting = useFrameLink((said) => said.deleting);
  const pick: Navigate<typeof views> = (to, params) => {
    picked();
    navigate(to, params);
  };
  const place = at.view === "pull" ? "pulls" : at.view;
  const open: ThreadId | undefined = at.view === "thread" ? at.params.id : undefined;
  const elsewhere = PLACES.filter((each) => each.place !== "pulls");
  return (
    <DeletedHere.Provider value={hand ? null : deleting}>
      {hand && (
        <WindowActions
          more={[
            PLACES.toReversed().map((each) => ({
              label: each.title,
              icon: each.sign,
              onSelect: () => pick(each.place, {}),
            })),
            [
              {
                label: "Settings",
                icon: "settings",
                onSelect: () => void client.openSettings("connections"),
              },
            ],
          ]}
        />
      )}
      <div className="code-side">
        <ThreadList
          // At a desk each view starts the list anew: nothing picked, nothing searched.
          key={hand ? "hand" : at.view}
          needsOnly={needsOnly}
          keepNeedsOnly={setNeedsOnly}
          // On a phone the list is a page of its own: no thread is open beside it.
          current={hand ? undefined : open}
          seeing={hand && !(inSight && collapsed && endPanelCollapsed) ? undefined : open}
          opened={thread}
          starting={place === "start"}
          navigate={pick}
          picked={picked}
          places={
            hand
              ? null
              : compact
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
    </DeletedHere.Provider>
  );
}

/** The panel the place gives, drawn in the layout's own side. */
const Panel = () => useFrameLink((said) => said.panel);

/** On a phone, a link to another thread shows that thread: the panel over the
 * one before, a page of its own there, is put away. */
function ShowsThePlace({ at }: { at: At }) {
  const { picked, endPanelCollapsed } = useSidebar();
  const hand = useInHand();
  const now = at.view === "thread" ? at.params.id : at.view;
  const shown = useRef(now);
  const moved = useEffectEvent(() => {
    if (hand && !endPanelCollapsed) picked();
  });
  useLayoutEffect(() => {
    if (shown.current === now) return;
    shown.current = now;
    moved();
  }, [now]);
  return null;
}

export function Layout({ place, client, children }: LayoutProps<typeof views>) {
  const [link] = useState(makeFrameLink);
  return (
    <FrameLink.Provider value={link}>
      <Sides place={place} client={client}>
        {children}
      </Sides>
    </FrameLink.Provider>
  );
}

function Sides({ place, client, children }: LayoutProps<typeof views>) {
  const beside = useFrameLink((said) => said.panel !== null);
  const label = useFrameLink((said) => said.label);
  const icon = useFrameLink((said) => said.icon);
  const width = useFrameLink((said) => said.width);
  // The window's own: inside the layout, the list's page says its own sight.
  const inSight = useWindowInSight();
  return (
    <SidebarLayout
      width={SIDEBAR_WIDTH}
      sidebar={<Side at={place} client={client} inSight={inSight} />}
      endPanel={beside ? <Panel /> : undefined}
      endPanelLabel={label}
      endPanelIcon={icon}
      endPanelWidth={width}
    >
      <ShowsThePlace at={place} />
      {children}
    </SidebarLayout>
  );
}
