// A diff's files as a tree, tested without a window: folders and files in
// the order the diff lists them, a folder holding one folder and nothing else
// drawn as one ("src/review"), and where each arrow key moves.

/** One row of the tree as drawn: a folder, open or closed, or a file. */
export type TreeRow =
  | {
      readonly kind: "folder";
      /** Its path with a trailing slash: what opens and closes it. */
      readonly path: string;
      readonly name: string;
      readonly depth: number;
      readonly open: boolean;
    }
  | { readonly kind: "file"; readonly path: string; readonly name: string; readonly depth: number };

interface Folder {
  readonly folders: Map<string, Folder>;
  /** Its folders by name and its files by path, in the order first listed. */
  readonly entries: ({ readonly folder: string } | { readonly file: string })[];
}

const folder = (): Folder => ({ folders: new Map(), entries: [] });

/** The rows shown: every folder and file, closed folders' contents left
 * out, in the order the diff lists them, so the tree reads as the files
 * below it do. */
export function treeRows(paths: readonly string[], closed: ReadonlySet<string>): TreeRow[] {
  const root = folder();
  for (const path of paths) {
    let at = root;
    for (const part of path.split("/").slice(0, -1)) {
      let next = at.folders.get(part);
      if (next === undefined) {
        next = folder();
        at.folders.set(part, next);
        at.entries.push({ folder: part });
      }
      at = next;
    }
    at.entries.push({ file: path });
  }
  const rows: TreeRow[] = [];
  const walk = (at: Folder, prefix: string, depth: number) => {
    for (const entry of at.entries) {
      if ("file" in entry) {
        const name = entry.file.slice(entry.file.lastIndexOf("/") + 1);
        rows.push({ kind: "file", path: entry.file, name, depth });
        continue;
      }
      // A folder that holds only one folder is drawn as one row with it.
      let name = entry.folder;
      let into = at.folders.get(entry.folder) as Folder;
      while (into.entries.length === 1 && "folder" in (into.entries[0] as object)) {
        const only = (into.entries[0] as { readonly folder: string }).folder;
        name = `${name}/${only}`;
        into = into.folders.get(only) as Folder;
      }
      const path = `${prefix}${name}/`;
      const open = !closed.has(path);
      rows.push({ kind: "folder", path, name, depth, open });
      if (open) walk(into, path, depth + 1);
    }
  };
  walk(root, "", 0);
  return rows;
}

/** What a key does at row `at`: focus another row, open or close a folder,
 * pick a file, or nothing, by the tree pattern people know. */
export type TreeMove =
  | { readonly kind: "focus"; readonly at: number }
  | { readonly kind: "toggle"; readonly path: string }
  | { readonly kind: "pick"; readonly path: string }
  | { readonly kind: "none" };

export function treeMove(rows: readonly TreeRow[], at: number, key: string): TreeMove {
  const row = rows[at];
  if (row === undefined) return { kind: "none" };
  const focus = (index: number): TreeMove =>
    index >= 0 && index < rows.length && index !== at
      ? { kind: "focus", at: index }
      : { kind: "none" };
  switch (key) {
    case "ArrowDown":
      return focus(at + 1);
    case "ArrowUp":
      return focus(at - 1);
    case "Home":
      return focus(0);
    case "End":
      return focus(rows.length - 1);
    case "ArrowRight":
      if (row.kind !== "folder") return { kind: "none" };
      return row.open ? focus(at + 1) : { kind: "toggle", path: row.path };
    case "ArrowLeft": {
      if (row.kind === "folder" && row.open) return { kind: "toggle", path: row.path };
      // To the folder it is in.
      for (let index = at - 1; index >= 0; index -= 1)
        if ((rows[index]?.depth ?? 0) < row.depth) return focus(index);
      return { kind: "none" };
    }
    case "Enter":
    case " ":
      return row.kind === "file"
        ? { kind: "pick", path: row.path }
        : { kind: "toggle", path: row.path };
    default:
      return { kind: "none" };
  }
}
