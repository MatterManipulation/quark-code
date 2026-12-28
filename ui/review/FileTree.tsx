// A repository's changed files as a tree beside its diffs: folders open and
// close, a file picked takes the view to it, and the keyboard moves as in any
// tree (arrows, Home, End, Enter), with one row in the tab order at a time.
import { Icon } from "@matter/ui";
import { useRef, useState } from "react";
import { type TreeRow, treeMove, treeRows } from "./file-tree.ts";

export function FileTree({
  paths,
  viewed,
  here,
  pick,
}: {
  paths: readonly string[];
  /** The files marked Viewed, by path: drawn quieter. */
  viewed: ReadonlySet<string>;
  /** The file you are at, by path: marked, and the row in the tab order. */
  here?: string | undefined;
  pick(path: string): void;
}) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [current, setCurrent] = useState(() =>
    Math.max(
      0,
      treeRows(paths, new Set()).findIndex((row) => row.path === here),
    ),
  );
  const items = useRef<(HTMLDivElement | null)[]>([]);
  const rows = treeRows(paths, closed);
  const at = Math.min(current, rows.length - 1);
  const toggle = (path: string) =>
    setClosed((before) => {
      const next = new Set(before);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  const act = (row: TreeRow) => {
    if (row.kind === "folder") toggle(row.path);
    else pick(row.path);
  };
  return (
    <div className="code-tree" role="tree" aria-label="Changed files">
      {rows.map((row, index) => (
        <div
          key={row.path}
          ref={(element) => {
            items.current[index] = element;
          }}
          role="treeitem"
          aria-level={row.depth + 1}
          aria-expanded={row.kind === "folder" ? row.open : undefined}
          aria-selected={index === at}
          tabIndex={index === at ? 0 : -1}
          className="code-tree-row"
          data-kind={row.kind}
          data-path={row.path}
          aria-current={(row.kind === "file" && row.path === here) || undefined}
          data-viewed={(row.kind === "file" && viewed.has(row.path)) || undefined}
          style={{ paddingInlineStart: `${8 + row.depth * 14}px` }}
          // The row with the focus, however it came, is the tree's current row.
          onFocus={() => setCurrent(index)}
          onClick={() => act(row)}
          onKeyDown={(event) => {
            const move = treeMove(rows, index, event.key);
            if (move.kind === "none") return;
            event.preventDefault();
            if (move.kind === "focus") items.current[move.at]?.focus();
            else if (move.kind === "toggle") toggle(move.path);
            else pick(move.path);
          }}
        >
          {row.kind === "folder" && <Icon name="chevronRight" className="code-icon-small" />}
          <span className="code-tree-name">
            {row.kind === "folder" ? `${row.name}/` : row.name}
          </span>
          {row.kind === "file" && viewed.has(row.path) && (
            <span className="code-tree-viewed">Viewed</span>
          )}
        </div>
      ))}
    </div>
  );
}
