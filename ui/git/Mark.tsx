// A repository's state mark, as the header's switcher and pills and the
// Changes overview draw it, and its lines added and removed.
import { useWindowInSight } from "@matter/ui";
import type { Mark } from "./switcher.ts";
import "../thread/many.css";

/** A mark that turns while a setup runs: still while the window is out of
 * sight and under reduced motion. */
export function Turning() {
  const inSight = useWindowInSight();
  return <span className="code-turning" data-still={inSight ? undefined : ""} aria-hidden="true" />;
}

/** A 7 px dot in a status's tone, as the mockup draws them: the words
 * beside it say what it means, so it carries no glyph of its own. */
export function Dot({ tone }: { tone: "ok" | "warn" | "danger" }) {
  return <span className="code-dot" data-tone={tone} aria-hidden="true" />;
}

export function MarkOf({ mark }: { mark: Mark }) {
  if (mark === "working") return <Turning />;
  if (mark === null) return <span className="code-switcher-mark-none" aria-hidden="true" />;
  return <Dot tone={mark} />;
}

/** Lines added and removed, each side only where it isn't zero ("+12"). */
export function Lines({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <>
      {additions > 0 && <span className="code-added">+{additions}</span>}
      {deletions > 0 && <span className="code-removed">−{deletions}</span>}
    </>
  );
}
