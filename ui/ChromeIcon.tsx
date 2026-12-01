import { Icon, IconFrame, type IconName } from "@matter/ui";

const SHARED = {
  search: "search",
  compose: "edit",
  open: "ownWindow",
  terminal: "execute",
  more: "more",
  plus: "add",
  close: "close",
  refresh: "reload",
  back: "arrowLeft",
  view: "sliders",
  up: "chevronUp",
  down: "chevronDown",
} as const satisfies Record<string, IconName>;

const drawings = {
  repository: (
    <>
      <path d="M18 19a5 5 0 0 1-5-5v8" />
      <path d="M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v5" />
      <circle cx="13" cy="12" r="2" />
      <circle cx="20" cy="19" r="2" />
    </>
  ),
  worktrees: (
    <>
      <path d="M15 6a9 9 0 0 0-9 9V3" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
    </>
  ),
  pullRequest: (
    <>
      <circle cx="18" cy="18" r="3" />
      <circle cx="6" cy="6" r="3" />
      <path d="M13 6h3a2 2 0 0 1 2 2v7" />
      <line x1="6" x2="6" y1="9" y2="21" />
    </>
  ),
  /** T3's run of a project script: Lucide's play. */
  play: <path d="M6 3v18l15-9z" />,
  undo: (
    <>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" />
    </>
  ),
} as const;

export function ChromeIcon({
  name,
  className,
}: {
  name: keyof typeof SHARED | keyof typeof drawings;
  className?: string;
}) {
  const classes = className ? `code-icon ${className}` : "code-icon";
  return name in SHARED ? (
    <Icon name={SHARED[name as keyof typeof SHARED]} className={classes} />
  ) : (
    <IconFrame className={classes}>{drawings[name as keyof typeof drawings]}</IconFrame>
  );
}
