// Changes' dock on a compact page: how many files are viewed, arrows to the
// file before and after, and the thread's Git act, on the repository in view.
import { Button, Tooltip, WindowDock } from "@matter/ui";
import { createContext, type RefObject, useContext, useEffect } from "react";
import type { MembershipId } from "../../src/stored/ids.ts";
import { ChromeIcon } from "../ChromeIcon.tsx";
import { ActLink, useActLink } from "../git/act-link.ts";
import { fileToward } from "./file-toward.ts";

/** Says how many files a repository lists and how many of them are viewed. */
export const CountFiles = createContext<(id: string, files: number, viewed: number) => void>(
  () => {},
);

/** Takes `body`'s view to the file before or after the one at its top, else
 * to its start or end. The focus stays on the arrow, for the next press. */
function step(body: HTMLElement, by: 1 | -1) {
  const top = body.getBoundingClientRect().top;
  const tops = [...body.querySelectorAll("[data-anchor]")].map(
    (file) =>
      file.getBoundingClientRect().top -
      top -
      // A repository's header stays over its files.
      (Number.parseFloat(getComputedStyle(file).getPropertyValue("--code-sticky-top")) || 0),
  );
  const to = fileToward(tops, by);
  if (to !== undefined) body.scrollBy({ top: to });
  else body.scrollTo({ top: by === 1 ? body.scrollHeight : 0 });
}

/** A repository whose section starts this near the top is the one in view:
 * a scroll lands on whole pixels. */
const NEAR = 2;

/** Says which of several repositories is in view in `body`: the last whose
 * section has come to its top, else the first. None once Changes is gone. */
function useInView(body: RefObject<HTMLElement | null>, several: boolean) {
  const link = useContext(ActLink);
  useEffect(() => {
    const scroller = body.current;
    if (!several || scroller === null) return;
    let frame = 0;
    const look = () => {
      frame = 0;
      const top = scroller.getBoundingClientRect().top;
      const sections = [...scroller.querySelectorAll<HTMLElement>("[data-section]")];
      const at =
        sections.findLast((each) => each.getBoundingClientRect().top - top <= NEAR) ?? sections[0];
      const inView = (at?.dataset.membership ?? null) as MembershipId | null;
      if (link.get().inView !== inView) link.say({ inView });
    };
    const again = () => {
      frame ||= requestAnimationFrame(look);
    };
    look();
    scroller.addEventListener("scroll", again, { passive: true });
    // Sections come as they are read: react only when sections or their
    // container mount/unmount rather than on every diff or comment mutation.
    const changed = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (
            node instanceof Element &&
            (node.hasAttribute("data-section") || node.classList.contains("code-review-sections"))
          ) {
            again();
            return;
          }
        }
        for (const node of record.removedNodes) {
          if (
            node instanceof Element &&
            (node.hasAttribute("data-section") || node.classList.contains("code-review-sections"))
          ) {
            again();
            return;
          }
        }
      }
    });
    changed.observe(scroller, { childList: true, subtree: true });
    return () => {
      scroller.removeEventListener("scroll", again);
      changed.disconnect();
      cancelAnimationFrame(frame);
      link.say({ inView: null });
    };
  }, [body, several, link]);
}

export function ChangesDock({
  body,
  files,
  viewed,
  several,
}: {
  /** What scrolls, holding the files. */
  body: RefObject<HTMLElement | null>;
  files: number;
  viewed: number;
  /** The thread has several repositories. */
  several: boolean;
}) {
  useInView(body, several);
  const lead = useActLink("lead");
  // With one file or none there is no other to go to.
  const moves = files > 1;
  if (!moves && lead === null) return null;
  const arrow = (label: string, icon: "up" | "down", by: 1 | -1) => (
    <Tooltip label={label}>
      <Button
        variant="ghost"
        aria-label={label}
        icon={<ChromeIcon name={icon} />}
        onClick={() => body.current && step(body.current, by)}
      />
    </Tooltip>
  );
  return (
    <WindowDock label="Changes" {...(lead === null ? {} : { lead })}>
      {moves && (
        <>
          <span className="code-dock-viewed">
            <span>
              {viewed} of {files}
              <span className="code-dock-word"> viewed</span>
            </span>
          </span>
          {arrow("Previous file", "up", -1)}
          {arrow("Next file", "down", 1)}
        </>
      )}
    </WindowDock>
  );
}
