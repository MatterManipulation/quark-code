// A thread's header, one line: its repository with its branch and how its
// worktree's setup stands, or for several the switcher, the branch once and
// the pills (`ManyRepositories.tsx`); then the actions on the chosen one.
// What the actions say (the Git button's words: what it did, what refused
// it) is in one place and one alignment under that line. A scratch thread
// says what it has none of.
import { useLive } from "@matter/sdk/window";
import { Button, StatusDot, Tooltip, useCompact, usePopoverMenu, Working } from "@matter/ui";
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { repositoriesService } from "../../src/repositories/service.ts";
import type { Thread } from "../../src/stored/threads.ts";
import { threadsService } from "../../src/threads/service.ts";

import { ChromeIcon } from "../ChromeIcon.tsx";
import { useActLink } from "../git/act-link.ts";
import { headerActions } from "./header-actions.ts";
import { ManyRepositories } from "./ManyRepositories.tsx";
import { type Standing, standingOf, standingWords } from "./setup-state.ts";

/** Where the header's actions say what they did, under the repository line. */
const SaidSlot = createContext<{ pr: HTMLElement | null; outcome: HTMLElement | null }>({
  pr: null,
  outcome: null,
});
const ActionMenu = createContext({ open: false, reveal: () => {} });

/** Persistent chrome is an icon; an opened action menu gives it words. */
export const useHeaderMenu = () => useContext(ActionMenu).open;
export const useHeaderReveal = () => useContext(ActionMenu).reveal;

/** A menu already names each action; only the persistent icon needs a tooltip. */
export function HeaderHint(props: ComponentProps<typeof Tooltip>) {
  return useHeaderMenu() ? props.children : <Tooltip {...props} />;
}

/** An action's words, said in the header's one place for them (as they are,
 * outside a header), or in Changes while that covers it on a compact page. */
export function Said({ children, at = "outcome" }: { children: ReactNode; at?: "pr" | "outcome" }) {
  const over = useActLink("slot");
  const own = useContext(SaidSlot)[at];
  const slot = at === "outcome" && over !== null ? over : own;
  return slot === null ? children : createPortal(children, slot);
}

/** A repository's mark in the header: none while all is well, the working
 * mark while its setup runs, and a failure or a wait in their tones. */
function Mark({ standing }: { standing: Standing }) {
  if (standing.kind === "failed") return <StatusDot size="sm" tone="danger" />;
  if (standing.kind === "removed" || standing.kind === "ready") return null;
  if (standing.kind === "running") return <Working label="Setting up" />;
  return <StatusDot size="sm" tone="warn" />;
}

function Repositories({ thread, addRepository }: { thread: Thread; addRepository?: ReactNode }) {
  const repositories = useLive(repositoriesService.repositories);
  const settingUp = useLive(threadsService.settingUp);
  if (thread.repositories.length === 0) return addRepository;
  return (
    <ul className="code-thread-repositories" aria-label="Repositories">
      {thread.repositories.map((each) => {
        const title = repositories.find((row) => row.id === each.repositoryId)?.title;
        const standing = standingOf(each, settingUp[each.id]);
        const branch = each.worktree._tag === "planned" ? null : each.worktree.branch;
        return (
          <li key={each.id}>
            <Mark standing={standing} />
            <span className="code-thread-repository" title={title}>
              {title}
            </span>
            {branch !== null && (
              <span className="code-thread-branch" title={branch}>
                {branch}
              </span>
            )}
            {/* A removed worktree comes back as the next turn starts; by hand from the thread's menu. */}
            {standing.kind !== "ready" && standing.kind !== "running" && (
              <span className="code-thread-standing">{standingWords(standing)}</span>
            )}
            {each === thread.repositories.at(-1) && addRepository}
          </li>
        );
      })}
    </ul>
  );
}

/** Below this width the header folds the branch into the switcher's
 * tooltip and its pills into one. */
const NARROW = 720;

/** The least the header's left part takes: a single repository's whole name
 * with its marks and Add repository; for several, the switcher with its
 * shared prefix at its least, and the pills. The branch takes what is left. */
const leftWidth = (box: HTMLElement): number => {
  const many = box.querySelector<HTMLElement>(".code-many");
  if (many !== null) {
    const sizes = [...many.children].flatMap((child) => {
      const part = child as HTMLElement;
      if (
        part.classList.contains("code-thread-branch") ||
        part.classList.contains("code-switcher-pop")
      )
        return [];
      const width = part.getBoundingClientRect().width;
      if (width === 0) return [];
      const prefix = part.querySelector<HTMLElement>(".code-switcher-prefix");
      if (prefix === null) return [width];
      // The prefix gives way first, down to a few letters.
      const natural = width - prefix.clientWidth + prefix.scrollWidth;
      return [natural - prefix.scrollWidth + Math.min(prefix.scrollWidth, PREFIX_LEAST)];
    });
    const gap = Number.parseFloat(getComputedStyle(many).columnGap) || 0;
    return sizes.reduce((sum, width) => sum + width, 0) + Math.max(0, sizes.length - 1) * gap;
  }
  return Math.max(
    0,
    ...[...box.querySelectorAll<HTMLElement>(".code-thread-repositories > li")].map((row) => {
      const sizes = [...row.children].flatMap((child) => {
        if (child.classList.contains("code-thread-branch")) return [0];
        const name = child as HTMLElement;
        if (!name.classList.contains("code-thread-repository")) {
          const width = name.getBoundingClientRect().width;
          return width > 0 ? [width] : [];
        }
        const maximum = name.style.maxWidth;
        const wrapping = name.style.whiteSpace;
        name.style.maxWidth = "none";
        name.style.whiteSpace = "nowrap";
        const width = name.scrollWidth;
        name.style.maxWidth = maximum;
        name.style.whiteSpace = wrapping;
        return [width];
      });
      const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
      return sizes.reduce((sum, width) => sum + width, 0) + Math.max(0, sizes.length - 1) * gap;
    }),
  );
};
/** What of the shared prefix stays at the least: its first letters. */
const PREFIX_LEAST = 24;

