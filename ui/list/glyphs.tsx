// The thread list's own glyphs, the ones T3 Code's sidebar draws that
// Matter's registry lacks: Lucide's (ISC), drawn on Matter's grid as its own
// glyphs are. Size and colour come from the class; beside words they are
// decorative.
import { Icon, IconFrame, type IconName } from "@matter/ui";
import { drawings as pr } from "../pr/glyphs.tsx";

/** Matter's own, where it has the shape. */
const SHARED = {
  /** Un-settle. */
  undo: "undo",
  pin: "pin",
  pinOff: "unpin",
  /** Snooze. */
  clock: "clock",
  /** Settle. */
  check: "check",
} as const satisfies Record<string, IconName>;

const drawings = {
  /** Work under way. */
  working: pr.circleDashed,
  /** Lucide's circle-dot-dashed: waiting on its own work. */
  waiting: (
    <>
      {pr.circleDashed}
      <circle cx="12" cy="12" r="1" />
    </>
  ),
  /** Lucide's shield-question: an approval. */
  approval: (
    <>
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
      <path d="M9.1 9a3 3 0 0 1 5.82 1c0 2-3 3-3 3" />
      <path d="M12 17h.01" />
    </>
  ),
  /** Lucide's message-circle-question: a question for the person. */
  input: (
    <>
      <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
      <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <path d="M12 17h.01" />
    </>
  ),
  /** Lucide's circle-alert: a failure. */
  failed: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 8v4" />
      <path d="M12 16h.01" />
    </>
  ),
  /** A turn ended unseen. */
  done: pr.circleCheck,
  /** Lucide's alarm-clock: a snooze's wake. */
  alarm: (
    <>
      <circle cx="12" cy="13" r="8" />
      <path d="M12 9v4l2 2" />
      <path d="M5 3 2 6" />
      <path d="m22 6-3-3" />
      <path d="M6.38 18.7 4 21" />
      <path d="M17.64 18.67 20 21" />
    </>
  ),
  /** Lucide's alarm-clock-off: wake now. */
  alarmOff: (
    <>
      <path d="M6.87 6.87a8 8 0 1 0 11.26 11.26" />
      <path d="M19.9 14.25a8 8 0 0 0-9.15-9.15" />
      <path d="m22 6-3-3" />
      <path d="M6.26 18.67 4 21" />
      <path d="m2 2 20 20" />
      <path d="M4 4 2 6" />
    </>
  ),
  /** Lucide's git-branch. */
  branch: (
    <>
      <path d="M6 3v12" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M18 9a9 9 0 0 1-9 9" />
    </>
  ),
  /** Lucide's git-pull-request-arrow: an open pull request. */
  prOpen: (
    <>
      <circle cx="5" cy="6" r="3" />
      <path d="M5 9v12" />
      <circle cx="19" cy="18" r="3" />
      <path d="m15 9-3-3 3-3" />
      <path d="M12 6h5a2 2 0 0 1 2 2v7" />
    </>
  ),
  prDraft: pr.draft,
  prClosed: pr.closed,
  prMerged: pr.merged,
} as const;

export type GlyphName = keyof typeof drawings | keyof typeof SHARED;

export function Glyph({ name, className }: { name: GlyphName; className?: string }) {
  const classes = className ? `code-glyph ${className}` : "code-glyph";
  return name in SHARED ? (
    <Icon name={SHARED[name as keyof typeof SHARED]} className={classes} />
  ) : (
    <IconFrame className={classes}>{drawings[name as keyof typeof drawings]}</IconFrame>
  );
}