export function Header({
  thread,
  actions,
  addRepository,
}: {
  thread: Thread;
  actions: ReactNode;
  addRepository?: ReactNode;
}) {
  const actionsId = useId();
  const heading = useRef<HTMLDivElement>(null);
  const menu = usePopoverMenu();
  const compact = useCompact();
  const [fits, setFits] = useState<"inline" | "menu">("inline");
  // On a compact page Terminal alone is left here, no wider than its menu.
  const mode = compact ? "inline" : fits;
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const box = heading.current;
    if (!box || menu.open) return;
    const measure = () => {
      setNarrow(box.clientWidth < NARROW);
      const breadcrumb = leftWidth(box);
      const actions = box.querySelector<HTMLElement>(".code-header-actions");
      // The same mounted controls become a popup only while it is open.
      // A closed popup's bounds must not constrain the toolbar measurement.
      if (actions) {
        actions.style.maxWidth = "";
        actions.style.maxHeight = "";
        actions.style.translate = "";
      }
      const before = box.dataset.actions;
      box.dataset.actions = "inline";
      const controls = actions?.getBoundingClientRect().width ?? 200;
      box.dataset.actions = before;
      setFits(headerActions(box.clientWidth, breadcrumb, controls));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    for (const name of box.querySelectorAll(
      ".code-thread-repository, .code-switcher, .code-many-pills",
    ))
      observer.observe(name);
    const actions = box.querySelector(".code-header-actions");
    if (actions) observer.observe(actions);
    const labels = new MutationObserver(measure);
    if (actions) labels.observe(actions, { childList: true, characterData: true, subtree: true });
    const left = box.querySelector(".code-thread-left");
    if (left) labels.observe(left, { childList: true, characterData: true, subtree: true });
    measure();
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      observer.disconnect();
      labels.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [thread.repositories, menu.open]);
  useLayoutEffect(() => {
    const actions = menu.wrap.current?.querySelector<HTMLElement>(".code-header-actions");
    if (mode === "menu" && menu.open && !actions?.contains(document.activeElement))
      actions?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [mode, menu.open, menu.wrap]);
  const [said, setSaid] = useState<HTMLElement | null>(null);
  const [pr, setPr] = useState<HTMLElement | null>(null);
  return (
    <header className="code-thread-head">
      <div
        ref={heading}
        className="code-thread-heading"
        data-actions={mode}
        data-compact={compact || undefined}
        data-narrow={narrow || undefined}
      >
        <div className="code-thread-left">
          {thread.repositories.length > 1 ? (
            <ManyRepositories thread={thread} narrow={narrow} />
          ) : (
            <Repositories thread={thread} addRepository={addRepository} />
          )}
        </div>
        <SaidSlot.Provider value={{ pr, outcome: said }}>
          <ActionMenu.Provider
            value={{
              open: mode === "menu" && menu.open,
              reveal: () => {
                if (mode === "menu") menu.setOpen(true);
              },
            }}
          >
            <span ref={menu.wrap} className="code-header-tools">
              {!compact && (
                <Tooltip label="Thread actions">
                  <Button
                    ref={menu.trigger}
                    size="sm"
                    variant="ghost"
                    className="code-header-more"
                    aria-label="Thread actions"
                    aria-controls={actionsId}
                    aria-expanded={menu.open}
                    icon={<ChromeIcon name="more" />}
                    onClick={() => menu.setOpen(!menu.open)}
                  />
                </Tooltip>
              )}
              <div
                id={actionsId}
                role="toolbar"
                aria-label="Thread actions"
                className={`code-actions code-header-actions${mode === "menu" && menu.open ? " matter-menu" : ""}`}
                data-open={menu.open || undefined}
                onKeyDown={(event) => {
                  if (
                    event.defaultPrevented ||
                    mode !== "menu" ||
                    !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
                  )
                    return;
                  const buttons = [
                    ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
                      "button:not(:disabled)",
                    ),
                  ];
                  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
                  const next =
                    event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? buttons.length - 1
                        : (at + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) %
                          buttons.length;
                  event.preventDefault();
                  buttons[next]?.focus();
                }}
              >
                {actions}
              </div>
            </span>
          </ActionMenu.Provider>
        </SaidSlot.Provider>
      </div>
      <div className="code-thread-said">
        <div ref={setPr} />
        <div ref={setSaid} />
      </div>
      {thread.repositories.length === 0 && (
        <p className="code-thread-scratch">No repository. Add one to track changes.</p>
      )}
    </header>
  );
}
